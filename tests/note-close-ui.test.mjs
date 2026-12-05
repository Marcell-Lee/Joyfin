import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');

test('opening a reading supplement focuses its dialog instead of the close button', () => {
  const start = source.indexOf('function focusOpenedNote(');
  const end = source.indexOf('\n}', start) + 2;
  const note = {
    tabIndex: undefined,
    focus(options) {
      this.focusOptions = options;
    },
  };
  const scope = { note };

  assert.ok(start >= 0 && end > start);
  runInNewContext(source.slice(start, end), scope);
  scope.focusOpenedNote();

  assert.equal(note.tabIndex, -1);
  assert.equal(JSON.stringify(note.focusOptions), JSON.stringify({ preventScroll: true }));
  assert.equal(source.includes("$('close-note').focus"), false);
});

test('the supplement close control is small, quiet, and has no circular focus ring', () => {
  const start = css.indexOf('#close-note {');
  const end = css.indexOf('\n}', start) + 2;
  const rule = css.slice(start, end);

  assert.ok(start >= 0 && end > start);
  assert.match(rule, /width:\s*32px/);
  assert.match(rule, /height:\s*32px/);
  assert.match(rule, /font-size:\s*15px/);
  assert.doesNotMatch(rule, /border-radius:\s*50%/);
  assert.match(css, /#close-note:focus-visible\s*\{\s*outline:\s*none/);
  assert.match(css, /\.note:focus\s*\{\s*outline:\s*none;\s*\}/);
});

test('reader and dialog containers suppress native outlines while controls keep a focus indicator', () => {
  assert.match(css, /#viewport > foliate-view:focus,\s*#viewport > foliate-view::part\(filter\):focus\s*\{\s*outline:\s*none/);
  assert.match(css, /\.note-body:focus\s*\{\s*outline:\s*none/);
  assert.match(css, /\.settings:focus\s*\{\s*outline:\s*none/);
  assert.match(css, /button:focus-visible\s*\{\s*outline:\s*2px solid var\(--green\)/);
  assert.match(css, /#note-comment:focus-visible\s*\{\s*outline:\s*2px solid var\(--green\)/);
});
