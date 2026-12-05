import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import test from 'node:test';

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-personal-annotations-'));
process.env.EASY2READ_LOG_DIR = join(process.env.EASY2READ_DATA_DIR, 'logs');
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test';
process.env.EASY2READ_MODEL_KEY = 'test-key';

const legacyBook = 'a'.repeat(64);
const migrationBook = 'b'.repeat(64);
const migrationNote = 'c'.repeat(64);
const rangeCfi = 'epubcfi(/6/2!/4/2,/1:0,/1:8)';
const legacyDb = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
legacyDb.exec('PRAGMA foreign_keys = ON');
legacyDb.exec(`
  CREATE TABLE books (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL,
    location TEXT, progress REAL NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE personal_annotations (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id),
    range_cfi TEXT NOT NULL,
    section_index INTEGER NOT NULL,
    chapter_label TEXT NOT NULL DEFAULT '',
    quote TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(book_id, range_cfi)
  );
`);
legacyDb.prepare('INSERT INTO books (id, title, author) VALUES (?, ?, ?)')
  .run(legacyBook, '旧书', '作者');
legacyDb.prepare('INSERT INTO books (id, title, author) VALUES (?, ?, ?)')
  .run(migrationBook, '有旧笔记的书', '作者');
legacyDb.prepare(`INSERT INTO personal_annotations
  (id, book_id, range_cfi, section_index, quote, body, created_at, updated_at)
  VALUES (?, ?, ?, 0, '旧摘录', '旧笔记', 1, 1)`).run(migrationNote, migrationBook, rangeCfi);
legacyDb.close();

const { handleRequest } = await import('../server.mjs');

async function request(path, payload, { method = payload === undefined ? 'GET' : 'POST' } = {}) {
  const bytes = payload === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(payload));
  const req = Object.assign(Readable.from([bytes]), {
    url: path,
    method,
    headers: {
      host: '127.0.0.1:12437',
      origin: 'http://127.0.0.1:12437',
      ...(payload !== undefined && { 'content-type': 'application/json' }),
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
  res.writeHead = status => { res.statusCode = status; };
  const done = finished(res);
  await handleRequest(req, res);
  await done;
  return { status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) };
}

const annotationId = '1'.repeat(64);
const secondId = '2'.repeat(64);

function annotation(overrides = {}) {
  return {
    id: annotationId,
    rangeCfi,
    sectionIndex: 2,
    chapterLabel: '第二章',
    quote: '原文摘录',
    body: '',
    ...overrides,
  };
}

test('migrating an existing annotation preserves the note without exposing removed tags', async () => {
  const db = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  const columns = db.prepare('PRAGMA table_info(personal_annotations)').all().map(row => row.name);
  assert.deepEqual(columns, [
    'id', 'book_id', 'range_cfi', 'section_index', 'chapter_label', 'quote', 'body',
    'revision', 'created_at', 'updated_at', 'tags_json',
  ]);
  const books = db.prepare('SELECT id FROM books ORDER BY id').all();
  assert.ok(books.some(book => book.id === legacyBook));
  db.close();
  const result = await request(`/api/books/${migrationBook}/annotations/${migrationNote}`);
  assert.equal(result.status, 200);
  assert.equal(result.body.annotation.body, '旧笔记');
  assert.equal(Object.hasOwn(result.body.annotation, 'tags'), false);
});

test('creating is idempotent by id and by range, and supports pure underlines', async () => {
  const created = await request('/api/books/sample/annotations', annotation());
  assert.equal(created.status, 201);
  assert.equal(created.body.annotation.body, '');
  assert.equal(Object.hasOwn(created.body.annotation, 'tags'), false);
  assert.equal(created.body.annotation.revision, 1);

  const retry = await request('/api/books/sample/annotations', annotation());
  assert.equal(retry.status, 200);
  assert.equal(retry.body.annotation.id, annotationId);

  const sameRange = await request('/api/books/sample/annotations', annotation({
    id: secondId,
    body: '这段先不保存',
  }));
  assert.equal(sameRange.status, 200);
  assert.equal(sameRange.body.annotation.id, annotationId);

  const list = await request('/api/books/sample/annotations');
  assert.equal(list.status, 200);
  assert.equal(list.body.annotations.length, 1);
  assert.equal(list.body.annotations[0].rangeCfi, rangeCfi);
});

test('annotations are isolated by book and can be filtered by section', async () => {
  const secondBook = await request(`/api/books/${legacyBook}/annotations`, annotation({
    id: secondId,
    sectionIndex: 7,
    chapterLabel: '第七章',
    quote: '另一本原文',
    body: '另一本书的批注',
  }));
  assert.equal(secondBook.status, 201);

  const sample = await request('/api/books/sample/annotations?sectionIndex=2');
  assert.equal(sample.status, 200);
  assert.deepEqual(sample.body.annotations.map(item => item.id), [annotationId]);

  const wrongSection = await request('/api/books/sample/annotations?sectionIndex=7');
  assert.deepEqual(wrongSection.body.annotations, []);
  const other = await request(`/api/books/${legacyBook}/annotations`);
  assert.deepEqual(other.body.annotations.map(item => item.id), [secondId]);
});

test('editing checks revisions and preserves line when text is cleared', async () => {
  const stale = await request(`/api/books/sample/annotations/${annotationId}`, {
    body: '旧页面写入',
    revision: 0,
  }, { method: 'PATCH' });
  assert.equal(stale.status, 400);

  const conflict = await request(`/api/books/sample/annotations/${annotationId}`, {
    body: '过期输入',
    revision: 2,
  }, { method: 'PATCH' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.annotation.revision, 1);

  const updated = await request(`/api/books/sample/annotations/${annotationId}`, {
    body: '  新批注  ',
    revision: 1,
  }, { method: 'PATCH' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.annotation.body, '新批注');
  assert.equal(updated.body.annotation.revision, 2);

  const cleared = await request(`/api/books/sample/annotations/${annotationId}`, {
    body: '',
    revision: 2,
  }, { method: 'PATCH' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.annotation.body, '');
  assert.equal(cleared.body.annotation.revision, 3);
});

test('deleting checks revisions and returns a snapshot that can be restored', async () => {
  const conflict = await request(`/api/books/sample/annotations/${annotationId}`, {
    revision: 2,
  }, { method: 'DELETE' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.annotation.revision, 3);

  const deleted = await request(`/api/books/sample/annotations/${annotationId}`, {
    revision: 3,
  }, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.deleted.quote, '原文摘录');
  assert.equal(deleted.body.deleted.revision, 3);

  const missing = await request(`/api/books/sample/annotations/${annotationId}`);
  assert.equal(missing.status, 404);

  const restored = await request('/api/books/sample/annotations', annotation({
    body: '撤销后恢复',
  }));
  assert.equal(restored.status, 201);
  assert.equal(restored.body.annotation.revision, 1);
  assert.equal(restored.body.annotation.body, '撤销后恢复');
});

test('legacy tags are hidden and preserved by body updates after the feature is removed', async () => {
  const id = 'd'.repeat(64);
  const collection = `/api/books/${migrationBook}/annotations`;
  const path = `${collection}/${id}`;
  const input = annotation({ id, rangeCfi: 'epubcfi(/6/4!/4/2,/1:0,/1:8)',
    tags: [' 文笔 ', '细节', '文笔'] });
  const created = await request(collection, input);
  assert.equal(created.status, 201);
  assert.equal(Object.hasOwn(created.body.annotation, 'tags'), false);

  const db = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  db.prepare('UPDATE personal_annotations SET tags_json = ? WHERE id = ?')
    .run(JSON.stringify(['旧标签']), id);
  db.close();

  const bodyOnly = await request(path, { body: '保留标签', revision: 1 }, { method: 'PATCH' });
  assert.equal(bodyOnly.status, 200);
  assert.equal(Object.hasOwn(bodyOnly.body.annotation, 'tags'), false);
  const stored = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  assert.deepEqual(JSON.parse(stored.prepare('SELECT tags_json FROM personal_annotations WHERE id = ?')
    .get(id).tags_json), ['旧标签']);
  stored.close();

  const tagOnly = await request(path, { tags: ['新标签'], revision: 2 }, { method: 'PATCH' });
  assert.equal(tagOnly.status, 400);
  const unchanged = await request(path);
  assert.equal(unchanged.body.annotation.body, '保留标签');
  assert.equal(unchanged.body.annotation.revision, 2);
  assert.equal(Object.hasOwn(unchanged.body.annotation, 'tags'), false);

  const deleted = await request(path, { revision: 2 }, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal(Object.hasOwn(deleted.body.deleted, 'tags'), false);
  const restored = await request(collection, deleted.body.deleted);
  assert.equal(restored.status, 201);
  assert.equal(Object.hasOwn(restored.body.annotation, 'tags'), false);
});

test('position bookmarks are idempotent, isolated per book, and independently removable', async () => {
  const sample = '/api/books/sample/bookmarks';
  const other = `/api/books/${legacyBook}/bookmarks`;
  const entry = { cfi: rangeCfi, sectionIndex: 2, chapterLabel: ' 第二章 ', quote: ' 此处 ', saved: true };
  const put = { method: 'PUT' };
  assert.equal((await request(sample, { ...entry, cfi: 'bad' }, put)).status, 400);
  assert.equal((await request(sample, { ...entry, sectionIndex: -1 }, put)).status, 400);
  assert.equal((await request(sample, { ...entry, quote: '字'.repeat(301) }, put)).status, 400);
  assert.equal((await request('/api/books/' + '0'.repeat(64) + '/bookmarks')).status, 404);
  const saved = await request(sample, entry, put);
  assert.equal(saved.status, 200);
  const [{ createdAt, ...bookmark }] = saved.body.bookmarks;
  assert.ok(Number.isInteger(createdAt));
  assert.deepEqual(bookmark, { cfi: rangeCfi, sectionIndex: 2, chapterLabel: '第二章', quote: '此处' });
  assert.deepEqual((await request(sample, entry, put)).body, saved.body);
  assert.deepEqual((await request(sample)).body, saved.body);
  assert.deepEqual((await request(other)).body, { bookmarks: [] });
  assert.equal((await request(other, entry, put)).body.bookmarks.length, 1);
  assert.deepEqual((await request(sample, { cfi: rangeCfi, saved: false }, put)).body, { bookmarks: [] });
  assert.equal((await request(other)).body.bookmarks.length, 1);
});
