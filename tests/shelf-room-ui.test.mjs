import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const shelfCss = readFileSync(new URL('../app/shelf.css', import.meta.url), 'utf8');
const catalogCss = readFileSync(new URL('../app/catalog.css', import.meta.url), 'utf8');

function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.notEqual(from, -1, `missing start marker: ${start}`);
  assert.notEqual(to, -1, `missing end marker: ${end}`);
  return source.slice(from, to);
}

test('bookshelf header uses a text-only bilingual brand, text capsule and import action', () => {
  const header = between(html, '<header class="top"', '</header>');
  const brand = between(header, '<button class="brand"', '</button>');
  const nav = between(header, '<nav class="product-nav"', '</nav>');
  const actions = header.slice(
    header.indexOf('<div class="shelf-actions">'),
    header.indexOf('<button id="app-settings-button"'),
  );

  assert.match(brand, />鱼悦读 · Joyfin</);
  assert.doesNotMatch(brand, /brand-mark|whale-mark|<svg|<img|Inkfin|brand-slogan|会书中之意/);

  assert.match(nav, /id="nav-shelf"[^>]*aria-current="page"[^>]*>书架</);
  assert.match(nav, /id="nav-catalog"[^>]*>书城</);
  assert.doesNotMatch(nav, /<svg|nav-me|import-menu-toggle/);
  assert.match(actions, /id="shelf-import-toggle"[^>]*aria-label="导入书籍"/);
  assert.match(actions, /id="shelf-import-menu"[^>]*hidden/);
  assert.match(actions, /id="shelf-import-file"[^>]*>导入文档</);
  assert.match(actions, /id="shelf-import-article"[^>]*>粘贴文章</);
  assert.match(actions, /id="nav-me"[^>]*aria-label="我的"[^>]*title="我的"/);
  assert.match(actions, /<span>我的<\/span>/);
  assert.doesNotMatch(actions, /shelf-search-toggle/);
  assert.match(header, /id="file"[^>]*hidden/);
});

test('the shelf and catalog share a fixed cover grid', () => {
  assert.doesNotMatch(html, /id="(?:shelf|catalog)-layout-toggle"/);
  assert.match(html, /<h1>我的书架<\/h1>/);
  assert.match(html, /id="books"[^>]*class="books"/);
  assert.match(shelfCss, /:is\(\.books, \.catalog-grid\)\s*\{[^}]*grid-template-columns:\s*repeat\(4,/);
  assert.match(shelfCss, /\.book-cover\s*\{[^}]*aspect-ratio:\s*2\s*\/\s*3/s);
  assert.match(shelfCss, /\.book-cover-default\s*\{[^}]*flex-direction:\s*column;[^}]*justify-content:\s*space-between/s);
  assert.match(shelfCss, /\.book-name\s*\{[^}]*font:[^;]*var\(--book\)/s);
});

test('bookshelf uses a full-height workspace with a quiet split toolbar', () => {
  assert.match(shelfCss, /\.app-workspace\s*\{[^}]*background:\s*var\(--app-canvas\)/s);
  assert.match(shelfCss, /\.app-page\s*\{[^}]*inset:\s*0\s*!important;[^}]*width:\s*auto\s*!important;[^}]*height:\s*auto\s*!important/s);
  assert.match(shelfCss, /\.app-page\s*\{[^}]*border:\s*0;[^}]*border-radius:\s*0;[^}]*box-shadow:\s*none/s);
  assert.doesNotMatch(shelfCss, /\.page-resize|\.mobile-room-nav/);
  assert.match(shelfCss, /#shelf-tools\s*\{[^}]*background:\s*var\(--app-surface\)/s);
  assert.match(shelfCss, /#shelf-tools::after\s*\{[^}]*display:\s*none/s);
  assert.match(shelfCss, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*?\.book-cover/s);
  assert.match(shelfCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition:\s*none/s);
});

test('mobile stacks the text capsule below the brand while keeping import and profile visible', () => {
  assert.match(
    shelfCss,
    /@media \(max-width: 760px\)[\s\S]*?#shelf-tools\s*\{[^}]*grid-template-areas:\s*"brand actions"\s*"nav nav";[^}]*row-gap:\s*16px/s,
  );
  assert.match(shelfCss, /@media \(max-width: 760px\)[\s\S]*?\.product-nav\s*\{[^}]*grid-area:\s*nav;[^}]*width:\s*100%/s);
  assert.match(shelfCss, /@media \(max-width: 760px\)[\s\S]*?\.shelf-actions\s*\{[^}]*grid-area:\s*actions/s);
  assert.match(shelfCss, /@media \(max-width: 760px\)[\s\S]*?\.shelf-import-button\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px/s);
});

test('catalog reuses the brand header and switches from four covers to two on mobile', () => {
  assert.match(html, /<main id="catalog" class="catalog" hidden>/);
  assert.match(html, /id="catalog-search"/);
  assert.match(html, /id="catalog-filter-toggle"/);
  assert.match(html, /id="catalog-books" class="catalog-grid"/);
  assert.match(shelfCss, /@media \(max-width: 760px\)[\s\S]*?:is\(\.books, \.catalog-grid\)\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
  assert.match(catalogCss, /\.catalog-tools\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0/s);
});

test('import remains available from My while the existing navigation interfaces stay wired', () => {
  const me = between(html, '<dialog id="me"', '<dialog id="public-account"');
  const actions = between(me, '<section id="me-overview-panel"', '<section id="me-reading-panel"');

  assert.match(actions, /id="import"[^>]*aria-haspopup="dialog">导入文档/);
  assert.match(actions, /id="import-article"[^>]*aria-haspopup="dialog">粘贴文章/);
  assert.match(actions, /id="me-settings"/);
  assert.match(actions, /id="me-support"/);
  assert.match(between(me, '<section id="me-support-panel"', '</section>'), /id="me-feedback"/);
  assert.doesNotMatch(html, /id="import-menu-toggle"|id="import-menu"|shelf-import-compat|mobile-room-nav/);
  assert.match(html, /id="shelf-import-toggle"/);
  assert.match(html, /id="home"/);
  assert.match(html, /id="nav-shelf"/);
  assert.match(html, /id="nav-catalog"/);
  assert.match(html, /id="nav-me"/);
  assert.match(html, /id="file"/);
});
