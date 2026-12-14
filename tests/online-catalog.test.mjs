import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadOnlineCatalog, downloadCatalogBook, downloadCatalogCover } from '../app/online-catalog.js';

const epub = await readFile('app/sample.epub');
const id = createHash('sha256').update(epub).digest('hex');
const item = { id, title: '示例', whaleReadingCoverage: { coveredPages: 99, totalPages: 754 }, authors: ['示例作者'], publicReadable: true, fileUrl: './books/' + id + '.epub',
  coverUrl: './covers/' + id + '.jpg' };
const host = 'https://joyfin.jiale888.online';

test('online catalog only loads metadata and rejects foreign or forged resources', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    if (url === host + '/api/catalog.json') return Response.json({ books: [
      { ...item, fileUrl: 'https://example.com/evil.epub' }, { ...item, publicReadable: false }, item, item,
    ] });
    return new Response(epub);
  });
  const {books} = await loadOnlineCatalog();
  assert.equal(books.length, 1);
  assert.equal(books[0].whaleReadingCoverage, undefined);
  assert.equal(books[0].coverUrl, host + '/covers/' + id + '.jpg');
  assert.equal(calls.length, 1);
  assert.deepEqual(Buffer.from(await downloadCatalogBook(books[0])), epub);
  await assert.rejects(downloadCatalogCover({ ...item, coverUrl: 'https://evil.com/cover.jpg' }));
  assert.equal(calls.length, 2);
});

test('catalog fails closed on network errors and checksum mismatch, retries cleanly', async t => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++attempts === 1) return new Response('busy', {status:503});
    if (attempts === 2) return Response.json({ books: [{...item, coverUrl:'https://evil.com/c.png'}] });
    return new Response('PK\x03\x04broken');
  });
  await assert.rejects(loadOnlineCatalog());
  const { books } = await loadOnlineCatalog();
  assert.equal(books[0].coverAvailable, false);
  await assert.rejects(downloadCatalogBook(books[0]), /校验/);
});

test('Capacitor uses native HTTP for catalog and decodes binary EPUB', async t => {
  t.after(() => { delete globalThis.Capacitor; delete globalThis.EASY2READ_PUBLIC_CONFIG; });
  globalThis.EASY2READ_PUBLIC_CONFIG = { mobileInstall: true };
  globalThis.Capacitor = {Plugins:{CapacitorHttp:{ async request(opts) {
    assert.equal(opts.disableRedirects, true);
    assert.equal(opts.method, 'GET');
    assert.ok(opts.url.startsWith(host + '/'));
    const data = opts.url.endsWith('.json') ? Buffer.from(JSON.stringify({books:[item]})) : epub;
    return {status:200, data:opts.responseType === 'json' ? JSON.parse(data) : data.toString('base64')};
  }}}};
  const { books } = await loadOnlineCatalog();
  assert.deepEqual(Buffer.from(await downloadCatalogBook(books[0])), epub);
});
