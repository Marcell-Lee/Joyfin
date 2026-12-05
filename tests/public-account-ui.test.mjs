import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const account = readFileSync(new URL('../app/public-account.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../hosted/server.mjs', import.meta.url), 'utf8');

test('public account form supports username passwords, login, registration and logout', () => {
  for (const id of [
    'public-account-button', 'public-account', 'public-username', 'public-password',
    'public-login', 'public-register', 'public-logout', 'public-account-quota',
  ]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /autocomplete="username"/);
  assert.match(html, /autocomplete="current-password"/);
  assert.match(account, /\/api\/auth\/session/);
  assert.match(account, /\/api\/insight-quota/);
  assert.match(account, /ensureSignedIn: async \(\) => \{\s*await load\(\)/);
  assert.match(account, /session = null/);
  assert.match(account, /quota = null/);
});

test('public generation is gated by a server session before the hosted generator runs', () => {
  assert.match(reader, /publicAccount\.ensureSignedIn\(\)/);
  assert.match(reader, /publicGenerationAuthorized = true/);
  assert.match(account, /hostedApi/);
  assert.match(account, /generationUrl/);
  assert.match(server, /if \(!session\) return json\(res,/);
  assert.match(server, /quota\.reserve\(session\.user\.id, generationKey, 1, \{ executionToken \}\)/);
  assert.match(server, /quota\.settle\(reserved\.id, count, result\)/);
  assert.match(server, /quota\.release\(reserved\.id\)/);
});

test('public mode hides installation-only controls while keeping the trial content', () => {
  assert.match(reader, /const publicConfig = publicPreviewConfig\(\)/);
  assert.match(reader, /if \(publicConfig\.guestReading\) \{[\s\S]*?else \{\s*for \(const id of \['import', 'import-article', 'shelf-import-control'\]\)/);
  assert.doesNotMatch(reader, /mobile-room-nav|openCatalogSearch|shelf-search-toggle/);
  assert.match(reader, /document\.documentElement\.dataset\.appMode = 'public-preview'/);
  assert.doesNotMatch(account, /apiKey|api_key|EASY2READ_MODEL_KEY/);
});
