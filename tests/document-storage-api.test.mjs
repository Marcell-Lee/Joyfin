import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import test from 'node:test';
import { makePdf } from './fixtures/pdf.mjs';

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-document-formats-'));
process.env.EASY2READ_LOG_DIR = join(process.env.EASY2READ_DATA_DIR, 'logs');
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test';
process.env.EASY2READ_MODEL_KEY = 'test-key';

const legacyId = 'b'.repeat(64);
const legacyDb = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
legacyDb.exec(`
  CREATE TABLE books (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL,
    location TEXT, progress REAL NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0
  );
`);
legacyDb.prepare('INSERT INTO books (id, title, author) VALUES (?, ?, ?)')
  .run(legacyId, 'Legacy EPUB', 'Author');
legacyDb.close();

const { handleRequest } = await import('../server.mjs');

async function request(path, payload, {
  method = payload === undefined ? 'GET' : 'POST',
  type,
  headers = {},
} = {}) {
  const bytes = payload === undefined ? Buffer.alloc(0) :
    Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const req = Object.assign(Readable.from([bytes]), {
    url: path,
    method,
    headers: {
      host: '127.0.0.1:12437',
      origin: 'http://127.0.0.1:12437',
      ...(type && { 'content-type': type }),
      ...headers,
    },
  });
  const chunks = [];
  const res = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  res.setHeader = () => {};
  res.writeHead = (status, responseHeaders = {}) => {
    res.statusCode = status;
    res.responseHeaders = responseHeaders;
  };
  const responseFinished = finished(res);
  await handleRequest(req, res);
  await responseFinished;
  const body = Buffer.concat(chunks);
  return {
    status: res.statusCode,
    headers: res.responseHeaders,
    bytes: body,
    json: () => JSON.parse(body),
  };
}

function fakeMobi() {
  const bytes = Buffer.alloc(200);
  bytes.write('BOOKMOBI', 60, 'ascii');
  bytes.writeUInt16BE(1, 76);
  bytes.writeUInt32BE(100, 78);
  bytes.write('MOBI', 116, 'ascii');
  bytes.writeUInt32BE(8, 136);
  bytes.write('test mobi payload', 160, 'utf8');
  return bytes;
}

test('old book rows migrate to EPUB format fields', async () => {
  const response = await request('/api/books');
  assert.equal(response.status, 200);
  const books = response.json();
  const legacy = books.find(book => book.id === legacyId);
  assert.deepEqual({
    format: legacy.format,
    format_version: legacy.format_version,
    media_type: legacy.media_type,
    storage_ext: legacy.storage_ext,
  }, {
    format: 'epub',
    format_version: null,
    media_type: 'application/epub+zip',
    storage_ext: 'epub',
  });
  const sample = books.find(book => book.id === 'sample');
  assert.equal(sample.format, 'epub');
  assert.equal(sample.format_version, '3.0');
});

test('EPUB import keeps the existing API behavior and exposes format metadata', async () => {
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const imported = await request('/api/books', epub, { type: 'application/epub+zip' });
  assert.equal(imported.status, 201);
  const record = imported.json();
  assert.equal(record.format, 'epub');
  assert.equal(record.format_version, '3.0');
  assert.equal(record.media_type, 'application/epub+zip');
  assert.equal(record.storage_ext, 'epub');

  const file = await request(`/api/books/${record.id}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers['Content-Type'], 'application/epub+zip');
  assert.deepEqual(file.bytes, epub);
});

test('MOBI import stores the detected format and serves the correct media type', async () => {
  const mobi = fakeMobi();
  const imported = await request('/api/books', mobi, {
    type: 'application/vnd.amazon.ebook',
    headers: {
      'x-document-format': 'mobi', 'x-document-version': 'kf8', 'x-document-extension': '.azw3',
    },
  });
  assert.equal(imported.status, 201);
  const record = imported.json();
  assert.equal(record.format, 'mobi');
  assert.equal(record.format_version, 'kf8');
  assert.equal(record.media_type, 'application/vnd.amazon.ebook');
  assert.equal(record.storage_ext, 'azw3');

  const file = await request(`/api/books/${record.id}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers['Content-Type'], 'application/vnd.amazon.ebook');
  assert.deepEqual(file.bytes, mobi);
});

test('content sniffing rejects spoofed MIME, versions and damaged PDF', async () => {
  const spoofed = await request('/api/books', fakeMobi(), {
    type: 'application/epub+zip',
    headers: { 'x-document-format': 'epub', 'x-document-version': '3.0' },
  });
  assert.equal(spoofed.status, 400);

  const wrongVersion = await request('/api/books', fakeMobi(), {
    type: 'application/x-mobipocket-ebook',
    headers: { 'x-document-format': 'mobi', 'x-document-version': '3.0' },
  });
  assert.equal(wrongVersion.status, 400);

  const wrongExtension = await request('/api/books', fakeMobi(), {
    type: 'application/x-mobipocket-ebook',
    headers: { 'x-document-format': 'mobi', 'x-document-version': 'kf8', 'x-document-extension': '.epub' },
  });
  assert.equal(wrongExtension.status, 400);

  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const wrongEpubVersion = await request('/api/books', epub, {
    type: 'application/epub+zip',
    headers: { 'x-document-format': 'epub', 'x-document-version': '2.0' },
  });
  assert.equal(wrongEpubVersion.status, 400);

  const pdf = await request('/api/books', Buffer.from('%PDF-1.7\n'), {
    type: 'application/pdf',
    headers: { 'x-document-format': 'pdf' },
  });
  assert.equal(pdf.status, 400);
  assert.match(pdf.json().error, /PDF/);
});

test('PDF imports directly, saves reading preferences and deduplicates by bytes', async () => {
  const bytes = makePdf(['First PDF page.', 'Second PDF page.']);
  const options = {
    type: 'application/pdf',
    headers: {
      'x-document-format': 'pdf', 'x-document-version': '1.7', 'x-document-extension': '.pdf',
      'x-book-title': 'Book in PDF', 'x-book-type': 'paper', 'x-spoiler-free': 'false',
    },
  };
  const imported = await request('/api/books', bytes, options);
  assert.equal(imported.status, 201, imported.bytes.toString());
  const record = imported.json();
  assert.equal(record.format, 'pdf');
  assert.equal(record.format_version, '1.7');
  assert.equal(record.media_type, 'application/pdf');
  assert.equal(record.storage_ext, 'pdf');
  assert.equal(record.spoilerFree, false);

  const file = await request(`/api/books/${record.id}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers['Content-Type'], 'application/pdf');
  assert.deepEqual(file.bytes, bytes);

  const repeated = await request('/api/books', bytes, options);
  assert.equal(repeated.json().id, record.id);
  assert.equal(repeated.json().alreadyImported, true);
  assert.equal((await request('/api/books')).json().filter(book => book.format === 'pdf').length, 1);
});

test('PDF module and worker are served as JavaScript', async () => {
  for (const path of ['/formats/pdf.js', '/vendor/pdfjs/pdf.mjs', '/vendor/pdfjs/pdf.worker.mjs']) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers['Content-Type'], /javascript/);
  }
});

test('manual import keeps the reviewed type and spoiler preference without inventing a background', async () => {
  const data = Buffer.concat([await readFile(new URL('../app/sample.epub', import.meta.url)),Buffer.from('manual')]);
  const headers = { 'x-import-mode':'manual', 'x-book-title':encodeURIComponent('自选文章'),
    'x-book-type':'paper', 'x-spoiler-free':'false' };
  const upload = overrides => request('/api/books', data, { type:'application/epub+zip', headers:{...headers,...overrides} });
  assert.equal((await upload({'x-book-type':'invalid'})).status, 400);
  assert.equal((await upload({'x-import-draft':'invalid'})).status, 400);
  const result = await upload({});
  assert.equal(result.status, 201);
  const settings = (await request('/api/books/' + result.json().id + '/settings')).json();
  assert.equal(settings.type, 'paper');
  assert.equal(settings.spoilerFree, false);
  assert.ok(!settings.background);
  assert.equal((await upload({})).json().alreadyImported, true);
});
