import assert from 'node:assert/strict';
import test from 'node:test';
import { collectBookMatches } from '../app/reader-search.js';

const chapterOne = { label: '起风了' };
const chapterTwo = { label: '月照长河' };

function fixture() {
  const book = {
    sections: [
      { createDocument: async () => ({ page: 1, chapter: chapterOne, matches: ['乙丙丁戊', '长河'] }) },
      { createDocument: async () => ({ page: 2, chapter: chapterOne, matches: ['风'] }) },
      { createDocument: async () => { throw new Error('cannot read'); } },
      { createDocument: async () => ({ page: 4, chapter: chapterTwo, matches: ['乙丙丁戊'] }) },
    ],
  };
  const view = {
    getTOCItem: (_index, range) => range.chapter,
    getCFI: (index, range) => `${index}:${range.offset}`,
  };
  const matcher = (doc, query) => doc.matches.flatMap((text, offset) => text === query ? [{
    range: { toString: () => text, chapter: doc.chapter, offset },
    excerpt: { pre: '前文', match: '乙戊', post: '后文' },
  }] : []);
  return { session: { book, view }, matcher };
}

test('book search keeps chapter order, preserves exact cross-node matches and skips unreadable sections', async () => {
  const { session, matcher } = fixture();
  const result = await collectBookMatches(session, '乙丙丁戊', matcher, () => true);
  assert.equal(result.count, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.limited, false);
  assert.deepEqual(result.chapters.map(({ label, matches }) => [label, matches[0].cfi, matches[0].excerpt]), [
    ['起风了', '0:0', { pre: '前文', match: '乙丙丁戊', post: '后文' }],
    ['月照长河', '3:0', { pre: '前文', match: '乙丙丁戊', post: '后文' }],
  ]);
});

test('book search distinguishes exactly filling the limit and having additional hits', async () => {
  const { session, matcher } = fixture();
  assert.equal((await collectBookMatches(session, '乙丙丁戊', matcher, () => true, 2)).limited, false);
  const result = await collectBookMatches(session, '乙丙丁戊', matcher, () => true, 1);
  assert.equal(result.count, 1);
  assert.equal(result.limited, true);
});

test('an abandoned query stops after the current document load', async () => {
  const { session, matcher } = fixture();
  let nextChapterLoaded = false;
  let finish;
  session.book.sections[0].createDocument = () => new Promise(resolve => { finish = resolve; });
  session.book.sections[1].createDocument = async () => { nextChapterLoaded = true; };
  let current = true;
  const task = collectBookMatches(session, '长河', matcher, () => current);
  current = false;
  finish();
  assert.equal(await task, null);
  assert.equal(nextChapterLoaded, false);
});
