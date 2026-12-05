import assert from 'node:assert/strict';
import test from 'node:test';
import { readEpubText } from '../app/formats/epub.js';

const noticePath = 'OEBPS/Notices.html';

test('does not replace a different EPUB chapter that shares the file name', async () => {
  const custom = '<h1>关于自己整理的书</h1>';
  const entries = new Map([[noticePath, { signature: 1, uncompressedSize: 3378, getData: () => custom }]]);
  assert.equal(await readEpubText(entries, noticePath), custom);
});
