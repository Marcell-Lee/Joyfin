import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const requestCode = source.slice(
  source.indexOf('function requestSentencePage('),
  source.indexOf('function prefetchSurroundingSentencePages('),
);
const analysisCode = source.slice(
  source.indexOf('async function analyzeSentencePage('),
  source.indexOf('async function applyParagraphNotes('),
);
const missesCode = source.slice(
  source.indexOf('function scheduleSentencePrefetch('),
  source.indexOf('function applySentenceAnalysis('),
);

function sentence(id, readOnly = false) {
  return {
    id,
    cfi: `cfi:${id}`,
    text: id,
    anchors: [{ id: 0, cfi: `cfi:${id}`, quote: id }],
    paragraphCfi: `paragraph:${id}`,
    preceding: [],
    readOnly,
  };
}

function covered(id, items = [{}], traceId = null) {
  return { id, state: 'ready', covered: true, items, traceId };
}

function missing(id) {
  return { id, state: 'idle', covered: false, items: [], traceId: null };
}

function harness(respond) {
  const session = {
    id: 'book',
    version: 1,
    location: { cfi: 'current-page' },
    items: new Map(),
    spoilerFree: false,
  };
  const requests = [];
  const applied = [];
  const traceEvents = [];
  const statuses = [];
  const scheduled = [];
  let prefetches = 0;
  let hasNotes = false;
  const schedule = callback => scheduled.push(callback);
  const context = {
    active: session,
    performance,
    console,
    setTimeout: schedule,
    requestAnimationFrame: schedule,
    updateSupplementButton: value => {
      hasNotes = value.items.size > 0;
      return hasNotes;
    },
    prefetchSurroundingSentencePages: () => { prefetches++; },
    sendJson: async (path, _method, payload) => {
      if (path.startsWith('/api/ai-traces/')) {
        traceEvents.push(payload.status);
        return {};
      }
      assert.equal(path, '/api/books/book/sentence-supplements');
      requests.push(payload);
      return respond(payload, requests.length);
    },
    applySentenceAnalysis: async (_session, target, analysis, isCurrent) => {
      assert.ok(isCurrent());
      applied.push(target.id);
      if (analysis.items.length) session.items.set(target.id, {});
      return analysis.items.length;
    },
    setStatus: status => statuses.push(status),
    supplementCopy: { auto: { updated: '已更新', empty: '没有会意' } },
    $: () => ({ textContent: '' }),
  };
  runInNewContext(requestCode + missesCode + analysisCode, context);
  return {
    session, requests, applied, traceEvents, statuses,
    get prefetches() { return prefetches; },
    get hasNotes() { return hasNotes; },
    analyze: (targets, generate = true, scope = null) =>
      context.analyzeSentencePage(session, session.version, targets, 'chapter', generate, scope),
    runScheduled() {
      let turns = 0;
      while (scheduled.length) {
        assert.ok(turns++ < 20, 'prefetch scheduling never settles');
        scheduled.shift()();
      }
      return prefetches;
    },
  };
}

test('cache hits appear before a slow missing sentence and only writable misses generate', async () => {
  const answer = Promise.withResolvers();
  const run = harness((payload, count) => {
    if (count === 1) {
      assert.equal(payload.generate, false);
      assert.deepEqual(Array.from(payload.targets, target => target.id), ['cached', 'slow', 'continued']);
      return {
        state: 'idle',
        sentences: [covered('cached'), missing('slow'), missing('continued')],
      };
    }
    assert.equal(payload.generate, true);
    assert.equal(payload.refresh, false);
    assert.deepEqual(Array.from(payload.targets, target => target.id), ['slow']);
    return answer.promise;
  });

  const loading = run.analyze([sentence('cached'), sentence('slow'), sentence('continued', true)]);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(run.requests.length, 2);
    assert.ok(run.applied.includes('cached'));
    assert.equal(run.hasNotes, true);
    assert.equal(run.prefetches, 0);
    assert.equal(run.runScheduled(), 1);
  } finally {
    answer.resolve({ state: 'ready', sentences: [covered('slow')] });
    await loading;
  }
  assert.deepEqual(run.applied.filter(id => id !== 'continued'), ['cached', 'slow']);
  assert.ok(!run.statuses.some(status => status.includes('尚未分析')));
});

test('a fully covered current page makes only a cache request', async () => {
  const run = harness(payload => {
    assert.equal(payload.generate, false);
    assert.equal(payload.refresh, false);
    return { state: 'ready', sentences: [covered('one'), covered('empty', [])] };
  });
  await run.analyze([sentence('one'), sentence('empty')]);
  assert.equal(run.requests.length, 1);
  assert.ok(run.applied.includes('one'));
  assert.equal(run.hasNotes, true);
});

test('returning to the same CFI at a newer version ignores an older cache response', async () => {
  const cache = Promise.withResolvers();
  const run = harness(() => cache.promise);
  const loading = run.analyze([sentence('old')]);
  run.session.version++;
  cache.resolve({ state: 'ready', sentences: [covered('old', [{}], 'old-trace')] });
  await loading;
  assert.deepEqual(run.applied, []);
  assert.deepEqual(run.traceEvents, ['stale']);
  assert.equal(run.requests.length, 1);
  assert.equal(run.runScheduled(), 0);
});

test('leaving a page before scheduled prefetch skips the obsolete neighbors', async () => {
  const run = harness(() => ({ state: 'ready', sentences: [covered('one')] }));
  await run.analyze([sentence('one')]);
  assert.deepEqual(run.applied, ['one']);
  assert.equal(run.prefetches, 0);
  run.session.version++;
  run.session.location = { cfi: 'next-page' };
  assert.equal(run.runScheduled(), 0);
});

test('an explicit page refresh keeps its generate-and-refresh semantics', async () => {
  const run = harness(payload => {
    assert.equal(payload.generate, true);
    assert.equal(payload.refresh, true);
    assert.deepEqual(Array.from(payload.targets, target => target.id), ['refresh']);
    return { state: 'ready', sentences: [covered('refresh')] };
  });
  await run.analyze([sentence('refresh')], true, 'page');
  assert.equal(run.requests.length, 1);
  assert.deepEqual(run.applied, ['refresh']);
  assert.equal(run.runScheduled(), 0);
});
