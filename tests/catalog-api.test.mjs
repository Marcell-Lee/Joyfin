import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

const testRoot = await mkdtemp(join(tmpdir(), 'easy2read-catalog-api-'));
const catalogDir = join(testRoot, 'catalog');
const assetsDir = join(testRoot, 'assets');
const dataDir = join(testRoot, 'data');
const bytes = await readFile(new URL('../app/sample.epub', import.meta.url));
const id = createHash('sha256').update(bytes).digest('hex');
const englishOriginal = { title: '测试公版书', description: '一次跨越两座城市的旅程' };
const missingId = 'a'.repeat(64);
const placeholderBytes = Buffer.concat([bytes, Buffer.from([0])]);
const placeholderId = createHash('sha256').update(placeholderBytes).digest('hex');
await mkdir(join(catalogDir), { recursive: true });
await mkdir(join(assetsDir, 'books'), { recursive: true });
await mkdir(join(assetsDir, 'covers'), { recursive: true });
await writeFile(join(assetsDir, 'books', `${id}.epub`), bytes);
await writeFile(join(assetsDir, 'books', `${placeholderId}.epub`), placeholderBytes);
await writeFile(join(assetsDir, 'covers', `${id}.png`), Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=',
  'base64',
));
await writeFile(join(assetsDir, 'covers', `${placeholderId}.png`),
  await readFile(join(assetsDir, 'covers', `${id}.png`)));
const snapshot = {
  owner: 'JINGBODAI',
  repo: 'ChineseClassicaPublicBooks',
  commit: 'd7f74662e9fd2ca4f604efa71b9edc89f666e0bc',
  tree: '509a748f0bb50d0660ce67c6d2a6573c5aba2135',
  sourceUrl: 'https://github.com/JINGBODAI/ChineseClassicaPublicBooks',
  readmeUrl: 'https://github.com/JINGBODAI/ChineseClassicaPublicBooks/blob/d7f74662e9fd2ca4f604efa71b9edc89f666e0bc/README.md',
};
await writeFile(join(catalogDir, 'index.json'), JSON.stringify({
  schemaVersion: 1,
  snapshot,
  counts: { total: 3, available: 2, covers: 2 },
  books: [{
    id,
    sourceId: 'gutenberg:1',
    sourcePath: '历史/测试.epub',
    sourceBlob: 'b'.repeat(40),
    size: bytes.length,
    sha256: id,
    title: '测试公版书',
    authors: ['测试作者'],
    aliases: ['测试别名'],
    category: '历史与地理',
    dynasty: '汉',
    languages: ['en'],
    coverAvailable: true,
    coverPath: `covers/${id}.png`,
    bookPath: `books/${id}.epub`,
    availability: 'available',
    formatVersion: '3.0',
  }, {
    id: missingId,
    sourcePath: '缺失/缺书.epub',
    sourceBlob: 'c'.repeat(40),
    size: 1,
    title: '缺资源',
    authors: [],
    aliases: [],
    category: '其他',
    dynasty: '',
    coverAvailable: false,
    coverPath: null,
    bookPath: `books/${missingId}.epub`,
    availability: 'available',
  }, {
    id: placeholderId,
    sourcePath: '占位封面.epub',
    size: placeholderBytes.length,
    title: '书名占位图',
    authors: ['测试作者'],
    bookPath: `books/${placeholderId}.epub`,
    coverAvailable: true,
    coverPath: `covers/${placeholderId}.png`,
    availability: 'available',
  }],
}));
await writeFile(join(catalogDir, 'placeholder-covers.json'), JSON.stringify([placeholderId]));
await writeFile(join(catalogDir, 'english-originals.json'), JSON.stringify({
  'gutenberg:1': englishOriginal.description,
}));
await writeFile(join(catalogDir, 'popularity.json'), JSON.stringify({
  schemaVersion: 1,
  books: [{ rank: 1, id }],
}));

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = dataDir;
process.env.EASY2READ_LOG_DIR = join(dataDir, 'logs');
process.env.EASY2READ_CATALOG_DIR = catalogDir;
process.env.EASY2READ_CATALOG_ASSETS = assetsDir;

const { handleRequest } = await import('../server.mjs');

async function request(path, payload, {
  method = payload === undefined ? 'GET' : 'POST',
  type = 'application/json',
  headers = {},
} = {}) {
  const requestBytes = payload === undefined ? Buffer.alloc(0) :
    Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const req = Object.assign(Readable.from([requestBytes]), {
    url: path,
    method,
    headers: {
      host: '127.0.0.1:12437',
      origin: 'http://127.0.0.1:12437',
      ...(payload !== undefined && { 'content-type': type }),
      ...headers,
    },
  });
  const chunks = [];
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  const finished = new Promise(resolve => res.once('finish', resolve));
  res.setHeader = (name, value) => { res.headers = { ...res.headers, [name]: value }; };
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status;
    res.headers = { ...res.headers, ...headers };
  };
  await handleRequest(req, res);
  await finished;
  return {
    status: res.statusCode,
    headers: res.headers,
    bytes: Buffer.concat(chunks),
    body: () => JSON.parse(Buffer.concat(chunks)),
  };
}

test('catalog lists metadata and serves genuine covers without sending the EPUB', async () => {
  const listed = await request('/api/catalog');
  assert.equal(listed.status, 200);
  assert.equal(listed.body().count, 3);
  assert.equal(listed.body().books[0].title, '测试公版书');
  assert.equal(listed.body().books[0].popularityRank, 1);
  assert.equal(listed.body().books[0].language, 'en');
  assert.deepEqual(listed.body().books[0].englishOriginal, englishOriginal);
  assert.equal(listed.body().books[0].coverUrl, `/api/catalog/${id}/cover`);
  assert.equal(listed.body().books[0].bookPath, undefined);
  const unavailable = listed.body().books.find(book => book.id === missingId);
  assert.equal(unavailable.availability, 'unavailable');
  assert.equal(unavailable.availabilityReason, 'resource_missing_or_changed');
  const preview = await request(`/api/catalog/${id}/file`);
  assert.equal(preview.status, 200);
  assert.match(preview.headers['Content-Type'], /^application\/epub\+zip/);
  assert.deepEqual(preview.bytes, bytes);
  assert.equal((await request('/api/books')).body().some(book => book.id === id), false);
  assert.equal((await request(`/api/catalog/${'f'.repeat(64)}/file`)).status, 404);
  const cover = await request(`/api/catalog/${id}/cover`);
  assert.equal(cover.status, 200);
  assert.match(cover.headers['Content-Type'], /^image\/png/);
  assert.ok(cover.bytes.length > 0);
  assert.equal((await request(`/api/catalog/${'f'.repeat(64)}/cover`)).status, 404);
});

test('an audited placeholder is unavailable for display even when its image file exists', async () => {
  const catalog = (await request('/api/catalog')).body();
  const record = catalog.books.find(book => book.id === placeholderId);
  assert.equal(record.coverAvailable, false);
  assert.equal(record.coverUrl, null);
  assert.equal(record.englishOriginal, undefined);
  assert.equal(catalog.counts.cover, 1);
  assert.equal((await request(`/api/catalog/${placeholderId}/cover`)).status, 404);
  assert.equal((await request(`/api/catalog/${placeholderId}/add`, {})).status, 201);
  const shelf = (await request('/api/books')).body();
  assert.deepEqual(shelf.find(book => book.id === placeholderId).catalogCover, {
    title: '书名占位图',
    author: '测试作者',
    url: null,
  });
});

test('adding a catalog book is idempotent, offline and preserves reading state', async () => {
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    throw new Error('catalog add must not use the network');
  };
  try {
    const attempts = await Promise.all([
      request(`/api/catalog/${id}/add`, {}),
      request(`/api/catalog/${id}/add`, {}),
    ]);
    assert.deepEqual(attempts.map(result => result.status).sort(), [200, 201]);
    const first = attempts.find(result => result.status === 201);
    assert.equal(first.status, 201);
    assert.equal(first.body().book.id, id);
    assert.equal(first.body().book.title, '测试公版书');
    assert.deepEqual(first.body().book.englishOriginal, englishOriginal);
    assert.equal(first.body().book.catalogCover.url, `/api/catalog/${id}/cover`);

    await request(`/api/books/${id}/location`, { location: 'epubcfi(/6/2!/4/2)', progress: 0.42 }, { method: 'PUT' });
    const manual = await request('/api/books', bytes, {
      type: 'application/epub+zip',
      headers: { 'x-book-title': '不应覆盖已入架书名' },
    });
    assert.equal(manual.body().book?.title ?? manual.body().title, '测试公版书');
    const second = await request(`/api/catalog/${id}/add`, {});
    assert.equal(second.status, 200);
    assert.equal(second.body().created, false);
    assert.deepEqual(second.body().book.englishOriginal, englishOriginal);
    const books = await request('/api/books');
    const record = books.body().find(book => book.id === id);
    assert.equal(record.progress, 0.42);
    assert.deepEqual(record.englishOriginal, englishOriginal);
    assert.equal(record.catalogSourceType, 'transhuo');
    const catalogBook = (await request('/api/catalog')).body().books.find(book => book.id === id);
    assert.deepEqual(record.catalogCover, {
      title: catalogBook.title,
      author: catalogBook.authors.join('、'),
      url: catalogBook.coverUrl,
    });
    assert.equal(books.body().filter(book => book.id === id).length, 1);
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('repeated concurrent add requests keep one shelf entry and unavailable files fail clearly', async () => {
  const output = await Promise.all([
    request(`/api/catalog/${id}/add`, {}),
    request(`/api/catalog/${id}/add`, {}),
  ]);
  assert.deepEqual(output.map(result => result.status).sort(), [200, 200]);
  const missing = await request(`/api/catalog/${missingId}/add`, {});
  assert.equal(missing.status, 409);
  assert.match(missing.body().error, /不可用/);
  assert.equal((await request(`/api/catalog/${'b'.repeat(64)}/add`, {})).status, 404);
});
