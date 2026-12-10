import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  detectDocumentFormat, documentFormatForRecord, documentFormatLabel, openDocument,
} from '../app/document-formats.js';
import { makePdf } from './fixtures/pdf.mjs';
import { parseEpubPackageMetadata } from '../app/formats/epub.js';

function bytesWithText(length, start, text) {
  const bytes = new Uint8Array(length);
  bytes.set(new TextEncoder().encode(text), start);
  return bytes;
}

test('EPUB detection reads the package version from the container', async () => {
  const file = new Blob([await readFile(new URL('../app/sample.epub', import.meta.url))],
    { type: 'application/epub+zip' });
  const format = await detectDocumentFormat(file, { name: 'sample.epub' });
  assert.equal(format.format, 'epub');
  assert.equal(format.version, '3.0');
  assert.equal(format.packageVersion, '3.0');
  assert.equal(format.containerVersion, '1.0');
  assert.equal(format.supported, true);
  assert.equal(format.mediaType, 'application/epub+zip');
});

test('EPUB 2 and EPUB 3 package metadata stay distinct and capability-aware', () => {
  const container = `<?xml version="1.0"?>
    <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
      <rootfiles><rootfile full-path="OEBPS/content.opf"
        media-type="application/oebps-package+xml"/></rootfiles>
    </container>`;
  const epub2 = parseEpubPackageMetadata(container, `
    <package version="2.0">
      <manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
      <spine toc="ncx"><itemref idref="chapter"/></spine>
    </package>`);
  assert.equal(epub2.version, '2.0');
  assert.equal(epub2.navigation, 'ncx');
  assert.equal(epub2.layout, 'reflowable');

  const epub3 = parseEpubPackageMetadata(container, `
    <package version="3.2">
      <metadata><meta property="rendition:layout" content="pre-paginated"/></metadata>
      <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>
    </package>`);
  assert.equal(epub3.version, '3.0');
  assert.equal(epub3.packageVersion, '3.2');
  assert.equal(epub3.navigation, 'nav');
  assert.equal(epub3.layout, 'pre-paginated');

  const prefixed = parseEpubPackageMetadata(container, `
    <opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="3.0">
      <opf:manifest><opf:item id="nav" href="nav.xhtml" properties="nav"/></opf:manifest>
    </opf:package>`);
  assert.equal(prefixed.version, '3.0');
  assert.equal(prefixed.navigation, 'nav');
});

test('MOBI and PDF are detected by content instead of their filename', async () => {
  const mobi = await detectDocumentFormat(
    new Blob([bytesWithText(96, 60, 'BOOKMOBI')]), { name: 'renamed.bin' });
  assert.equal(mobi.format, 'mobi');
  assert.equal(mobi.supported, true);
  assert.equal(mobi.extension, '.mobi');
  const azw3 = await detectDocumentFormat(
    new Blob([bytesWithText(96, 60, 'BOOKMOBI')]),
    { name: 'book.azw3', type: 'application/vnd.amazon.ebook' });
  assert.equal(azw3.extension, '.azw3');
  assert.equal(azw3.mediaType, 'application/vnd.amazon.ebook');

  const pdf = await detectDocumentFormat(
    new Blob([new TextEncoder().encode('%PDF-1.7\n')]), { name: 'renamed.bin' });
  assert.equal(pdf.format, 'pdf');
  assert.equal(pdf.version, '1.7');
  assert.equal(pdf.supported, true);
});

test('unknown content is not misclassified from a misleading extension', async () => {
  const format = await detectDocumentFormat(
    new Blob([new TextEncoder().encode('plain text')]), { name: 'book.epub', type: 'application/epub+zip' });
  assert.equal(format.format, 'unknown');
  assert.equal(format.supported, false);
});

test('stored format fields normalize into a user-facing label', () => {
  assert.equal(documentFormatLabel({ format: 'epub', formatVersion: '2.0' }), 'EPUB 2.0');
  assert.equal(documentFormatLabel({ format: 'epub', formatVersion: '3.0' }), 'EPUB 3.0');
  assert.equal(documentFormatLabel({ format: 'mobi', formatVersion: 'kf8' }), 'Kindle KF8');
  assert.equal(documentFormatForRecord({ format: 'mobi', mediaType: 'application/x-mobipocket-ebook' }).supported, true);
});


test('PDF layout uses the same physical page IDs and rejects a signature-only file', async () => {
  const file = new Blob([makePdf(['First page.', 'Second page.'])], { type: 'application/pdf' });
  const detection = await detectDocumentFormat(file);
  const { book: original } = await openDocument(file, detection);
  try {
    const { book: text } = await openDocument(file, { ...detection, pdfLayout: 'text' });
    try {
      assert.equal(original.rendition.layout, 'pre-paginated');
      assert.equal(text.rendition.layout, 'reflowable');
      assert.deepEqual(original.pageList, text.pageList);
      assert.deepEqual(text.resolveHref('pdf-page-2'), { index: 1 });
      assert.equal(text.resolveHref('pdf-page-3'), null);
    } finally {
      text.destroy();
    }
  } finally {
    original.destroy();
  }
  await assert.rejects(openDocument(new Blob(['%PDF-1.7']), detection), /无法打开这个 PDF/);
});
