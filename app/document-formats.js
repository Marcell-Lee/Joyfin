import { configure, ZipReader, BlobReader } from './vendor/foliate/vendor/zip.js';
import { epubMediaType, inspectEpubPackage, openEpub } from './formats/epub.js';

const formats = {
  epub: { mediaType: epubMediaType, extension: '.epub', label: 'EPUB', supported: true },
  mobi: { mediaType: 'application/x-mobipocket-ebook', extension: '.mobi', label: 'MOBI', supported: true },
  pdf: { mediaType: 'application/pdf', extension: '.pdf', label: 'PDF', supported: true },
  fb2: { mediaType: 'application/x-fictionbook+xml', extension: '.fb2', label: 'FictionBook 2', supported: false },
  cbz: { mediaType: 'application/vnd.comicbook+zip', extension: '.cbz', label: 'Comic Book ZIP', supported: false },
  unknown: { mediaType: 'application/octet-stream', extension: '', label: '未知文档', supported: false },
};

const extensionTypes = new Map([
  ['.epub', 'epub'], ['.mobi', 'mobi'], ['.azw', 'mobi'], ['.azw3', 'mobi'],
  ['.pdf', 'pdf'], ['.fb2', 'fb2'], ['.cbz', 'cbz'],
]);

function extensionOf(name = '') {
  const match = /\.[a-z0-9]+$/i.exec(String(name));
  return match?.[0]?.toLowerCase() || '';
}

function formatFromHint(hint = {}) {
  const extension = extensionOf(hint.name || hint.filename || '') ||
    (hint.extension ? (hint.extension.startsWith('.') ? hint.extension : '.' + hint.extension) : '');
  const type = hint.type || hint.mediaType || '';
  if (type === epubMediaType) return { format: 'epub', extension: '.epub' };
  if (['application/x-mobipocket-ebook', 'application/vnd.amazon.ebook'].includes(type)) {
    return { format: 'mobi', extension: extension || '.mobi' };
  }
  if (type === 'application/pdf') return { format: 'pdf', extension: '.pdf' };
  const format = extensionTypes.get(extension);
  return format ? { format, extension } : null;
}

function descriptor(format, details = {}) {
  const base = formats[format] || formats.unknown;
  return { format, ...base, ...details };
}

async function zipSummary(file) {
  configure({ useWebWorkers: false });
  const reader = new ZipReader(new BlobReader(file));
  try {
    const entries = await reader.getEntries();
    const names = new Set(entries.map(entry => entry.filename));
    return { entries, names };
  } finally {
    // Only entry metadata is retained here. The EPUB adapter reopens the archive
    // when it needs entry data and owns that reader until the book is destroyed.
    await reader.close().catch(() => {});
  }
}

export async function detectDocumentFormat(file, hint = {}) {
  const bytes = new Uint8Array(await file.slice(0, 80).arrayBuffer());
  const ascii = (start, length) => new TextDecoder().decode(bytes.subarray(start, start + length));

  if (ascii(0, 5) === '%PDF-') {
    return descriptor('pdf', { version: ascii(5, 8).split(/[\r\n%]/)[0], extension: '.pdf' });
  }
  if (ascii(60, 8) === 'BOOKMOBI') {
    const guessed = formatFromHint(hint);
    const extension = guessed?.format === 'mobi' ? guessed.extension : '.mobi';
    const hintedType = hint.type || hint.mediaType || '';
    const mediaType = ['application/x-mobipocket-ebook', 'application/vnd.amazon.ebook'].includes(hintedType)
      ? hintedType : extension === '.azw3' ? 'application/vnd.amazon.ebook' : 'application/x-mobipocket-ebook';
    return descriptor('mobi', {
      version: 'unopened',
      extension,
      mediaType,
    });
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = await zipSummary(file);
    if (zip.names.has('META-INF/container.xml')) {
      const packageInfo = await inspectEpubPackage(file);
      await packageInfo.reader.close().catch(() => {});
      return descriptor('epub', {
        version: packageInfo.version,
        packageVersion: packageInfo.packageVersion,
        containerVersion: packageInfo.containerVersion,
        navigation: packageInfo.navigation,
        layout: packageInfo.layout,
        extension: '.epub',
      });
    }
    if ([...zip.names].some(name => /\.fb2$/i.test(name))) return descriptor('fb2', { extension: '.fb2' });
    if ([...zip.names].some(name => /\.(?:jpe?g|png|gif|webp|avif)$/i.test(name))) {
      return descriptor('cbz', { extension: '.cbz' });
    }
  }
  const head = new TextDecoder().decode(bytes);
  if (/<(?:\w+:)?FictionBook\b/i.test(head)) return descriptor('fb2', { extension: '.fb2' });
  return descriptor('unknown');
}

function normalizeDetection(value = {}) {
  if (typeof value === 'string') return descriptor(value);
  if (value.id && !value.format) value = { ...value, format: value.id };
  const format = value.format && formats[value.format] ? value.format : 'unknown';
  return descriptor(format, {
    ...value,
    version: value.formatVersion ?? value.version ?? null,
    extension: value.storageExt
      ? (String(value.storageExt).startsWith('.') ? String(value.storageExt) : '.' + value.storageExt)
      : (value.extension || formats[format].extension),
    mediaType: value.mediaType || formats[format].mediaType,
  });
}

export async function openDocument(file, detectionOrId) {
  const detection = normalizeDetection(detectionOrId);
  if (detection.format === 'epub') return openEpub(file, detection);
  if (detection.format === 'mobi') {
    const { openMobi } = await import('./formats/mobi.js');
    return openMobi(file, detection);
  }
  if (detection.format === 'pdf') {
    const { openPdf } = await import('./formats/pdf.js');
    return openPdf(file, detection);
  }
  if (!detection.supported) {
    throw new Error(`${detection.label} 解析适配器尚未启用。`);
  }
  throw new Error('不支持的文档格式。');
}

export function documentFormatForRecord(record = {}) {
  return normalizeDetection(record);
}

export function documentFormatLabel(record = {}) {
  const format = documentFormatForRecord(record);
  if (format.format === 'unknown' && record.id === 'sample') return 'EPUB';
  if (format.format === 'epub' && format.version) return `EPUB ${format.version}`;
  if (format.format === 'mobi' && format.version === 'kf8') return 'Kindle KF8';
  if (format.format === 'mobi' && /^mobi-\d+$/.test(format.version || '')) {
    return `MOBI ${format.version.slice(5)}`;
  }
  return format.label;
}
