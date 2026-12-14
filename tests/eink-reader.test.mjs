import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

test('volume keys consume a single page turn only in unobstructed reading mode', () => {
  const turns = [];
  const scope = {
    active: {}, readerPage: { hidden: false }, volumeKeys: { checked: true },
    document: { querySelector: () => null }, canGestureTurn: () => true,
    $: () => ({ hidden: true }), turn: next => turns.push(next),
  };
  runInNewContext(section('function volumePage(', 'function turnAcross('), scope);
  assert.equal(scope.volumePage('next'), true);
  assert.equal(scope.volumePage('next', true), true);
  assert.equal(scope.volumePage('prev'), true);
  assert.equal(scope.volumePage('unknown'), false);
  scope.volumeKeys.checked = false;
  assert.equal(scope.volumePage('next'), false);
  scope.volumeKeys.checked = true;
  scope.document.querySelector = () => ({});
  assert.equal(scope.volumePage('next'), false);
  scope.document.querySelector = () => null;
  scope.canGestureTurn = () => false;
  assert.equal(scope.volumePage('prev'), false);
  assert.deepEqual(turns, [true, false]);
});

test('e-ink keeps a single column paginated, while standard mobile scrolls', () => {
  for (const eInk of [true, false]) {
    const attrs = new Map();
    const renderer = {
      getAttribute: key => attrs.get(key), setAttribute: (key, value) => attrs.set(key, value),
      removeAttribute: key => attrs.delete(key), toggleAttribute() {},
    };
    const scope = {
      eInk, stage: { clientWidth: 768 }, font: 20, pageTurnMode: 'auto', columnPreference: 'auto',
      spacing: { 'reader-page-margin': 'standard' }, readerSpacing: { 'reader-page-margin': { standard: 26 } },
      readerPage: { hasAttribute: () => false },
    };
    runInNewContext(section('function readingColumns(', 'function applyStyles('), scope);
    scope.applyLayout({ view: { renderer } });
    assert.equal(attrs.get('max-column-count'), '1');
    assert.equal(attrs.get('flow'), eInk ? undefined : 'scrolled');
  }
});

test('e-ink does not wake the offline reader to poll for deployments', () => {
  const script = readFileSync(new URL('../app/build-refresh.js', import.meta.url), 'utf8');
  runInNewContext(script, {
    EASY2READ_PUBLIC_CONFIG: { eInk: true },
    document: { querySelector: () => ({ content: 'local' }) },
    setInterval: () => assert.fail('unexpected timer'),
  });
});
