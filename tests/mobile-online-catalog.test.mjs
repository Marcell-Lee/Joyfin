import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { publicApiRequest, publicGuestFetch } from '../app/public-account.js';

const epub = await readFile('app/sample.epub');
const id = createHash('sha256').update(epub).digest('hex');
const book = { id, title: '在线样书', authors: ['作者甲', '作者乙'], publicReadable: true,
  fileUrl: './books/' + id + '.epub', coverUrl: './covers/' + id + '.jpg' };
const config = { harmonyOS: true, mobileInstall: true, guestReading: true, booksUrl: './api/books.json', catalogUrl: './api/catalog.json' };
const request = (path, method = 'GET') => publicApiRequest(path, { method }, config);

// Exercise the production storage and routing code with a minimal in-memory
// IndexedDB store, including the bytes stored by installed WebViews.
function installStore(t) {
  const values = new Map();
  const store = {
    get(key) {
      const req = { result: values.get(key) };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    put(value, key) { values.set(key, value); },
  };
  globalThis.indexedDB = { open() {
    const req = { result: { transaction() {
      const tx = { objectStore: () => store };
      setImmediate(() => tx.oncomplete());
      return tx;
    } } };
    queueMicrotask(() => req.onsuccess());
    return req;
  } };
  globalThis.location = new URL('https://joyfin.invalid/index.html');
  globalThis.EASY2READ_PUBLIC_CONFIG = config;
  t.after(() => {
    delete globalThis.indexedDB;
    delete globalThis.location;
    delete globalThis.EASY2READ_PUBLIC_CONFIG;
  });
  return values;
}

test('mobile downloads only on add, retries failures, and keeps shelf, covers and EPUB local offline', async t => {
  const values = installStore(t);
  const calls = [];
  let failing = true;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === config.booksUrl) return Response.json([{ id: 'sample' }]);
    calls.push(String(url));
    if (failing) return new Response('', { status: 503 });
    if (String(url).endsWith('/api/catalog.json')) return Response.json({ books: [book] });
    return new Response(epub);
  });
  const getFile = () => publicGuestFetch('/api/books/' + id + '/file', {}, config, fetch);
  assert.deepEqual(await request('/api/books'), [{ id: 'sample' }]);
  assert.equal((await getFile()).status, 404);
  assert.equal(calls.length, 0);
  await assert.rejects(request('/api/catalog'));
  failing = false;
  const catalog = await request('/api/catalog');
  assert.equal(catalog.online, true);
  assert.equal(catalog.books[0].id, id);
  assert.deepEqual(calls, Array(2).fill('https://joyfin.invalid/online/api/catalog.json'));
  const add = () => request('/api/catalog/' + id + '/add', 'POST');
  failing = true;
  await assert.rejects(add());
  assert.deepEqual(await request('/api/books'), [{ id: 'sample' }]);
  failing = false;
  const [first, second] = await Promise.all([add(), add()]);
  assert.equal(first.book.id, id);
  assert.equal(second.book.id, id);
  assert.equal(first.book.author, '作者甲、作者乙');
  assert.deepEqual(calls.slice(2), Array(2).fill('https://joyfin.invalid/online/books/' + id + '.epub'));
  assert.ok(values.get('import-file:' + id).bytes instanceof ArrayBuffer);
  failing = true;
  const before = calls.length;
  const local = (await request('/api/books')).find(entry => entry.id === id);
  assert.equal(local.bookSource, 'catalog');
  assert.equal(local.guestImportedBook, true);
  assert.equal(local.fileUrl, undefined);
  assert.equal(local.catalogCover, undefined);
  assert.deepEqual(Buffer.from(await (await getFile()).arrayBuffer()), epub);
  values.get('book:' + id).position = { progress: 0.43 };
  const duplicate = await add();
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.book.progress, 0.43);
  assert.equal(calls.length, before);
  await assert.rejects(request('/api/catalog'));
});
