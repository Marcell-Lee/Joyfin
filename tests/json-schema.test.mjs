import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-json-schema-'));
process.env.EASY2READ_LOG_DIR = join(process.env.EASY2READ_DATA_DIR, 'logs');
process.env.EASY2READ_MODEL_URL = 'https://api.deepseek.com/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'deepseek-flash';
process.env.EASY2READ_MODEL_KEY = 'test-only-key';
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
  const res = new Writable({
    write(chunk, _encoding, done) { chunks.push(chunk); done(); },
  });
  res.setHeader = () => {};
  res.writeHead = status => { res.statusCode = status; };
  await handleRequest(req, res);
  return { status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) };
}

function responsesPayload(content, {
  status = 'completed',
  usage = { input_tokens: 321, output_tokens: 123, total_tokens: 444 },
} = {}) {
  return {
    ok: true,
    json: async () => ({
      object: 'response',
      status,
      output: content === undefined ? [] : [{
        type: 'message',
        content: [{ type: 'output_text', text: content }],
      }],
      usage,
    }),
  };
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

test('DeepSeek paragraph analysis uses Responses JSON schemas and preserves trace usage', async t => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, { type: 'application/epub+zip' });
  assert.equal(imported.status, 201);
  const path = '/api/books/' + imported.body.id;
  await request(path + '/settings',
    { generateBackground: false, useBackground: false, spoilerFree: false }, { method: 'PUT' });

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (body.text?.format?.name === 'paragraph_candidates') {
      return responsesPayload(JSON.stringify({ candidates: [candidate], insufficient: false }));
    }
    if (body.text?.format?.name === 'paragraph_decisions') {
      return responsesPayload(JSON.stringify({
        decisions: [{
          candidateId: 0,
          decision: 'keep',
          explanation: 'The mayor violates the prohibition immediately after it is stated.',
          reason: '',
          relatedCandidateIds: [],
        }],
      }));
    }
    assert.fail('unexpected schema: ' + body.text?.format?.name);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await request(path + '/paragraph-supplements', {
    paragraphs: [paragraph(221)], generate: true, chapter: 'Chapter One',
  });
  assert.equal(response.status, 200);
  const result = response.body.paragraphs[0];
  assert.equal(result.state, 'ready');
  assert.equal(result.items.length, 1);

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url, 'https://api.deepseek.com/responses');
    assert.equal(call.body.input[0].role, 'system');
    assert.equal(call.body.input[1].role, 'user');
    assert.equal(call.body.text.format.type, 'json_schema');
    assert.equal(call.body.temperature, 0);
    assert.equal(call.body.max_output_tokens, 8000);
    assert.deepEqual(call.body.reasoning, { effort: 'none' });
    assert.equal(call.body.messages, undefined);
  }
  const candidateSchema = calls[0].body.text.format.schema;
  assert.equal(calls[0].body.text.format.name, 'paragraph_candidates');
  assert.equal(candidateSchema.additionalProperties, false);
  assert.deepEqual(candidateSchema.required, ['candidates', 'insufficient']);
  assert.deepEqual(candidateSchema.properties.candidates.items.required,
    ['ruleId', 'passage', 'evidenceAnchorIds', 'assessment']);
  assert.deepEqual(candidateSchema.properties.candidates.items.properties.assessment.required,
    ['obstacle', 'bridge', 'basis', 'gain', 'exampleHint']);
  assert.deepEqual(candidateSchema.properties.candidates.items.properties.passage.required,
    ['anchorId', 'quote']);
  assert.equal(candidateSchema.properties.candidates.items.properties.passage.additionalProperties, false);

  const decisionSchema = calls[1].body.text.format.schema;
  assert.equal(calls[1].body.text.format.name, 'paragraph_decisions');
  assert.equal(decisionSchema.additionalProperties, false);
  assert.deepEqual(decisionSchema.required, ['decisions']);
  assert.deepEqual(decisionSchema.properties.decisions.items.properties.decision.enum, ['keep', 'discard']);

  const detail = await request('/api/ai-traces/' + result.traceId, undefined, { method: 'GET' });
  assert.equal(detail.status, 200);
  const callsResponse = await request('/api/ai-calls?bookId=' + imported.body.id, undefined, { method: 'GET' });
  assert.equal(callsResponse.status, 200);
  assert.ok(callsResponse.body.runs.length >= 2);
  assert.ok(callsResponse.body.runs.every(call => call.totalTokens === 444));
});

test('DeepSeek connection test uses Responses API without accepting incomplete output', async t => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  let status = 'completed';
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return responsesPayload(status === 'completed' ? 'OK' : 'partial', {
      status,
      usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const model = {
    url: 'https://api.deepseek.com/chat/completions',
    name: 'deepseek-flash',
    apiKey: 'draft-test-key',
    clearKey: false,
  };
  const probe = await request('/api/model-settings/test', model);
  assert.deepEqual(probe, { status: 200, body: { ok: true } });
  assert.equal(calls[0].url, 'https://api.deepseek.com/responses');
  assert.equal(calls[0].body.input, 'Reply with OK.');
  assert.equal(calls[0].body.max_output_tokens, 16);
  assert.deepEqual(calls[0].body.reasoning, { effort: 'none' });

  status = 'incomplete';
  const incomplete = await request('/api/model-settings/test', model);
  assert.equal(incomplete.status, 502);
  assert.match(incomplete.body.error, /没有返回可用的文本回复/);
});

test('DeepSeek import analysis uses its JSON schema through Responses', async t => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    return responsesPayload(JSON.stringify({
      title: 'Visible Title',
      author: '',
      titleEvidence: 'Title: Visible Title',
      authorEvidence: '',
      type: 'narrative',
      reason: 'Events drive the text.',
      background: 'A short narrative.',
    }));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await request('/api/import-analysis', {
    title: '',
    author: '',
    head: 'Title: Visible Title',
    tail: 'The end.',
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.title, 'Visible Title');
  assert.equal(response.body.type, 'narrative');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.com/responses');
  assert.equal(calls[0].body.text.format.type, 'json_schema');
  assert.equal(calls[0].body.text.format.name, 'import_analysis');
  assert.equal(calls[0].body.text.format.schema.additionalProperties, false);
  assert.deepEqual(calls[0].body.text.format.schema.properties.type.enum,
    ['narrative', 'science', 'paper', 'reference', 'other', 'unknown']);
});

test('an incomplete Responses result cannot cache or apply a partial candidate', async t => {
  const epub = Buffer.concat([await readFile(new URL('../app/sample.epub', import.meta.url)), Buffer.from([251])]);
  const imported = await request('/api/books', epub, { type: 'application/epub+zip' });
  assert.equal(imported.status, 201);
  const path = '/api/books/' + imported.body.id;
  await request(path + '/settings',
    { generateBackground: false, useBackground: false, spoilerFree: false }, { method: 'PUT' });

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (body.text?.format?.name === 'paragraph_candidates') {
      const content = JSON.stringify({ candidates: [candidate], insufficient: false });
      return calls.length === 1
        ? responsesPayload(content, { status: 'incomplete' })
        : responsesPayload(content);
    }
    if (body.text?.format?.name === 'paragraph_decisions') {
      return responsesPayload(JSON.stringify({
        decisions: [{
          candidateId: 0,
          decision: 'keep',
          explanation: 'The mayor violates the prohibition immediately after it is stated.',
          reason: '',
          relatedCandidateIds: [],
        }],
      }));
    }
    assert.fail('unexpected schema: ' + body.text?.format?.name);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const payload = {
    paragraphs: [paragraph(223)], generate: true, chapter: 'Chapter One',
  };
  const incomplete = await request(path + '/paragraph-supplements', payload);
  assert.equal(incomplete.status, 200);
  assert.equal(incomplete.body.paragraphs[0].state, 'failed');
  assert.deepEqual(incomplete.body.paragraphs[0].items, []);

  const recovered = await request(path + '/paragraph-supplements', payload);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.paragraphs[0].state, 'ready');
  assert.equal(recovered.body.paragraphs[0].items.length, 1);
  assert.equal(calls.length, 3);
});
