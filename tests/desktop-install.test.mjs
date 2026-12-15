import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { once } from 'node:events';
import { configureDesktop, isLocal, origin, privateServer } from '../desktop/runtime.mjs';
import { readerFile, serverFiles } from '../desktop/package-files.mjs';

test('desktop packaging selects only application code, the sample and vendored reader assets', () => {
  for (const path of [
    'app/assets/cover-ink.png', 'app/assets/shelf-whale.png',
    'app/sample.epub', 'app/sample-notes.json', 'app/index.html', 'app/reader.js', 'app/formats/pdf.js',
    'app/vendor/foliate/vendor/zip.js', 'app/vendor/pdfjs/cmaps/UniGB-UTF16-H.bcmap',
  ]) assert.ok(readerFile(path), path);
  for (const path of [
    '.env', 'data/easy2read.sqlite', 'app/private.epub', 'app/.env', 'app/secret.json', 'app/secret.pem',
    'app/assets/private.png', 'hosted/server.mjs', 'catalog/index.json', 'logs/activity.jsonl', 'app/vendor/test.js',
  ]) assert.ok(!readerFile(path) && !serverFiles.includes(path), path);
});

test('desktop ignores inherited model and storage settings, including Windows case variations', () => {
  const env = {
    EASY2READ_DATA_DIR: 'private', EASY2READ_MODEL_URL: 'https://invalid.test',
    Easy2read_model_key: 'fake', EASY2READ_CATALOG_ASSETS: 'private', PATH: 'current',
  };
  configureDesktop('profile', env);
  assert.deepEqual(env, {
    EASY2READ_DATA_DIR: join('profile', 'data'), EASY2READ_LOG_DIR: join('profile', 'logs'), PATH: 'current',
  });
});

test('desktop only authorizes in-app requests and same-origin navigation', async t => {
  assert.ok(isLocal(origin + '/api/model-settings'));
  for (const url of ['file:///etc/', 'https://example.org/', 'blob:' + origin + '/book',
    'http://localhost:12439/', origin + '@example.org', 'http://127.0.0.1:12437/', 'about:blank']) {
    assert.equal(isLocal(url), false, url);
  }
  const server = privateServer((req, res) => res.end(JSON.stringify(req.headers)), 'fake-session');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/model-settings';
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url, { headers: { 'X-Joyfin-Session': 'wrong' } })).status, 403);
  const response = await fetch(url, { headers: { 'X-Joyfin-Session': 'fake-session' } });
  assert.equal(response.status, 200);
  assert.ok(!('x-joyfin-session' in await response.json()));
});

test('desktop model probes and generation require a personal key even for custom services', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'joyfin-desktop-'));
  const oldEnv = { ...process.env };
  configureDesktop(profile);
  process.versions.electron = 'test';
  process.env.EASY2READ_MODEL_KEY = 'ignored-test-key';
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    closeDatabase();
    delete process.versions.electron;
    for (const key of Object.keys(process.env)) if (/^EASY2READ_/i.test(key)) delete process.env[key];
    Object.assign(process.env, oldEnv);
    await rm(profile, { recursive: true, force: true });
  });
  const { handleRequest, closeDatabase } = await import('../server.mjs');
  const server = createServer((req, res) => handleRequest(req, res, server.address().port));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const { version } = await (await fetch(base + '/api/health')).json();
  const settings = '/api/model-settings';
  const defaults = await (await fetch(base + settings)).json();
  assert.deepEqual(defaults, {
    url: 'https://api.deepseek.com/chat/completions', name: 'deepseek-flash', protocol: 'chat', hasKey: false,
  });
  const send = (path, value, method = 'POST') => fetch(base + path, {
    method, headers: { origin: base, 'Content-Type': 'application/json', 'X-Easy2Read-Build': version },
    body: JSON.stringify(value),
  });
  const custom = { url: base + '/custom', name: 'local-test', apiKey: '', clearKey: false };
  assert.equal((await send(settings + '/test', custom)).status, 400);
  assert.equal((await (await send(settings, { ...custom, apiKey: 'fake-key' }, 'PUT')).json()).hasKey, true);
  assert.equal((await (await send(settings, { ...custom, clearKey: true }, 'PUT')).json()).hasKey, false);
  const reply = await send('/api/books/sample/fish-chat', { message: '读一下' });
  assert.equal(reply.status, 503);
  assert.equal((await reply.json()).code, 'model_unconfigured');
});
