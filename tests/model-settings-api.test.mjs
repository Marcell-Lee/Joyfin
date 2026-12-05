import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const directory = await mkdtemp(join(tmpdir(), 'easy2read-settings-api-'));
Object.assign(process.env, {
  EASY2READ_DATA_DIR: directory,
  EASY2READ_LOG_DIR: join(directory, 'logs'),
  EASY2READ_MODEL_URL: ' ',
  EASY2READ_MODEL_NAME: ' ',
  EASY2READ_MODEL_KEY: ' ',
});
const { handleRequest } = await import('../server.mjs');
const path = '/api/model-settings';
const defaults = {
  url: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
  name: 'deepseek-v4.1-flash',
  hasKey: false,
};

async function request(method = 'GET', value, origin = 'http://127.0.0.1:4173', url = path) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(value ?? {}))]), {
    url, method,
    headers: { host: '127.0.0.1:4173', origin, 'content-type': 'application/json' },
  });
  const chunks = [];
  const res = new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); } });
  res.setHeader = () => {};
  res.writeHead = status => { res.statusCode = status; };
  await handleRequest(req, res, 4173);
  return { status: res.statusCode, data: JSON.parse(Buffer.concat(chunks)) };
}

test('model settings save, persist, protect credentials and reject foreign origins', async t => {
  await t.test('new installation returns OpenCode Go defaults', async () => {
    assert.deepEqual(await request(), { status: 200, data: defaults });
  });
  const payload = { url: defaults.url, name: 'saved-model', apiKey: 'test-only-key', clearKey: false };
  await t.test('saving and reading returns key presence without the key', async () => {
    const expected = { status: 200, data: { url: defaults.url, name: payload.name, hasKey: true } };
    assert.deepEqual(await request('PUT', payload), expected);
    assert.deepEqual(await request(), expected);
    assert.deepEqual(await request('PUT', { ...payload, apiKey: '' }), expected);
  });
  await t.test('a fresh process reads the saved configuration', () => {
    const script = `
      import assert from 'node:assert/strict';
      import { Readable, Writable } from 'node:stream';
      const {handleRequest} = await import(${JSON.stringify(new URL('../server.mjs', import.meta.url).href)});
      const request = Object.assign(Readable.from([]), {
        url:'/api/model-settings', method:'GET', headers:{host:'127.0.0.1:4173'}
      });
      const chunks=[];
      const response = new Writable({write(chunk, _, done){ chunks.push(chunk); done(); }});
      response.setHeader=()=>{};
      response.writeHead=status=>assert.equal(status,200);
      await handleRequest(request,response,4173);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks)),{
        url:'https://opencode.ai/inference/go/openai/v1/chat/completions',name:'saved-model',hasKey:true
      });
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-'], {
      input: script, env: process.env, encoding: 'utf8', timeout: 10_000, windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
  });
  await t.test('foreign origins cannot modify the configuration', async () => {
    assert.equal((await request('PUT', { ...payload, name: 'unexpected' }, 'https://foreign.invalid')).status, 403);
    assert.equal((await request()).data.name, 'saved-model');
  });
  await t.test('changing endpoint cannot forward an old key to a new provider', async () => {
    const changed = { ...payload, url: 'http://127.0.0.1:9999/v1/chat/completions', apiKey: '' };
    assert.deepEqual(await request('PUT', changed), {
      status: 200, data: { url: changed.url, name: payload.name, hasKey: false },
    });
  });
  await t.test('a saved key can be explicitly cleared', async () => {
    await request('PUT', payload);
    const result = await request('PUT', { ...payload, apiKey: '', clearKey: true });
    assert.equal(result.status, 200);
    assert.equal(result.data.hasKey, false);
  });
});

test('connection test uses the draft and leaves the saved model and key intact', async t => {
  const saved = {
    url: 'https://api.deepseek.com/chat/completions',
    name: 'saved-model',
    apiKey: 'saved-test-key',
    clearKey: false,
  };
  await request('PUT', saved);
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
  }));
  const draft = { ...saved, name: 'draft-model', apiKey: 'draft-test-key' };
  const probe = '/api/model-settings/test';
  const origin = 'http://127.0.0.1:4173';
  assert.deepEqual(await request('POST', draft, origin, probe), { status: 200, data: { ok: true } });
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, 'https://api.deepseek.com/responses');
  assert.equal(options.headers.Authorization, 'Bearer draft-test-key');
  assert.equal(JSON.parse(options.body).model, draft.name);
  assert.equal((await request()).data.name, saved.name);
  await request('POST', { ...saved, apiKey: '' }, origin, probe);
  assert.equal(upstream.mock.calls[1].arguments[1].headers.Authorization, 'Bearer saved-test-key');
  assert.equal((await request('POST', { ...draft, apiKey: '', clearKey: true }, origin, probe)).status, 400);
  upstream.mock.mockImplementation(async () => new Response(null, { status: 401 }));
  const failure = await request('POST', draft, origin, probe);
  assert.equal(failure.status, 502);
  assert.match(failure.data.error, /API 密钥/);
});

test('OpenCode Go connection uses the Responses API and required headers', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
  }));
  const origin = 'http://127.0.0.1:4173';
  const draft = { ...defaults, apiKey: 'oc_sk_test_key', clearKey: false };
  assert.deepEqual(await request('POST', draft, origin, '/api/model-settings/test'), {
    status: 200, data: { ok: true },
  });
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, 'https://opencode.ai/inference/go/openai/v1/responses');
  assert.equal(options.headers.Authorization, 'Bearer oc_sk_test_key');
  assert.equal(options.headers['User-Agent'], 'Inkfin/0.1');
  assert.match(options.headers['x-opencode-session'], /^ses_[a-f0-9]{32}$/);
  assert.equal(JSON.parse(options.body).model, defaults.name);
});

test('the chosen template drives both connection tests and reading requests', async t => {
  const chat = { ...defaults, protocol: 'chat', apiKey: 'test-template-key', clearKey: false };
  const responses = {
    ...chat,
    protocol: 'responses',
    url: 'https://opencode.ai/inference/go/openai/v1/responses',
    apiKey: '',
  };
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(options.headers.Authorization, 'Bearer test-template-key');
    if (url === chat.url) {
      assert.ok(Array.isArray(body.messages));
      assert.equal(body.input, undefined);
      return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
    }
    assert.equal(url, responses.url);
    assert.ok(body.input);
    assert.equal(body.messages, undefined);
    return Response.json({ status: 'completed', output_text: 'OK' });
  });
  for (const draft of [chat, responses]) {
    const { url, name, protocol } = draft;
    assert.equal((await request('POST', draft, undefined, '/api/model-settings/test')).status, 200);
    assert.deepEqual(await request('PUT', draft), { status: 200, data: { url, name, protocol, hasKey: true } });
    assert.deepEqual((await request()).data, { url, name, protocol, hasKey: true });
    assert.equal((await request('POST', { message: '换个例子呢？' }, undefined, '/api/books/sample/fish-chat')).data.reply, 'OK');
  }
  assert.deepEqual(upstream.mock.calls.map(call => call.arguments[0]), [chat.url, chat.url, responses.url, responses.url]);

  const invalid = await request('PUT', { ...responses, protocol: 'unsupported' });
  assert.equal(invalid.status, 400);
  assert.equal((await request()).data.protocol, 'responses');
  for (const url of ['https://opencode.ai/inference/go/other', 'https://api.deepseek.com/responses']) {
    assert.equal((await request('PUT', { ...responses, url })).data.hasKey, false);
    await request('PUT', chat);
  }
});

test('the exact old DeepSeek default migrates to OpenCode without forwarding its key', () => {
  const migrationDirectory = mkdtempSync(join(tmpdir(), 'easy2read-model-migration-'));
  const database = new DatabaseSync(join(migrationDirectory, 'easy2read.sqlite'));
  database.exec(`CREATE TABLE model_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), url TEXT NOT NULL,
    name TEXT NOT NULL, api_key TEXT NOT NULL
  )`);
  database.prepare('INSERT INTO model_settings VALUES (1, ?, ?, ?)').run(
    'https://api.deepseek.com/chat/completions', 'deepseek-flash', 'old-deepseek-key',
  );
  database.close();
  const script = `
    import assert from 'node:assert/strict';
    import { Readable, Writable } from 'node:stream';
    const {handleRequest} = await import(${JSON.stringify(new URL('../server.mjs', import.meta.url).href)});
    const request = Object.assign(Readable.from([]), {
      url:'/api/model-settings', method:'GET', headers:{host:'127.0.0.1:4173'}
    });
    const chunks=[];
    const response = new Writable({write(chunk, _, done){ chunks.push(chunk); done(); }});
    response.setHeader=()=>{};
    response.writeHead=status=>assert.equal(status,200);
    await handleRequest(request,response,4173);
    const value = JSON.parse(Buffer.concat(chunks));
    assert.equal(value.url, ${JSON.stringify(defaults.url)});
    assert.equal(value.name, ${JSON.stringify(defaults.name)});
    assert.equal(value.hasKey, false);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: script,
    env: { ...process.env, EASY2READ_DATA_DIR: migrationDirectory, EASY2READ_LOG_DIR: join(migrationDirectory, 'logs') },
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  const selected = new DatabaseSync(join(migrationDirectory, 'easy2read.sqlite'));
  selected.prepare('UPDATE model_settings SET url = ?, name = ?, api_key = ? WHERE id = 1').run(
    'https://api.deepseek.com/chat/completions', 'deepseek-flash', 'deliberately-selected-key',
  );
  selected.close();
  const secondScript = `
    import assert from 'node:assert/strict';
    import { Readable, Writable } from 'node:stream';
    const {handleRequest} = await import(${JSON.stringify(new URL('../server.mjs', import.meta.url).href)});
    const request = Object.assign(Readable.from([]), {
      url:'/api/model-settings', method:'GET', headers:{host:'127.0.0.1:4173'}
    });
    const chunks=[];
    const response = new Writable({write(chunk, _, done){ chunks.push(chunk); done(); }});
    response.setHeader=()=>{};
    response.writeHead=status=>assert.equal(status,200);
    await handleRequest(request,response,4173);
    const value = JSON.parse(Buffer.concat(chunks));
    assert.equal(value.url, 'https://api.deepseek.com/chat/completions');
    assert.equal(value.name, 'deepseek-flash');
    assert.equal(value.hasKey, true);
  `;
  const second = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: secondScript,
    env: { ...process.env, EASY2READ_DATA_DIR: migrationDirectory, EASY2READ_LOG_DIR: join(migrationDirectory, 'logs') },
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  assert.equal(second.status, 0, second.stderr);
});

test('fish chat validates turns, uses preview settings and returns retryable model errors', async t => {
  const endpoint = '/api/books/sample/fish-chat';
  const post = body => request('POST', body, undefined, endpoint);
  const payload = { message: '换个例子呢？', quote: '原文', explanation: '已有解读',
    cfi: 'epubcfi(/6/2!/4/2/1:0,/1:2)',
    history: [{ role: 'user', content: '上一句' }, { role: 'assistant', content: '上一条回复' }] };
  await request('PUT', { ...defaults, apiKey: '', clearKey: true });
  assert.equal((await post(payload)).data.code, 'model_unconfigured');
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '可以。' }, finish_reason: 'stop' }],
  }));
  await request('PUT', { url: defaults.url, name: 'fake', apiKey: 'fake-test-key', clearKey: false });
  assert.equal((await post({ ...payload, history: [{ role: 'system', content: '非法角色' }] })).status, 400);
  assert.equal((await post({ ...payload, message: 'a'.repeat(2001) })).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  const reply = await post(payload);
  assert.equal(reply.status, 200);
  assert.equal(reply.data.reply, '可以。');
  assert.match(reply.data.answerId, /^[a-f0-9]{64}$/);
  const messages = JSON.parse(upstream.mock.calls[0].arguments[1].body).messages;
  assert.deepEqual(messages.slice(-3), [...payload.history, { role: 'user', content: payload.message }]);
  assert.match(messages[1].content, /已有解读/);
  const firstSession = upstream.mock.calls[0].arguments[1].headers['x-opencode-session'];
  const followup = await post({
    ...payload,
    message: '再换个例子呢？',
    history: [
      ...payload.history,
      { role: 'user', content: payload.message },
      { role: 'assistant', content: reply.data.reply },
    ],
  });
  assert.equal(followup.status, 200);
  assert.equal(upstream.mock.calls[1].arguments[1].headers['x-opencode-session'], firstSession);
  const differentLocation = await post({
    ...payload,
    cfi: 'epubcfi(/6/4!/4/2/1:0,/1:2)',
  });
  assert.equal(differentLocation.status, 200);
  assert.notEqual(upstream.mock.calls[2].arguments[1].headers['x-opencode-session'], firstSession);
  upstream.mock.mockImplementation(async () => { throw new DOMException('timeout', 'TimeoutError'); });
  assert.equal((await post(payload)).status, 504);
});

test('about Joyfin chat sends only the product question and its conversation history', async t => {
  await request('PUT', { ...defaults, protocol: 'chat', apiKey: 'fake-test-key', clearKey: false });
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '打开阅读外观。' }, finish_reason: 'stop' }],
  }));
  const post = body => request('POST', body, undefined, '/api/books/sample/fish-chat');
  const payload = { scope: 'about-joyfin', message: '怎么调字号？', history: [{ role: 'user', content: '我在用鱼悦读' }] };
  assert.equal((await post({ ...payload, quote: '无关正文' })).status, 400);
  assert.equal((await post(payload)).status, 200);
  assert.equal(upstream.mock.callCount(), 1);
  const messages = JSON.parse(upstream.mock.calls[0].arguments[1].body).messages;
  assert.match(messages[0].content, /鱼悦读.*大鱼/);
  assert.deepEqual(messages.slice(1), [...payload.history, { role: 'user', content: payload.message }]);
});

test('fish chat forwards full ordered references and ignores an unrelated selected passage', async t => {
  await request('PUT', { url: defaults.url, name: 'fake', apiKey: 'fake-test-key', clearKey: false });
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '第一段和第二段可以对照。' }, finish_reason: 'stop' }],
  }));
  const references = [
    { id: 'message-B', role: 'assistant', text: '完整的解读。'.repeat(250),
      quote: '第二段原文', cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)' },
    { id: 'message-A', role: 'user', text: '我之前的问题\n再补充一行。' },
  ];
  const history = [{ role: 'assistant', content: '上一轮回复' }];
  const payload = { message: '两者有什么区别？', references, history, quote: '不相关的第三段', explanation: '不相关的解读' };
  const context = '/api/books/sample/fish-chat';
  const post = body => request('POST', body, undefined, context);
  const invalidReferences = [
    null,
    [{ ...references[0], role: 'system' }],
    [{ ...references[0], id: '' }],
    [{ ...references[0], id: 'a'.repeat(257) }],
    [{ ...references[0], cfi: 'not-a-cfi' }],
    [{ ...references[0], text: 'a'.repeat(2401) }],
    [{ ...references[0], quote: 'a'.repeat(1201) }],
    [references[0], references[0]],
    Array.from({ length: 9 }, (_, i) => ({ ...references[1], id: String(i) })),
    Array.from({ length: 8 }, (_, i) => ({ ...references[1], id: String(i), text: 'a'.repeat(1201), quote: 'b'.repeat(50) })),
  ];
  for (const invalid of invalidReferences) {
    const result = await post({ ...payload, references: invalid });
    assert.equal(result.status, 400);
    assert.match(result.data.error, /引用/);
  }
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await post(payload)).status, 200);
  const messages = JSON.parse(upstream.mock.calls[0].arguments[1].body).messages;
  assert.match(messages[0].content, /防剧透/);
  assert.match(messages[0].content, /本轮有明确引用/);
  const material = JSON.parse(messages[1].content);
  assert.deepEqual(material.引用, references);
  assert.equal(material.所选原文, undefined);
  assert.equal(material.已有解读, undefined);
  assert.deepEqual(messages.slice(2), [...history, { role: 'user', content: payload.message }]);
});

test('fish chat forwards a selected original and its context as reference material', async t => {
  await request('PUT', { url: defaults.url, name: 'fake', apiKey: 'fake-test-key', clearKey: false });
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '这里是在交代前因。' }, finish_reason: 'stop' }],
  }));
  const reference = {
    id: 'original', role: 'source', text: '真假难辨', quote: '真假难辨',
    cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:4)', contextText: '他想了很久，才发现真假难辨。',
  };
  const send = references => request('POST', { message: '为什么这样说？', references }, undefined, '/api/books/sample/fish-chat');
  assert.equal((await send([{ ...reference, cfi: undefined }])).status, 400);
  assert.equal((await send([{ ...reference, quote: '另一句' }])).status, 400);
  assert.equal((await send([{ ...reference, contextText: '字'.repeat(1201) }])).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await send([reference])).status, 200);
  const messages = JSON.parse(upstream.mock.calls[0].arguments[1].body).messages;
  assert.deepEqual(JSON.parse(messages[1].content).引用, [reference]);
  assert.ok(messages.slice(1).every(message => message.role === 'user'));
});
