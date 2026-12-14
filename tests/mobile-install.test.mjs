import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildMobile } from '../scripts/build-mobile.mjs';

test('mobile builds contain the offline sample and ignore all hosted model settings', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'joyfin-mobile-'));
  t.after(() => rm(parent, { force: true, recursive: true }));
  const outputDir = join(parent, 'app');
  process.env.EASY2READ_PUBLIC_HOSTED = '1';
  process.env.EASY2READ_PUBLIC_GUEST = '1';
  process.env.EASY2READ_MODEL_KEY = 'fake-build-credential';
  const result = await buildMobile({ outputDir, allowExternalOutput: true });
  assert.equal(result.catalogBooks, 0);
  assert.equal(result.mobileInstall, true);
  const window = {};
  const file = name => readFile(join(outputDir, name), 'utf8');
  const config = await file('public-config.js');
  assert.doesNotMatch(config, /fake-build-credential/);
  runInNewContext(config, { window });
  const settings = window.EASY2READ_PUBLIC_CONFIG;
  assert.ok(Object.isFrozen(settings));
  assert.equal(settings.hostedApi, false);
  assert.equal(settings.generationUrl, null);
  assert.equal(settings.mobileInstall, true);
  assert.equal(settings.guestReading, true);
  assert.deepEqual(JSON.parse(await file(settings.booksUrl)).map(book => book.id), ['sample']);
  assert.doesNotMatch(await file('index.html'), /class="public-preview-note"/);
  assert.match(await file('public-fetch.js'), /publicGuestFetch/);
});

test('mobile settings and native HTTP are personal only, including after clearing and on redirects', async t => {
  const storage = new Map();
  const requests = [];
  for (const key of ['localStorage', 'EASY2READ_PUBLIC_CONFIG', 'Capacitor']) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  } });
  globalThis.EASY2READ_PUBLIC_CONFIG = { mobileInstall: true };
  globalThis.Capacitor = { Plugins: { CapacitorHttp: {
    async request(options) {
      requests.push(options);
      return { status: 302, data: {} };
    },
  } } };
  const { readGuestModel, saveGuestModel, testGuestModel } = await import('../app/guest-model.js');
  assert.equal(readGuestModel().source, 'personal');
  assert.equal(readGuestModel().automatic, false);
  assert.throws(() => saveGuestModel({ source: 'official' }), /API Key/);
  saveGuestModel({ source: 'official', key: 'fake-user-key' });
  assert.equal(readGuestModel().source, 'personal');
  await assert.rejects(testGuestModel(readGuestModel().key), { status: 302 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(requests[0].disableRedirects, true);
  assert.equal(requests[0].headers.Authorization, 'Bearer fake-user-key');
  saveGuestModel({ clearKey: true });
  assert.equal(readGuestModel().key, '');
  await assert.rejects(testGuestModel(readGuestModel().key), { status: 401 });
  assert.equal(requests.length, 1);
});
