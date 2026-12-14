import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createHostedServer } from '../hosted/server.mjs';

const directory = await mkdtemp(join(tmpdir(), 'easy2read-reader-failures-'));
process.env.EASY2READ_DATA_DIR = directory;
const { handleRequest, closeDatabase } = await import('../server.mjs');
const endpoint = '/api/reader-failures';

test.after(async () => {
  closeDatabase();
  await rm(directory, { recursive: true, force: true });
});

async function start(t, server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function post(origin, body, requestOrigin = origin) {
  return fetch(origin + endpoint, {
    method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('local diagnostics retain 100 fixed-message failures and enforce same-origin intake', async t => {
  const server = createServer((req, res) => handleRequest(req, res, server.address().port));
  const origin = await start(t, server);
  assert.equal((await post(origin, { code: 'bookmark_update' }, 'https://other.invalid')).status, 403);
  assert.equal((await post(origin, { code: 'arbitrary failure body' })).status, 400);
  assert.equal((await post(origin, { code: 'bookmark_update', bookId: 'arbitrary book' })).status, 400);
  assert.equal((await post(origin, { code: 'bookmark_read' })).status, 201);
  for (let index = 0; index < 100; index++) {
    const saved = await post(origin, { code: 'bookmark_update', bookId: 'sample', message: 'private text' });
    assert.equal(saved.status, 201);
    await saved.json();
  }
  const db = new DatabaseSync(join(directory, 'easy2read.sqlite'), { readOnly: true });
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS count FROM reader_failures').get().count, 100);
  const response = await fetch(origin + endpoint);
  const { items } = await response.json();
  assert.equal(items.length, 100);
  assert.ok(items[0].id > items[99].id);
  assert.equal(items[0].bookId, 'sample');
  assert.equal(items[0].bookTitle, '读懂一句话');
  assert.equal(items[0].code, 'bookmark_update');
  assert.equal(items[0].message, '暂时无法更新书签，请重试。');
  assert.doesNotMatch(JSON.stringify(items), /private text|bookmark_read/);
});

test('guest intake is write-only and only the opted-in loopback service stores reports', async t => {
  const recorded = [];
  const readerFailures = { record: value => recorded.push(value) };
  const optIn = await start(t, createHostedServer({ readerFailures }));
  const payload = { code: 'companion_failure', bookId: 'sample' };
  assert.equal((await post(optIn, payload)).status, 201);
  assert.deepEqual(recorded, [payload]);
  assert.equal((await fetch(optIn + endpoint)).status, 404);
  assert.equal((await post(optIn, payload, 'https://other.invalid')).status, 403);
  const publicOrigin = await start(t, createHostedServer({ readerFailures, trustProxy: true }));
  assert.equal((await post(publicOrigin, payload)).status, 200);
  assert.equal((await fetch(publicOrigin + endpoint)).status, 404);
  const unconfigured = await start(t, createHostedServer());
  assert.equal((await post(unconfigured, payload)).status, 200);
  assert.deepEqual(recorded, [payload]);
});
