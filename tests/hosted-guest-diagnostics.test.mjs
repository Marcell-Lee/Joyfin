import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHostedModelGenerator } from '../hosted/model-generator.mjs';
import { createHostedServer } from '../hosted/server.mjs';

test('guest generation diagnoses rejected and incomplete batches without logging source or upstream content', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inkfin-guest-diagnostics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bookId = 'a'.repeat(64);
  const buildId = 'test-build';
  const quote = 'PRIVATE_SOURCE_QUOTE';
  const chapter = 53;
  const chapters = Array.from({ length: chapter + 1 }, (_, index) => index === chapter ? quote : null);
  await mkdir(join(dir, 'books'));
  await writeFile(join(dir, 'build.json'), JSON.stringify({ buildId, guestReading: true, hostedApi: true, publicBookId: bookId }));
  await writeFile(join(dir, 'books', 'guest-source.json'), JSON.stringify({ bookId, chapters }));
  const responses = [Response.json({ message: 'PRIVATE_UPSTREAM_BODY' }, { status: 429, headers: { 'Retry-After': '7' } }),
    Response.json({ choices: [{ finish_reason: 'length', message: { content: 'PRIVATE_GENERATED_TEXT' } }] })];
  const generate = createHostedModelGenerator({
    url: 'https://opencode.ai/inference/go/openai/v1/chat/completions', name: 'deepseek-v4.1-flash', apiKey: 'PRIVATE_API_KEY',
    fetchImpl: async () => responses.shift(),
  });
  const warning = t.mock.method(console, 'warn', () => {});
  const server = createHostedServer({ publicDir: dir, generate });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const submit = () => fetch(`${origin}/api/insights/generate`, {
    method: 'POST', headers: { Origin: origin, 'X-Easy2Read-Build': buildId },
    body: JSON.stringify({ bookId, kind: 'sentence-supplements', payload: {
      targets: [{ id: 'item', cfi: 'epubcfi(/6/108[PRIVATE_ASSERTION]!/4/2,/1:0,/1:18)', text: quote }],
    } }),
  });
  const rateLimit = await submit();
  assert.equal(rateLimit.status, 502);
  assert.equal(rateLimit.headers.get('Retry-After'), '7');
  assert.equal((await rateLimit.json()).code, 'guest_model_upstream');
  const incomplete = await submit();
  assert.equal(incomplete.status, 502);
  assert.equal((await incomplete.json()).code, 'guest_model_incomplete');

  const warnings = warning.mock.calls.map(({ arguments: [, entry] }) => entry);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0].batchId, /^[0-9a-f]{12}$/);
  assert.equal(warnings[0].batchId, warnings[1].batchId);
  assert.equal(warnings[0].sectionIndex, chapter);
  assert.equal(warnings[0].batchSize, 1);
  assert.equal(warnings[0].upstreamStatus, 429);
  assert.equal(warnings[0].code, 'guest_model_upstream');
  assert.equal(warnings[1].code, 'guest_model_incomplete');
  assert.equal(warnings[0].requestId, rateLimit.headers.get('X-Easy2Read-Request-Id'));
  assert.equal(warnings[1].requestId, incomplete.headers.get('X-Easy2Read-Request-Id'));
  assert.notEqual(warnings[0].requestId, warnings[1].requestId);
  assert.doesNotMatch(JSON.stringify(warning.mock.calls.map(call => call.arguments)), /PRIVATE_/);
});

test('a timeout while reading a successful upstream response remains retryable', async () => {
  const controller = new AbortController();
  const generate = createHostedModelGenerator({
    url: 'https://opencode.ai/inference/go/openai/v1/chat/completions', name: 'deepseek-v4.1-flash', apiKey: 'fake-key',
    fetchImpl: async () => ({
      ok: true,
      json: async () => {
        controller.abort(new DOMException('Timed out', 'TimeoutError'));
        controller.signal.throwIfAborted();
      },
    }),
  });
  await assert.rejects(generate({ kind: 'sentence-supplements', payload: { targets: [] }, guest: true,
    signal: controller.signal }), { status: 504, code: 'guest_model_timeout' });
});
