import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url));
const html = read('app/index.html').toString('utf8');
const adminHtml = read('app/ai-admin.html').toString('utf8');
const manifest = JSON.parse(read('app/manifest.webmanifest').toString('utf8'));
const server = read('server.mjs').toString('utf8');
const smoke = read('scripts/smoke.mjs').toString('utf8');
const favicon = read('app/assets/icons/favicon-whale.png');

test('the app icon is wired into the page and install manifest', () => {
  assert.match(html, /<link rel="icon" type="image\/png" href="\/assets\/icons\/favicon-whale\.png">/);
  assert.match(adminHtml, /<link rel="icon" type="image\/png" href="\/assets\/icons\/favicon-whale\.png">/);
  assert.doesNotMatch(adminHtml, /data:image\/png/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/assets\/icons\/apple-touch-icon\.png">/);
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /<meta name="theme-color" content="#181b17">/);
  assert.equal(manifest.theme_color, "#181b17");
  assert.equal(manifest.name, '鱼悦读 · Joyfin');
  assert.equal(manifest.short_name, '鱼悦读');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
});

test('the whale favicon and approved brand art are square PNGs', () => {
  function assertPng(png, size, colorType) {
    assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assert.equal(png[25], colorType);
  }
  assertPng(favicon, 64, 6);
  assertPng(read('app/assets/icons/whale-mark.png'), 1254, 6);
  for (const [name, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
    assertPng(read(`app/assets/icons/${name}`), size, 2);
  }
});

test('the server exposes the manifest and icon routes', () => {
  assert.match(server, /'manifest\.webmanifest'/);
  assert.match(server, /'assets\/icons\/apple-touch-icon\.png'/);
  assert.match(server, /'assets\/icons\/icon-192\.png'/);
  assert.match(server, /'assets\/icons\/icon-512\.png'/);
  assert.match(server, /'assets\/icons\/whale-mark\.png'/);
  assert.match(server, /'assets\/icons\/favicon-whale\.png'/);
  assert.match(server, /manifest\\\.webmanifest\|assets\\\/icons\\\/\[\\w-\]\+\\\.\(\?:png\|svg\)/);
  assert.match(server, /'\.png': 'image\/png'/);
  assert.match(server, /'\.svg': 'image\/svg\+xml'/);
  assert.match(server, /'\.webmanifest': 'application\/manifest\+json/);
  assert.match(server, /"manifest-src 'self'"/);
  assert.match(smoke, /\/manifest\.webmanifest/);
  assert.match(smoke, /\/assets\/icons\/icon-192\.png/);
  assert.match(smoke, /\/assets\/icons\/favicon-whale\.png/);
});
