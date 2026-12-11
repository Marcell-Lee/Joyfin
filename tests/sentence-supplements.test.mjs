import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-sentences-'));
process.env.EASY2READ_LOG_DIR = join(process.env.EASY2READ_DATA_DIR, 'logs');
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test';
process.env.EASY2READ_MODEL_KEY = 'test-key';
const { handleRequest, importPrecomputedSentenceInsights } = await import('../server.mjs');

async function request(url, payload, { method = 'POST', type = 'application/json' } = {}) {
  const bytes = payload === undefined ? Buffer.alloc(0) :
    Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const req = Object.assign(Readable.from([bytes]), {
    url, method,
    headers: {
      host: '127.0.0.1:12437',
      origin: 'http://127.0.0.1:12437',
      'content-type': type,
    },
  });
  const chunks = [];
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  res.setHeader = () => {};
  res.writeHead = status => { res.statusCode = status; };
  await handleRequest(req, res);
  return { status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) };
}

function target(position, text, { preceding = [], readOnly = false } = {}) {
  const cfi = `epubcfi(/6/2!/4/${position},/1:0,/1:${text.length})`;
  return {
    id: cfi,
    cfi,
    text,
    paragraphCfi: `epubcfi(/6/2!/4/${position})`,
    anchors: [{ id: 0, cfi, quote: text }],
    preceding,
    readOnly,
  };
}

function candidate(anchorId, quote) {
  return {
    ruleId: 'I04',
    passage: { anchorId, quote },
    evidenceAnchorIds: [anchorId],
    assessment: {
      obstacle: 'The reader may miss the relation.',
      bridge: 'The two statements depend on each other.',
      basis: 'The relation is stated in the sentence.',
      gain: 'The relation becomes explicit.',
      exampleHint: '',
    },
  };
}

function decision(candidateId, explanation = 'This sentence connects the ideas.') {
  return { candidateId, decision: 'keep', explanation, reason: '', relatedCandidateIds: [] };
}

async function setup(t) {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, { type: 'application/epub+zip' });
  assert.equal(imported.status, 201);
  const path = `/api/books/${imported.body.id}`;
  await request(`${path}/settings`, {
    generateBackground: false,
    useBackground: false,
    spoilerFree: false,
  }, { method: 'PUT' });
  const replies = [];
  const inputs = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, { body }) => {
    const { messages } = JSON.parse(body);
    inputs.push(messages.map(message => message.content).join('\n'));
    assert.ok(replies.length, 'unexpected model call');
    const next = replies.shift();
    const response = typeof next === 'function' ? await next() : next;
    if (response === null) return { ok: false, status: 503 };
    const content = typeof response === 'string' ? response : JSON.stringify(response);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      }),
    };
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  return {
    path,
    replies,
    inputs,
    analyze: (targets, options = {}) => request(`${path}/sentence-supplements`, {
      targets,
      chapter: 'Chapter One',
      generate: true,
      refresh: false,
      spoilerFree: false,
      traceClient: true,
      strategy: { name: 'page-sentence-coverage', version: 1 },
      ...options,
    }),
  };
}

test('a validated page-pair import becomes the automatic cache without model calls', async t => {
  const { path, inputs, analyze } = await setup(t);
  const setModel = (url, name) => request('/api/model-settings', { url, name, apiKey: 'fake-key', clearKey: false }, { method: 'PUT' });
  await setModel('https://opencode.ai/inference/go/openai/v1/chat/completions', 'deepseek-v4.1-flash');
  t.after(() => setModel('https://test.invalid/chat/completions', 'test'));
  await request(`${path}/settings`, { generateBackground: false, useBackground: false, spoilerFree: true }, { method: 'PUT' });
  const first = target(900, '一种新说法。');
  const second = target(902, '明白的话。');
  const entry = (target, items) => ({ quote: target.text, analysis: { cfi: target.cfi, covered: true,
    state: items.length ? 'ready' : 'insufficient', items } });
  const item = { id: 'note-1', passage: { cfi: first.cfi, start: 2, end: 5, quote: '新说法' }, explanation: '这里指新采用的表达。' };
  const entries = { [first.cfi]: entry(first, [item]), [second.cfi]: entry(second, []) };
  const bundle = { bookId: path.split('/').at(-1), model: 'deepseek-v4.1-flash', pages: [{ targets: [first] }, { targets: [second] }], entries };
  assert.throws(() => importPrecomputedSentenceInsights({ ...bundle, entries: {
    ...entries, [second.cfi]: { ...entries[second.cfi], quote: '错误原文。' },
  } }), /原句定位/);
  const missed = await analyze([first], { spoilerFree: true, generate: false });
  assert.equal(missed.body.sentences[0].covered, false);
  assert.deepEqual(importPrecomputedSentenceInsights(bundle), { targets: 2, inserted: 2 });
  assert.deepEqual(importPrecomputedSentenceInsights(bundle), { targets: 2, inserted: 0 });
  const result = await analyze([{ ...first, readOnly: true }, second], { spoilerFree: true });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.sentences.map(sentence => [sentence.state, sentence.covered, sentence.items.length]),
    [['ready', true, 1], ['insufficient', true, 0]]);
  assert.equal(result.body.sentences[0].items[0].passage.quote, '新说法');
  assert.match(result.body.sentences[0].items[0].supplementKey, /^[a-f0-9]{64}$/);
  assert.equal(inputs.length, 0);
});

test('sentence coverage reuses completed sentences and skips read-only misses', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const first = target(210, 'Alpha beta gamma.');
  const second = target(211, 'Delta epsilon zeta.');
  replies.push({ candidates: [candidate(0, 'beta gamma')], insufficient: false }, {
    decisions: [decision(0)],
  }, { candidates: [], insufficient: false });

  const initial = await analyze([first, second]);
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  assert.equal(initial.body.state, 'ready');
  assert.equal(initial.body.sentences[0].items.length, 1);
  assert.deepEqual(initial.body.sentences[1].items, []);
  assert.equal(inputs.length, 2, 'one batch uses one identify and one explain call');
  const trace = await request('/api/ai-traces/' + initial.body.sentences[0].traceId, undefined,
    { method: 'GET' });
  assert.deepEqual(trace.body.calls.map(call => call.role), ['identify', 'explain']);
  assert.deepEqual(trace.body.calls[1].upstreamIds, [trace.body.calls[0].id]);
  const explanationInput = JSON.parse(inputs[1].split('\n').at(-1));
  assert.equal(explanationInput.candidates[0].readerMayMisread,
    'The reader may miss the relation.');
  assert.equal(explanationInput.candidates[0].plainMeaning,
    'The two statements depend on each other.');
  assert.equal(explanationInput.candidates[0].ruleId, undefined);
  assert.match(inputs[1], /像坐在读者旁边的老师/);
  assert.match(inputs[1], /先给简明的百科式释义/);
  assert.match(inputs[1], /必须恰好一句话/);

  const third = target(212, 'Eta theta iota.');
  replies.push({ candidates: [], insufficient: false });
  const partial = await analyze([second, third]);
  assert.equal(partial.status, 200);
  assert.equal(partial.body.sentences[0].covered, true);
  assert.equal(partial.body.sentences[1].covered, true);
  assert.equal(inputs.length, 3, 'cached completed sentence must not call the model');

  const cached = await analyze([first, second, third]);
  assert.equal(cached.status, 200);
  assert.equal(inputs.length, 3, 'fully covered page must reuse every sentence');

  const readOnly = await analyze([target(213, 'A read-only miss.', { readOnly: true })]);
  assert.equal(readOnly.status, 200);
  assert.equal(readOnly.body.sentences[0].state, 'idle');
  assert.equal(inputs.length, 3);
});

test('overlapping candidates from one sentence are all explained in one request', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const sentence = target(220, 'Alpha beta gamma delta.');
  replies.push({
    candidates: [candidate(0, 'Alpha beta'), candidate(0, 'beta gamma')],
    insufficient: false,
  }, {
    decisions: [decision(0, 'First explanation.'), decision(1, 'Second explanation.')],
  });

  const result = await analyze([sentence]);
  assert.equal(result.status, 200);
  assert.equal(result.body.sentences[0].items.length, 2);
  assert.deepEqual(result.body.sentences[0].items.map(item => item.passage.quote),
    ['Alpha beta', 'beta gamma']);
  assert.equal(inputs.length, 2);
});

test('related explanations retain note IDs within the same sentence', async t => {
  const { replies, analyze } = await setup(t);
  const sentence = target(221, 'Alpha beta gamma delta.');
  const first = candidate(0, 'Alpha beta');
  const second = candidate(0, 'gamma delta');
  replies.push({ candidates: [first, second], insufficient: false }, {
    decisions: [
      { ...decision(0), relatedCandidateIds: [1] },
      { ...decision(1), relatedCandidateIds: [0] },
    ],
  });
  const result = await analyze([sentence]);
  assert.equal(result.body.sentences[0].items.length, 2);
  assert.deepEqual(result.body.sentences[0].items.map(item => item.relatedNoteIds),
    [['note-2'], ['note-1']]);
});

test('a missing decision affects only its candidate, while an empty decision set is retryable', async t => {
  const { replies, analyze } = await setup(t);
  replies.push({
    candidates: [candidate(0, 'Alpha'), candidate(0, 'gamma')],
    insufficient: false,
  }, { decisions: [decision(0)] });
  const partial = await analyze([target(230, 'Alpha beta gamma.')]);
  assert.equal(partial.status, 200);
  assert.equal(partial.body.sentences[0].items.length, 1);

  replies.push({ candidates: [candidate(0, 'Alpha')], insufficient: false }, { decisions: [] });
  const failed = await analyze([target(231, 'Alpha beta.')]);
  assert.equal(failed.status, 200);
  assert.equal(failed.body.state, 'failed');
});

test('explanation responses containing only unknown decisions remain retryable', async t => {
  const { replies, inputs, analyze } = await setup(t);
  replies.push({ candidates: [candidate(0, 'Alpha')], insufficient: false }, {
    decisions: [{ ...decision(99, 'Unknown.'), decision: 'discard', reason: 'Unknown candidate.' }],
  });
  const failed = await analyze([target(232, 'Alpha beta.')]);
  assert.equal(failed.body.state, 'failed');
  assert.equal(failed.body.sentences[0].covered, false);
  assert.equal(inputs.length, 2);
});

test('empty success is coverage and explicit refresh replaces it with the new result', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const sentence = target(240, 'Alpha beta.');
  replies.push({ candidates: [], insufficient: false });
  const empty = await analyze([sentence]);
  assert.equal(empty.body.sentences[0].state, 'ready');
  assert.equal(empty.body.sentences[0].covered, true);
  assert.equal(inputs.length, 1);

  replies.push({ candidates: [candidate(0, 'Alpha')], insufficient: false }, { decisions: [decision(0)] });
  const refreshed = await analyze([sentence], { refresh: true });
  assert.equal(refreshed.body.sentences[0].items.length, 1);
  assert.equal(inputs.length, 3);

  replies.push({ candidates: [], insufficient: false });
  const cleared = await analyze([sentence], { refresh: true });
  assert.equal(cleared.body.sentences[0].items.length, 0);
  const cached = await analyze([sentence]);
  assert.equal(cached.body.sentences[0].items.length, 0);
});

test('concurrent requests share one sentence in-flight model batch', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const sentence = target(245, 'Alpha beta.');
  const gate = Promise.withResolvers();
  replies.push(async () => {
    await gate.promise;
    return { candidates: [candidate(0, 'Alpha')], insufficient: false };
  }, { decisions: [decision(0)] });

  const first = analyze([sentence]);
  await new Promise(resolve => setImmediate(resolve));
  const second = analyze([sentence]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(inputs.length, 1, 'both requests must await the same identify call');
  gate.resolve();
  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.equal(inputs.length, 2, 'only one identify and one explain call are made');
  assert.ok(results.every(result => result.body.sentences[0].items.length === 1));
});

test('failed sentence analysis is not coverage and can be retried', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const sentence = target(246, 'Alpha beta.');
  replies.push(null);
  const failed = await analyze([sentence]);
  assert.equal(failed.body.state, 'failed');
  assert.equal(failed.body.sentences[0].covered, false);

  replies.push({ candidates: [candidate(0, 'Alpha')], insufficient: false }, { decisions: [decision(0)] });
  const retried = await analyze([sentence]);
  assert.equal(retried.body.sentences[0].items.length, 1);
  assert.equal(inputs.length, 3, 'failed request is retried, successful request uses identify plus explain');
});

test('page sentences over the character budget continue in another model batch', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const first = target(247, 'A'.repeat(1500));
  const second = target(248, 'B'.repeat(900));
  replies.push({ candidates: [], insufficient: false }, { candidates: [], insufficient: false });
  const result = await analyze([first, second]);
  assert.equal(result.body.state, 'ready');
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0].includes(second.text), false);
  assert.equal(inputs[1].includes(first.text), false);
});

test('spoiler-safe mode batches identification but isolates every explanation by sentence', async t => {
  const { replies, inputs, analyze, path } = await setup(t);
  await request(`${path}/settings`, {
    generateBackground: false,
    useBackground: false,
    spoilerFree: true,
  }, { method: 'PUT' });
  const preceding = [
    { cfi: 'epubcfi(/6/2!/4/250,/1:0,/1:8)', quote: 'Before A.' },
    { cfi: 'epubcfi(/6/2!/4/250,/1:9,/1:17)', quote: 'Before B.' },
  ];
  const first = target(250, 'Target sentence.', { preceding });
  first.anchors[0].note = 'Target source note.';
  first.preceding[0].note = 'Earlier source note.';
  const later = target(251, 'Secret future sentence.');
  replies.push({
    candidates: [
      candidate(0, first.text),
      candidate(3, later.text),
    ],
    insufficient: false,
  }, { decisions: [decision(0)] }, { decisions: [decision(1)] });

  const result = await analyze([first, later], { spoilerFree: true });
  assert.equal(result.status, 200);
  assert.equal(inputs.length, 3, 'one identification batch and one explanation call per sentence');
  const firstInput = JSON.parse(inputs[0].split('\n').at(-1));
  assert.deepEqual(firstInput.target.anchors.map(anchor => anchor.sentenceId), [first.id, later.id]);
  assert.equal(JSON.stringify(firstInput).includes(later.text), true);
  assert.equal(Object.keys(firstInput).at(-1), 'sourceNotes');
  assert.equal(JSON.stringify(firstInput.target).includes('Target source note.'), false);
  assert.deepEqual(firstInput.sourceNotes.map(note => note.text),
    ['Earlier source note.', 'Target source note.']);
  assert.deepEqual(firstInput.sourceNotes[1].sentenceIds, [first.id]);

  const firstExplanation = JSON.parse(inputs[1].split('\n').at(-1));
  assert.deepEqual(firstExplanation.target.anchors.map(anchor => anchor.sentenceId), [first.id]);
  assert.equal(JSON.stringify(firstExplanation).includes(later.text), false);
  assert.deepEqual(firstExplanation.context.precedingBySentence[0].anchors.map(anchor => anchor.quote),
    ['Before A.', 'Before B.']);
  assert.equal(Object.keys(firstExplanation).at(-1), 'sourceNotes');

  const laterExplanation = JSON.parse(inputs[2].split('\n').at(-1));
  assert.deepEqual(laterExplanation.target.anchors.map(anchor => anchor.sentenceId), [later.id]);
  assert.equal(JSON.stringify(laterExplanation).includes(first.text), false);
  const trace = await request('/api/ai-traces/' + result.body.sentences[0].traceId, undefined,
    { method: 'GET' });
  assert.deepEqual(trace.body.calls.map(call => call.role), ['identify', 'explain', 'explain']);
  assert.ok(trace.body.calls.slice(1).every(call =>
    call.upstreamIds.length === 1 && call.upstreamIds[0] === trace.body.calls[0].id));
});

test('a failed spoiler explanation keeps other successful sentence results', async t => {
  const { replies, inputs, analyze, path } = await setup(t);
  await request(`${path}/settings`, {
    generateBackground: false,
    useBackground: false,
    spoilerFree: true,
  }, { method: 'PUT' });
  const first = target(260, 'First target sentence.');
  const second = target(261, 'Second target sentence.');
  replies.push({
    candidates: [
      candidate(0, first.text),
      candidate(1, second.text),
    ],
    insufficient: false,
  }, { decisions: [decision(0)] }, null);

  const result = await analyze([first, second], { spoilerFree: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.state, 'failed');
  assert.equal(result.body.sentences[0].state, 'ready');
  assert.equal(result.body.sentences[0].items.length, 1);
  assert.equal(result.body.sentences[1].state, 'failed');
  assert.equal(result.body.sentences[1].covered, false);
  assert.equal(inputs.length, 3, 'successful first sentence and failed second sentence share one identification call');

  replies.push({ candidates: [candidate(0, second.text)], insufficient: false }, { decisions: [decision(0)] });
  const retried = await analyze([first, second], { spoilerFree: true });
  assert.equal(retried.body.state, 'ready');
  assert.equal(retried.body.sentences[0].items.length, 1);
  assert.equal(retried.body.sentences[1].items.length, 1);
  assert.equal(inputs.length, 5, 'retry reuses the first sentence and only analyzes the failed sentence');
});

test('automatic sentence coverage survives a changed reading preference', async t => {
  const { analyze, replies, inputs } = await setup(t);
  const sentence = target(1100, 'Alpha beta gamma remains readable.');
  replies.push({ candidates: [candidate(0, 'beta gamma')], insufficient: false },
    { decisions: [decision(0)] });
  const initial = await analyze([sentence]);
  assert.equal(initial.body.sentences[0].items.length, 1);
  const update = await request('/api/reader-profile', {
    surveyStatus: 'completed', languageDepth: 'plain', companionPreference: 'Keep explanations brief.',
  }, { method: 'PUT' });
  assert.equal(update.status, 200);
  t.after(() => request('/api/reader-profile', undefined, { method: 'DELETE' }));
  const cached = await analyze([sentence], { generate: false });
  assert.equal(cached.body.sentences[0].analysisId, initial.body.sentences[0].analysisId);
  const openedAgain = await analyze([sentence]);
  assert.equal(openedAgain.body.sentences[0].analysisId, initial.body.sentences[0].analysisId);
  assert.equal(inputs.length, 2);
});
