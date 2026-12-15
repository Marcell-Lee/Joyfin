import { detectDocumentFormat, openDocument } from './document-formats.js';

const epubType = 'application/epub+zip';
const encoder = new TextEncoder();
const edgeLength = 500;
const excerptLength = 3000;
const maxSectionBytes = 8 * 1024 * 1024;

function compact(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/gu, ' ').trim();
}

function boundedLabel(value) {
  return compact(value).slice(0, 180).replace(/[\uD800-\uDBFF]$/u, '').toWellFormed();
}

function metadataLabel(value, languages) {
  if (typeof value !== 'object' || value === null) return compact(value);
  return languages.map(language => compact(value[language])).find(Boolean)
    ?? Object.values(value).map(compact).find(Boolean) ?? '';
}

function tocLabels(toc) {
  const labels = [];
  const visit = items => {
    for (const item of items ?? []) {
      if (labels.length >= 20) return;
      const label = boundedLabel(item.label);
      if (label) labels.push(label);
      visit(item.subitems);
    }
  };
  visit(toc);
  return labels;
}

function sampleRoot(root) {
  const ignored = 'head,title,script,style,noscript,template,svg,math,iframe,object,embed,rt,rp,[hidden],[aria-hidden="true"]';
  const blocks = 'p,div,section,article,h1,h2,h3,h4,h5,h6,li,dt,dd,pre,blockquote,td,figcaption';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      if (node.matches(ignored)) return NodeFilter.FILTER_REJECT;
      return node.localName === 'br' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const parts = [];
  let lastBlock;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) {
      parts.push('\n');
      continue;
    }
    const block = node.parentElement?.closest(blocks);
    if (block !== lastBlock) parts.push('\n');
    parts.push(node.data);
    lastBlock = block;
  }
  return parts.join('').split('\n').map(compact).filter(Boolean).join('\n');
}

function sampleText(markup) {
  // Keep document content in an inert template, without adding anything to the page.
  const template = document.createElement('template');
  template.innerHTML = markup;
  return sampleRoot(template.content);
}

async function sectionSample(book, section) {
  if (section.size > maxSectionBytes) return '';
  try {
    const doc = await section.createDocument?.();
    if (doc?.body) return sampleRoot(doc.body);
    const mediaType = book.resources?.getItemByHref?.(section.id)?.mediaType;
    if (mediaType !== 'application/xhtml+xml' && mediaType !== 'text/html') return '';
    const markup = await book.loadText?.(section.id) || '';
    return typeof markup === 'string' && /[<]/.test(markup) ? sampleText(markup) : compact(markup);
  } catch {
    return '';
  }
}

function edge(text, limit, fromEnd = false) {
  // Two UTF-16 units per code point are sufficient to preserve the requested edge.
  const points = Array.from(fromEnd ? text.slice(-2 * limit) : text.slice(0, 2 * limit));
  const selected = fromEnd ? points.slice(-limit) : points.slice(0, limit);
  return selected.join('').trim();
}

async function sampleSpine(book, limit, fromEnd = false) {
  let sample = '';
  const sections = fromEnd ? book.sections.toReversed() : book.sections;
  for (const section of sections) {
    const text = await sectionSample(book, section);
    if (!text) continue;
    sample = fromEnd ? [edge(text, limit, true), sample].filter(Boolean).join('\n')
      : [sample, edge(text, limit)].filter(Boolean).join('\n');
    if (Array.from(sample).length >= limit) break;
  }
  return edge(sample, limit, fromEnd);
}

export async function inspectImport(file, articleMetadata, { privateImport = false, sample = true } = {}) {
  const detection = await detectDocumentFormat(file);
  if (!detection.supported) throw new Error(`${detection.label} 解析适配器尚未启用。`);
  if (privateImport && !['epub', 'pdf'].includes(detection.format)) throw new Error('访客版支持导入 EPUB 和 PDF 文档。');
  let opened;
  try {
    opened = await openDocument(file, { ...detection, guestImportedBook: privateImport });
  } catch (error) {
    if (detection.format === 'pdf') throw error;
    throw new Error(`无法打开这个 ${detection.label} 文档。请检查文件是否完整。`);
  }
  const { book, format } = opened;
  try {
    const languages = [book.metadata.language].flat().filter(Boolean);
    const importedTitle = articleMetadata ? boundedLabel(articleMetadata.title) : boundedLabel(metadataLabel(book.metadata.title, languages));
    const author = articleMetadata ? boundedLabel(articleMetadata.author) : boundedLabel([book.metadata.author].flat()
      .map(author => metadataLabel((typeof author === 'object' && author?.name) || author, languages))
      .filter(Boolean).join('、'));
    const title = importedTitle || (format.format === 'pdf' ? boundedLabel(file.name?.replace(/\.pdf$/i, '')) : '');
    const metadata = { book, title, author, format: format.format, formatVersion: format.version,
      mediaType: format.mediaType, extension: format.extension, formatLabel: format.label };
    if (privateImport || !sample || format.format === 'pdf') return metadata;
    const missingMetadata = !title || !author;
    const [excerpt, tail] = await Promise.all([
      sampleSpine(book, excerptLength),
      missingMetadata ? sampleSpine(book, edgeLength, true) : '',
    ]);
    return {
      ...metadata, head: missingMetadata ? edge(excerpt, edgeLength) : '',
      tail, excerpt, toc: tocLabels(book.toc),
    };
  } catch (error) {
    book.destroy();
    throw error;
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

// Store plain UTF-8 EPUB entries. The first mimetype entry is uncompressed, as EPUB requires.
export function packStoredEntries(entries, type = epubType) {
  const parts = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const [path, value] of entries) {
    const name = encoder.encode(path);
    const data = encoder.encode(value);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    const central = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    for (const [header, start] of [[local, 4], [central, 6]]) {
      header.setUint16(start, 20, true);
      header.setUint16(start + 2, 0x0800, true);
      header.setUint16(start + 8, 33, true); // DOS date, 1980-01-01.
      header.setUint32(start + 10, crc, true);
      header.setUint32(start + 14, data.byteLength, true);
      header.setUint32(start + 18, data.byteLength, true);
      header.setUint16(start + 22, name.byteLength, true);
    }
    central.setUint32(42, offset, true);
    parts.push(local.buffer, name, data);
    directory.push(central.buffer, name);
    offset += local.byteLength + name.byteLength + data.byteLength;
    directorySize += central.byteLength + name.byteLength;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer], { type });
}

function xml(text) {
  return text.toWellFormed().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const maxConvertedDocument = 8 * 1024 * 1024;
export const additionalDocumentTypes = '.txt,.md,.markdown,.docx,.odt,.html,.htm,.xhtml';

function textParagraphs(content) {
  return content.split(/\r\n|\n|\r/).map(line => line.trim()).filter(Boolean)
    .map(line => `<p>${xml(line)}</p>`).join('\n');
}

function decodeDocument(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
}

async function markdownDocument(source) {
  const { default: MarkdownIt } = await import('./vendor/markdown-it/markdown-it.js');
  const md = new MarkdownIt({ html: false, xhtmlOut: true });
  // Keep external resources out of the document package.
  md.renderer.rules.image = (tokens, index) => xml(tokens[index].content);
  md.renderer.rules.link_open = () => '';
  md.renderer.rules.link_close = () => '';
  return md.render(source);
}

// Read only text from an inert template. Never append source nodes or copy URLs.
function webDocument(source) {
  const template = document.createElement('template');
  template.innerHTML = source;
  const doc = template.content;
  for (const node of doc.querySelectorAll('script,style,noscript,svg,math,iframe,object,embed,form,nav,template,[hidden],[aria-hidden="true"]')) {
    node.remove();
  }
  const article = doc.querySelector('main') || (doc.querySelectorAll('article').length === 1 && doc.querySelector('article'));
  return {
    title: boundedLabel(doc.querySelector('title')?.textContent),
    author: boundedLabel(doc.querySelector('meta[name="author" i]')?.content),
    text: sampleRoot(article || doc),
  };
}

export async function convertDocumentForImport(file) {
  const match = /\.(txt|md|markdown|docx|odt|html|htm|xhtml)$/i.exec(file.name ?? '');
  if (!match) return null;
  const format = match[1].toLowerCase();
  const filenameTitle = boundedLabel(file.name.slice(0, -match[0].length));
  let content;
  let metadata;
  let markup;
  if (format === 'odt') {
    const { readOdt } = await import('./formats/odt.js');
    const parsed = await readOdt(file);
    metadata = { title: boundedLabel(parsed.title) || filenameTitle || '未命名文档', author: boundedLabel(parsed.author) };
    content = parsed.blocks.map(block => block.text).join('\n');
    markup = parsed.blocks.map(({ tag, text }) => `<${tag}>${xml(text)}</${tag}>`).join('\n');
  } else if (format === 'docx') {
    const { readDocx } = await import('./formats/docx.js');
    const parsed = await readDocx(file);
    metadata = { title: boundedLabel(parsed.title) || filenameTitle || '未命名文档', author: boundedLabel(parsed.author) };
    markup = parsed.markup;
    content = sampleText(markup);
  } else {
    if (file.size > maxConvertedDocument) throw new Error('文本、网页和 Markdown 文档请控制在 8 MiB 以内。');
    try { content = decodeDocument(new Uint8Array(await file.arrayBuffer())).trim(); }
    catch { throw new Error('无法读取文档文字，请将文件保存为 UTF-8 后重试。'); }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(content)) {
      throw new Error('文件包含非文本数据，请选择文本文件。');
    }
    metadata = { title: filenameTitle || '未命名文档', author: '' };
    content = content.replace(/[\uFFFE\uFFFF]/gu, '').trim();
    if (format === 'md' || format === 'markdown') {
      markup = await markdownDocument(content);
      content = sampleText(markup);
    } else {
      if (format !== 'txt') {
        const page = webDocument(content);
        metadata = { title: page.title || metadata.title, author: page.author };
        content = page.text;
      }
      markup = textParagraphs(content);
    }
  }
  if (!content || !markup.trim()) throw new Error('这个文档里没有可阅读的文字。');
  if (encoder.encode(markup).byteLength > maxConvertedDocument) {
    throw new Error('转换后的文档正文超过 8 MiB，请拆分原文件。');
  }
  return { file: await buildArticleEpub({ ...metadata, content, body: markup, identity: format }), metadata };
}

export async function createArticleEpub({ title = '', author = '', text }) {
  const content = text.trim();
  if (!content) throw new Error('请粘贴文章正文。');
  return buildArticleEpub({ title, author, content, body: textParagraphs(content) });
}

async function buildArticleEpub({ title, author, content, body, identity }) {
  const heading = boundedLabel(title);
  const byline = boundedLabel(author);
  const language = /\p{Script=Han}/u.test(heading + content.slice(0, 300)) ? 'zh' : 'und';
  const titleXml = xml(heading || '未确认标题');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(identity ? [heading, byline, identity, body] : [heading, byline, content]))));
  digest[6] = (digest[6] & 0x0f) | 0x80;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const uuid = formatUuid(digest);
  const container = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
    + '<rootfile full-path="package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package version="3.0" unique-identifier="book-id" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:${uuid}</dc:identifier>
    <dc:title>${titleXml}</dc:title>
    ${byline ? `<dc:creator>${xml(byline)}</dc:creator>` : ''}
    <dc:language>${language}</dc:language>
    <meta property="dcterms:modified">1980-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="article" href="article.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="article"/></spine>
</package>`;
  const xhtml = value => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}">
  <head><title>${titleXml}</title></head><body>${value}</body>
</html>`;
  return packStoredEntries([
    ['mimetype', epubType],
    ['META-INF/container.xml', container],
    ['package.opf', opf],
    ['nav.xhtml', xhtml('<nav epub:type="toc"><ol><li><a href="article.xhtml">正文</a></li></ol></nav>')],
    ['article.xhtml', xhtml(body)],
  ]);
}

function formatUuid(digest) {
  const hex = Array.from(digest.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
