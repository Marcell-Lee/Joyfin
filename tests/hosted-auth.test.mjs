import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  AuthError,
  clearSessionCookieHeader,
  createAuthService,
  parseCookies,
  sessionCookieHeader,
} from '../hosted/auth.mjs';
import { createHostedServer } from '../hosted/server.mjs';

function service() {
  const db = new DatabaseSync(':memory:');
  let time = Date.parse('2026-11-22T00:00:00+08:00');
  const auth = createAuthService(db, {
    now: () => time,
    sessionTtlMs: 60_000,
    secureCookie: true,
    rateLimit: 20,
  });
  return { db, auth, advance: milliseconds => { time += milliseconds; } };
}

test('register, duplicate names, password verification and cookie flags', async () => {
  const { auth } = service();
  const created = await auth.register('Reader_One', 'correct horse battery staple', 'ip-a');
  assert.equal(created.session.authenticated, true);
  assert.equal(created.session.user.username, 'Reader_One');
  assert.match(created.cookie, /HttpOnly/);
  assert.match(created.cookie, /SameSite=Lax/);
  assert.match(created.cookie, /Secure/);
  assert.ok(parseCookies(created.cookie)[auth.cookieName]);
  await assert.rejects(
    auth.register('reader_one', 'another strong password', 'ip-b'),
    error => error instanceof AuthError && error.status === 409,
  );
  await assert.rejects(
    auth.login('Reader_One', 'not the password', 'ip-c'),
    error => error instanceof AuthError && error.status === 401,
  );
});

test('sessions expire, logout revokes and re-login creates a new identity', async () => {
  const { auth, advance } = service();
  const created = await auth.register('reader', 'correct horse battery', 'ip-a');
  const token = parseCookies(created.cookie).fish_session;
  assert.equal(auth.current(token).user.username, 'reader');
  const relogin = await auth.login('reader', 'correct horse battery', 'ip-b');
  const secondToken = parseCookies(relogin.cookie).fish_session;
  auth.logout(secondToken);
  assert.equal(auth.current(secondToken), null);
  advance(60_001);
  assert.equal(auth.current(token), null);
  assert.match(clearSessionCookieHeader(), /Max-Age=0/);
  assert.match(sessionCookieHeader('token', Date.now() + 1000), /fish_session=token/);
});

test('the hosted API rejects guests, protects writes and exposes no secrets', async t => {
  let generationCalls = 0;
  const server = createHostedServer({
    dailyLimit: 100,
    generate: async () => {
      generationCalls++;
      return { items: ['one'] };
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, { method = 'GET', body, cookie, headers = {} } = {}) => {
    const response = await fetch(origin + path, {
      method,
      headers: {
        ...(method === 'GET' ? {} : { Origin: origin, 'Content-Type': 'application/json' }),
        ...(cookie && { Cookie: cookie }),
        ...headers,
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { response, data: await response.json().catch(() => ({})) };
  };
  assert.equal((await request('/api/insights/generate', {
    method: 'POST', body: { kind: 'manual-supplements', bookId: 'sample', payload: {} },
    headers: { Origin: 'https://evil.example' },
  })).response.status, 403);
  assert.equal((await request('/api/insights/generate', {
    method: 'POST', body: { kind: 'manual-supplements', bookId: 'sample', payload: {} },
  })).response.status, 401);
  assert.equal(generationCalls, 0);

  const registered = await request('/api/auth/register', {
    method: 'POST',
    body: { username: 'api_reader', password: 'strong password 123' },
  });
  assert.equal(registered.response.status, 201);
  assert.doesNotMatch(JSON.stringify(registered.data), /password|token/i);
  const cookie = registered.response.headers.get('set-cookie').split(';')[0];
  const generated = await request('/api/insights/generate', {
    method: 'POST',
    cookie,
    headers: { 'Idempotency-Key': 'generation-key-0001' },
    body: { kind: 'manual-supplements', bookId: 'sample', payload: { text: 'A sentence.' } },
  });
  assert.equal(generated.response.status, 200);
  assert.equal(generated.data.items.length, 1);
  assert.equal(generated.data.quota.remaining, 99);
  assert.equal((await request('/api/insight-quota', { cookie })).data.remaining, 99);
  assert.equal((await request('/api/auth/logout', { method: 'POST', cookie })).response.status, 200);
  assert.equal((await request('/api/insight-quota', { cookie })).response.status, 401);
});

test('health exposes the public build and trusted proxy addresses drive auth limits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'inkfin-hosted-'));
  await writeFile(join(directory, 'build.json'), JSON.stringify({ buildId: 'abc123def456' }));
  const server = createHostedServer({
    publicDir: directory,
    trustProxy: true,
    rateLimit: 1,
    generate: async () => ({ items: [] }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(origin + '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), {
    ok: true,
    app: '鱼悦读 · Joyfin',
    version: 'abc123def456',
    mode: 'public-preview',
  });
  await writeFile(join(directory, 'build.json'), JSON.stringify({ buildId: 'def456abc123' }));
  assert.equal((await (await fetch(origin + '/api/health')).json()).version, 'def456abc123');
  const register = (username, forwarded) => fetch(origin + '/api/auth/register', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': forwarded,
      'X-Forwarded-For': forwarded === '203.0.113.10' ? '198.51.100.99' : '198.51.100.98',
    },
    body: JSON.stringify({ username, password: 'strong password 123' }),
  });
  assert.equal((await register('proxy_reader_a', '203.0.113.10')).status, 201);
  assert.equal((await register('proxy_reader_b', '203.0.113.11')).status, 201);
  assert.equal((await register('proxy_reader_c', '203.0.113.10')).status, 429);
});
