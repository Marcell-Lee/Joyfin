import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-supplements-'));
process.env.EASY2READ_LOG_DIR = join(process.env.EASY2READ_DATA_DIR, 'logs');
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test';
process.env.EASY2READ_MODEL_KEY = 'test-key';

const { handleRequest } = await import('../server.mjs');

async function request(path, payload, { method = payload === undefined ? 'GET' : 'POST', type = 'application/json' } = {}) {
  const bytes = payload === undefined ? Buffer.alloc(0) :
    Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const req = Object.assign(Readable.from([bytes]), {
    url: path,
    method,
    headers: {
      host: '127.0.0.1:12437',
      origin: 'http://127.0.0.1:12437',
      ...(payload !== undefined && { 'content-type': type }),
    },
  });
  const chunks = [];
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  res.setHeader = () => {};
  res.writeHead = status => { res.statusCode = status; };
  await handleRequest(req, res);
  return { status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) };
}

function target(position, text) {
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

function candidate(anchorId, quote) {
  return {
    ruleId: 'I04',
    passage: { anchorId, quote },
    evidenceAnchorIds: [anchorId],
    assessment: {
      obstacle: 'The reader may miss the relation.',
      bridge: 'The statements depend on each other.',
      basis: 'The relation is stated in the target.',
      gain: 'The relation becomes explicit.',
      exampleHint: '',
    },
  };
}

function decision(candidateId) {
  return {
    candidateId,
    decision: 'keep',
    explanation: 'This sentence connects the ideas.',
    reason: '',
    relatedCandidateIds: [],
  };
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
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, { body }) => {
    calls++;
    const input = JSON.parse(body);
    inputs.push(input);
    const { messages } = input;
    const content = JSON.stringify(replies.shift());
    assert.ok(content, `unexpected model call: ${messages.at(-1).content}`);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    };
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  return { path, replies, inputs, calls: () => calls };
}

test('new supplement storage tables are added without touching existing data', () => {
  const db = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  assert.deepEqual(db.prepare('PRAGMA table_info(supplement_visibility)').all().map(row => row.name), [
    'book_id', 'supplement_key', 'origin', 'analysis_id', 'note_id', 'passage_cfi', 'quote',
    'hidden', 'revision', 'created_at', 'updated_at',
  ]);
  assert.deepEqual(db.prepare('PRAGMA table_info(manual_selection_analyses)').all().map(row => row.name), [
    'id', 'book_id', 'analysis_id', 'range_cfi', 'section_index', 'chapter_label',
    'selection_text', 'created_at', 'updated_at',
  ]);
  db.close();
});

test('automatic supplements use stable identities and hide logically across cache reads', async t => {
  const { path, replies, calls } = await setup(t);
  const sentence = target(310, 'Alpha beta gamma.');
  replies.push(
    { candidates: [candidate(0, 'beta gamma')], insufficient: false },
    { decisions: [decision(0)] },
  );
  const analyzed = await request(`${path}/sentence-supplements`, {
    targets: [sentence],
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  });
  assert.equal(analyzed.status, 200);
  const item = analyzed.body.sentences[0].items[0];
  assert.equal(item.origin, 'auto');
  assert.match(item.supplementKey, /^[a-f0-9]{64}$/);
  assert.equal(calls(), 2);

  const dbPath = join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite');
  const db = new DatabaseSync(dbPath);
  const before = db.prepare('SELECT items_json FROM paragraph_analyses WHERE id = ?')
    .get(analyzed.body.sentences[0].analysisId).items_json;
  db.close();

  const hidden = await request(`${path}/supplements/${item.supplementKey}`, {
    hidden: true,
    origin: item.origin,
    analysisId: analyzed.body.sentences[0].analysisId,
    noteId: item.id,
    passageCfi: item.passage.cfi,
    quote: item.passage.quote,
  }, { method: 'PATCH' });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.supplement.hidden, 1);
  assert.equal(hidden.body.supplement.revision, 1);
  const repeated = await request(`${path}/supplements/${item.supplementKey}`, {
    hidden: true,
    origin: item.origin,
    analysisId: analyzed.body.sentences[0].analysisId,
    noteId: item.id,
    passageCfi: item.passage.cfi,
    quote: item.passage.quote,
  }, { method: 'PATCH' });
  assert.equal(repeated.body.supplement.revision, 1, 'the same hide request is idempotent');

  const cached = await request(`${path}/sentence-supplements`, {
    targets: [sentence],
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  });
  assert.deepEqual(cached.body.sentences[0].items, []);
  assert.equal(calls(), 2, 'cache reuse and hiding must not call the model');

  const check = new DatabaseSync(dbPath);
  const after = check.prepare('SELECT items_json FROM paragraph_analyses WHERE id = ?')
    .get(analyzed.body.sentences[0].analysisId).items_json;
  check.close();
  assert.equal(after, before, 'logical hiding must not mutate stored analysis items');

  replies.push(
    { candidates: [candidate(0, 'beta gamma')], insufficient: false },
    { decisions: [decision(0)] },
  );
  const refreshed = await request(`${path}/sentence-supplements`, {
    targets: [sentence],
    chapter: 'Chapter',
    generate: true,
    refresh: true,
    spoilerFree: false,
    traceClient: false,
  });
  assert.deepEqual(refreshed.body.sentences[0].items, []);
  assert.equal(calls(), 4, 'reanalysis must retain the logical hidden state');

  const conflict = await request(`${path}/supplements/${item.supplementKey}`, {
    hidden: false,
    revision: 99,
  }, { method: 'PATCH' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.supplement.hidden, 1);

  const restored = await request(`${path}/supplements/${item.supplementKey}`, {
    hidden: false,
    revision: 1,
  }, { method: 'PATCH' });
  assert.equal(restored.status, 200);
  const visible = await request(`${path}/sentence-supplements`, {
    targets: [sentence],
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  });
  assert.equal(visible.body.sentences[0].items[0].supplementKey, item.supplementKey);
  assert.equal(calls(), 4);
});

test('paragraph reanalysis candidates use the same logical visibility state', async t => {
  const { path, replies, calls } = await setup(t);
  const sentence = target(315, 'Paragraph candidate.');
  replies.push(
    { candidates: [candidate(0, 'Paragraph candidate')], insufficient: false },
    { decisions: [decision(0)] },
  );
  const analyzed = await request(`${path}/paragraph-supplements`, {
    paragraphs: [{
      cfi: sentence.cfi,
      text: sentence.text,
      anchors: sentence.anchors,
      extractionMs: 1,
    }],
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  });
  const paragraph = analyzed.body.paragraphs[0];
  const item = paragraph.items[0];
  assert.equal(item.origin, 'auto');
  assert.match(item.supplementKey, /^[a-f0-9]{64}$/);

  const hidden = await request(`${path}/supplements/${item.supplementKey}`, {
    hidden: true,
    origin: 'auto',
    analysisId: paragraph.analysisId,
    noteId: item.id,
    passageCfi: item.supplementPassageCfi,
    quote: item.passage.quote,
  }, { method: 'PATCH' });
  assert.equal(hidden.status, 200);
  const cached = await request(`${path}/paragraph-supplements`, {
    paragraphs: [{
      cfi: sentence.cfi,
      text: sentence.text,
      anchors: sentence.anchors,
      extractionMs: 1,
    }],
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  });
  assert.deepEqual(cached.body.paragraphs[0].items, []);
  assert.equal(calls(), 2, 'the cached paragraph result must not call the model again');
});

test('manual selection analysis persists by section and hides independently from automatic results', async t => {
  const { path, replies, calls } = await setup(t);
  const sentence = target(320, 'Manual selection.');
  replies.push(
    { candidates: [candidate(0, 'Manual selection')], insufficient: false },
    { decisions: [decision(0)] },
    { decisions: [decision(0)] },
  );
  const automatic = await request(`${path}/sentence-supplements`, {
    targets: [sentence],
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  });
  const automaticItem = automatic.body.sentences[0].items[0];
  const manualPayload = {
    selection: {
      rangeCfi: sentence.cfi,
      sectionIndex: 9,
      chapterLabel: 'Chapter',
      quote: sentence.text,
      paragraphCfi: sentence.paragraphCfi,
    },
    target: sentence,
    contextText: `Before. ${sentence.text}`,
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  };
  const manual = await request(`${path}/manual-supplements`, manualPayload);
  assert.equal(manual.status, 200, JSON.stringify(manual.body));
  const manualItem = manual.body.selection.items[0];
  assert.equal(manualItem.origin, 'manual');
  assert.notEqual(manualItem.supplementKey, automaticItem.supplementKey);
  assert.equal(calls(), 3, 'manual selection skips candidate identification');

  const listed = await request(`${path}/manual-supplements?sectionIndex=9`);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.selections.length, 1);
  assert.equal(listed.body.selections[0].items[0].supplementKey, manualItem.supplementKey);

  const hideAutomatic = await request(`${path}/supplements/${automaticItem.supplementKey}`, {
    hidden: true,
    origin: 'auto',
    analysisId: automatic.body.sentences[0].analysisId,
    noteId: automaticItem.id,
    passageCfi: automaticItem.passage.cfi,
    quote: automaticItem.passage.quote,
  }, { method: 'PATCH' });
  assert.equal(hideAutomatic.status, 200);
  const stillManual = await request(`${path}/manual-supplements?sectionIndex=9`);
  assert.equal(stillManual.body.selections[0].items.length, 1);

  const hideManual = await request(`${path}/supplements/${manualItem.supplementKey}`, {
    hidden: true,
    origin: 'manual',
    analysisId: manual.body.selection.analysisId,
    noteId: manualItem.id,
    passageCfi: manualItem.passage.cfi,
    quote: manualItem.passage.quote,
  }, { method: 'PATCH' });
  assert.equal(hideManual.status, 200);
  const hiddenManual = await request(`${path}/manual-supplements?sectionIndex=9`);
  assert.deepEqual(hiddenManual.body.selections[0].items, []);
  const cacheOnly = await request(`${path}/manual-supplements`, { ...manualPayload, generate: false });
  assert.deepEqual(cacheOnly.body.selection.items, []);

  const restored = await request(`${path}/manual-supplements`, manualPayload);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.selection.restored, true);
  assert.equal(restored.body.selection.analysisId, manual.body.selection.analysisId);
  assert.deepEqual(restored.body.selection.items, [manualItem]);
  const restoredList = await request(`${path}/manual-supplements?sectionIndex=9`);
  assert.deepEqual(restoredList.body.selections[0].items, [manualItem]);
  const stillHiddenAutomatic = await request(`${path}/sentence-supplements`, {
    targets: [sentence], chapter: 'Chapter', generate: false, spoilerFree: false,
  });
  assert.deepEqual(stillHiddenAutomatic.body.sentences[0].items, []);
  assert.equal(calls(), 3);
});

test('manual selection accepts separate definitions for two names in the same selection', async t => {
  const { path, replies, inputs, calls } = await setup(t);
  const sentence = target(330, '约翰逊草和兔烟草。');
  const explanation = '约翰逊草是一种靠地下根茎扩散的多年生禾草。兔烟草通常指一种叶背有白绒毛的北美菊科草本。';
  replies.push({ decisions: [{ ...decision(0), explanation }] });
  const payload = {
    selection: {
      rangeCfi: sentence.cfi,
      sectionIndex: 12,
      chapterLabel: 'Chapter',
      quote: sentence.text,
      paragraphCfi: sentence.paragraphCfi,
    },
    target: sentence,
    contextText: sentence.text,
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  };
  const result = await request(`${path}/manual-supplements`, payload);
  assert.equal(result.status, 200);
  assert.equal(result.body.selection.state, 'ready');
  assert.equal(result.body.selection.items.length, 1);
  assert.equal(result.body.selection.items[0].passage.cfi, sentence.cfi);
  assert.equal(result.body.selection.items[0].passage.quote, sentence.text);
  assert.equal(result.body.selection.items[0].explanation, explanation);
  assert.equal(calls(), 1, 'manual selection must use one explanation call and skip identification');
  assert.match(inputs[0].messages[0].content, /用户已经主动选中/);
  assert.match(inputs[0].messages[0].content, /并列名称分别介绍/);
  assert.match(inputs[0].messages[0].content, /译名有歧义时就说明不确定/);
  assert.ok(inputs[0].messages.at(-1).content.includes(sentence.text));
  const repeated = await request(`${path}/manual-supplements`, payload);
  assert.equal(repeated.body.selection.analysisId, result.body.selection.analysisId);
  assert.equal(repeated.body.selection.items[0].explanation, explanation);
  assert.equal(calls(), 1, 'repeating the same selection reuses the updated explanation');
});

test('manual selection analysis does not call a provider without a configured model', async t => {
  const { path, calls } = await setup(t);
  const sentence = target(340, 'No model here.');
  await request('/api/model-settings', {
    url: 'https://api.deepseek.com/chat/completions',
    name: 'test',
    apiKey: '',
    clearKey: true,
  }, { method: 'PUT' });
  const result = await request(`${path}/manual-supplements`, {
    selection: {
      rangeCfi: sentence.cfi,
      sectionIndex: 14,
      chapterLabel: 'Chapter',
      quote: sentence.text,
      paragraphCfi: sentence.paragraphCfi,
    },
    target: sentence,
    contextText: sentence.text,
    chapter: 'Chapter',
    generate: true,
    refresh: false,
    spoilerFree: false,
    traceClient: false,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.state, 'unconfigured');
  assert.deepEqual(result.body.selection.items, []);
  assert.equal(calls(), 0);
});
