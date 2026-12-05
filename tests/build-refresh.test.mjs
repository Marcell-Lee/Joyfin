import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/build-refresh.js', import.meta.url), 'utf8');

function harness(build, responseBuild, visibilityState = 'visible') {
  let poll;
  const calls = { reloads: 0, fetches: 0 };
  const context = {
    AbortSignal,
    document: {
      visibilityState,
      querySelector: () => ({ content: build }),
      addEventListener() {},
    },
    location: { reload() { calls.reloads++; } },
    fetch: async () => {
      calls.fetches++;
      return { ok: true, json: async () => ({ version: responseBuild }) };
    },
    setInterval(callback) { poll = callback; },
  };
  runInNewContext(source, context);
  return { calls, poll };
}

test('a new server build reloads the already open page automatically', async () => {
  const run = harness('old-build', 'new-build');
  await run.poll();
  assert.equal(run.calls.fetches, 1);
  assert.equal(run.calls.reloads, 1);
});

test('matching builds and hidden pages do not reload', async () => {
  const matching = harness('same-build', 'same-build');
  await matching.poll();
  assert.equal(matching.calls.reloads, 0);

  const hidden = harness('old-build', 'new-build', 'hidden');
  await hidden.poll();
  assert.equal(hidden.calls.fetches, 0);
  assert.equal(hidden.calls.reloads, 0);
});

test('reader requests identify their build and the server rejects stale clients', () => {
  const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
  const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(reader, /headers\.set\('X-Easy2Read-Build', clientBuild\)/);
  assert.match(server, /req\.headers\['x-easy2read-build'\] !== build/);
  assert.match(server, /bookRoute\?\.\[2\] === 'manual-supplements' && method === 'POST'/);
  assert.ok(server.includes("catalog\\/[a-f0-9]{64}\\/add"), 'catalog add route must reject stale builds');
  assert.match(server, /前端版本已过期/);
});
