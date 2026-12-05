import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Readable, Writable } from 'node:stream';
import test from 'node:test';

const testRoot = await mkdtemp(join(tmpdir(), 'easy2read-book-removal-'));
const dataDir = join(testRoot, 'data');
const catalogDir = join(testRoot, 'catalog');
const assetsDir = join(testRoot, 'assets');
const databasePath = join(dataDir, 'easy2read.sqlite');
const catalogBytes = await readFile(new URL('../app/sample.epub', import.meta.url));
const catalogId = createHash('sha256').update(catalogBytes).digest('hex');

await mkdir(join(assetsDir, 'books'), { recursive: true });
await mkdir(catalogDir, { recursive: true });
await writeFile(join(assetsDir, 'books', `${catalogId}.epub`), catalogBytes);
await writeFile(join(catalogDir, 'index.json'), JSON.stringify({
  schemaVersion: 1,
  snapshot: {
    owner: 'test',
    repo: 'test',
    commit: '1'.repeat(40),
  },
  counts: { total: 1, available: 1, covers: 0 },
  books: [{
    id: catalogId,
    sourcePath: '测试/公版书.epub',
    sourceBlob: '2'.repeat(40),
    size: catalogBytes.length,
    sha256: catalogId,
    title: '测试公版书',
    authors: ['测试作者'],
    category: '其他',
    availability: 'available',
    bookPath: `books/${catalogId}.epub`,
  }],
}));

process.env.PORT = '12437';
process.env.EASY2READ_DATA_DIR = dataDir;
process.env.EASY2READ_LOG_DIR = join(dataDir, 'logs');
process.env.EASY2READ_CATALOG_DIR = catalogDir;
process.env.EASY2READ_CATALOG_ASSETS = assetsDir;
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test-model';
process.env.EASY2READ_MODEL_KEY = 'test-key';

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
  res.writeHead = (status, responseHeaders = {}) => {
    res.statusCode = status;
    res.headers = { ...res.headers, ...responseHeaders };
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

async function requestStream(path, stream, {
  method = 'POST',
  type = 'application/epub+zip',
  headers = {},
} = {}) {
  const req = Object.assign(stream, {
    url: path,
    method,
    headers: {
      host: '127.0.0.1:12437',
      origin: 'http://127.0.0.1:12437',
      'content-type': type,
      ...headers,
    },
  });
  const chunks = [];
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  const finished = new Promise(resolve => res.once('finish', resolve));
  res.setHeader = (name, value) => { res.headers = { ...res.headers, [name]: value }; };
  res.writeHead = (status, responseHeaders = {}) => {
    res.statusCode = status;
    res.headers = { ...res.headers, ...responseHeaders };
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

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function importBook(suffix, title) {
  const bytes = Buffer.concat([catalogBytes, Buffer.from(suffix)]);
  const id = hash(bytes);
  const response = await request('/api/books', bytes, {
    method: 'POST',
    type: 'application/epub+zip',
    headers: {
      'x-book-title': encodeURIComponent(title),
      'x-book-author': encodeURIComponent('测试作者'),
    },
  });
  assert.equal(response.status, 201);
  return { id, bytes, body: response.body() };
}

function openDatabase() {
  return new DatabaseSync(databasePath);
}

function fileExists(path) {
  return stat(path).then(info => info.isFile(), () => false);
}

function seedRelatedRows(bookId) {
  const db = openDatabase();
  const paragraphId = hash(`paragraph:${bookId}`);
  const analysisId = hash(`analysis:${bookId}`);
  const selectionId = hash(`selection:${bookId}`);
  const feedbackId = hash(`feedback:${bookId}`);
  const runId = hash(`run:${bookId}`);
  const spanId = hash(`span:${bookId}`);
  const cfi = 'epubcfi(/6/2!/4/2)';
  try {
    db.exec('BEGIN');
    db.prepare(`INSERT INTO book_import_details
      (book_id, type, reason, recommended_spoiler_free) VALUES (?, ?, ?, ?)`)
      .run(bookId, 'narrative', '测试导入记录', 1);
    db.prepare('INSERT INTO page_supplements VALUES (?, ?, ?, ?)')
      .run(bookId, cfi, cfi, '[]');
    db.prepare('INSERT INTO contextual_page_supplements VALUES (?, ?, ?, ?, ?)')
      .run(bookId, cfi, cfi, hash('context'), '[]');
    db.prepare('INSERT INTO reading_paragraphs (id, book_id, cfi) VALUES (?, ?, ?)')
      .run(paragraphId, bookId, cfi);
    db.prepare('INSERT INTO paragraph_analyses VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(analysisId, hash(`cache:${bookId}`), paragraphId, hash('text'), '测试段落',
        '{}', '{}', 'ready', '[]', Date.now());
    db.prepare(`INSERT INTO note_feedback
      (id, book_id, analysis_id, note_id, snapshot_json, vote, comment, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(feedbackId, bookId, analysisId, 'note-1', '{}', 'down', '测试反馈', Date.now());
    db.prepare(`INSERT INTO supplement_visibility
      (book_id, supplement_key, origin, analysis_id, note_id, passage_cfi, quote,
       hidden, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(bookId, hash(`visibility:${bookId}`), 'auto', analysisId, 'note-1', cfi,
        '测试引用', 1, 1, Date.now(), Date.now());
    db.prepare(`INSERT INTO manual_selection_analyses
      (id, book_id, analysis_id, range_cfi, section_index, chapter_label,
       selection_text, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(selectionId, bookId, analysisId, cfi, 1, '第一章', '测试划词', Date.now(), Date.now());
    db.prepare(`INSERT INTO ai_trace_runs
      (id, book_id, book_title, kind, status, started_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(runId, bookId, '待删除书', 'fragment', 'ready', Date.now());
    db.prepare(`INSERT INTO ai_trace_spans
      (id, run_id, name, status, started_at) VALUES (?, ?, ?, ?, ?)`)
      .run(spanId, runId, '测试轨迹', 'ready', Date.now());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.close();
  }
}

function relatedRowCounts(bookId) {
  const db = openDatabase();
  try {
    const tableCounts = {};
    for (const table of [
      'books', 'book_settings', 'book_import_details', 'reading_paragraphs',
      'page_supplements', 'contextual_page_supplements', 'note_feedback',
      'personal_annotations', 'book_bookmarks', 'supplement_visibility',
      'manual_selection_analyses', 'ai_trace_runs',
    ]) {
      const idColumn = table === 'books' ? 'id' : 'book_id';
      tableCounts[table] = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${idColumn} = ?`)
        .get(bookId).count;
    }
    tableCounts.paragraph_analyses = db.prepare(`SELECT COUNT(*) AS count
      FROM paragraph_analyses analysis
      JOIN reading_paragraphs paragraph ON paragraph.id = analysis.paragraph_id
      WHERE paragraph.book_id = ?`).get(bookId).count;
    tableCounts.ai_trace_spans = db.prepare(`SELECT COUNT(*) AS count
      FROM ai_trace_spans span
      JOIN ai_trace_runs run ON run.id = span.run_id
      WHERE run.book_id = ?`).get(bookId).count;
    return tableCounts;
  } finally {
    db.close();
  }
}

test('removing an imported book cleans its file, notes, settings and progress without touching another book', async () => {
  const target = await importBook('-cleanup-target', '待删除书');
  const keeper = await importBook('-cleanup-keeper', '保留书');
  const targetFile = join(dataDir, 'books', `${target.id}.epub`);
  const keeperFile = join(dataDir, 'books', `${keeper.id}.epub`);
  const annotationId = hash(`annotation:${target.id}`);
  const bookmarkCfi = 'epubcfi(/6/2!/4/4)';

  let listed = await request('/api/books');
  assert.equal(listed.status, 200);
  assert.equal(listed.body().find(book => book.id === target.id).bookSource, 'imported');
  assert.equal(await fileExists(targetFile), true);

  assert.equal((await request(`/api/books/${target.id}/settings`, {
    generateBackground: true,
    useBackground: true,
    spoilerFree: false,
  }, { method: 'PUT' })).status, 200);
  assert.equal((await request(`/api/books/${target.id}/location`, {
    location: 'epubcfi(/6/2!/4/2/1:20)',
    progress: 0.42,
  }, { method: 'PUT' })).status, 200);
  assert.equal((await request(`/api/books/${target.id}/annotations`, {
    id: annotationId,
    rangeCfi: 'epubcfi(/6/2!/4/2,/1:0,/1:12)',
    sectionIndex: 1,
    chapterLabel: '第一章',
    quote: '这是一段测试引用文本',
    body: '待删除批注',
  })).status, 201);
  assert.equal((await request(`/api/books/${target.id}/bookmarks`, {
    cfi: bookmarkCfi,
    saved: true,
    sectionIndex: 1,
    chapterLabel: '第一章',
    quote: '测试书签',
  }, { method: 'PUT' })).status, 200);
  seedRelatedRows(target.id);

  const removed = await request(`/api/books/${target.id}`, undefined, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body(), {
    deleted: {
      id: target.id,
      title: '待删除书',
      bookSource: 'imported',
    },
  });
  assert.equal(JSON.stringify(removed.body()).includes('test-key'), false);

  listed = await request('/api/books');
  assert.equal(listed.body().some(book => book.id === target.id), false);
  const preserved = listed.body().find(book => book.id === keeper.id);
  assert.equal(preserved.title, '保留书');
  assert.equal(preserved.bookSource, 'imported');
  assert.equal(await fileExists(targetFile), false);
  assert.equal(await fileExists(keeperFile), true);

  assert.equal((await request(`/api/books/${target.id}/file`)).status, 404);
  assert.equal((await request(`/api/books/${target.id}/settings`)).status, 404);
  assert.equal((await request(`/api/books/${target.id}/annotations`)).status, 404);
  assert.equal((await request(`/api/books/${target.id}/bookmarks`)).status, 404);
  assert.equal((await request(`/api/books/${target.id}/location`, {
    location: 'epubcfi(/6/2!/4/2/1:30)',
    progress: 0.5,
  }, { method: 'PUT' })).status, 404);

  assert.deepEqual(relatedRowCounts(target.id), {
    books: 0,
    book_settings: 0,
    book_import_details: 0,
    reading_paragraphs: 0,
    page_supplements: 0,
    contextual_page_supplements: 0,
    note_feedback: 0,
    personal_annotations: 0,
    book_bookmarks: 0,
    supplement_visibility: 0,
    manual_selection_analyses: 0,
    ai_trace_runs: 0,
    paragraph_analyses: 0,
    ai_trace_spans: 0,
  });
  assert.equal(relatedRowCounts(keeper.id).books, 1);
});

test('a catalog book can be removed and added back while the catalog asset remains available', async () => {
  const added = await request(`/api/catalog/${catalogId}/add`, {});
  assert.equal(added.status, 201);
  let listed = await request('/api/books');
  assert.equal(listed.body().find(book => book.id === catalogId).bookSource, 'catalog');
  assert.equal(await fileExists(join(dataDir, 'books', `${catalogId}.epub`)), true);

  const removed = await request(`/api/books/${catalogId}`, undefined, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body().deleted, {
    id: catalogId,
    title: '测试公版书',
    bookSource: 'catalog',
  });
  listed = await request('/api/books');
  assert.equal(listed.body().some(book => book.id === catalogId), false);
  assert.equal(await fileExists(join(dataDir, 'books', `${catalogId}.epub`)), false);
  assert.equal((await request(`/api/catalog/${catalogId}/file`)).status, 200);

  const readded = await request(`/api/catalog/${catalogId}/add`, {});
  assert.equal(readded.status, 201);
  listed = await request('/api/books');
  assert.equal(listed.body().find(book => book.id === catalogId).bookSource, 'catalog');
  assert.equal(await fileExists(join(dataDir, 'books', `${catalogId}.epub`)), true);
});

test('startup updates the old sample author while keeping reading progress and other authors', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'easy2read-sample-author-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'easy2read.sqlite');
  const database = new DatabaseSync(path);
  database.exec(`
    CREATE TABLE books (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL,
      location TEXT, progress REAL NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO books VALUES
      ('sample', '读懂一句话', 'Inkfin 鱼悦读', 'epubcfi(/6/4!/4/2)', 0.7, 42),
      ('imported', '自有书籍', 'Inkfin 鱼悦读', NULL, 0, 0);
  `);
  database.close();

  const result = spawnSync(process.execPath, ['--input-type=module', '--eval',
    "await import('./server.mjs')"], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, EASY2READ_DATA_DIR: directory, EASY2READ_LOG_DIR: join(directory, 'logs') },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const updated = new DatabaseSync(path, { readOnly: true });
  try {
    assert.deepEqual(updated.prepare(
      'SELECT id, author, location, progress, opened FROM books ORDER BY id',
    ).all().map(row => ({ ...row })), [
      { id: 'imported', author: 'Inkfin 鱼悦读', location: null, progress: 0, opened: 0 },
      { id: 'sample', author: '鱼悦读 · Joyfin', location: 'epubcfi(/6/4!/4/2)', progress: 0.7, opened: 42 },
    ]);
  } finally {
    updated.close();
  }
});

test('the sample is protected and missing books return 404', async () => {
  const sample = await request('/api/books/sample', undefined, { method: 'DELETE' });
  assert.equal(sample.status, 409);
  const listed = await request('/api/books');
  assert.equal(listed.body().find(book => book.id === 'sample').bookSource, 'sample');

  const missing = await request(`/api/books/${'f'.repeat(64)}`, undefined, { method: 'DELETE' });
  assert.equal(missing.status, 404);
});

test('concurrent and repeated delete requests do not duplicate cleanup', async () => {
  const book = await importBook('-concurrent-delete', '并发删除书');
  const bookFile = join(dataDir, 'books', `${book.id}.epub`);
  await rm(bookFile, { force: true });
  const responses = await Promise.all([
    request(`/api/books/${book.id}`, undefined, { method: 'DELETE' }),
    request(`/api/books/${book.id}`, undefined, { method: 'DELETE' }),
  ]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.equal((await request(`/api/books/${book.id}`, undefined, { method: 'DELETE' })).status, 404);
  assert.equal(await fileExists(bookFile), false);
});

test('a delete supersedes an import that started earlier but commits later', async () => {
  const book = await importBook('-import-delete-race', '导入删除竞态书');
  const before = await request(`/api/books/${book.id}/file`);
  assert.equal(before.status, 200);

  const [reimported, removed] = await Promise.all([
    request('/api/books', book.bytes, {
      method: 'POST',
      type: 'application/epub+zip',
      headers: { 'x-book-title': encodeURIComponent('导入删除竞态书') },
    }),
    request(`/api/books/${book.id}`, undefined, { method: 'DELETE' }),
  ]);
  assert.equal(reimported.status, 409);
  assert.equal(removed.status, 200);
  assert.equal((await request('/api/books')).body().some(item => item.id === book.id), false);
  assert.equal(await fileExists(join(dataDir, 'books', `${book.id}.epub`)), false);
});

test('a catalog add that overlaps a later delete cannot resurrect the book', async () => {
  const [added, removed] = await Promise.all([
    request(`/api/catalog/${catalogId}/add`, {}),
    request(`/api/books/${catalogId}`, undefined, { method: 'DELETE' }),
  ]);
  assert.ok([200, 201, 409].includes(added.status));
  assert.equal(removed.status, 200);
  assert.equal((await request('/api/books')).body().some(item => item.id === catalogId), false);
});

test('a file that cannot be quarantined is not reported as deleted', {
  skip: process.platform === 'win32',
}, async () => {
  const book = await importBook('-permission-delete', '权限删除书');
  const booksDirectory = join(dataDir, 'books');
  await chmod(booksDirectory, 0o500);
  try {
    const failed = await request(`/api/books/${book.id}`, undefined, { method: 'DELETE' });
    assert.equal(failed.status, 500);
    assert.match(failed.body().error, /无法删除书籍文件/);
    assert.equal((await request('/api/books')).body().some(item => item.id === book.id), true);
    assert.equal(await fileExists(join(booksDirectory, `${book.id}.epub`)), true);
  } finally {
    await chmod(booksDirectory, 0o700);
  }
  const removed = await request(`/api/books/${book.id}`, undefined, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(await fileExists(join(booksDirectory, `${book.id}.epub`)), false);
});

test('a stalled upload does not block deletion of another book', async () => {
  const unrelated = await importBook('-stalled-upload-delete', '不受上传阻塞的书');
  const stalled = new PassThrough();
  stalled.write(Buffer.from('partial upload'));
  const importing = requestStream('/api/books', stalled, {
    headers: { 'x-book-title': encodeURIComponent('挂起上传') },
  });
  await new Promise(resolve => setImmediate(resolve));

  const deleting = request(`/api/books/${unrelated.id}`, undefined, { method: 'DELETE' });
  const outcome = await Promise.race([
    deleting,
    new Promise(resolve => setTimeout(() => resolve('timeout'), 1000)),
  ]);
  stalled.end();
  const imported = await importing;
  assert.notEqual(outcome, 'timeout');
  assert.equal(outcome.status, 200);
  assert.equal(imported.status, 400);
  assert.equal((await request('/api/books')).body().some(item => item.id === unrelated.id), false);
});
