import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import test from 'node:test';

process.env.PORT = '12455';
process.env.EASY2READ_DATA_DIR = await mkdtemp(join(tmpdir(), 'easy2read-app-feedback-'));
process.env.EASY2READ_LOG_DIR = join(process.env.EASY2READ_DATA_DIR, 'logs');
process.env.EASY2READ_MODEL_URL = 'https://test.invalid/chat/completions';
process.env.EASY2READ_MODEL_NAME = 'test';
process.env.EASY2READ_MODEL_KEY = 'test-key';

const { handleRequest } = await import('../server.mjs');

async function request(path, payload, { method = payload === undefined ? 'GET' : 'POST' } = {}) {
  const bytes = payload === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(payload));
  const req = Object.assign(Readable.from([bytes]), {
    url: path,
    method,
    headers: {
      host: '127.0.0.1:12455',
      origin: 'http://127.0.0.1:12455',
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

test('feedback stores locally with an optional contact and lists newest first', async () => {
  const first = await request('/api/app-feedback', { message: '  第一条反馈  ' });
  assert.equal(first.status, 201);
  assert.equal(typeof first.body.id, 'number');
  assert.equal(typeof first.body.createdAt, 'number');

  const second = await request('/api/app-feedback', {
    message: '希望手机也能直接调整语言深度。',
    contact: 'reader@example.com',
  });
  assert.equal(second.status, 201);
  assert.ok(second.body.id > first.body.id);

  const list = await request('/api/app-feedback');
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 2);
  assert.equal(list.body.items[0].id, second.body.id);
  assert.equal(list.body.items[0].contact, 'reader@example.com');
  assert.equal(list.body.items[1].message, '第一条反馈');
  assert.equal(list.body.items[1].contact, '');

  const db = new DatabaseSync(join(process.env.EASY2READ_DATA_DIR, 'easy2read.sqlite'));
  const rows = db.prepare('SELECT message, contact FROM app_feedback ORDER BY id').all();
  assert.deepEqual(rows.map(row => row.message), ['第一条反馈', '希望手机也能直接调整语言深度。']);
  db.close();
});

test('feedback rejects empty, oversized and invalid messages without writing rows', async () => {
  const before = (await request('/api/app-feedback')).body.items.length;
  for (const payload of [
    {},
    { message: '   ' },
    { message: 42 },
    { message: '字'.repeat(2001) },
    { message: '正常反馈', contact: 'x'.repeat(201) },
  ]) {
    const result = await request('/api/app-feedback', payload);
    assert.equal(result.status, 400, JSON.stringify(payload).slice(0, 80));
    assert.equal(typeof result.body.error, 'string');
  }
  const after = await request('/api/app-feedback');
  assert.equal(after.body.items.length, before);
});

test('feedback keeps text as data rather than markup', async () => {
  const message = '<img src=x onerror=alert(1)> 与 <script>alert(2)</script>';
  const created = await request('/api/app-feedback', { message, contact: '<b>联系我</b>' });
  assert.equal(created.status, 201);
  const list = await request('/api/app-feedback');
  const item = list.body.items.find(entry => entry.id === created.body.id);
  assert.equal(item.message, message);
  assert.equal(item.contact, '<b>联系我</b>');
});
