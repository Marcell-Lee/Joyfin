import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { configureDesktop } from '../desktop/runtime.mjs';
import { readerFile } from '../desktop/package-files.mjs';

for (const mode of ['source', 'desktop']) test(mode + ' opens the remote catalog on demand and keeps a verified local copy offline', async t => {
  assert.ok(readerFile('app/online-catalog.js'));
  const profile = await mkdtemp(join(tmpdir(), 'joyfin-catalog-desktop-'));
  configureDesktop(profile);
  if (mode === 'desktop') process.versions.electron = 'test';
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const id = createHash('sha256').update(epub).digest('hex');
  const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=', 'base64');
  const book = {
    id, title: '测试书城', authors: ['测试作者'], availability: 'available',
    publicReadable: true, fileUrl: './books/' + id + '.epub', coverAvailable: true,
    coverUrl: './covers/' + id + '.png', size: epub.length,
  };
  let offline = true;
  let corrupt = true;
  const remote = [];
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = new Request(url, options);
    remote.push(request);
    if (offline) throw new Error('offline');
    const path = new URL(request.url).pathname;
    if (path === '/api/catalog.json') return Response.json({ books: [book] });
    if (path === '/covers/' + id + '.png') return new Response(cover, { headers: { 'Content-Type': 'image/png' } });
    if (path === '/books/' + id + '.epub') return new Response(corrupt ? cover : epub,
      { headers: { 'Content-Type': 'application/epub+zip' } });
    throw new Error('Unexpected request');
  });
  let { handleRequest } = await import('../server.mjs?' + mode);
  const server = createServer((req, res) => handleRequest(req, res, server.address().port));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { version } = await (await localFetch(origin + '/api/health')).json();
  const send = (path, method = 'GET') => localFetch(origin + path, {
    method, headers: { origin, 'X-Easy2Read-Build': version, 'X-Joyfin-Session': 'local-only' },
  });
  const shelf = async () => (await send('/api/books')).json();
  const add = () => send('/api/catalog/' + id + '/add', 'POST');
  assert.equal((await shelf()).length, 1);
  assert.equal(remote.length, 0);
  assert.equal((await send('/api/catalog')).status, 503);
  offline = false;
  const catalog = await (await send('/api/catalog')).json();
  assert.equal(catalog.online, true);
  assert.equal(catalog.books[0].coverUrl, '/api/catalog/' + id + '/cover');
  assert.deepEqual(Buffer.from(await (await send(catalog.books[0].coverUrl)).arrayBuffer()), cover);
  assert.equal(remote.some(req => req.url.endsWith('.epub')), false);
  assert.equal((await add()).ok, false);
  assert.equal((await shelf()).length, 1);
  corrupt = false;
  const added = await Promise.all([add(), add()]);
  assert.deepEqual(added.map(reply => reply.status).sort(), [200, 201]);
  assert.equal(remote.filter(req => req.url.endsWith('.epub')).length, 2);
  for (const req of remote) {
    assert.equal(new URL(req.url).origin, 'https://joyfin.jiale888.online');
    assert.equal(req.headers.has('x-joyfin-session'), false);
    assert.equal(req.headers.has('authorization'), false);
  }
  offline = true;
  const count = remote.length;
  ({ handleRequest } = await import('../server.mjs?offline-restart=' + mode));
  const saved = (await shelf()).find(b => b.id === id);
  assert.equal(saved.author, '测试作者');
  assert.equal(saved.bookSource, 'catalog');
  assert.deepEqual(Buffer.from(await (await send('/api/books/' + id + '/file')).arrayBuffer()), epub);
  const deletion = await send('/api/books/' + id, 'DELETE');
  assert.equal((await deletion.json()).deleted.bookSource, 'catalog');
  assert.equal((await shelf()).length, 1);
  assert.equal(remote.length, count);
});
