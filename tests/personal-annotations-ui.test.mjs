import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  captureSelection,
  comparePersonalAnnotations,
  personalAnnotationKey,
  placeSelectionToolbar,
  selectionToolbarPosition,
} from '../app/personal-annotations.js';

const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');

function range(text, doc = {}) {
  return {
    collapsed: false,
    startContainer: { ownerDocument: doc },
    endContainer: { ownerDocument: doc },
    toString: () => text,
  };
}

test('selection snapshots keep the exact CFI and normalized quote', () => {
  const doc = {};
  const selected = range('  first\nsecond  ', doc);
  doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => selected });
  const view = { getCFI: (_index, value) => value === selected ? 'epubcfi(/6/2!/4/2)' : null };
  assert.deepEqual(captureSelection(view, 1, doc), {
    index: 1,
    quote: 'first second',
    range: selected,
    rangeCfi: 'epubcfi(/6/2!/4/2)',
  });
});

test('collapsed and cross-document selections are ignored', () => {
  const doc = {};
  const collapsed = range('ignored', doc);
  collapsed.collapsed = true;
  doc.getSelection = () => ({ isCollapsed: true, rangeCount: 0, getRangeAt: () => collapsed });
  assert.equal(captureSelection({ getCFI: () => 'epubcfi(/6/2!/4/2)' }, 0, doc), null);

  const first = {};
  const second = {};
  const crossed = range('crossed', first);
  crossed.endContainer = { ownerDocument: second };
  first.getSelection = () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => crossed });
  assert.equal(captureSelection({ getCFI: () => 'epubcfi(/6/2!/4/2)' }, 0, first), null);
});

test('selection toolbar anchors to the center of the top selected line', () => {
  const boundary = { left: 20, top: 15, width: 360 };
  const rects = [
    { left: 45, right: 290, top: 104, bottom: 124 },
    { left: 110, right: 155, top: 80, bottom: 100 },
    { left: 155, right: 250, top: 82, bottom: 100 },
  ];
  assert.deepEqual(selectionToolbarPosition(rects, boundary), { left: 160, top: 65 });
  const toolbar = { offsetWidth: 200, offsetHeight: 44, style: {} };
  placeSelectionToolbar(toolbar, rects, boundary);
  assert.equal(toolbar.hidden, false);
  assert.equal(toolbar.style.left, '160px');
  assert.equal(toolbar.style.top, '57px');
  placeSelectionToolbar(toolbar, [], boundary);
  assert.equal(toolbar.hidden, true);
});

test('selection completion schedules the toolbar for the next frame without a timer', () => {
  const handlers = new Map();
  const frames = new Map();
  let nextFrame = 0;
  let shown = 0;
  const session = {};
  const scope = {
    active: session, personalNote: { open: false }, toc: { hidden: true },
    clearPersonalSelection() {}, capturePersonalSelection() { shown++; },
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const doc = { addEventListener: (event, handler) => handlers.set(event, handler),
    getSelection: () => ({ isCollapsed: false }) };
  runInNewContext(reader.slice(reader.indexOf('function bindPersonalSelection('),
    reader.indexOf('function bindPersonalSelectionOnce(')), scope);
  scope.bindPersonalSelection(session, doc, 0);
  const pointer = { isPrimary: true, pointerId: 1 };
  handlers.get('pointerdown')(pointer);
  handlers.get('selectionchange')();
  assert.equal(frames.size, 0);
  handlers.get('pointerup')(pointer);
  handlers.get('selectionchange')();
  assert.equal(frames.size, 1);
  frames.values().next().value();
  assert.equal(shown, 1);
});

test('personal notes sort by section and EPUB CFI position', () => {
  const notes = [
    { sectionIndex: 1, rangeCfi: 'epubcfi(/6/2!/4/2/1:0)', createdAt: 1 },
    { sectionIndex: 0, rangeCfi: 'epubcfi(/6/2!/4/10/1:0)', createdAt: 2 },
    { sectionIndex: 0, rangeCfi: 'epubcfi(/6/2!/4/2/1:0)', createdAt: 3 },
  ].sort(comparePersonalAnnotations);
  assert.deepEqual(notes.map(item => item.sectionIndex), [0, 0, 1]);
  assert.deepEqual(notes.slice(0, 2).map(item => item.rangeCfi),
    ['epubcfi(/6/2!/4/2/1:0)', 'epubcfi(/6/2!/4/10/1:0)']);
  assert.equal(personalAnnotationKey('abc'), 'personal:abc');
});

test('reader wires selection, persisted marks, notebook return and undo', () => {
  for (const id of ['selection-tools', 'quote-selection', 'personal-mark-menu', 'personal-note', 'toc', 'toc-tab', 'notes-tab', 'book-notes', 'annotation-undo']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(reader, /capturePersonalSelection\(session, doc, index\)/);
  assert.match(reader, /\/api\/books\/\$\{active\.id\}\/annotations/);
  assert.match(reader, /key: personalAnnotationKey\(annotation\.id\)/);
  assert.match(reader, /notesReturnState\.scroll/);
  assert.match(reader, /undoPersonalDelete/);
  assert.match(reader, /openPersonalMarkMenu\(annotation,/);
  assert.match(reader, /async function deletePersonalMark\(\)/);
});

test('AI supplement deletion is a source-scoped visibility update with undo', () => {
  assert.match(reader, /async function hideOpenSupplement\(\)/);
  assert.match(reader,
    /\/supplements\/\$\{item\.supplementKey\}[\s\S]*?'PATCH'[\s\S]*?hidden: true[\s\S]*?origin: item\.origin/);
  assert.match(reader, /session\.hiddenSupplements\.add\(item\.supplementKey\)/);
  assert.match(reader, /async function undoSupplementHide\(\)[\s\S]*?hidden: false/);
  assert.match(reader, /supplementPassageCfi/);
  assert.match(html, /id="hide-supplement"/);
});


test('directory and notes share one panel with top tabs', () => {
  const index = html.slice(html.indexOf('<aside id="toc"'), html.indexOf('<section id="stage"'));
  const toolbar = html.slice(html.indexOf('<header id="reader-tools"'), html.indexOf('</header>', html.indexOf('<header id="reader-tools"')));
  assert.match(index, /class="reader-index-tabs" role="tablist"/);
  assert.match(index, /id="toc-tab"[^>]*role="tab"[^>]*aria-selected="true"/);
  assert.match(index, /id="notes-tab"[^>]*role="tab"[^>]*aria-selected="false"/);
  assert.match(index, /id="toc-pane"[^>]*role="tabpanel"/);
  assert.match(index, /id="book-notes"[^>]*role="tabpanel"[^>]*hidden/);
  assert.doesNotMatch(toolbar, /id="book-notes-toggle"/);
  assert.match(toolbar, /id="fish-open"/);
  assert.match(reader, /\$\('fish-open'\)\.onclick = \(\) => \{[\s\S]*?setToolPanel\(null\)/);
  const css = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');
  assert.match(css, /\.reader-index-tabs\s*\{[^}]*grid-template-columns:\s*1fr 1fr/);
});

test('notes combine personal highlights, written annotations and bookmarks in reading order', () => {
  const scope = { comparePersonalAnnotations };
  runInNewContext(reader.slice(
    reader.indexOf('function personalAnnotations('),
    reader.indexOf('function supplementMarkKey('),
  ) + reader.slice(
    reader.indexOf('function combinedBookNotes('),
    reader.indexOf('function renderBookNotes('),
  ), scope);
  const session = {
    personalItems: new Map([
      ['highlight', {
        id: 'highlight', body: '', sectionIndex: 0,
        rangeCfi: 'epubcfi(/6/2!/4/20/1:0)', chapterLabel: '第一章', quote: '划线原文',
      }],
      ['annotation', {
        id: 'annotation', body: '我的想法', sectionIndex: 0,
        rangeCfi: 'epubcfi(/6/2!/4/2/1:0)', chapterLabel: '第一章', quote: '批注原文',
      }],
    ]),
    bookmarks: [{
      cfi: 'epubcfi(/6/2!/4/10/1:0)', sectionIndex: 0,
      chapterLabel: '第一章', quote: '书签位置',
    }],
  };
  const notes = scope.combinedBookNotes(session);
  assert.deepEqual(Array.from(notes, item => item.kind), ['annotation', 'bookmark', 'highlight']);
  assert.ok(notes.every(item => !('tags' in item)));
});

test('directory tabs switch panes and keep one tab in the tab order', () => {
  const attributes = new Map();
  const element = name => ({
    name,
    hidden: false,
    tabIndex: 0,
    setAttribute(key, value) { attributes.set(this.name + ':' + key, value); },
  });
  const tocPane = element('pane'), bookNotes = element('notes');
  const tocTab = element('toc'), notesTab = element('tab');
  const scope = { tocPane, bookNotes, tocTab, notesTab };
  runInNewContext(reader.slice(
    reader.indexOf('function setReaderIndexTab('),
    reader.indexOf('function prepareReaderNotes('),
  ), scope);
  scope.setReaderIndexTab('notes');
  assert.equal(tocPane.hidden, true);
  assert.equal(bookNotes.hidden, false);
  assert.equal(attributes.get('toc:aria-selected'), 'false');
  assert.equal(attributes.get('tab:aria-selected'), 'true');
  assert.equal(tocTab.tabIndex, -1);
  assert.equal(notesTab.tabIndex, 0);
});

test('note loading errors survive a later bookmark refresh and offer retry', () => {
  class Element {
    children = [];
    dataset = {};
    textContent = '';
    className = '';
    scrollTop = 0;
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
  }
  const status = new Element(), list = new Element();
  const scope = {
    comparePersonalAnnotations,
    document: { createElement: () => new Element() },
    $: id => id === 'book-notes-status' ? status : list,
    notesReturnState: undefined,
    active: undefined,
    closeBookNotes() {},
    navigate() {},
    goToPersonalAnnotation() {},
    loadPersonalAnnotations() {},
    loadBookBookmarks() {},
  };
  runInNewContext(reader.slice(
    reader.indexOf('function personalAnnotations('),
    reader.indexOf('function supplementMarkKey('),
  ) + reader.slice(
    reader.indexOf('function combinedBookNotes('),
    reader.indexOf('function setReaderIndexTab('),
  ), scope);
  const session = {
    id: 'sample', personalItems: new Map(), bookmarks: [],
    noteLoadError: '笔记读取失败', bookmarkError: '书签读取失败',
  };
  scope.active = session;
  scope.renderBookNotes(session);
  assert.match(status.textContent, /部分笔记暂时无法读取/);
  assert.match(status.textContent, /部分书签暂时无法读取/);
  assert.deepEqual(list.children.map(row => row.children[0].textContent), ['重新读取笔记', '重新读取书签']);
});

test('clicking a bookmark note preserves the notes list scroll position', () => {
  class Element {
    children = [];
    dataset = {};
    textContent = '';
    className = '';
    scrollTop = 42;
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
  }
  const status = new Element(), list = new Element();
  const scope = {
    comparePersonalAnnotations,
    document: { createElement: () => new Element() },
    $: id => id === 'book-notes-status' ? status : list,
    notesReturnState: undefined,
    active: undefined,
    closeBookNotes() {},
    navigate(_session, task) { task(); },
    goToPersonalAnnotation() {},
    loadPersonalAnnotations() {},
    loadBookBookmarks() {},
  };
  runInNewContext(reader.slice(
    reader.indexOf('function personalAnnotations('),
    reader.indexOf('function supplementMarkKey('),
  ) + reader.slice(
    reader.indexOf('function combinedBookNotes('),
    reader.indexOf('function setReaderIndexTab('),
  ), scope);
  const session = {
    id: 'sample', personalItems: new Map(), bookmarks: [{
      cfi: 'epubcfi(/6/2!/4/2/1:0)', sectionIndex: 0,
      chapterLabel: '第一章', quote: '书签位置',
    }],
    navigateBusy: false,
    view: { async goTo() { return true; }, focus() {} },
  };
  scope.active = session;
  scope.renderBookNotes(session);
  list.children[0].children[0].onclick();
  assert.equal(scope.notesReturnState.bookId, 'sample');
  assert.equal(scope.notesReturnState.scroll, 42);
});
