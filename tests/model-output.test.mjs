import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-model-output-'));
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test';
process.env.EASY2READ_MODEL_KEY = 'test-key';
const { handleRequest } = await import('../server.mjs');

async function request(url, payload, type = 'application/json', method = 'POST', metadata = {}) {
  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const req = Object.assign(Readable.from([bytes]), {
    url, method,
    headers: {
      host: '127.0.0.1:12437', origin: 'http://127.0.0.1:12437', 'content-type': type,
      ...metadata,
    },
  });
  const chunks = [];
  const res = new Writable({
    write(chunk, encoding, done) { chunks.push(chunk); done(); },
  });
  res.setHeader = () => {};
  res.writeHead = status => { res.statusCode = status; };
  await handleRequest(req, res);
  return { status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) };
}

test('foreground analysis proposes evidence-backed metadata and saves only confirmed imports', async t => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const initial = await request('/api/books', {}, 'application/json', 'GET');
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const inputs = [];
  const replies = [503,
    { title: '目光之外', titleEvidence: '书名：目光之外', author: '无依据的作者', authorEvidence: '无依据的作者',
      type: 'narrative', reason: '以事件推进故事。', background: '一部叙事作品。' },
    { title: '不应覆盖标题', titleEvidence: '', author: '不应覆盖作者', authorEvidence: '',
      type: 'paper', reason: '按摘要、方法和结果组织。', background: '介绍研究问题和方法。' },
  ];
  globalThis.fetch = async (_url, { body }) => {
    inputs.push(JSON.parse(JSON.parse(body).messages.at(-1).content));
    const response = replies.shift();
    if (typeof response === 'number') return { ok: false, status: response };
    assert.ok(response);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(response) } }] }) };
  };
  const analyze = payload => request('/api/import-analysis', payload);
  const bytes = Buffer.concat([epub, Buffer.from([33])]);
  const missing = { title: '', author: '', head: '书名：目光之外', tail: '故事结束。', excerpt: '正文开头', toc: [] };
  assert.equal((await analyze(missing)).status, 502);
  const novel = await analyze(missing);
  assert.equal(novel.status, 200);
  assert.equal(novel.body.title, '目光之外');
  assert.equal(novel.body.author, '');
  assert.equal(novel.body.spoilerFree, true);
  assert.ok(JSON.stringify(inputs.at(-1)).includes('书名：目光之外'));
  const bookId = createHash('sha256').update(bytes).digest('hex');
  const paper = await analyze({ bookId, title: '研究文章', author: '陈明', excerpt: '摘要。方法。结果。', toc: ['摘要', '方法'] });
  assert.equal(paper.status, 200);
  assert.equal(paper.body.title, '研究文章');
  assert.equal(paper.body.author, '陈明');
  assert.equal(paper.body.spoilerFree, false);
  assert.deepEqual(await request('/api/books', {}, 'application/json', 'GET'), initial);

  const save = (draft, enabled, title = '研究文章', file = bytes) => request('/api/books', file, 'application/epub+zip', 'POST',
    { 'x-import-draft': draft, 'x-book-title': encodeURIComponent(title), 'x-book-author': encodeURIComponent('陈明'),
      'x-book-type': 'paper', 'x-spoiler-free': String(enabled) });
  assert.equal((await save('0'.repeat(64), true)).status, 409);
  assert.equal((await save(paper.body.draftId, true, '研究文章', Buffer.concat([epub, Buffer.from([34])]))).status, 409);
  const imported = await save(paper.body.draftId, true);
  assert.equal(imported.status, 201);
  const settings = `/api/books/${imported.body.id}/settings`;
  const getSettings = () => request(settings, {}, 'application/json', 'GET');
  assert.equal(imported.body.title, '研究文章');
  assert.equal(imported.body.spoilerFree, true);
  const review = (await getSettings()).body;
  assert.equal(review.type, 'paper');
  assert.equal(review.background, paper.body.background);
  assert.equal(review.recommendedSpoilerFree, false);
  assert.equal((await request(settings, {}, 'application/json', 'DELETE')).body.spoilerFree, false);

  const duplicate = await save(novel.body.draftId, true, '误改旧书');
  assert.ok([200, 201].includes(duplicate.status));
  assert.equal(duplicate.body.alreadyImported, true);
  assert.equal(duplicate.body.title, '研究文章');
  assert.equal((await getSettings()).body.background, paper.body.background);
});

test('invalid model output stays retryable, while valid empty results are cached', async () => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, 'application/epub+zip');
  assert.equal(imported.status, 201);
  const path = `/api/books/${imported.body.id}/supplements`;
  await request(path.replace(/supplements$/, 'settings'),
    { generateBackground: false, useBackground: false, spoilerFree: false }, 'application/json', 'PUT');
  const page = {
    start: 'epubcfi(/6/2!/4/2/1:0)', end: 'epubcfi(/6/2!/4/2/1:20)', generate: true,
    candidates: [{
      id: 0, cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:20)', quote: 'A sentence on the current page.',
    }],
  };
  const originalFetch = globalThis.fetch;
  let responseContent = '[{"id":999,"text":"Unmatched explanation"}]';
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return { ok: true, json: async () => ({ choices: [{ message: { content: responseContent } }] }) };
  };
  try {
    assert.equal((await request(path, page)).status, 502);
    responseContent = '[{"id":0,"text":""}]';
    assert.equal((await request(path, page)).status, 502);
    responseContent = '[{"id":0,"text":"Useful explanation"}]';
    const success = await request(path, page);
    assert.equal(success.status, 200);
    assert.equal(success.body.items[0].text, 'Useful explanation');
    assert.deepEqual(await request(path, page), success);
    assert.equal(calls, 3);

    responseContent = '[]';
    const emptyPage = { ...page, end: 'epubcfi(/6/2!/4/2/1:21)' };
    assert.deepEqual((await request(path, emptyPage)).body, { state: 'ready', items: [] });
    await request(path, emptyPage);
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('book background generation and use are independent, with page caches scoped to the context used', async () => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const title = 'Background Test Novel';
  const author = 'Background Test Author';
  const chapter = 'Chapter for Context';
  // Give the fixture a distinct file hash while preserving its EPUB signature.
  const imported = await request('/api/books', Buffer.concat([epub, Buffer.from([0])]),
    'application/epub+zip', 'POST', { 'x-book-title': title, 'x-book-author': author });
  assert.equal(imported.status, 201);
  const path = `/api/books/${imported.body.id}`;
  const read = () => request(`${path}/settings`, {}, 'application/json', 'GET');
  const save = (generateBackground, useBackground, spoilerFree = false) => request(`${path}/settings`,
    { generateBackground, useBackground, spoilerFree }, 'application/json', 'PUT');
  const generate = () => request(`${path}/background`, {});
  const page = {
    start: 'epubcfi(/6/2!/4/2/1:0)', end: 'epubcfi(/6/2!/4/2/1:20)', generate: true, chapter,
    candidates: [{ id: 0, cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:20)', quote: 'A sentence on the current page.' }],
  };
  const explain = () => request(`${path}/supplements`, page);
  const replies = [];
  const modelInputs = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const { messages } = JSON.parse(options.body);
    modelInputs.push(messages.map(message => message.content).join('\n'));
    assert.ok(replies.length, 'unexpected model call');
    const content = replies.shift();
    if (typeof content === 'number') return { ok: false, status: content };
    return { ok: content !== null, json: async () => ({ choices: [{ message: { content } }] }) };
  };
  const background = '一、作者\n二、写作背景\n1. 作者的人生背景\n2. 时代背景\n三、书籍内容';
  const revised = 'Revised background about the historical setting.';
  try {
    assert.deepEqual(await read(), {
      status: 200, body: { generateBackground: false, useBackground: false, spoilerFree: true, background: null },
    });
    replies.push(background);
    const generated = await generate();
    assert.equal(generated.status, 200);
    assert.deepEqual(generated.body, { generateBackground: false, useBackground: false, spoilerFree: true, background });
    assert.ok(modelInputs.at(-1).includes(title));
    assert.ok(modelInputs.at(-1).includes(author));
    const generationInput = modelInputs.at(-1);
    const sections = background.split('\n');
    let lastPosition = -1;
    for (const heading of sections) {
      const position = generationInput.indexOf(heading);
      assert.ok(position > lastPosition, heading);
      lastPosition = position;
    }
    assert.deepEqual(JSON.parse(generationInput.split('\n').at(-1)), { title, author });
    assert.deepEqual((await read()).body, generated.body);

    assert.deepEqual((await explain()).body, { state: 'idle', items: [] });
    assert.equal((await save(false, false)).status, 200);
    replies.push('[{"id":0,"text":"Baseline"}]');
    const baseline = await explain();
    assert.equal(baseline.body.items[0].text, 'Baseline');
    assert.ok(modelInputs.at(-1).includes(title));
    assert.ok(modelInputs.at(-1).includes(author));
    assert.ok(modelInputs.at(-1).includes(chapter));
    assert.equal(JSON.parse(modelInputs.at(-1).split('\n').at(-1)).background, undefined);

    assert.deepEqual((await save(false, true)).body,
      { generateBackground: false, useBackground: true, spoilerFree: false, background });
    replies.push('[{"id":0,"text":"With background"}]');
    const contextual = await explain();
    assert.equal(contextual.body.items[0].text, 'With background');
    assert.equal(JSON.parse(modelInputs.at(-1).split('\n').at(-1)).background, background);
    assert.deepEqual(await explain(), contextual);

    assert.equal((await save(true, true)).status, 200);
    replies.push(null);
    assert.equal((await generate()).status, 502);
    assert.equal((await read()).body.background, background);
    assert.deepEqual(await explain(), contextual);

    replies.push(revised, '[{"id":0,"text":"With revised background"}]');
    assert.equal((await generate()).body.background, revised);
    assert.equal((await explain()).body.items[0].text, 'With revised background');
    assert.ok(modelInputs.at(-1).includes(revised));

    assert.deepEqual((await save(false, false)).body,
      { generateBackground: false, useBackground: false, spoilerFree: false, background: revised });
    assert.deepEqual(await explain(), baseline);
    assert.equal(modelInputs.length, 6);
    assert.equal(replies.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('reset restores one book’s preferences and preserves its background, progress and other book settings', async () => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const importBook = suffix => request('/api/books', Buffer.concat([epub, Buffer.from([suffix])]), 'application/epub+zip');
  const target = await importBook(1);
  const other = await importBook(2);
  assert.equal(target.status, 201);
  assert.equal(other.status, 201);
  const books = '/api/books';
  const path = `${books}/${target.body.id}`;
  const settings = `${path}/settings`;
  const otherSettings = `${books}/${other.body.id}/settings`;
  const oldPreferences = { generateBackground: true, useBackground: true, spoilerFree: false };
  const savedProgress = { location: 'epubcfi(/6/2!/4/2/1:20)', progress: 0.4 };
  assert.equal((await request(settings, oldPreferences, 'application/json', 'PUT')).status, 200);
  assert.equal((await request(otherSettings, oldPreferences, 'application/json', 'PUT')).status, 200);
  assert.equal((await request(`${path}/location`, savedProgress, 'application/json', 'PUT')).status, 200);

  const originalFetch = globalThis.fetch;
  const response = content => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
  globalThis.fetch = async () => response('Previously generated background');
  try {
    assert.equal((await request(`${path}/background`, {})).status, 200);
    const { promise: started, resolve: notifyStart } = Promise.withResolvers();
    const { promise: inProgress, resolve: finishGeneration } = Promise.withResolvers();
    globalThis.fetch = () => { notifyStart(); return inProgress; };
    const generation = request(`${path}/background`, {});
    await started;
    const defaults = { generateBackground: false, useBackground: false, spoilerFree: true };
    try {
      assert.deepEqual(await request(settings, {}, 'application/json', 'DELETE'), {
        status: 200, body: { ...defaults, background: 'Previously generated background' },
      });
    } finally {
      finishGeneration(response('Newly generated background'));
      await generation;
    }
    assert.deepEqual((await request(settings, {}, 'application/json', 'GET')).body,
      { ...defaults, background: 'Newly generated background' });
    assert.deepEqual((await request(otherSettings, {}, 'application/json', 'GET')).body,
      { ...oldPreferences, background: null });
    const record = (await request(books, {}, 'application/json', 'GET')).body.find(book => book.id === target.body.id);
    assert.equal(record.spoilerFree, true);
    assert.equal(record.location, savedProgress.location);
    assert.equal(record.progress, savedProgress.progress);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
