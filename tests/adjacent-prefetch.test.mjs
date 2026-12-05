import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Writable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const dataDirectory = await mkdtemp(join(tmpdir(), 'easy2read-prefetch-'));
Object.assign(process.env, {
  PORT: '12437',
  EASY2READ_DATA_DIR: dataDirectory,
  EASY2READ_LOG_DIR: join(dataDirectory, 'logs'),
  EASY2READ_MODEL_URL: 'https://test.invalid/chat/completions',
  EASY2READ_MODEL_NAME: 'test',
  EASY2READ_MODEL_KEY: 'test-key',
});
const { handleRequest } = await import('../server.mjs');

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

function sentence(position, text = 'Adjacent page sentence.') {
  const cfi = `epubcfi(/6/2!/4/${position},/1:0,/1:${text.length})`;
  return {
    id: cfi,
    cfi,
    text,
    paragraphCfi: `epubcfi(/6/2!/4/${position})`,
    anchors: [{ id: 0, cfi, quote: text }],
    preceding: [],
    readOnly: false,
  };
}

const candidate = anchorId => ({
  ruleId: 'I02',
  passage: { anchorId, quote: 'Adjacent' },
  evidenceAnchorIds: [anchorId],
  assessment: {
    obstacle: 'The relation may be missed.',
    bridge: 'The sentence connects the adjacent ideas.',
    basis: 'The relation is stated in the sentence.',
    gain: 'The connection becomes explicit.',
    exampleHint: '',
  },
});

const decision = {
  candidateId: 0,
  decision: 'keep',
  explanation: 'The sentence connects the adjacent ideas.',
  reason: '',
  relatedCandidateIds: [],
};

test('a background sentence request returns immediately and survives client navigation', async t => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, { type: 'application/epub+zip' });
  assert.equal(imported.status, 201);
  const path = `/api/books/${imported.body.id}/sentence-supplements`;
  await request(`/api/books/${imported.body.id}/settings`, {
    generateBackground: false, useBackground: false, spoilerFree: false,
  }, { method: 'PUT' });

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const gate = Promise.withResolvers();
  let modelCalls = 0;
  globalThis.fetch = async (_url, { body }) => {
    modelCalls++;
    const { messages } = JSON.parse(body);
    if (modelCalls === 1) {
      await gate.promise;
      const content = JSON.stringify({ candidates: [candidate(0)], insufficient: false });
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      };
    }
    assert.match(messages.at(-1).content, /Adjacent/);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ decisions: [decision] }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    };
  };

  const target = sentence(310);
  const payload = {
    targets: [target],
    chapter: 'Chapter One',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
    background: true,
    strategy: { name: 'page-sentence-coverage', version: 1 },
  };
  const accepted = await request(path, payload);
  assert.equal(accepted.status, 202);
  assert.equal(accepted.body.state, 'accepted');
  assert.equal(modelCalls, 1, 'the background analysis starts before its HTTP response finishes');

  const foreground = request(path, { ...payload, background: false, traceClient: true });
  await new Promise(resolve => setImmediate(resolve));
  let foregroundDone = false;
  foreground.then(() => { foregroundDone = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(foregroundDone, false, 'a foreground visit joins the same in-flight sentence task');

  gate.resolve();
  const completed = await foreground;
  assert.equal(completed.status, 200);
  assert.equal(completed.body.sentences[0].items.length, 1);
  assert.equal(modelCalls, 2, 'one identify and one explain call serve both requests');

  const cached = await request(path, { ...payload, background: false, traceClient: true });
  assert.equal(cached.status, 200);
  assert.equal(cached.body.sentences[0].items.length, 1);
  assert.equal(modelCalls, 2, 'the completed result is reused after leaving and revisiting the page');

  const database = new DatabaseSync(join(dataDirectory, 'easy2read.sqlite'), { readOnly: true });
  const count = database.prepare('SELECT COUNT(*) AS count FROM paragraph_analyses').get().count;
  assert.equal(count, 1);

  const restartScript = `
    import assert from 'node:assert/strict';
    import { Readable, Writable } from 'node:stream';
    globalThis.fetch = async () => { throw new Error('A restarted process must reuse the persisted analysis'); };
    const { handleRequest } = await import(${JSON.stringify(new URL('../server.mjs', import.meta.url).href)});
    const payload = ${JSON.stringify({ ...payload, background: false, traceClient: true })};
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
      url: ${JSON.stringify(path)}, method: 'POST',
      headers: { host: '127.0.0.1:12437', origin: 'http://127.0.0.1:12437', 'content-type': 'application/json' },
    });
    const chunks = [];
    const response = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
    response.setHeader = () => {};
    response.writeHead = status => { response.statusCode = status; };
    await handleRequest(request, response);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(response.statusCode, 200);
    assert.equal(body.sentences[0].items.length, 1);
  `;
  const restarted = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: restartScript,
    env: process.env,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  assert.equal(restarted.status, 0, restarted.stderr);
});

test('background sentence mode rejects client reporting and foreground refreshes', async () => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, {
    type: 'application/epub+zip', headers: { 'x-book-title': 'Background Test' },
  });
  const path = `/api/books/${imported.body.id}/sentence-supplements`;
  await request(`/api/books/${imported.body.id}/settings`, {
    generateBackground: false, useBackground: false, spoilerFree: false,
  }, { method: 'PUT' });
  const base = {
    targets: [sentence(320)],
    chapter: 'Chapter One',
    generate: true,
    refresh: false,
    spoilerFree: false,
    background: true,
    strategy: { name: 'page-sentence-coverage', version: 1 },
  };
  assert.equal((await request(path, { ...base, traceClient: true })).status, 400);
  assert.equal((await request(path, { ...base, traceClient: false, refresh: true })).status, 400);
});

test('foreground revisits join a queued multi-batch background page without duplicate calls', async t => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, {
    type: 'application/epub+zip', headers: { 'x-book-title': 'Queued Batches' },
  });
  const path = `/api/books/${imported.body.id}/sentence-supplements`;
  await request(`/api/books/${imported.body.id}/settings`, {
    generateBackground: false, useBackground: false, spoilerFree: false,
  }, { method: 'PUT' });

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const gate = Promise.withResolvers();
  const calls = [];
  globalThis.fetch = async (_url, { body }) => {
    const { messages } = JSON.parse(body);
    const input = JSON.parse(messages.at(-1).content);
    calls.push(input.target.text);
    if (calls.length === 1) await gate.promise;
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: { content: JSON.stringify({ candidates: [], insufficient: false }) },
          finish_reason: 'stop',
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    };
  };

  const first = sentence(340, 'A'.repeat(1500));
  const second = sentence(341, 'B'.repeat(900));
  const base = {
    chapter: 'Chapter One', generate: true, refresh: false, spoilerFree: false,
    strategy: { name: 'page-sentence-coverage', version: 1 },
  };
  const accepted = await request(path, {
    ...base, targets: [first, second], background: true, traceClient: false,
  });
  assert.equal(accepted.status, 202);
  assert.equal(calls.length, 1);

  const foreground = request(path, {
    ...base, targets: [second], background: false, traceClient: true,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'the queued second batch must not be started by the foreground request');

  gate.resolve();
  const revisited = await foreground;
  assert.equal(revisited.status, 200);
  assert.equal(revisited.body.sentences[0].covered, true);
  assert.equal(calls.length, 2, 'each of the two batches is identified exactly once');
});

test('reader restores adjacent cache hits and only generates missing neighbor sentences', async () => {
  const source = await readFile(new URL('../app/reader.js', import.meta.url), 'utf8');
  const prefetchSource = source.slice(
    source.indexOf('function requestSentencePage('),
    source.indexOf('function applySentenceAnalysis('),
  );
  const requests = [];
  const applied = [];
  const doc = {};
  const session = {
    id: 'book',
    spoilerFree: false,
    location: { range: { startContainer: { ownerDocument: doc } } },
    view: {
      getCFI: (_index, range) => range.cfi,
      getTOCItem: (_index, range) => ({ label: range.cfi + '-section' }),
      renderer: {
        getContents: () => [{ index: 4, doc }],
        getSurroundingVisibleRanges: () => ({
          previous: { cfi: 'previous-page' },
          next: { cfi: 'next-page' },
        }),
      },
    },
  };
  const context = {
    session,
    active: session,
    sendJson: async (_path, _method, payload) => {
      requests.push(payload);
      const target = payload.targets[0];
      const covered = payload.generate || target.id === 'previous-page-sentence';
      const state = covered ? 'ready' : 'idle';
      return { state, sentences: [{ id: target.id, state, covered }] };
    },
    buildSentenceTargets: async (_session, _index, range) => {
      const cfi = range.cfi + '-sentence';
      return [{ ...sentence(330, range.cfi), id: cfi, cfi }];
    },
    applySentenceAnalysis: async (_session, target, _analysis, isCurrent, origin, _key, options) => {
      assert.ok(isCurrent());
      assert.equal(origin, 'auto');
      assert.equal(options.prefetch, true);
      applied.push(target.id);
    },
    updateSupplementButton() {},
    console,
  };
  runInNewContext(prefetchSource, context);

  context.prefetchSurroundingSentencePages(session, 'Chapter One');
  context.prefetchSurroundingSentencePages(session, 'Chapter One');
  await Promise.all([...session.prefetchedPages.tasks.values()]);
  context.prefetchSurroundingSentencePages(session, 'Chapter One');

  assert.equal(requests.length, 3);
  assert.deepEqual(requests.map(payload => [payload.targets[0].cfi, payload.generate]),
    [['previous-page-sentence', false], ['next-page-sentence', false], ['next-page-sentence', true]]);
  assert.deepEqual(requests.map(payload => payload.chapter),
    ['previous-page-section', 'next-page-section', 'next-page-section']);
  assert.deepEqual(applied, ['previous-page-sentence', 'next-page-sentence']);
  assert.ok(requests.every(payload =>
    !payload.background && payload.traceClient === false));
});

test('adjacent page bounds handle LTR, RTL, scrolling and chapter edges', async () => {
  const previousGlobals = {
    HTMLElement: globalThis.HTMLElement,
    NodeFilter: globalThis.NodeFilter,
    DOMRect: globalThis.DOMRect,
    customElements: globalThis.customElements,
  };
  globalThis.HTMLElement ??= class {};
  globalThis.NodeFilter ??= { FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
  globalThis.DOMRect ??= class {
    constructor(left, top, width, height) {
      Object.assign(this, { left, top, width, height, right: left + width, bottom: top + height });
    }
  };
  globalThis.customElements ??= { define() {} };
  const { pageOffsetBounds } = await import('../app/vendor/foliate/paginator.js?adjacent-prefetch');
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
  }

  const ltr = {
    page: 3, pages: 8, start: 300, end: 400, size: 100,
    rtl: false, scrolled: false, viewSize: 600, margin: 10,
  };
  assert.deepEqual(pageOffsetBounds(ltr, -1), { start: 100, end: 200 });
  assert.deepEqual(pageOffsetBounds(ltr, 1), { start: 300, end: 400 });
  assert.deepEqual(pageOffsetBounds(ltr, -2), { start: 0, end: 100 });
  assert.deepEqual(pageOffsetBounds(ltr, 3), { start: 500, end: 600 });
  assert.equal(pageOffsetBounds(ltr, -3), null);
  assert.equal(pageOffsetBounds(ltr, 4), null);
  assert.equal(pageOffsetBounds({ ...ltr, page: 1 }, -1), null);
  assert.equal(pageOffsetBounds({ ...ltr, page: 6 }, 1), null);

  const rtl = { ...ltr, rtl: true };
  assert.deepEqual(pageOffsetBounds(rtl, -1), { start: 300, end: 400 });
  assert.deepEqual(pageOffsetBounds(rtl, 1), { start: 500, end: 600 });

  const scrolled = {
    page: 0, pages: 0, start: 400, end: 600, size: 200,
    rtl: false, scrolled: true, viewSize: 1000, margin: 10,
  };
  assert.deepEqual(pageOffsetBounds(scrolled, -1), { start: 210, end: 390 });
  assert.deepEqual(pageOffsetBounds(scrolled, 1), { start: 610, end: 790 });
  assert.deepEqual(pageOffsetBounds(scrolled, -2), { start: 10, end: 190 });
  assert.deepEqual(pageOffsetBounds(scrolled, 2), { start: 810, end: 990 });
  assert.equal(pageOffsetBounds(scrolled, -3), null);
  assert.equal(pageOffsetBounds(scrolled, 3), null);
  const betweenPages = { ...scrolled, start: 510, end: 710 };
  assert.deepEqual(pageOffsetBounds(betweenPages, -3), { start: 10, end: 100 });
  assert.deepEqual(pageOffsetBounds(betweenPages, 2), { start: 920, end: 990 });
  assert.equal(pageOffsetBounds(betweenPages, 3), null);
  assert.equal(pageOffsetBounds({ ...scrolled, start: 0 }, -1), null);
  assert.equal(pageOffsetBounds({ ...scrolled, start: 800 }, 1), null);
});
