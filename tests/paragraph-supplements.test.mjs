import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Writable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-paragraphs-'));
process.env.EASY2READ_LOG_DIR = join(process.env.EASY2READ_DATA_DIR, 'logs');
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test';
process.env.EASY2READ_MODEL_KEY = 'test-key';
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
      'x-book-title': 'Test Novel',
      'x-book-author': 'Test Author',
    },
  });
  const chunks = [];
  const res = new Writable({
    write(chunk, _encoding, done) { chunks.push(chunk); done(); },
  });
  res.setHeader = () => {};
  res.writeHead = status => { res.statusCode = status; };
  await handleRequest(req, res);
  return { status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) };
}

function paragraph(position) {
  const prefix = 'epubcfi(/6/2!/4/' + position;
  return {
    cfi: prefix + ',/1:0,/1:48)',
    text: 'The town forbade fire. Its mayor lit the beacon.',
    anchors: [
      { id: 0, cfi: prefix + ',/1:0,/1:22)', quote: 'The town forbade fire.' },
      { id: 1, cfi: prefix + ',/1:23,/1:48)', quote: 'Its mayor lit the beacon.' },
    ],
  };
}

const candidate = {
  ruleId: 'I04',
  passage: { anchorId: 1, quote: 'lit the beacon' },
  evidenceAnchorIds: [0, 1],
  assessment: {
    obstacle: 'The reader can miss the contradiction.',
    bridge: 'The mayor breaks the rule immediately after it is stated.',
    basis: 'The prohibition is followed by the mayor lighting the beacon.',
    gain: 'The rule and the mayor’s action are intentionally juxtaposed.',
    exampleHint: '',
  },
};
const otherCandidate = { ...candidate, ruleId: 'B02', passage: { anchorId: 0, quote: 'forbade fire' } };
const selection = { candidates: [candidate], insufficient: false };
const emptySelection = { candidates: [], insufficient: false };
const note = { candidateId: 0, decision: 'keep', explanation: 'The mayor breaks the rule stated in the first sentence.', relatedCandidateIds: [] };
const elaboration = { decisions: [note] };

async function setup(t) {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, { type: 'application/epub+zip' });
  assert.equal(imported.status, 201);
  const path = '/api/books/' + imported.body.id;
  const setSpoiler = spoilerFree => request(path + '/settings',
    { generateBackground: false, useBackground: true, spoilerFree }, { method: 'PUT' });
  await request(path + '/settings',
    { generateBackground: false, useBackground: false, spoilerFree: false }, { method: 'PUT' });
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
    if (response?.__raw) return { ok: true, json: async () => response.__raw };
    const content = typeof response === 'string' ? response : JSON.stringify(response);
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return {
    path, replies, inputs, setSpoiler,
    analyze: (paragraphs, options = {}) => request(path + '/paragraph-supplements', {
      paragraphs, generate: true, chapter: 'Chapter One', ...options,
    }),
  };
}

function firstResult(response) {
  assert.equal(response.status, 200);
  assert.equal(response.body.paragraphs.length, 1);
  return response.body.paragraphs[0];
}

function readingResult(result) {
  const { traceId, ...reading } = result;
  return reading;
}

test('retired pronoun candidates produce no supplement or explanation call', async t => {
  const { replies, inputs, analyze } = await setup(t);
  replies.push({ ...selection, candidates: [{ ...candidate, ruleId: 'R01',
    passage: { anchorId: 1, quote: 'Its' } }] });

  const result = firstResult(await analyze([paragraph(181)]));
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.items, []);
  assert.equal(inputs.length, 1);
  const detail = await trace(result.traceId);
  assert.match(detail.candidates[0].decision.reason, /代词指代/);
});

test('original notes follow their sentence in every model input and participate in the cache key', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const annotated = paragraph(201);
  annotated.anchors[1].note = 'The restriction applies to every building in town.';
  replies.push(selection, elaboration);

  const first = firstResult(await analyze([annotated]));
  assert.equal(first.state, 'ready');
  assert.equal(inputs.length, 2);
  for (const input of inputs) {
    const data = JSON.parse(input.split('\n').at(-1));
    const anchor = data.target.anchors.find(item => item.id === 1);
    const expected = 'Its mayor lit the beacon.（原文注释：The restriction applies to every building in town.）';
    assert.equal(anchor.quote, 'Its mayor lit the beacon.');
    assert.equal(anchor.text, expected);
    assert.ok(data.target.text.endsWith(expected));
  }

  const revised = structuredClone(annotated);
  revised.anchors[1].note = 'The mayor authorized the beacon himself.';
  replies.push(selection, elaboration);
  const second = firstResult(await analyze([revised]));
  assert.notEqual(second.analysisId, first.analysisId);
  assert.equal(inputs.length, 4);
  assert.match(inputs[2], /The mayor authorized the beacon himself/);
});

test('spoiler-safe context includes the original note after its preceding sentence', async t => {
  const { replies, inputs, analyze, setSpoiler } = await setup(t);
  assert.equal((await setSpoiler(true)).body.spoilerFree, true);
  const annotated = paragraph(202);
  annotated.anchors[0].note = 'The fire ban covered the whole town.';
  annotated.anchors[1].note = 'The mayor personally ordered the fire.';
  replies.push(selection, elaboration);

  const result = firstResult(await analyze([{ ...annotated, cfi: annotated.anchors[1].cfi }], {
    spoilerFree: true,
    generate: true,
  }));
  assert.equal(result.state, 'ready');
  for (const input of inputs) {
    const data = JSON.parse(input.split('\n').at(-1));
    assert.equal(data.context.preceding[0].text,
      'The town forbade fire.（原文注释：The fire ban covered the whole town.）');
    assert.equal(data.target.text,
      'Its mayor lit the beacon.（原文注释：The mayor personally ordered the fire.）');
  }
});

test('forward reading windows keep every sentence as an identification target in spoiler-safe mode', async t => {
  const { replies, inputs, analyze, setSpoiler } = await setup(t);
  assert.equal((await setSpoiler(true)).body.spoilerFree, true);
  const source = paragraph(203);
  const window = {
    cfi: source.anchors[0].cfi,
    text: source.text,
    anchors: source.anchors,
    window: true,
  };
  replies.push(selection, elaboration);

  const result = firstResult(await analyze([window], {
    spoilerFree: true,
    strategy: { name: 'forward-reading-window', version: 1 },
    paragraphs: [{ ...window, targetAnchorIds: [0, 1] }],
  }));
  assert.equal(result.state, 'ready');
  for (const input of inputs) {
    const data = JSON.parse(input.split('\n').at(-1));
    assert.equal(data.target.anchors.length, 2);
    assert.equal(data.target.text, source.text);
    assert.deepEqual(data.target.anchors.map(anchor => anchor.id), [0, 1]);
    assert.equal(data.context.preceding, undefined);
  }
});

test('all valid candidates are sent to one explanation call and all kept notes are returned', async t => {
  const { replies, inputs, analyze, path } = await setup(t);
  const source = paragraph(210);
  source.anchors[1].quote = 'Alpha beta gamma delta epsilon.';
  source.text = source.anchors.map(anchor => anchor.quote).join(' ');
  const words = ['Alpha', 'beta', 'gamma', 'delta', 'epsilon'];
  const candidates = words.map(quote => ({
    ...candidate,
    passage: { anchorId: 1, quote },
    evidenceAnchorIds: [1],
  }));
  replies.push({ candidates, insufficient: false }, {
    decisions: words.map((_word, index) => ({
      ...note,
      candidateId: index,
      explanation: `Explanation ${index + 1}.`,
    })),
  });

  const result = firstResult(await analyze([source]));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 5);
  assert.equal(inputs.length, 2);
  const explanationInput = JSON.parse(inputs[1].split('\n').at(-1));
  assert.deepEqual(explanationInput.candidates.map(item => item.candidateId), [0, 1, 2, 3, 4]);
  const detail = await trace(result.traceId);
  assert.deepEqual(detail.calls.map(call => call.role), ['identify', 'explain']);
  assert.equal(detail.noteCount, 5);

  const feedback = await request(path + '/note-feedback', {
    analysisId: result.analysisId,
    noteId: result.items[4].id,
    vote: 'up',
    comment: '',
  }, { method: 'PUT' });
  assert.equal(feedback.status, 200);
});

test('spoiler-safe mode explains every valid candidate in one downstream call', async t => {
  const { replies, inputs, analyze, setSpoiler } = await setup(t);
  assert.equal((await setSpoiler(true)).body.spoilerFree, true);
  const source = paragraph(211);
  source.anchors[1].quote = 'Alpha beta gamma.';
  source.text = source.anchors.map(anchor => anchor.quote).join(' ');
  const candidates = ['Alpha', 'beta', 'gamma'].map(quote => ({
    ...candidate,
    passage: { anchorId: 1, quote },
    evidenceAnchorIds: [1],
  }));
  replies.push({ candidates, insufficient: false }, {
    decisions: candidates.map((_candidate, index) => ({
      ...note,
      candidateId: index,
      explanation: `Safe explanation ${index + 1}.`,
    })),
  });

  const result = firstResult(await analyze([{ ...source, cfi: source.anchors[1].cfi }], {
    spoilerFree: true,
    generate: true,
  }));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 3);
  assert.equal(inputs.length, 2);
  assert.deepEqual(JSON.parse(inputs[1].split('\n').at(-1)).candidates.map(item => item.candidateId),
    [0, 1, 2]);
});

test('duplicate and overlapping candidates are discarded before the single explanation call', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const source = paragraph(212);
  source.anchors[1].quote = 'Alpha beta gamma delta epsilon.';
  source.text = source.anchors.map(anchor => anchor.quote).join(' ');
  const raw = [
    { quote: 'Alpha beta' },
    { quote: 'Alpha beta' },
    { quote: 'beta gamma' },
    { quote: 'delta epsilon' },
  ].map(item => ({ ...candidate, passage: { anchorId: 1, quote: item.quote }, evidenceAnchorIds: [1] }));
  replies.push({ candidates: raw, insufficient: false }, {
    decisions: [
      { ...note, candidateId: 0, explanation: 'First explanation.' },
      { ...note, candidateId: 3, explanation: 'Second explanation.' },
    ],
  });

  const result = firstResult(await analyze([source]));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 2);
  assert.equal(inputs.length, 2);
  assert.deepEqual(JSON.parse(inputs[1].split('\n').at(-1)).candidates.map(item => item.candidateId), [0, 3]);
  const detail = await trace(result.traceId);
  assert.match(detail.candidates[1].decision.reason, /相同/);
  assert.match(detail.candidates[2].decision.reason, /重叠/);
  assert.deepEqual(detail.calls.map(call => call.role), ['identify', 'explain']);
});

test('keeps one natural sentence and drops a two-sentence explanation plus its link', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const brief = '市长刚立下禁火令便亲自点燃信标，这个动作当场暴露了规定和现实之间的矛盾';
  const long = '市长刚立下禁火令。他随后亲自点燃了信标。';
  replies.push({ ...selection, candidates: [candidate, otherCandidate] }, { decisions: [
    { ...note, explanation: brief, relatedCandidateIds: [1] },
    { ...note, candidateId: 1, explanation: long },
  ] });

  const result = firstResult(await analyze([paragraph(182)]));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].explanation, brief);
  assert.deepEqual(result.items[0].relatedNoteIds, []);
  assert.match(inputs[1], /像坐在读者旁边的老师/);
  assert.match(inputs[1], /必须恰好一句话/);
  assert.doesNotMatch(inputs[1], /按四个动作组织/);
  const detail = await trace(result.traceId);
  assert.equal(detail.candidates[1].decision.reason, '补充不是一句话');
});

test('English abbreviations and an inline quotation are not extra sentences', async t => {
  const { replies, analyze } = await setup(t);
  const explanation = 'Dr. Smith asked, “Why?” while he already knew who lit it.';
  replies.push(selection, { decisions: [{ ...note, explanation }] });

  const result = firstResult(await analyze([paragraph(183)]));
  assert.equal(result.items[0]?.explanation, explanation);
});

async function trace(traceId) {
  assert.ok(traceId, 'analysis response must identify its trace');
  const response = await request('/api/ai-traces/' + traceId, undefined, { method: 'GET' });
  assert.equal(response.status, 200);
  return response.body;
}

test('spoiler-free analysis excludes book context and refuses unsupported or stale notes', async t => {
  const { analyze, inputs, replies, path, setSpoiler } = await setup(t);
  const shared = paragraph(28);
  replies.push(selection, elaboration);
  assert.equal(firstResult(await analyze([shared])).items.length, 1);
  replies.push('SECRET FULL BOOK BACKGROUND');
  assert.equal((await request(path + '/background', {})).status, 200);
  assert.equal((await setSpoiler(true)).body.spoilerFree, true);
  assert.equal((await analyze([shared])).status, 409);
  assert.equal((await analyze([shared], { spoilerFree: true })).status, 400);

  const target = { ...shared, cfi: shared.anchors.at(-1).cfi };
  assert.equal(firstResult(await analyze([target], { spoilerFree: true, generate: false })).state, 'idle');
  replies.push({ ...selection, insufficient: true });
  assert.deepEqual(firstResult(await analyze([target], { spoilerFree: true })).items, []);
  assert.equal(inputs.length, 4);
  replies.push(selection, elaboration);
  const safe = firstResult(await analyze([target], { spoilerFree: true, refresh: true }));
  assert.equal(safe.items.length, 1);
  for (const input of inputs.slice(3)) {
    const data = JSON.parse(input.split('\n').at(-1));
    const [preceding, targetAnchor] = target.anchors.map(({ id, quote }) => ({ id, quote }));
    assert.deepEqual(data.target.anchors.map(({ id, quote }) => ({ id, quote })), [targetAnchor]);
    assert.deepEqual(data.context.preceding.map(({ id, quote }) => ({ id, quote })), [preceding]);
    for (const key of ['title', 'author', 'chapter', 'background']) {
      assert.equal(data[key], undefined);
      assert.equal(data.context[key], undefined);
    }
  }
  assert.equal(firstResult(await analyze([target], { spoilerFree: true })).analysisId, safe.analysisId);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  assert.equal((await setSpoiler(false)).body.spoilerFree, false);
  replies.push(() => { entered.resolve(); return finish.promise; }, elaboration);
  const inFlight = analyze([shared], { refresh: true, spoilerFree: false });
  await Promise.race([entered.promise, inFlight.then(() => assert.fail('expected a model request'))]);
  await setSpoiler(true);
  finish.resolve(selection);
  assert.equal((await inFlight).status, 409);
});

test('paragraph results retain assessment and evidence and deduplicate concurrent work', async t => {
  const { analyze, inputs, replies } = await setup(t);
  const shared = paragraph(2);
  const entered = Promise.withResolvers();
  const completeSelection = Promise.withResolvers();
  replies.push(() => {
    entered.resolve();
    return completeSelection.promise;
  }, elaboration);
  const first = analyze([shared]);
  await Promise.race([entered.promise, first.then(response => {
    assert.fail('analysis returned before model call: ' + JSON.stringify(response));
  })]);
  const second = analyze([shared]);
  await setImmediate();
  completeSelection.resolve(selection);
  const [firstResponse, secondResponse] = await Promise.all([first, second]);
  const result = firstResult(firstResponse);
  assert.equal(result.state, 'ready');
  assert.match(result.paragraphId, /^[a-f0-9]{64}$/);
  assert.match(result.analysisId, /^[a-f0-9]{64}$/);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].explanation, note.explanation);
  assert.deepEqual(result.items[0].primaryAnchorIds, [1]);
  assert.equal(result.items[0].ruleId, candidate.ruleId);
  assert.deepEqual(result.items[0].types, ['隐含推理']);
  assert.deepEqual(result.items[0].passage, { anchorId: 1, start: 10, end: 24, quote: 'lit the beacon' });
  assert.deepEqual(result.items[0].evidenceAnchorIds, candidate.evidenceAnchorIds);
  assert.deepEqual(result.items[0].assessment, candidate.assessment);
  const concurrent = firstResult(secondResponse);
  const cached = firstResult(await analyze([shared], { generate: false }));
  assert.deepEqual(readingResult(concurrent), readingResult(result));
  assert.deepEqual(readingResult(cached), readingResult(result));
  assert.notEqual(concurrent.traceId, result.traceId);
  assert.notEqual(cached.traceId, result.traceId);
  const concurrentRun = await trace(concurrent.traceId);
  const cachedRun = await trace(cached.traceId);
  assert.equal(concurrentRun.reuse, 'concurrent');
  assert.equal(cachedRun.reuse, 'cache');
  assert.equal(concurrentRun.sourceTraceId, result.traceId);
  assert.equal(cachedRun.sourceTraceId, result.traceId);
  assert.equal(inputs.length, 2);
});

test('an empty decision caches per paragraph position and skips the explanation stage', async t => {
  const { analyze, inputs, replies } = await setup(t);
  replies.push(emptySelection, emptySelection);
  const first = firstResult(await analyze([paragraph(4)]));
  assert.equal(first.state, 'ready');
  assert.deepEqual(first.items, []);
  assert.deepEqual(readingResult(firstResult(await analyze([paragraph(4)]))), readingResult(first));
  const other = firstResult(await analyze([paragraph(6)]));
  assert.equal(other.state, 'ready');
  assert.notEqual(other.paragraphId, first.paragraphId);
  assert.equal(inputs.length, 2);
});

test('old-rule notes and feedback are retained without reusing them in the reader', async t => {
  const { analyze, inputs, replies, path } = await setup(t);
  const text = paragraph(44);
  const bookId = path.split('/').at(-1);
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const paragraphId = hash([bookId, text.cfi]);
  const textHash = hash([text.text, text.anchors]);
  const version = {
    rules: 2,
    model: hash([process.env.EASY2READ_MODEL_URL, process.env.EASY2READ_MODEL_NAME]),
    strategy: { name: 'visible-paragraph', version: 1 },
    title: 'Test Novel',
    author: 'Test Author',
    chapter: 'Chapter One',
  };
  const cacheKey = hash([paragraphId, textHash, version]);
  const analysisId = 'a'.repeat(64);
  const db = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  t.after(() => db.close());
  db.prepare('INSERT INTO reading_paragraphs VALUES (?, ?, ?)').run(paragraphId, bookId, text.cfi);
  db.prepare('INSERT INTO paragraph_analyses VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(analysisId, cacheKey, paragraphId, textHash, text.text, JSON.stringify(text.anchors),
      JSON.stringify(version), 'ready', JSON.stringify([{ id: 'note-1', explanation: 'Old note.' }]), Date.now());

  const identity = { analysisId, noteId: 'note-1' };
  assert.equal((await request(path + '/note-feedback', { ...identity, vote: 'down', comment: 'Old feedback' },
    { method: 'PUT' })).status, 200);
  const idle = firstResult(await analyze([text], { generate: false }));
  assert.equal(idle.state, 'idle');
  assert.deepEqual(idle.items, []);
  assert.equal(inputs.length, 0);

  replies.push(selection, elaboration);
  const refreshed = firstResult(await analyze([text]));
  assert.equal(refreshed.state, 'ready');
  assert.notEqual(refreshed.analysisId, analysisId);
  assert.ok((await trace(refreshed.traceId)).ruleVersion > 2);
  assert.deepEqual((await request(path + '/note-feedback/read', identity)).body,
    { vote: 'down', comment: 'Old feedback' });
  const cached = firstResult(await analyze([text]));
  assert.equal(cached.analysisId, refreshed.analysisId);
  assert.equal((await trace(cached.traceId)).sourceTraceId, refreshed.traceId);
  assert.equal(inputs.length, 2);
});

test('invalid model links stay retryable and a failed refresh retains saved analysis', async t => {
  const { analyze, inputs, replies } = await setup(t);
  const text = paragraph(8);
  replies.push({ ...selection, candidates: [{ ...candidate, evidenceAnchorIds: [999] }] });
  const invalid = firstResult(await analyze([text]));
  assert.equal(invalid.state, 'failed');
  assert.deepEqual(invalid.items, []);
  assert.equal(inputs.length, 1);

  replies.push(selection, elaboration);
  const saved = firstResult(await analyze([text]));
  assert.equal(saved.state, 'ready');
  assert.equal(saved.items.length, 1);

  replies.push(null);
  const failedRefresh = firstResult(await analyze([text], { refresh: true }));
  assert.equal(failedRefresh.state, 'failed');
  assert.deepEqual(failedRefresh.items, saved.items);
  assert.deepEqual(readingResult(firstResult(await analyze([text]))), readingResult(saved));

  const replacement = 'The action exposes a gap between the public rule and the mayor’s behavior.';
  replies.push(selection, { decisions: [{ ...note, explanation: replacement }] });
  const refreshed = firstResult(await analyze([text], { refresh: true }));
  assert.equal(refreshed.state, 'ready');
  assert.equal(refreshed.paragraphId, saved.paragraphId);
  assert.notEqual(refreshed.analysisId, saved.analysisId);
  assert.equal(refreshed.items[0].explanation, replacement);
  assert.deepEqual(readingResult(firstResult(await analyze([text]))), readingResult(refreshed));
  assert.equal(inputs.length, 6);
});

test('only candidates with an active rule, valid evidence and a locatable passage reach explanation', async t => {
  const { analyze, inputs, replies } = await setup(t);
  const text = paragraph(48);
  replies.push({ candidates: [
    { ...candidate, ruleId: 'R05' },
    { ...candidate, evidenceAnchorIds: [0, 999] },
    { ...candidate, passage: { anchorId: 1, quote: 'invented wording' } },
    candidate,
  ], insufficient: false }, () => {
    const payload = JSON.parse(inputs.at(-1).split('\n').at(-1));
    assert.equal(payload.candidates.length, 1);
    assert.ok(payload.candidates[0].readerMayMisread);
    assert.equal(payload.candidates[0].ruleId, undefined);
    return { decisions: [{ ...note, candidateId: payload.candidates[0].candidateId }] };
  });
  const result = firstResult(await analyze([text]));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 1);
  assert.equal(inputs.length, 2);
  assert.equal(result.items[0].ruleId, 'I04');
});

test('a repeated passage requires its occurrence and returns the exact selected offsets', async t => {
  const { analyze, inputs, replies } = await setup(t);
  const text = paragraph(50);
  const quote = 'The beacon was kept dark until the mayor lit the beacon.';
  text.anchors[1].quote = quote;
  text.text = text.anchors.map(anchor => anchor.quote).join(' ');
  const repeated = { ...candidate, passage: { anchorId: 1, quote: 'beacon' } };
  replies.push({ candidates: [repeated], insufficient: false });
  const ambiguous = firstResult(await analyze([text]));
  assert.equal(ambiguous.state, 'failed');
  assert.deepEqual(ambiguous.items, []);
  assert.equal(inputs.length, 1);

  const resolved = { ...repeated, passage: { ...repeated.passage, occurrence: 1 } };
  replies.push({ candidates: [resolved], insufficient: false }, elaboration);
  const result = firstResult(await analyze([text]));
  const start = quote.lastIndexOf('beacon');
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.items[0].passage, { anchorId: 1, start, end: start + 6, quote: 'beacon' });
  assert.deepEqual(result.items[0].evidenceAnchorIds, [0, 1]);
  assert.equal(inputs.length, 3);
});

test('whitespace-only quote differences map back to exact source text', async t => {
  const { analyze, replies } = await setup(t);
  const text = paragraph(54);
  text.anchors[1].quote = 'Its  mayor\tlit the beacon.';
  text.text = text.anchors.map(anchor => anchor.quote).join(' ');
  const passage = { anchorId: 1, quote: 'mayor lit the beacon' };
  replies.push({ candidates: [{ ...candidate, passage }], insufficient: false }, elaboration);

  const result = firstResult(await analyze([text]));
  const start = text.anchors[1].quote.indexOf('mayor');
  const actualQuote = text.anchors[1].quote.slice(start, -1);
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.items[0].passage, {
    anchorId: 1, start, end: start + actualQuote.length, quote: actualQuote,
  });
});

test('non-whitespace quote differences still fail', async t => {
  const { analyze, replies } = await setup(t);
  const text = paragraph(55);
  text.anchors[1].quote = 'Its mayor lit the beacon.';
  text.text = text.anchors.map(anchor => anchor.quote).join(' ');
  replies.push({
    candidates: [{ ...candidate, passage: { anchorId: 1, quote: 'mayor, lit' } }],
    insufficient: false,
  });

  assert.equal(firstResult(await analyze([text])).state, 'failed');
});

test('distinct passages in one sentence can each keep their own explanation', async t => {
  const { analyze, replies } = await setup(t);
  const first = { ...candidate, passage: { anchorId: 1, quote: 'mayor' } };
  replies.push({ candidates: [first, candidate], insufficient: false }, {
    decisions: [note, { ...note, candidateId: 1, explanation: 'The beacon is the source of fire.' }],
  });
  const result = firstResult(await analyze([paragraph(52)]));
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.items.map(item => item.passage.quote), ['mayor', 'lit the beacon']);
});

test('only active background content participates in the paragraph analysis version', async t => {
  const { analyze, inputs, path, replies } = await setup(t);
  const text = paragraph(10);
  const save = useBackground => request(path + '/settings', { generateBackground: true, useBackground }, { method: 'PUT' });
  const background = 'Unique historical context for version one.';
  const revised = 'Distinct historical context for version two.';

  assert.equal((await save(false)).status, 200);
  replies.push(background);
  assert.equal((await request(path + '/background', {})).status, 200);
  replies.push(emptySelection);
  const baseline = firstResult(await analyze([text]));
  assert.equal(baseline.state, 'ready');
  assert.equal(inputs.at(-1).includes(background), false);

  assert.equal((await save(true)).status, 200);
  replies.push(emptySelection);
  const contextual = firstResult(await analyze([text]));
  assert.equal(contextual.state, 'ready');
  assert.equal(contextual.paragraphId, baseline.paragraphId);
  assert.notEqual(contextual.analysisId, baseline.analysisId);
  assert.ok(inputs.at(-1).includes(background));

  replies.push(revised, emptySelection);
  assert.equal((await request(path + '/background', {})).status, 200);
  const regenerated = firstResult(await analyze([text]));
  assert.notEqual(regenerated.analysisId, contextual.analysisId);
  assert.ok(inputs.at(-1).includes(revised));

  assert.equal((await save(false)).status, 200);
  assert.deepEqual(readingResult(firstResult(await analyze([text]))), readingResult(baseline));
  assert.equal(inputs.length, 5);
});

test('a long paragraph analyzes overlapping anchor groups and caches only its complete decision', async t => {
  const { analyze, inputs, replies } = await setup(t);
  const anchors = Array.from({ length: 10 }, (_, id) => {
    const start = id * 1001;
    const quote = ('Sentence ' + id + ' ').padEnd(999, 'a') + '.';
    return { id, cfi: 'epubcfi(/6/2!/4/12,/1:' + start + ',/1:' + (start + quote.length) + ')', quote };
  });
  const paragraph = {
    cfi: 'epubcfi(/6/2!/4/12,/1:0,/1:10009)',
    text: anchors.map(anchor => anchor.quote).join(' '),
    anchors,
  };
  replies.push(emptySelection, null);
  assert.equal(firstResult(await analyze([paragraph])).state, 'failed');
  assert.equal(firstResult(await analyze([paragraph], { generate: false })).state, 'idle');

  replies.push(emptySelection, emptySelection);
  const ready = firstResult(await analyze([paragraph]));
  assert.equal(ready.state, 'ready');
  assert.deepEqual(ready.items, []);
  assert.deepEqual(readingResult(firstResult(await analyze([paragraph]))), readingResult(ready));
  assert.equal(inputs.length, 4);
  const [first, second] = inputs.slice(-2).map(input => JSON.parse(input.split('\n').at(-1)).target.anchors);
  assert.deepEqual(first.map(anchor => anchor.id), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(second.map(anchor => anchor.id), [7, 8, 9]);
  const lateCandidate = { ...candidate, passage: { anchorId: 9, quote: 'Sentence 9' }, evidenceAnchorIds: [7, 9] };
  replies.push(emptySelection, { candidates: [lateCandidate], insufficient: false }, elaboration);
  const refreshed = firstResult(await analyze([paragraph], { refresh: true }));
  assert.equal(refreshed.items.length, 1);
  const { calls } = await trace(refreshed.traceId);
  assert.deepEqual(calls.map(call => call.role), ['identify', 'identify', 'explain']);
  assert.deepEqual(calls[2].upstreamIds, [calls[1].id]);
});

test('related notes point to saved note IDs and cannot point to discarded candidates', async t => {
  const { analyze, replies } = await setup(t);
  const text = paragraph(14);
  const selections = { ...selection, candidates: [candidate, otherCandidate] };
  const link = { ...note, relatedCandidateIds: [1] };

  const discard = { candidateId: 1, decision: 'discard', reason: 'The first sentence is self-explanatory.' };
  replies.push(selections, { decisions: [link, discard] });
  assert.equal(firstResult(await analyze([text])).state, 'failed');

  replies.push(selections, {
    decisions: [
      link,
      { ...note, candidateId: 1, explanation: 'The rule explains why the act matters.', relatedCandidateIds: [0] },
    ],
  });
  const result = firstResult(await analyze([text]));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items[0].relatedNoteIds, [result.items[1].id]);
  assert.deepEqual(result.items[1].relatedNoteIds, [result.items[0].id]);
});

test('omitted optional selection fields are normalized without weakening validation', async t => {
  const { analyze, replies } = await setup(t);
  replies.push({ candidates: [candidate] }, {
    decisions: [{ candidateId: 0, decision: 'keep', explanation: note.explanation }],
  });

  const result = firstResult(await analyze([paragraph(56)]));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 1);
  assert.deepEqual(result.items[0].relatedNoteIds, []);
});

test('unknown or duplicate explanation decisions still make the result retryable', async t => {
  const { analyze, replies } = await setup(t);
  replies.push(selection, {
    decisions: [{ candidateId: 99, decision: 'discard', reason: 'Not an input candidate.' }],
  });
  assert.equal(firstResult(await analyze([paragraph(57)])).state, 'failed');

  replies.push({ candidates: [candidate, otherCandidate], insufficient: false }, {
    decisions: [note, note],
  });
  assert.equal(firstResult(await analyze([paragraph(58)])).state, 'failed');
});

test('trace keeps actual model decisions and protects credentials in provider replies', async t => {
  const { analyze, replies, path } = await setup(t);
  const reason = 'The first sentence already states the rule explicitly.';
  replies.push({ candidates: [candidate, otherCandidate], insufficient: false }, {
    decisions: [
      { ...note, explanation: note.explanation + ' test-key' },
      { candidateId: 1, decision: 'discard', reason },
    ],
  });
  const result = firstResult(await analyze([paragraph(32)]));
  assert.equal(result.items.length, 1);
  const detail = await trace(result.traceId);
  assert.equal(detail.status, 'ready');
  assert.equal(detail.candidateCount, 2);
  assert.equal(detail.noteCount, 1);
  assert.equal(detail.candidates.length, 2);
  assert.equal(detail.candidates.find(candidate => candidate.decision.reason === reason)?.decision.source, 'model');
  const serializedSpans = [];
  for (const span of detail.spans) {
    const response = await request('/api/ai-traces/' + detail.id + '/spans/' + span.id, undefined, { method: 'GET' });
    assert.equal(response.status, 200);
    serializedSpans.push(JSON.stringify(response.body));
  }
  assert.ok(serializedSpans.some(span => span.includes(note.explanation)), 'trace must contain the model reply');
  assert.ok(serializedSpans.some(span => span.includes('system')), 'trace must contain the model messages');
  assert.ok(detail.spans.some(span => span.parentId), 'model steps must include nested work');
  assert.ok(!JSON.stringify([detail, serializedSpans]).includes('test-key'), 'trace leaked a configured credential');

  const bookId = path.split('/').at(-1);
  const list = await request('/api/ai-traces?bookId=' + bookId + '&status=ready&cache=miss', undefined, { method: 'GET' });
  assert.equal(list.status, 200);
  assert.ok(list.body.runs.some(run => run.id === detail.id));
  assert.ok(list.body.runs.every(run => run.bookId === bookId && run.status === 'ready' && run.reuse !== 'cache'));
  assert.ok(!JSON.stringify(list.body).includes(note.explanation), 'list must exclude full trace payloads');
  const listCalls = () => request('/api/ai-calls?bookId=' + bookId, undefined, { method: 'GET' });
  const beforeCache = await listCalls();
  await analyze([paragraph(32)]);
  const calls = await listCalls();
  assert.equal(calls.status, 200);
  assert.equal(calls.body.total, beforeCache.body.total, 'cache reuse must not create model calls');
  assert.deepEqual(calls.body.runs.filter(call => call.runId === detail.id).map(call => [call.role, call.runId]), [
    ['explain', detail.id], ['identify', detail.id],
  ]);
  assert.deepEqual(detail.calls[1].upstreamIds, [detail.calls[0].id]);
  assert.ok(!JSON.stringify(calls.body).includes(note.explanation));
  const tree = await request('/api/ai-calls?tree=1&bookId=' + bookId, undefined, { method: 'GET' });
  assert.equal(tree.status, 200);
  assert.ok(tree.body.groupTotal < tree.body.total, 'pagination counts whole groups');
  const group = tree.body.runs.filter(call => call.runId === detail.id);
  assert.deepEqual(group.map(call => call.role), ['identify', 'explain']);
  assert.deepEqual(group[1].upstreamIds, [group[0].id]);
  const historicalPage = await request('/api/ai-calls?tree=1&page=999', undefined, { method: 'GET' });
  for (const call of historicalPage.body.runs) {
    assert.ok(call.upstreamIds.every(id => historicalPage.body.runs.some(parent => parent.id === id)));
  }
});

test('omitted model decisions discard only the missing candidates', async t => {
  const { analyze, replies } = await setup(t);
  const text = paragraph(34);
  replies.push(selection, { decisions: [] });
  const empty = firstResult(await analyze([text]));
  assert.equal(empty.state, 'ready');
  assert.deepEqual(empty.items, []);
  const detail = await trace(empty.traceId);
  assert.equal(detail.status, 'ready');
  assert.equal(detail.candidates.length, 1);
  assert.equal(detail.candidates[0].decision.status, 'discarded');
  assert.equal(detail.candidates[0].decision.source, 'program', 'must not invent a model reason');
  assert.match(detail.candidates[0].decision.reason, /模型未返回/);

  replies.push({ candidates: [candidate, otherCandidate], insufficient: false }, { decisions: [note] });
  const partial = firstResult(await analyze([paragraph(35)]));
  assert.equal(partial.state, 'ready');
  assert.equal(partial.items.length, 1);
  const partialDetail = await trace(partial.traceId);
  assert.equal(partialDetail.candidates[0].decision.source, 'model');
  assert.equal(partialDetail.candidates[1].decision.source, 'program');
  assert.match(partialDetail.candidates[1].decision.reason, /模型未返回/);
});

test('a preceding sentence may supply evidence but cannot receive a spoiler-free note', async t => {
  const { analyze, inputs, replies, setSpoiler } = await setup(t);
  await setSpoiler(true);
  const shared = paragraph(36);
  const target = { ...shared, cfi: shared.anchors.at(-1).cfi };
  replies.push({ ...selection, candidates: [otherCandidate] });
  const result = firstResult(await analyze([target], { spoilerFree: true }));
  assert.deepEqual(result.items, []);
  assert.equal(inputs.length, 1);
  const detail = await trace(result.traceId);
  assert.equal(detail.candidates.length, 1);
  assert.equal(detail.candidates[0].decision.source, 'program');
  assert.equal(detail.candidates[0].decision.status, 'discarded');
  assert.ok(detail.candidates[0].decision.reason);
});

test('client outcome is correlated to a trace and rejects malformed reports', async t => {
  const { analyze, replies } = await setup(t);
  replies.push(selection, elaboration);
  const result = firstResult(await analyze([{ ...paragraph(38), extractionMs: 4.75 }], { traceClient: true }));
  const detail = await trace(result.traceId);
  assert.equal(detail.clientStatus, 'awaiting');
  assert.ok(detail.spans.some(span => span.durationMs === 4.75), 'preserve browser extraction duration');

  const path = '/api/ai-traces/' + result.traceId + '/client-events';
  assert.equal((await request(path, { status: 'applied', durationMs: -1 })).status, 400);
  assert.equal((await request(path, { status: 'stale', durationMs: 2.5 })).status, 200);
  assert.equal((await request(path, { status: 'applied' })).status, 409);
  const reported = await trace(result.traceId);
  assert.equal(reported.clientStatus, 'stale');
  assert.equal(reported.spans.at(-1).durationMs, 2.5);
});

test('malformed JSON retries once before succeeding', async t => {
  const { analyze, inputs, replies } = await setup(t);
  replies.push('{not a JSON response}', selection, elaboration);

  const result = firstResult(await analyze([paragraph(59)]));
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 1);
  assert.equal(inputs.length, 3);
  assert.match(inputs[1], /解析错误：/);
  const detail = await trace(result.traceId);
  assert.ok(detail.spans.some(span => span.name === '修复 JSON 输出' && span.status === 'ready'));
});

test('DeepSeek structured requests use JSON Schema with deterministic generation settings', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(source, /text: \{ format: \{ type: 'json_schema', \.\.\.jsonSchema \} \}/);
  assert.match(source, /temperature: 0/);
  assert.match(source, /max_output_tokens: structuredOutputTokens/);
  assert.match(source, /structuredOutputTokens = 8000/);
});

test('provider timeout and repeated invalid JSON remain distinct and retryable', async t => {
  const { analyze, inputs, replies } = await setup(t);
  const failedReasons = async traceId => {
    const detail = await trace(traceId);
    return Promise.all(detail.spans.filter(span => span.status === 'failed').map(async span => {
      const response = await request('/api/ai-traces/' + detail.id + '/spans/' + span.id, undefined, { method: 'GET' });
      return response.body.error?.reason;
    }));
  };

  replies.push(() => { throw new DOMException('fake deadline', 'TimeoutError'); });
  const timedOut = firstResult(await analyze([paragraph(40)]));
  assert.equal(timedOut.state, 'failed');
  assert.ok((await failedReasons(timedOut.traceId)).includes('timeout'));
  assert.equal(inputs.length, 1, 'timeouts must not be retried');

  replies.push('{not a JSON response}', '{still not JSON}');
  const invalid = firstResult(await analyze([paragraph(41)]));
  assert.equal(invalid.state, 'failed');
  assert.ok((await failedReasons(invalid.traceId)).includes('invalid_json'));
  assert.equal(inputs.length, 3, 'malformed JSON gets exactly one retry');
});

test('a structured output truncated at the token limit fails without partial notes', async t => {
  const { analyze, inputs, replies } = await setup(t);
  replies.push({
    __raw: {
      choices: [{
        message: { content: '{"candidates":[]}' },
        finish_reason: 'length',
      }],
      usage: { prompt_tokens: 100, completion_tokens: 8000, total_tokens: 8100 },
    },
  });

  const result = firstResult(await analyze([paragraph(61)]));
  assert.equal(result.state, 'failed');
  assert.equal(inputs.length, 1);
  const detail = await trace(result.traceId);
  const failedModel = detail.spans.find(span => span.name === '模型调用' && span.status === 'failed');
  assert.ok(failedModel);
  const step = await request('/api/ai-traces/' + detail.id + '/spans/' + failedModel.id, undefined,
    { method: 'GET' });
  assert.equal(step.body.error.reason, 'invalid_response');
});

test('paragraph model calls have no application-level timeout', async t => {
  const { analyze, replies } = await setup(t);
  const originalTimeout = AbortSignal.timeout;
  const deadlines = [];
  AbortSignal.timeout = milliseconds => {
    deadlines.push(milliseconds);
    return originalTimeout.call(AbortSignal, milliseconds);
  };
  t.after(() => {
    AbortSignal.timeout = originalTimeout;
  });
  replies.push(selection, elaboration);

  const result = firstResult(await analyze([paragraph(60)]));
  assert.equal(result.state, 'ready');
  assert.deepEqual(deadlines, []);
});

test('save failure rolls back the new result while retaining its failed trace', async t => {
  const { analyze, replies } = await setup(t);
  const db = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  t.after(() => db.close());
  const text = paragraph(42);
  db.exec(`
    CREATE TRIGGER reject_analysis BEFORE INSERT ON paragraph_analyses
    BEGIN SELECT RAISE(FAIL, 'simulated save failure'); END;
  `);
  replies.push(selection, elaboration);
  try {
    const failed = firstResult(await analyze([text]));
    assert.equal(failed.state, 'failed');
    const detail = await trace(failed.traceId);
    assert.equal(detail.status, 'failed');
    assert.ok(detail.spans.some(span => span.name.includes('保存') && span.status === 'failed'));
    assert.equal(firstResult(await analyze([text], { generate: false })).state, 'idle');
  } finally {
    db.exec('DROP TRIGGER reject_analysis');
  }
  replies.push(selection, elaboration);
  assert.equal(firstResult(await analyze([text])).state, 'ready');
});

test('feedback belongs to the exact analysis revision and keeps the founder comment', async t => {
  const { analyze, path, replies } = await setup(t);
  const text = paragraph(22);
  replies.push(selection, elaboration);
  const first = firstResult(await analyze([text]));
  const identity = { analysisId: first.analysisId, noteId: 'note-1' };
  const read = target => request(path + '/note-feedback/read', target);
  const save = (target, vote, comment = '') => request(path + '/note-feedback',
    { ...target, vote, comment }, { method: 'PUT' });

  assert.deepEqual((await read(identity)).body, { vote: null, comment: '' });
  assert.deepEqual((await save(identity, 'down', '只复述了原文。')).body, {
    vote: 'down', comment: '只复述了原文。',
  });
  assert.equal((await save(identity, 'up', 'unexpected')).status, 400);
  assert.equal((await read(identity)).body.comment, '只复述了原文。');
  assert.equal((await save({ ...identity, noteId: 'note-2' }, 'down')).status, 404);
  assert.equal((await request('/api/books/sample/note-feedback/read', identity)).status, 404);

  replies.push(selection, elaboration);
  const revised = firstResult(await analyze([text], { refresh: true }));
  assert.notEqual(revised.analysisId, first.analysisId);
  assert.deepEqual((await read({ ...identity, analysisId: revised.analysisId })).body, { vote: null, comment: '' });
  assert.deepEqual((await save(identity, 'up')).body, { vote: 'up', comment: '' });
  assert.deepEqual((await save(identity, null)).body, { vote: null, comment: '' });
});

test('cached page notes accept feedback only for the stored explanation and location', async t => {
  const { path, replies } = await setup(t);
  const { cfi, quote } = paragraph(24).anchors[0];
  const pageStart = 'epubcfi(/6/2!/4/24/1:0)';
  const pageEnd = 'epubcfi(/6/2!/4/24/1:22)';
  replies.push([{ id: 0, text: 'A cached explanation.' }]);
  const generated = await request(path + '/supplements', {
    start: pageStart, end: pageEnd, candidates: [{ id: 0, cfi, quote }], generate: true,
  });
  assert.equal(generated.status, 200);
  const identity = { pageStart, pageEnd, cfi, text: generated.body.items[0].text };
  const save = target => request(path + '/note-feedback',
    { ...target, vote: 'down', comment: 'A founder note.' }, { method: 'PUT' });
  assert.equal((await save({ ...identity, text: 'Wrong explanation.' })).status, 404);
  assert.equal((await save(identity)).status, 200);
  assert.deepEqual((await request(path + '/note-feedback/read', identity)).body,
    { vote: 'down', comment: 'A founder note.' });
});

test('chat feedback stores a durable answer snapshot and uses the same identity on reopen', async t => {
  const { path } = await setup(t);
  const answerId = createHash('sha256').update('stable-chat-answer').digest('hex');
  const snapshot = {
    type: 'fish-chat',
    chapterLabel: '第一章',
    cfi: 'epubcfi(/6/2!/4/24/1:0)',
    sourceSentence: 'The town forbade fire.',
    anchorText: 'forbade fire',
    question: 'What does this detail mean?',
    answerText: 'It establishes the local rule before the conflict.',
    answerVersion: 'fish-chat-v1',
  };
  const target = { answerId, snapshot };
  const saved = await request(path + '/note-feedback',
    { ...target, vote: 'up', comment: '' }, { method: 'PUT' });
  assert.deepEqual(saved.body, { vote: 'up', comment: '' });
  assert.deepEqual((await request(path + '/note-feedback/read', { answerId })).body,
    { vote: 'up', comment: '' });

  const db = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  t.after(() => db.close());
  const row = db.prepare(`SELECT snapshot_json, analysis_id, note_id
    FROM note_feedback WHERE book_id = ? AND note_id = ?`).get(path.split('/').at(-1), answerId);
  assert.equal(row.analysis_id, null);
  assert.equal(row.note_id, answerId);
  const stored = JSON.parse(row.snapshot_json);
  assert.equal(stored.sourceSentence, snapshot.sourceSentence);
  assert.equal(stored.answerText, snapshot.answerText);
  assert.equal(stored.question, snapshot.question);
});

test('reader preferences affect only explanation prompts and invalidate old explanations', async t => {
  const { replies, inputs, analyze } = await setup(t);
  const initial = await request('/api/reader-profile', undefined, { method: 'GET' });
  assert.equal(initial.body.surveyStatus, 'unanswered');
  const saved = await request('/api/reader-profile', {
    languageDepth: 'professional',
    companionPreference: '耐心举例，语气直接。',
    surveyStatus: 'completed',
    version: initial.body.version,
  }, { method: 'PUT' });
  assert.equal(saved.body.languageDepth, 'professional');

  const source = paragraph(260);
  replies.push(selection, elaboration);
  const first = firstResult(await analyze([source]));
  assert.equal(first.state, 'ready');
  assert.doesNotMatch(inputs[0], /耐心举例/);
  assert.match(inputs[1], /适度专业的讲解/);
  assert.match(inputs[1], /耐心举例，语气直接/);

  const revised = await request('/api/reader-profile', {
    languageDepth: 'academic',
    companionPreference: '启发提问。',
    surveyStatus: 'completed',
    version: saved.body.version,
  }, { method: 'PUT' });
  assert.equal(revised.body.languageDepth, 'academic');
  replies.push(selection, elaboration);
  const second = firstResult(await analyze([source]));
  assert.notEqual(second.analysisId, first.analysisId);
  assert.equal(inputs.length, 4);
  assert.match(inputs[3], /学术严谨的讲解/);
  assert.match(inputs[3], /启发提问/);
});

test('legacy page explanations use the current reader preference in their cache identity', async t => {
  const { replies, inputs, path } = await setup(t);
  const paragraphValue = paragraph(270);
  const payload = {
    start: 'epubcfi(/6/2!/4/270/1:0)',
    end: 'epubcfi(/6/2!/4/270/1:48)',
    candidates: [{ id: 0, cfi: paragraphValue.anchors[1].cfi, quote: paragraphValue.anchors[1].quote }],
    generate: true,
  };
  replies.push([{ id: 0, text: '第一版偏好解释。' }]);
  const first = await request(path + '/supplements', payload);
  assert.equal(first.body.items[0].text, '第一版偏好解释。');
  const current = await request('/api/reader-profile', undefined, { method: 'GET' });
  await request('/api/reader-profile', {
    languageDepth: 'plain',
    companionPreference: '更短、更直白。',
    surveyStatus: 'completed',
    version: current.body.version,
  }, { method: 'PUT' });
  replies.push([{ id: 0, text: '第二版偏好解释。' }]);
  const second = await request(path + '/supplements', payload);
  assert.equal(second.body.items[0].text, '第二版偏好解释。');
  assert.equal(inputs.length, 2);
  assert.match(inputs[1], /通俗易懂的讲解/);
  assert.match(inputs[1], /更短、更直白/);
});
