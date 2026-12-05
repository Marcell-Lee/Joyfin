import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  isNoteReference,
  noteReferenceRange,
  readFootnote,
  readRangeFootnotes,
  withParagraphFootnotes,
} from '../app/footnotes.js';

function element(attrs = {}, text = '', parent = null) {
  return {
    localName: 'p', textContent: text, parentElement: parent,
    getAttribute(name) { return attrs[name] || null; },
    getAttributeNS(ns, name) { return attrs[`epub:${name}`] || null; },
    closest() { return parent; },
    cloneNode() { return { textContent: text, querySelectorAll() { return []; } }; },
  };
}

test('EPUB note references resolve their content without navigating', async () => {
  const source = element({ 'epub:type': 'noteref' }, '1');
  const target = element({ id: 'note-1' }, '这是一条注释。');
  const book = { sections: [{ createDocument: async () => ({}) }], resolveHref: () => ({ index: 0, anchor: () => target }) };
  assert.equal(isNoteReference(source), true);
  assert.equal(await readFootnote(book, 'notes.xhtml#note-1', source), '这是一条注释。');
});

test('EPUB 2 empty note anchor resolves its parent and ordinary links are not notes', async () => {
  const paragraph = element({}, '脚注正文');
  const target = element({ id: 'footnote1' }, '', paragraph);
  const book = { sections: [{ createDocument: async () => ({}) }], resolveHref: () => ({ index: 0, anchor: () => target }) };
  assert.equal(await readFootnote(book, 'notes.xhtml#footnote1', element({}, '1')), '脚注正文');
  const heading = element({ id: 'chapter-1' }, '第一章');
  book.resolveHref = () => ({ index: 0, anchor: () => heading });
  assert.equal(await readFootnote(book, 'chapter.xhtml#chapter-1', element({}, '第一章')), null);
  assert.equal(await readFootnote(book, 'chapter.xhtml', element({}, '第一章')), null);
});

test('notes outside the spine resolve by manifest path', async () => {
  const note = element({ role: 'doc-footnote' }, '尾注内容');
  const item = {};
  const book = { sections: [], resolveHref: () => ({ index: -1 }),
    resources: { getItemByHref: href => href === 'notes.xhtml' ? item : null },
    loadDocument: async found => ({ getElementById: id => found === item && id === 'n1' ? note : null }) };
  assert.equal(await readFootnote(book, 'notes.xhtml#n1', element({}, '1')), '尾注内容');
});

test('a missing marked note reports a retryable error', async () => {
  const book = { sections: [], resolveHref: () => null };
  await assert.rejects(readFootnote(book, 'notes.xhtml#n1', element({ role: 'doc-noteref' })), /注释/);
});

test('numeric marker lifts only its preceding sentence in the same text node', () => {
  const calls = [];
  const previousSibling = { nodeType: 3, data: '前一句。这里是注释对应的句子。' };
  const source = { textContent: '1', previousSibling, ownerDocument: { createRange: () => ({
    selectNodeContents() {}, setStart(node, offset) { calls.push([node.data, offset]); },
    setEndAfter() { calls.push('end'); },
  }) } };
  noteReferenceRange(source);
  assert.deepEqual(calls, [[previousSibling.data, 4], 'end']);
});

test('closing while a note is loading prevents its late popup', async () => {
  const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
  const close = source.slice(source.indexOf('function closeNote('), source.indexOf('function visibleFrameBounds('));
  const listener = source.slice(source.indexOf("view.addEventListener('link', event => {"), source.indexOf("view.addEventListener('draw-annotation'"));
  let handler, resolveNote, lifted = false;
  const session = { linkRequest: 1, version: 0, indices: new WeakMap() };
  const scope = { session, active: session, book: { sections: [] }, note: { hidden: true },
    view: { addEventListener(type, callback) { handler = callback; }, goTo() { throw new Error('unexpected navigation'); } },
    readFootnote: () => new Promise(resolve => { resolveNote = resolve; }),
    lift() { lifted = true; }, noteReferenceRange() {}, isNoteReference() { return true; },
  };
  runInNewContext(close + '\n' + listener, scope);
  let prevented = false;
  handler({ detail: { a: { ownerDocument: {} }, href: 'notes.xhtml#n1' }, preventDefault() { prevented = true; } });
  scope.closeNote(true);
  resolveNote('delayed note');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prevented, true);
  assert.equal(lifted, false);
});

test('untyped Chinese note marker with reciprocal link opens the target paragraph', async () => {
  const source = element({ id: 'nk0001' }, '注');
  const paragraph = element({}, '测试注释正文');
  const target = element({ id: 'nh0001', href: '#nk0001' }, '注', paragraph);
  target.localName = 'a';
  const book = { sections: [{ createDocument: async () => ({}) }], resolveHref: () => ({ index: 0, anchor: () => target }) };
  assert.equal(await readFootnote(book, 'chapter.xhtml#nh0001', source, 'chapter.xhtml'), '测试注释正文');
  target.getAttribute = name => name === 'href' ? '#other' : null;
  assert.equal(await readFootnote(book, 'chapter.xhtml#nh0001', source, 'chapter.xhtml'), null);
});

test('wrapped Chinese note marker lifts the preceding sentence', () => {
  const calls = [];
  const previousSibling = { nodeType: 3, data: '前句。需要注释的句子' };
  const source = { textContent: '注', parentElement: { localName: 'span', previousSibling }, ownerDocument: { createRange: () => ({
    selectNodeContents() {}, setStart(node, offset) { calls.push([node.data, offset]); }, setEndAfter() { calls.push('end'); },
  }) } };
  noteReferenceRange(source);
  assert.deepEqual(calls, [[previousSibling.data, 3], 'end']);
});


test('reciprocal notes verify the source document as well as its fragment', async () => {
  const source = element({ id: 'ref' }, '注');
  const paragraph = element({}, '跨文档注释');
  const target = element({ href: 'a.xhtml#ref' }, '注', paragraph);
  target.localName = 'a';
  const book = { sections: [{ createDocument: async () => ({}) }], resolveHref: () => ({ index: 0, anchor: () => target }) };
  assert.equal(await readFootnote(book, 'folder/b.xhtml#note', source, 'folder/a.xhtml'), '跨文档注释');
  target.getAttribute = name => name === 'href' ? '#ref' : null;
  assert.equal(await readFootnote(book, 'folder/b.xhtml#note', source, 'folder/a.xhtml'), null);
});

test('a reading supplement collects only its original footnotes and deduplicates repeated targets', async () => {
  const first = element({ role: 'doc-noteref', href: '#note-1' }, '1');
  const duplicate = element({ role: 'doc-noteref', href: '#note-1' }, '1');
  const missing = element({ role: 'doc-noteref', href: '#missing' }, '2');
  const outside = element({ role: 'doc-noteref', href: '#outside' }, '3');
  const ordinary = element({ href: '#chapter' }, '第2章');
  const root = { nodeType: 1, closest: () => null, querySelectorAll: () => [first, duplicate, missing, outside, ordinary] };
  const range = { commonAncestorContainer: root, intersectsNode: link => link !== outside };
  const resolved = [];
  const section = { id: 'chapter.xhtml', resolveHref: href => 'chapter.xhtml' + href, createDocument: async () => ({}) };
  const book = {
    sections: [section],
    resolveHref(href) {
      resolved.push(href);
      const target = href.endsWith('#note-1') ? element({ role: 'doc-footnote' }, '书内原注。') :
        href.endsWith('#chapter') ? element({}, '第二章') : null;
      return { index: 0, anchor: () => target };
    },
  };
  assert.deepEqual(await readRangeFootnotes(book, section, range), ['书内原注。']);
  assert.deepEqual(resolved, ['chapter.xhtml#note-1', 'chapter.xhtml#missing', 'chapter.xhtml#chapter']);
});

test('footnote context is attached only to the sentence containing its reference', async () => {
  const reference = element({ role: 'doc-noteref', href: '#note-1' }, '1');
  const plainRoot = {
    nodeType: 1,
    closest: () => null,
    querySelectorAll: () => [],
  };
  const noteRoot = {
    nodeType: 1,
    closest: () => null,
    querySelectorAll: () => [reference],
  };
  const plainRange = { commonAncestorContainer: plainRoot, intersectsNode: () => false };
  const noteRange = { commonAncestorContainer: noteRoot, intersectsNode: () => true };
  const noteTarget = element({ role: 'doc-footnote' }, '原书注释内容。');
  const section = {
    id: 'chapter.xhtml',
    createDocument: async () => ({}),
    resolveHref: href => 'chapter.xhtml' + href,
  };
  const book = {
    sections: [section],
    resolveHref: () => ({ index: 0, anchor: () => noteTarget }),
  };
  const view = {
    resolveCFI(cfi) {
      return { index: 0, anchor: () => cfi.endsWith(':note') ? noteRange : plainRange };
    },
  };
  const paragraph = {
    text: '第一句。第二句。',
    anchors: [
      { id: 0, cfi: 'chapter:plain', quote: '第一句。' },
      { id: 1, cfi: 'chapter:note', quote: '第二句。' },
    ],
  };

  const enriched = await withParagraphFootnotes(book, view, () => ({}), paragraph);
  assert.equal(enriched.anchors[0].note, undefined);
  assert.equal(enriched.anchors[1].note, '原书注释内容。');
  assert.equal(enriched.text, paragraph.text);
  assert.equal(enriched.anchors[1], paragraph.anchors[1],
    'annotated sentences must retain the locatable anchor object');
});
