import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(`../app/${path}`, import.meta.url), 'utf8');
const shelfSource = read('shelf.js');
const palette = read('shelf-palette.css');
const shelf = read('shelf.css');
const catalog = read('catalog.css');
const appSettings = read('app-settings.css');
const html = read('index.html');
const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const smoke = readFileSync(new URL('../scripts/smoke.mjs', import.meta.url), 'utf8');

function tokenBlock(css) {
  const start = css.indexOf('{') + 1;
  const end = css.indexOf('}', start);
  return css.slice(start, end);
}

function declarations(css) {
  const values = new Map();
  for (const match of tokenBlock(css).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    values.set(match[1], match[2].trim().replace(/\s+/g, ' '));
  }
  return values;
}

function lightDark(value) {
  const marker = 'light-dark(';
  const start = value.indexOf(marker);
  if (start < 0) return null;
  let depth = 1, comma = -1, index = start + marker.length;
  for (; index < value.length && depth > 0; index++) {
    if (value[index] === '(') depth++;
    else if (value[index] === ')') depth--;
    else if (value[index] === ',' && depth === 1 && comma < 0) comma = index;
  }
  assert.ok(comma > 0, `light-dark() has two branches: ${value}`);
  return [
    value.slice(start + marker.length, comma).trim(),
    value.slice(comma + 1, index - 1).trim(),
  ];
}

function pair(tokens, name) {
  const value = tokens.get(name);
  assert.ok(value, `${name} is declared`);
  const branches = lightDark(value);
  assert.ok(branches, `${name} uses light-dark()`);
  return branches;
}

function channel(value) {
  const number = parseInt(value, 16) / 255;
  return number <= 0.04045 ? number / 12.92 : ((number + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const match = /^#([\da-f]{6})$/i.exec(hex);
  assert.ok(match, `expected a six digit color, received ${hex}`);
  const values = match[1].match(/../g).map(channel);
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}

function contrast(foreground, background) {
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('the library and My dialogs share the app palette in both schemes', () => {
  const tokens = declarations(palette);
  assert.deepEqual(pair(tokens, '--app-canvas'), ['#f3f5f4', '#202522']);
  assert.deepEqual(pair(tokens, '--app-surface'), ['#ffffff', '#262c28']);
  assert.deepEqual(pair(tokens, '--app-accent'), ['#29634d', '#a5d7b9']);
  assert.equal(tokens.get('--app-panel'), 'var(--app-surface)');
  assert.equal(tokens.get('--app-control'), 'var(--app-canvas)');

  for (const alias of ['--ink', '--muted', '--line', '--paper', '--panel', '--green',
    '--settings-bg', '--settings-input-bg', '--settings-input-edge',
    '--button-hover', '--primary-bg', '--primary-ink']) {
    assert.match(tokens.get(alias) ?? '', /var\(--app-|var\(--primary-/, `${alias} maps to the palette`);
  }
});

test('the palette only applies while the shelf or catalog is visible', () => {
  assert.match(palette, /body:has\(#shelf:not\(\[hidden\]\)\),\s*body:has\(#catalog:not\(\[hidden\]\)\)\s*\{/);
  assert.match(palette, /body\[data-app-scheme="light"\]:has\(#shelf:not\(\[hidden\]\)\)/);
  assert.match(palette, /body\[data-app-scheme="dark"\]:has\(#catalog:not\(\[hidden\]\)\)/);
  assert.doesNotMatch(palette, /:root\s*\{[^}]*--app-canvas/);
  const readerDialogRule = appSettings.match(
    /body\[data-app-scheme="dark"\]:not\(:has\(#shelf:not\(\[hidden\]\)\)\):not\(:has\(#catalog:not\(\[hidden\]\)\)\)\s*\.settings\s*\{([^}]+)\}/,
  )?.[1] ?? '';
  assert.match(readerDialogRule, /--app-control:/);
  assert.match(readerDialogRule, /--app-line:/);
  assert.match(readerDialogRule, /--app-panel:/);
  assert.match(readerDialogRule, /background:\s*#292f2b/);
  assert.doesNotMatch(appSettings, /--app-background:/);
});

test('old shelf and bookstore greens are gone and every used token is declared', () => {
  for (const value of ['#f8fbf6', '#dce8df', '#cbdcd7', '#af8550', '#28332f', '#202c29', '#17211f', '#d4b47c']) {
    assert.equal(shelf.includes(value), false, `shelf still contains ${value}`);
  }
  for (const value of ['#2f625e', '#dce9e2', '#d9c7a8', '#9bc9bd', '#30443d', '#26312c']) {
    assert.equal(catalog.includes(value), false, `catalog still contains ${value}`);
  }
  assert.doesNotMatch(catalog, /--catalog-water|--catalog-sand/);
  assert.match(shelf, /#shelf-status:has\(\+ #shelf-retry:not\(\[hidden\]\)\)\s*\{\s*color:\s*var\(--app-danger\)/);
  assert.match(catalog, /#catalog-status\[data-state="error"\]\s*\{\s*color:\s*var\(--app-danger\)/);

  const tokens = declarations(palette);
  const used = new Set();
  for (const css of [shelf, catalog, appSettings]) {
    for (const match of css.matchAll(/var\((--app-[\w-]+)/g)) used.add(match[1]);
  }
  for (const name of used) assert.ok(tokens.has(name), `${name} is declared in shelf-palette.css`);
});

test('the stylesheet, favicon and server expose the shared palette', () => {
  assert.ok(html.indexOf('/app-settings.css') < html.indexOf('/shelf-palette.css'));
  assert.ok(html.indexOf('/shelf-palette.css') < html.indexOf('/shelf.css'));
  assert.match(server, /'shelf-palette\.css'/);
  assert.match(server, /shelf-palette\\\.css/);
  assert.match(smoke, /\/shelf-palette\.css/);
  assert.match(html, /<link rel="icon" type="image\/png" href="\/assets\/icons\/favicon-whale\.png">/);
  assert.doesNotMatch(html, /data:image\/svg\+xml;base64/);
});

test('shelf palette keeps text and control contrast at AA', () => {
  const tokens = declarations(palette);
  const [canvas, darkCanvas] = pair(tokens, '--app-canvas');
  const [surface, darkSurface] = pair(tokens, '--app-surface');
  const [ink, darkInk] = pair(tokens, '--app-ink');
  const [muted, darkMuted] = pair(tokens, '--app-muted');
  const [accent, darkAccent] = pair(tokens, '--app-accent');
  const [selected, darkSelected] = pair(tokens, '--app-selected');
  const [onAccent, darkOnAccent] = pair(tokens, '--app-on-accent');
  const [danger, darkDanger] = pair(tokens, '--app-danger');
  const [lineStrong, darkLineStrong] = pair(tokens, '--app-line-strong');

  for (const [foreground, background, minimum] of [
    [ink, surface, 4.5], [ink, canvas, 4.5],
    [muted, surface, 4.5], [muted, canvas, 4.5],
    [accent, surface, 4.5], [accent, canvas, 4.5], [accent, selected, 4.5],
    [lineStrong, surface, 3], [lineStrong, canvas, 3],
    [onAccent, accent, 4.5], [danger, surface, 4.5],
    [darkInk, darkSurface, 4.5], [darkInk, darkCanvas, 4.5],
    [darkMuted, darkSurface, 4.5], [darkMuted, darkCanvas, 4.5],
    [darkAccent, darkSurface, 4.5], [darkAccent, darkCanvas, 4.5], [darkAccent, darkSelected, 4.5],
    [darkLineStrong, darkSurface, 3], [darkLineStrong, darkCanvas, 3],
    [darkOnAccent, darkAccent, 4.5], [darkDanger, darkSurface, 4.5],
  ]) {
    assert.ok(contrast(foreground, background) >= minimum,
      `${foreground} on ${background} should reach ${minimum}:1`);
  }

  const coverColors = shelfSource.match(/const coverColors = \[([^\]]+)\]/)?.[1].match(/#[\da-f]{6}/gi);
  assert.ok(coverColors?.length);
  for (const cover of coverColors) {
    assert.ok(contrast(tokens.get('--app-cover-ink'), cover) >= 4.5,
      `cover ink should stay readable on ${cover}`);
  }
});
