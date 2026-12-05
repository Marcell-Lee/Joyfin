import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');
const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');

test('reader status failures leave no visible chrome and are sent to the admin endpoint', () => {
  assert.doesNotMatch(html, /id="(?:reader-alert|reader-menu|page-status|configure-model)"/);
  assert.doesNotMatch(reader, /查看提示/);
  assert.match(reader, /fetch\('\/api\/reader-failures'/);
});

test('reader toolbar keeps core controls direct and uses fish instead of a three-dot menu', () => {
  const toolbar = html.slice(
    html.indexOf('<header id="reader-tools"'),
    html.indexOf('</header>', html.indexOf('<header id="reader-tools"')),
  );

  assert.match(toolbar, /id="reader-appearance"/);
  assert.match(toolbar, /id="reader-search"/);
  assert.match(toolbar, /id="reader-add-shelf"[^>]*aria-label="加入书架"[^>]*hidden/);
  assert.match(css, /\.reader-tool-group svg\s*\{[^}]*width:\s*19px;[^}]*height:\s*19px;[^}]*stroke-width:\s*1\.65;/);
  const addShelf = toolbar.slice(
    toolbar.indexOf('id="reader-add-shelf"'),
    toolbar.indexOf('</button>', toolbar.indexOf('id="reader-add-shelf"')),
  );
  assert.match(addShelf, /<svg class="reader-add-shelf-glyph" data-icon="library-add" viewBox="0 0 24 24" aria-hidden="true">/);
  assert.match(addShelf, /<path d="M4 5\.5h4\.5v13H4zM10\.5 5\.5H15v13h-4\.5z"\/>/);
  assert.match(addShelf, /<path d="M3 19\.5h18"\/>/);
  assert.match(addShelf, /<path d="M19 8v5m-2\.5-2\.5h5"\/>/);
  assert.doesNotMatch(addShelf, /M5 4\.5h10\.5A1\.5/);
  assert.match(toolbar, /id="fish-open"[^>]*aria-label="伴读"/);
  assert.doesNotMatch(toolbar, /id="reader-more"/);
  assert.doesNotMatch(css, /#reader-appearance, #reader-search \{ display: none; \}/);
  assert.match(css, /\.whale-mark\s*\{[^}]*background:\s*url\("\.\/assets\/icons\/whale-mark\.png"\)/);
  assert.doesNotMatch(css, /\.whale-mark\s*\{[^}]*\bmask:/);
  assert.match(css, /:where\(#reader\) \.whale-mark\s*\{[^}]*background:\s*none/);
  assert.match(css, /:where\(#reader\) \.whale-mark::before\s*\{[^}]*background:\s*currentColor;[^}]*whale-reader-outline\.png/);
  assert.doesNotMatch(css, /#understand-selection\s*\{[^}]*color:\s*#/);
  assert.match(css, /:where\(#reader\) \.whale-mark::after\s*\{[^}]*background:\s*var\(--reader-whale-smile,/);
  assert.doesNotMatch(css, /#reader\[data-appearance-scheme="night"\] \.whale-mark[^\{]*\{[^}]*filter:/);
  assert.match(reader, /function addPreviewToShelf\(\)/);
  assert.match(reader, /session\.catalogPreview/);
  assert.match(reader, /if \(!session\.catalogPreview\) void analyze/);
  assert.match(reader, /function bindPersonalSelectionOnce/);
  assert.match(reader, /if \(active !== session\) \{\s*void catalogController\.refreshMembership\(\);/);
});

test('removed reader menu actions leave no DOM, dialogs or handlers behind', () => {
  for (const id of [
    'show-note',
    'reanalyze-page',
    'choose-paragraph',
    'workspace-reset',
    'reader-model-settings',
    'paragraph-picker',
    'book-notes-toggle',
    'reader-menu-appearance',
    'reader-menu-search',
  ]) {
    assert.doesNotMatch(html, new RegExp(`id="${id}"`));
    assert.doesNotMatch(reader, new RegExp(id.replace('-', '\\-')));
  }
  assert.doesNotMatch(html, /id="reader-more"/);
  assert.doesNotMatch(reader, /\$\('reader-more'\)/);
});

test('reader chrome keeps the requested compact hierarchy and portrait behavior', () => {
  assert.doesNotMatch(css, /reader-menu-unfold|reader-menu-mobile|reader-menu-actions/);
  assert.match(css, /#book-title \{[\s\S]*?font-size: 11px;[\s\S]*?font-weight: 450/);
  assert.match(css, /#chapter \{ display: none; \}/);
  assert.match(css, /@media \(orientation: portrait\) \{\s*\.page-turn \{ display: none !important; \}/);
});

test('the active bookmark glows through its icon without a square selected background', () => {
  assert.match(css,
    /#reader-bookmark\[aria-pressed="true"\] \{[\s\S]*?background: transparent;[\s\S]*?box-shadow: none;/);
  assert.match(css,
    /#reader-bookmark\[aria-pressed="true"\] svg \{[\s\S]*?fill: currentColor;[\s\S]*?drop-shadow/);
});
