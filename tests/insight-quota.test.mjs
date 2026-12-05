import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createQuotaService, QuotaError } from '../hosted/quota-service.mjs';

function setup(limit = 100) {
  const db = new DatabaseSync(':memory:');
  let time = Date.parse('2026-11-22T09:00:00+08:00');
  const quota = createQuotaService(db, { dailyLimit: limit, now: () => time });
  return { db, quota, advance: milliseconds => { time += milliseconds; } };
}

test('daily quota is shared across sessions and isolated across accounts', () => {
  const { quota } = setup(100);
  const first = quota.reserve('account-a', 'phone-generation', 1);
  quota.settle(first.id, 1, { items: ['one'] });
  assert.deepEqual(
    (({ limit, used, remaining }) => ({ limit, used, remaining }))(quota.quotaFor('account-a')),
    { limit: 100, used: 1, remaining: 99 },
  );
  assert.equal(quota.quotaFor('account-b').remaining, 100);
});

test('settlement counts multiple items, releases failures and is idempotent', () => {
  const { quota } = setup(100);
  const multi = quota.reserve('reader', 'multi-key', 1);
  const settled = quota.settle(multi.id, 3, { items: ['a', 'b', 'c'] });
  assert.equal(settled.quota.used, 3);
  assert.equal(quota.settle(multi.id, 3, { ignored: true }).result.items.length, 3);
  assert.equal(quota.reserve('reader', 'multi-key', 1).result.items[1], 'b');

  const failed = quota.reserve('reader', 'failed-key', 1);
  assert.equal(quota.quotaFor('reader').used, 4);
  assert.equal(quota.release(failed.id).quota.used, 3);
  const retry = quota.reserve('reader', 'failed-key', 1);
  assert.equal(retry.state, 'reserved');
  assert.equal(quota.quotaFor('reader').used, 4);
  quota.release(retry.id);
});

test('zero pauses generation and the last remaining item can only be reserved once', () => {
  const paused = setup(0).quota;
  assert.throws(() => paused.reserve('reader', 'paused-key'), error =>
    error instanceof QuotaError && error.status === 429 && error.code === 'quota_exhausted');

  const one = setup(1).quota;
  assert.equal(one.reserve('reader', 'first', 1).state, 'reserved');
  assert.throws(() => one.reserve('reader', 'second', 1), error =>
    error instanceof QuotaError && error.status === 429);
});

test('the Beijing-day key resets at midnight without resetting by device or session', () => {
  const { db, quota, advance } = setup(2);
  const first = quota.reserve('reader', 'day-one', 1);
  quota.settle(first.id, 1);
  assert.equal(quota.quotaFor('reader').remaining, 1);
  advance(15 * 60 * 60 * 1000);
  const next = quota.quotaFor('reader');
  assert.equal(next.remaining, 2);
  assert.match(next.resetAt, /T16:00:00\.000Z$/);
  const reservations = db.prepare('SELECT date_key, state FROM insight_quota_reservations ORDER BY created_at')
    .all();
  assert.deepEqual(reservations.map(row => row.date_key), ['2026-11-22']);
});

test('concurrent server calls with one remaining unit create only one saved result', async () => {
  const { createHostedServer } = await import('../hosted/server.mjs');
  let invocation = 0;
  const server = createHostedServer({
    dailyLimit: 1,
    generate: async () => {
      invocation++;
      await new Promise(resolve => setTimeout(resolve, 20));
      return { items: [`item-${invocation}`] };
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const registration = await fetch(origin + '/api/auth/register', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'concurrent', password: 'strong password' }),
    });
    const cookie = registration.headers.get('set-cookie').split(';')[0];
    const call = key => fetch(origin + '/api/insights/generate', {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ kind: 'manual-supplements', bookId: 'sample', payload: {} }),
    });
    const responses = await Promise.all([call('device-one-key'), call('device-two-key')]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 429]);
    assert.equal(invocation, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('two hosted processes sharing SQLite execute one model call for the same idempotency key', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'easy2read-shared-hosted-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'hosted.sqlite');
  const { createHostedServer } = await import('../hosted/server.mjs');
  let invocations = 0;
  const generator = async () => {
    invocations++;
    await new Promise(resolve => setTimeout(resolve, 30));
    return { items: ['shared-result'] };
  };
  const first = createHostedServer({ databasePath, dailyLimit: 1, generate: generator });
  const second = createHostedServer({ databasePath, dailyLimit: 1, generate: generator });
  await Promise.all([
    new Promise(resolve => first.listen(0, '127.0.0.1', resolve)),
    new Promise(resolve => second.listen(0, '127.0.0.1', resolve)),
  ]);
  t.after(async () => {
    await Promise.all([
      new Promise(resolve => first.close(resolve)),
      new Promise(resolve => second.close(resolve)),
    ]);
  });
  const firstOrigin = `http://127.0.0.1:${first.address().port}`;
  const secondOrigin = `http://127.0.0.1:${second.address().port}`;
  const registration = await fetch(firstOrigin + '/api/auth/register', {
    method: 'POST',
    headers: { Origin: firstOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'shared_reader', password: 'strong password' }),
  });
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  const call = origin => fetch(origin + '/api/insights/generate', {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: cookie,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'shared-process-key',
    },
    body: JSON.stringify({ kind: 'manual-supplements', bookId: 'sample', payload: {} }),
  });
  const responses = await Promise.all([call(firstOrigin), call(secondOrigin)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  const payloads = await Promise.all(responses.map(response => response.json()));
  assert.ok(payloads.some(payload => payload.idempotent === true));
  assert.ok(payloads.every(payload => payload.items?.[0] === 'shared-result'));
  assert.equal(invocations, 1);
});

test('a shared empty result is also idempotent and is not regenerated by the waiting process', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'easy2read-shared-empty-hosted-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'hosted.sqlite');
  const { createHostedServer } = await import('../hosted/server.mjs');
  let invocations = 0;
  const generator = async () => {
    invocations++;
    await new Promise(resolve => setTimeout(resolve, 25));
    return { items: [], state: 'ready' };
  };
  const first = createHostedServer({ databasePath, dailyLimit: 100, generate: generator });
  const second = createHostedServer({ databasePath, dailyLimit: 100, generate: generator });
  await Promise.all([
    new Promise(resolve => first.listen(0, '127.0.0.1', resolve)),
    new Promise(resolve => second.listen(0, '127.0.0.1', resolve)),
  ]);
  t.after(async () => {
    await Promise.all([
      new Promise(resolve => first.close(resolve)),
      new Promise(resolve => second.close(resolve)),
    ]);
  });
  const firstOrigin = `http://127.0.0.1:${first.address().port}`;
  const secondOrigin = `http://127.0.0.1:${second.address().port}`;
  const registration = await fetch(firstOrigin + '/api/auth/register', {
    method: 'POST',
    headers: { Origin: firstOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'empty_reader', password: 'strong password' }),
  });
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  const call = origin => fetch(origin + '/api/insights/generate', {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: cookie,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'shared-empty-key',
    },
    body: JSON.stringify({ kind: 'manual-supplements', bookId: 'sample', payload: {} }),
  });
  const responses = await Promise.all([call(firstOrigin), call(secondOrigin)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  const payloads = await Promise.all(responses.map(response => response.json()));
  assert.ok(payloads.every(payload => payload.items.length === 0));
  assert.equal(invocations, 1);
  const quota = await (await fetch(firstOrigin + '/api/insight-quota', {
    headers: { Cookie: cookie },
  })).json();
  assert.equal(quota.used, 0);
  assert.equal(quota.remaining, 100);
});
