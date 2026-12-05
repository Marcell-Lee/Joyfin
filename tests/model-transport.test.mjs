import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const secret = 'fixture-model-private-key';
const data = await mkdtemp(join(tmpdir(), 'easy2read-model-transport-'));
Object.assign(process.env, {
  EASY2READ_DATA_DIR: data,
  EASY2READ_LOG_DIR: join(data, 'logs'),
  EASY2READ_MODEL_URL: 'https://test.invalid/chat/completions',
  EASY2READ_MODEL_NAME: 'test',
  EASY2READ_MODEL_KEY: secret,
});
const { handleRequest } = await import('../server.mjs');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

function stop(server) {
  return new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

test('model traces distinguish request failures, damaged response bodies and HTTP errors', async t => {
  const provider = createServer((req, res) => {
    req.on('end', () => {
      if (req.url === '/reset') {
        req.socket.destroy();
      } else if (req.url === '/truncated') {
        res.writeHead(200, {
          'content-type': 'application/json', 'content-length': '500',
          'request-id': 'req-truncated-123',
        });
        res.write('{"partial":');
        setTimeout(() => res.destroy(), 50);
      } else if (req.url === '/rate-limit') {
        res.writeHead(429, { 'x-request-id': 'req-test-123' });
        res.end('private provider response: ' + secret);
      } else if (req.url === '/unsafe-request-id') {
        res.writeHead(429, { 'x-request-id': 'req-' + secret, 'request-id': 'arbitrary message' });
        res.end('private provider response');
      } else if (req.url === '/invalid-json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"private provider response":');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      }
    });
    req.resume();
  });
  const upstream = await listen(provider);
  t.after(() => stop(provider));

  const app = createServer((req, res) => handleRequest(req, res, app.address().port));
  const base = await listen(app);
  t.after(() => stop(app));

  const database = new DatabaseSync(join(data, 'easy2read.sqlite'), { readOnly: true });
  t.after(() => database.close());
  const findModelSpan = database.prepare(
    "SELECT id, status, error_json, output_json FROM ai_trace_spans WHERE run_id = ? AND name = '模型调用'",
  );

  async function send(url, method, payload, type = 'application/json') {
    const response = await fetch(base + url, {
      method,
      headers: { origin: base, 'content-type': type },
      body: Buffer.isBuffer(payload) ? payload : JSON.stringify(payload),
    });
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify(body));
    return body;
  }

  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await send('/api/books', 'POST', epub, 'application/epub+zip');
  const path = '/api/books/' + imported.id;
  await send(path + '/settings', 'PUT', {
    generateBackground: false, useBackground: false, spoilerFree: false,
  });

  let position = 100;
  async function failure(url) {
    await send('/api/model-settings', 'PUT', { url, name: 'test', apiKey: secret, clearKey: false });
    const text = 'Selected sentence for transport diagnostics.';
    const prefix = 'epubcfi(/6/2!/4/' + (position += 2);
    const cfi = prefix + ',/1:0,/1:' + text.length + ')';
    const result = await send(path + '/sentence-supplements', 'POST', {
      targets: [{
        id: cfi, text, cfi, paragraphCfi: prefix + ')',
        anchors: [{ id: 0, cfi, quote: text }], preceding: [], readOnly: false,
      }],
      generate: true, spoilerFree: false,
    });
    assert.equal(result.state, 'failed');
    const span = findModelSpan.get(result.sentences[0].traceId);
    assert.equal(span?.status, 'failed');
    const error = JSON.parse(span.error_json);
    assert.ok(Object.keys(error).every(key => [
      'reason', 'stage', 'responseHeadersReceived', 'providerStatus',
      'errorName', 'causeCode', 'providerRequestId',
    ].includes(key)));
    assert.ok(!span.error_json.includes(secret));
    assert.ok(!span.error_json.includes(text));
    assert.ok(!span.error_json.includes('private provider response'));
    const detail = await send('/api/ai-traces/' + result.sentences[0].traceId + '/spans/' + span.id, 'GET');
    assert.deepEqual(detail.error, error);
    return { error, output: span.output_json };
  }

  await t.test('a refused connection records the socket error before headers', async () => {
    const closed = createServer();
    const closedURL = await listen(closed);
    await stop(closed);
    const { error, output } = await failure(closedURL + '/refused');
    assert.deepEqual(error, {
      reason: 'transport_error', stage: 'request', responseHeadersReceived: false,
      errorName: 'TypeError', causeCode: 'ECONNREFUSED',
    });
    assert.equal(output, null);
  });

  await t.test('a reset after sending the request records an interrupted socket before headers', async () => {
    const { error, output } = await failure(upstream + '/reset');
    assert.equal(error.reason, 'transport_error');
    assert.equal(error.stage, 'request');
    assert.equal(error.responseHeadersReceived, false);
    assert.equal(error.providerStatus, undefined);
    assert.match(error.causeCode, /^(?:UND_ERR_SOCKET|ECONNRESET)$/);
    assert.equal(output, null);
  });

  await t.test('a connection lost during the response body keeps the HTTP status and request ID', async () => {
    const { error, output } = await failure(upstream + '/truncated');
    assert.equal(error.reason, 'response_body_error');
    assert.equal(error.stage, 'response_body');
    assert.equal(error.responseHeadersReceived, true);
    assert.equal(error.providerStatus, 200);
    assert.equal(error.providerRequestId, 'req-truncated-123');
    assert.match(error.causeCode, /^(?:UND_ERR_SOCKET|ECONNRESET|UND_ERR_RES_CONTENT_LENGTH_MISMATCH)$/);
    assert.equal(output, null);
  });

  await t.test('a rate limit records HTTP 429 and a safe upstream request ID', async () => {
    const { error, output } = await failure(upstream + '/rate-limit');
    assert.deepEqual(error, {
      reason: 'provider_http', stage: 'response_headers', responseHeadersReceived: true,
      providerStatus: 429, errorName: 'Error', providerRequestId: 'req-test-123',
    });
    assert.equal(output, null);
  });

  await t.test('opaque IDs containing the API key and arbitrary header messages are both omitted', async () => {
    const { error, output } = await failure(upstream + '/unsafe-request-id');
    assert.equal(error.providerStatus, 429);
    assert.equal(error.providerRequestId, undefined);
    assert.equal(output, null);
  });

  await t.test('invalid JSON and invalid model content retain their distinct reasons and phases', async () => {
    const { error: invalidJson } = await failure(upstream + '/invalid-json');
    assert.equal(invalidJson.reason, 'invalid_json');
    assert.equal(invalidJson.stage, 'response_body');
    assert.equal(invalidJson.errorName, 'SyntaxError');
    assert.equal(invalidJson.providerStatus, 200);
    const { error: invalidResponse } = await failure(upstream + '/invalid-model-content');
    assert.equal(invalidResponse.reason, 'invalid_response');
    assert.equal(invalidResponse.stage, 'response_validation');
    assert.equal(invalidResponse.providerStatus, 200);
  });
});
