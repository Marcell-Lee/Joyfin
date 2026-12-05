import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const scope = {};
runInNewContext(reader.slice(reader.indexOf('function readerBookmarkTarget('),
  reader.indexOf('function syncReaderBookmark(')), scope);

test('bookmark target stores the start of the visible passage rather than the entire page range', () => {
  const anchor = { collapse(atStart) { assert.equal(atStart, true); } };
  const range = { cloneRange: () => anchor, toString: () => '第一句。\n 第二句。' };
  const sectionIndex = 2;
  const session = {
    location: { cfi: 'whole-page', range, section: { current: sectionIndex }, tocItem: { label: '章节' } },
    view: { getCFI(index, value) {
      assert.equal(index, sectionIndex);
      assert.equal(value, anchor);
      return 'start';
    } },
  };
  const target = scope.readerBookmarkTarget(session);
  assert.equal(target.cfi, 'start');
  assert.equal(target.chapterLabel, '章节');
  assert.equal(target.quote, '第一句。 第二句。');
});

test('a bookmark remains active after reflow while its anchor is visible', () => {
  const node = { ownerDocument: {} };
  const bookmarks = [
    { cfi: 'another-section', sectionIndex: 1 },
    { cfi: 'next-page', sectionIndex: 0 },
    { cfi: 'still-visible', sectionIndex: 0 },
  ];
  const session = {
    bookmarks,
    location: { range: {
      startContainer: node, endContainer: node, endOffset: 25,
      comparePoint: (_node, offset) => offset < 10 ? -1 : 0,
    } },
    view: { resolveCFI(cfi) {
      assert.notEqual(cfi, 'another-section');
      return { anchor: doc => {
        assert.equal(doc, node.ownerDocument);
        return { startContainer: node, startOffset: cfi === 'next-page' ? 25 : 20 };
      } };
    } },
  };
  assert.equal(scope.readerCurrentBookmark(session, { cfi: 'after-reflow', sectionIndex: 0 }), bookmarks[2]);
});
