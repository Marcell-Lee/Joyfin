import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');

function button() {
  const attributes = new Map();
  return {
    attributes,
    dataset: {},
    disabled: false,
    textContent: '',
    title: '',
    toggleAttribute(name, enabled) {
      if (enabled) attributes.set(name, '');
      else attributes.delete(name);
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
  };
}

test('page analysis swaps the fish for a spinner and ignores stale completion', () => {
  const fishButton = button();
  const session = { version: 4, loadingVersion: 4, catalogPreview: false };
  const scope = {
    active: session,
    fishDisplayMode: 'chat',
    $: id => {
      assert.equal(id, 'fish-open');
      return fishButton;
    },
  };
  runInNewContext(reader.slice(
    reader.indexOf('function syncFishButtonState('),
    reader.indexOf('function syncFishDisplayMenu('),
  ) + reader.slice(
    reader.indexOf('function setPageLoading('),
    reader.indexOf('function refreshBookmarkList('),
  ), scope);

  scope.syncFishButtonState();
  assert.equal(fishButton.attributes.get('aria-busy'), 'true');
  assert.equal(fishButton.title, '正在生成本页会意');
  assert.equal(fishButton.attributes.get('aria-label'), '正在生成本页会意');

  session.loadingVersion = 5;
  scope.setPageLoading(session, false, 4);
  assert.equal(session.loadingVersion, 5);
  assert.equal(fishButton.attributes.get('aria-busy'), 'true');

  scope.setPageLoading(session, false, 5);
  assert.equal(session.loadingVersion, undefined);
  assert.equal(fishButton.attributes.get('aria-busy'), 'false');
  assert.equal(fishButton.title, '伴读');
  assert.equal(fishButton.attributes.get('aria-label'), '打开伴读聊天');
});

test('both fish controls expose readable loading spinners and honor reduced motion', () => {
  assert.match(html, /id="fish-open"[^>]*aria-label="伴读"/);
  assert.match(css, /#fish-open\[aria-busy="true"\] \.whale-mark\s*\{\s*display:\s*none/);
  assert.match(css, /#understand-selection\[data-state="loading"\] \.whale-mark\s*\{\s*display:\s*none/);
  assert.match(css, /#fish-open\[aria-busy="true"\]::after,\s*#understand-selection\[data-state="loading"\]::after\s*\{[^}]*border-radius:\s*50%;[^}]*animation:\s*reader-tool-loading/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?#understand-selection\[data-state="loading"\]::after\s*\{\s*animation:\s*none/);
});

test('a highlight-only delete action removes the mark without opening the note dialog', async () => {
  const menuButton = button();
  const annotation = {
    id: 'a'.repeat(64),
    body: '',
    quote: '原文',
    rangeCfi: 'epubcfi(/6/2!/4/2,/1:0,/1:8)',
    revision: 2,
  };
  const calls = { removed: 0, closed: 0, marks: 0, undo: 0, status: [] };
  const session = {
    id: 'sample',
    view: {
      deleteAnnotation: async value => {
        assert.equal(value.value, annotation.rangeCfi);
        assert.equal(value.key, 'personal:' + annotation.id);
      },
    },
  };
  const scope = {
    active: session,
    personalMarkMenuAnnotation: annotation,
    $: () => menuButton,
    personalAnnotationKey: id => 'personal:' + id,
    sendJson: async (path, method, payload) => {
      assert.equal(path, `/api/books/sample/annotations/${annotation.id}`);
      assert.equal(method, 'DELETE');
      assert.equal(payload.revision, 2);
      return { deleted: annotation };
    },
    removePersonalAnnotation: () => { calls.removed++; },
    closePersonalMarkMenu: () => {
      calls.closed++;
      scope.personalMarkMenuAnnotation = undefined;
      menuButton.disabled = false;
      menuButton.textContent = '删除划线';
    },
    renderPersonalMarks: async () => { calls.marks++; },
    showPersonalUndo: () => { calls.undo++; },
    setStatus: (...args) => calls.status.push(args),
  };
  runInNewContext(reader.slice(
    reader.indexOf('async function deletePersonalMark('),
    reader.indexOf('function showSupplementUndo('),
  ), scope);

  await scope.deletePersonalMark();

  assert.equal(calls.removed, 1);
  assert.equal(calls.closed, 1);
  assert.equal(calls.marks, 1);
  assert.equal(calls.undo, 1);
  assert.equal(calls.status[0][0], '已删除划线');
  assert.match(html, /<div id="personal-mark-menu"[^>]*role="dialog"[^>]*hidden>/);
  assert.match(html, /<button id="delete-personal-mark" type="button">删除划线<\/button>/);
});

test('a delayed delete does not close a different highlight menu', async () => {
  const menuButton = button();
  const annotation = { id: 'a', body: '', rangeCfi: 'range-a', revision: 1 };
  const request = Promise.withResolvers();
  const calls = { closed: 0, removed: 0, undo: 0 };
  const session = { id: 'sample', view: { deleteAnnotation: async () => {} } };
  const scope = {
    active: session,
    personalMarkMenuAnnotation: annotation,
    $: () => menuButton,
    personalAnnotationKey: id => 'personal:' + id,
    sendJson: () => request.promise,
    removePersonalAnnotation: () => { calls.removed++; },
    closePersonalMarkMenu: () => { calls.closed++; },
    renderPersonalMarks: async () => {},
    showPersonalUndo: () => { calls.undo++; },
    setStatus() {},
  };
  runInNewContext(reader.slice(
    reader.indexOf('async function deletePersonalMark('),
    reader.indexOf('function showSupplementUndo('),
  ), scope);

  const deleting = scope.deletePersonalMark();
  scope.personalMarkMenuAnnotation = { id: 'b', body: '', rangeCfi: 'range-b', revision: 1 };
  request.resolve({ deleted: annotation });
  await deleting;

  assert.equal(calls.closed, 0);
  assert.equal(calls.removed, 1);
  assert.equal(calls.undo, 1);
  assert.equal(scope.personalMarkMenuAnnotation.id, 'b');
});

test('clicking another reader control closes the highlight menu', () => {
  assert.match(reader,
    /readerPage\.addEventListener\('pointerdown', event => \{\s*if \(!personalMarkMenu\.contains\(event\.target\)\) closePersonalMarkMenu\(\);\s*\}, true\)/);
});
