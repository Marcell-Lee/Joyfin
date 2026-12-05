import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createTraceStore } from '../ai-traces.mjs';

function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return db;
}

test('trace store marks an interrupted run and its open spans after reopening', t => {
  const db = database(t);
  const store = createTraceStore(db);
  const active = store.start({ bookId: 'book-a', bookTitle: 'Book A', kind: 'fragment', summary: 'active' });
  const open = active.span('Open step');
  const completed = store.start({ bookId: 'book-a', bookTitle: 'Book A', kind: 'fragment', summary: 'completed' });
  completed.finish({ status: 'ready' });

  const reopened = createTraceStore(db);
  assert.equal(reopened.detail(active.id).status, 'interrupted');
  assert.equal(reopened.detail(active.id).incomplete, true);
  assert.equal(reopened.span(active.id, open.id).status, 'interrupted');
  assert.equal(reopened.detail(completed.id).status, 'ready');
});

test('failed span insertion preserves a diagnosable incomplete run', t => {
  const db = database(t);
  const errors = [];
  const store = createTraceStore(db, { onError: error => errors.push(error) });
  db.exec(`
    CREATE TRIGGER reject_span BEFORE INSERT ON ai_trace_spans
    BEGIN SELECT RAISE(FAIL, 'simulated trace failure'); END;
  `);
  const run = store.start({ bookId: 'book-a', bookTitle: 'Book A', kind: 'fragment', summary: 'incomplete' });
  const step = run.span('Unrecordable step');
  step.end({ status: 'ready' });
  run.finish({ status: 'ready' });
  const detail = store.detail(run.id);
  assert.equal(detail.status, 'ready');
  assert.equal(detail.incomplete, true);
  assert.deepEqual(detail.spans, []);
  assert.ok(errors.length > 0);
});

test('client reporting records stale application once using the browser duration', t => {
  const store = createTraceStore(database(t));
  const run = store.start({
    bookId: 'book-a', bookTitle: 'Book A', kind: 'fragment', summary: 'visible fragment', clientStatus: 'awaiting',
  });
  assert.equal(store.clientEvent(run.id, { status: 'applied', durationMs: 25 }), false);
  run.finish({ status: 'ready' });

  assert.equal(store.clientEvent(run.id, { status: 'stale', durationMs: 42.5 }), true);
  assert.equal(store.clientEvent(run.id, { status: 'failed', durationMs: 1 }), false);
  const detail = store.detail(run.id);
  assert.equal(detail.clientStatus, 'stale');
  assert.equal(detail.spans.length, 1);
  assert.equal(detail.spans[0].durationMs, 42.5);
  assert.equal(store.span(run.id, detail.spans[0].id).metadata.clock, 'client');
});

test('model call list filters every active and legacy extraction strategy', t => {
  const store = createTraceStore(database(t));
  for (const strategy of ['page-sentence-coverage', 'forward-reading-window', 'spoiler-safe-sentence']) {
    const run = store.start({
      bookId: 'book-a', bookTitle: 'Book A', kind: 'fragment', summary: strategy,
      strategy: { name: strategy, version: 1 },
    });
    const identify = run.span('识别候选');
    const model = run.span('模型调用', { parentId: identify.id, metadata: { kind: 'model' } });
    model.end({ output: { usage: { total_tokens: 123 } } });
    identify.end({ output: { candidateCount: 0 } });
    run.finish({ status: 'ready' });
  }

  const current = store.listCalls(new URLSearchParams('strategy=forward-reading-window'));
  assert.equal(current.total, 1);
  assert.equal(current.runs[0].strategy, 'forward-reading-window');
  const legacy = store.listCalls(new URLSearchParams('strategy=spoiler-safe-sentence'));
  assert.equal(legacy.total, 1);
  assert.equal(legacy.runs[0].strategy, 'spoiler-safe-sentence');
  const sentence = store.listCalls(new URLSearchParams('strategy=page-sentence-coverage'));
  assert.equal(sentence.total, 1);
  assert.equal(sentence.runs[0].strategy, 'page-sentence-coverage');
});

test('explanation calls list the candidate passage from the upstream recognition layer', t => {
  const store = createTraceStore(database(t));
  const summary = 'The complete target paragraph, which must not label explanation calls.';
  const run = store.start({
    bookId: 'book-a', bookTitle: 'Book A', kind: 'fragment',
    summary,
    strategy: { name: 'page-sentence-coverage', version: 1 },
  });
  const identify = run.span('识别候选');
  const identifyCall = run.span('模型调用', { parentId: identify.id, metadata: { kind: 'model' } });
  identifyCall.end({ output: { usage: { total_tokens: 10 } } });
  identify.end();

  const explanationInput = candidates => ({
    model: 'test-model',
    input: [
      { role: 'system', content: 'Write explanations.' },
      { role: 'user', content: JSON.stringify({ target: { text: 'The complete target paragraph.' }, candidates }) },
    ],
  });
  const explain = run.span('生成解释');
  const explainCall = run.span('模型调用', {
    parentId: explain.id,
    input: explanationInput([
      { candidateId: 0, passage: { quote: 'first candidate' } },
      { candidateId: 1, passage: { quote: 'second candidate' } },
    ]),
    metadata: { kind: 'model', upstreamIds: [identifyCall.id] },
  });
  explainCall.end({ output: { usage: { total_tokens: 8 } } });
  explain.end();

  const fallback = run.span('生成解释');
  const fallbackCall = run.span('模型调用', {
    parentId: fallback.id,
    input: { messages: [{ role: 'user', content: '{not valid JSON' }] },
    metadata: { kind: 'model', upstreamIds: [identifyCall.id] },
  });
  fallbackCall.end({ output: { usage: { total_tokens: 4 } } });
  fallback.end();
  run.finish({ status: 'ready' });

  for (const query of ['bookId=book-a', 'bookId=book-a&tree=1']) {
    const result = store.listCalls(new URLSearchParams(query));
    const calls = result.runs.filter(call => call.runId === run.id);
    const identified = calls.find(call => call.id === identifyCall.id);
    const explained = calls.find(call => call.id === explainCall.id);
    const original = calls.find(call => call.id === fallbackCall.id);
    assert.equal(identified.summary, summary);
    assert.equal(explained.summary, '候选：first candidate；second candidate');
    assert.equal(original.summary, summary);
    assert.ok(calls.every(call => !Object.hasOwn(call, 'inputJson')), 'full request payload stays out of the list');
  }
});
