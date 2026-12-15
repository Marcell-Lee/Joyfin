import assert from 'node:assert/strict';
import test from 'node:test';
import { additionalDocumentTypes, convertDocumentForImport, packStoredEntries } from '../app/import-content.js';

test('additional imports recognize web documents and reject binary or oversized text before parsing', async () => {
  const types = additionalDocumentTypes.split(',');
  for (const extension of ['.html', '.htm', '.xhtml']) {
    assert.ok(types.includes(extension));
    const name = 'page' + extension.toUpperCase();
    await assert.rejects(convertDocumentForImport(new File(['\0binary'], name)), /非文本/);
    await assert.rejects(convertDocumentForImport({ name, size: 8 * 1024 * 1024 + 1 }), /8 MiB/);
  }
  assert.equal(await convertDocumentForImport(new File([''], 'novel.epub')), null);
});

test('ODT rejects invalid packages and external XML declarations', async () => {
  assert.ok(additionalDocumentTypes.split(',').includes('.odt'));
  const file = data => new File([data], 'book.odt');
  await assert.rejects(convertDocumentForImport(file('invalid')), /ODT/);
  for (const declaration of ['<!DOCTYPE doc>', '<?xml-stylesheet href="https://example.invalid/"?>']) {
    const archive = packStoredEntries([['content.xml', declaration + '<doc/>']], 'application/zip');
    await assert.rejects(convertDocumentForImport(file(archive)), /外部声明/);
  }
});
