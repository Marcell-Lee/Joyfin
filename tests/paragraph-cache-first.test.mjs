import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const timingCode = source.slice(
  source.indexOf('function analysisDelay('),
  source.indexOf('function relocate('),
);
const paragraphCode = source.slice(
  source.indexOf('function requestParagraphBatch('),
  source.indexOf('async function refreshReading('),
);
const visibleMarksCode = source.slice(
  source.indexOf('function visibleSupplementMarks('),
  source.indexOf('function renderParagraphNotes('),
);
const supplementCopyCode = source.slice(
  source.indexOf('const supplementCopy ='),
  source.indexOf('function withSupplementIdentity('),
);

function paragraph(cfi) {
  return {
    cfi,
    text: cfi,
    anchors: [{ id: 0, cfi: `anchor:${cfi}`, quote: cfi }],
    extractionMs: 1,
  };
}

function harness(respond) {
  const requests = [];
  const applied = [];
  const statuses = [];
  const elements = new Map();
  const session = {
    id: 'book',
    version: 1,
    spoilerFree: true,
    retryAnalysis: null,
    items: new Map(),
    paragraphNotes: new Map(),
    spoilerSettingsChanged: null,
  };
  const element = () => ({ disabled: false, hidden: false, textContent: '' });
  const context = {
    active: session,
    session,
    performance,
    console,
    sendJson: (path, method, payload) => {
      if (path.startsWith('/api/ai-traces/')) return Promise.resolve({});
      requests.push(payload);
      return respond(payload, requests.length);
    },
    applyParagraphNotes: async (_session, item, analysis) => {
      applied.push(item.cfi);
      if (analysis.items.length) session.items.set(item.cfi, { paragraphCfi: item.cfi });
      return analysis.items.length;
    },
    closeNote() {},
    clearMarks() {},
    setStatus: status => statuses.push(status),
    $: id => {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
  };
  runInNewContext(supplementCopyCode + visibleMarksCode + paragraphCode, context);
  return { context, session, requests, applied, statuses };
}

test('page turns start immediately while scrolling keeps a short debounce', () => {
  const scope = {};
  runInNewContext(timingCode, scope);
  assert.equal(scope.analysisDelay('page'), 0);
  assert.equal(scope.analysisDelay('snap'), 0);
  assert.equal(scope.analysisDelay('layout'), 0);
  assert.equal(scope.analysisDelay('scroll'), 180);
});

test('cached notes are applied before a slow uncached paragraph completes', async () => {
  let finishSlow;
  const run = harness((payload, count) => {
    if (count === 1) {
      assert.equal(payload.generate, false);
      return Promise.resolve({
        state: 'idle',
        paragraphs: [
          { cfi: 'cached', state: 'ready', items: [{}] },
          { cfi: 'slow', state: 'idle', items: [] },
        ],
      });
    }
    assert.equal(payload.generate, true);
    return new Promise(resolve => {
      finishSlow = () => resolve({
        state: 'ready',
        paragraphs: [{ cfi: 'slow', state: 'ready', items: [] }],
      });
    });
  });

  const task = run.context.analyzeParagraphs(
    run.session, 1, [paragraph('cached'), paragraph('slow')], 'chapter', true,
  );
  for (let i = 0; i < 20 && run.requests.length < 2; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }

  assert.deepEqual(run.applied, ['cached']);
  assert.equal(run.requests.length, 2);
  assert.deepEqual(Array.from(run.requests[1].paragraphs, item => item.cfi), ['slow']);
  assert.equal(run.requests[1].refresh, false);

  finishSlow();
  await task;
  assert.ok(!run.statuses.some(status => status.includes('尚未分析')));
});

test('a fully cached page never starts a generation request', async () => {
  const run = harness(payload => {
    assert.equal(payload.generate, false);
    return Promise.resolve({
      state: 'ready',
      paragraphs: [
        { cfi: 'first', state: 'ready', items: [{}] },
        { cfi: 'second', state: 'insufficient', items: [] },
      ],
    });
  });

  await run.context.analyzeParagraphs(
    run.session, 1, [paragraph('first'), paragraph('second')], 'chapter', true,
  );

  assert.equal(run.requests.length, 1);
  assert.deepEqual(run.applied, ['first', 'second']);
});

test('page refresh keeps its existing generate-and-refresh semantics', async () => {
  const run = harness(payload => {
    assert.equal(payload.generate, true);
    assert.equal(payload.refresh, true);
    assert.deepEqual(payload.paragraphs.map(item => item.cfi), ['first']);
    return Promise.resolve({
      state: 'ready',
      paragraphs: [{ cfi: 'first', state: 'ready', items: [{}] }],
    });
  });

  await run.context.analyzeParagraphs(
    run.session, 1, [paragraph('first')], 'chapter', true, 'page',
  );

  assert.equal(run.requests.length, 1);
});
