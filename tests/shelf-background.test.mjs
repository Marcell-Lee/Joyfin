import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the shelf and catalog share a full-height workspace and canvas', () => {
  const css = readFileSync(new URL('../app/shelf.css', import.meta.url), 'utf8');
  const rule = css.match(/body:has\(#shelf:not\(\[hidden\]\)\),\s*body:has\(#catalog:not\(\[hidden\]\)\)\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(rule, /height:\s*100dvh/);
  assert.match(rule, /overflow:\s*hidden/);
  assert.match(rule, /var\(--app-canvas\)/);
  const workspace = css.match(/\.app-workspace\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(workspace, /height:\s*100dvh/);
  assert.match(workspace, /background:\s*var\(--app-canvas\)/);
  const page = css.match(/\.app-page\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(page, /background:\s*transparent/);
  assert.match(page, /border:\s*0/);
  assert.match(page, /border-radius:\s*0/);
  assert.match(page, /box-shadow:\s*none/);
  const view = css.match(/\.app-page-view\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(view, /overflow-y:\s*auto/);
  assert.match(view, /overscroll-behavior:\s*contain/);
  assert.doesNotMatch(css, /--shelf-sun|--shelf-jade|--shelf-water|--shelf-gold/);
});
