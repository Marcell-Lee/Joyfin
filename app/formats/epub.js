import { EPUB } from '../vendor/foliate/epub.js';
import { configure, ZipReader, BlobReader, TextWriter, BlobWriter } from '../vendor/foliate/vendor/zip.js';

export const epubMediaType = 'application/epub+zip';

const catalogNoticePath = 'OEBPS/Notices.html';
const catalogNoticeTitle = '关于鱼悦读';
const catalogNotice = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN" xml:lang="zh-CN">
<head>
  <title>${catalogNoticeTitle}</title>
  <style type="text/css">
    h1, h2 { margin: 0 0 .3em; line-height: 1.35; break-after: avoid; }
    h1 { font-size: 1.4em; }
    h2 { font-size: 1.12em; }
    p, ol { margin: 0; }
    p + p, ol { margin-block-start: .4em; }
    ol { padding-inline-start: 1.75em; }
    section + section { margin-block-start: .65em; }
  </style>
</head>
<body>
  <section>
    <h1>${catalogNoticeTitle}</h1>
    <p><strong>打破认知的局限，跨过读到与读懂之间的鸿沟。</strong></p>
    <p>这道鸿沟常出现在三个地方。</p>
    <ol>
      <li><strong>言外之意</strong>。认识字词，却没读出暗示。</li>
      <li><strong>背景和动机</strong>。知道发生了什么，却不懂人物的选择。</li>
      <li><strong>推理过程</strong>。知道结论，却没跟上论证。</li>
    </ol>
  </section>
  <section>
    <h2>怎样使用鱼悦读</h2>
    <p>点正文里的虚线看解析，选中文字可以记笔记或提问。</p>
  </section>
  <section>
    <h2>关于公版书</h2>
    <p>本书原作为公版作品，可在相关权利保护期已届满的地区用于在线阅读与伴读解析。请保留作者署名，尊重作品完整性。现代译本、注释与插图可能另受保护。</p>
    <p>感谢<strong>传硕公版书保护计划</strong>的整理者，也感谢<strong>古登堡计划</strong>长期整理和分享公版作品。</p>
  </section>
</body>
</html>`;

export function isCatalogNotice(entries, name) {
  if (name !== catalogNoticePath) return false;
  // The 199 books in the pinned Chinese catalog share this exact front matter.
  const entry = entries.get(catalogNoticePath);
  return entry?.signature === 3590501095 && entry.uncompressedSize === 3378;
}

export async function readEpubText(entries, name) {
  if (isCatalogNotice(entries, name)) return catalogNotice;
  return entries.get(name)?.getData(new TextWriter()) ?? '';
}

function openingTag(markup, tag) {
  return new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>`, 'i').exec(markup)?.[0] || '';
}

function xmlAttribute(markup, tag, name) {
  const tagMarkup = openingTag(markup, tag);
  const match = new RegExp(`(?:[\\w.-]+:)?${name}=["']([^"']+)["']`, 'i').exec(tagMarkup);
  return match?.[1] || '';
}

function hasToken(value, token) {
  return (value || '').split(/\s+/).includes(token);
}

export function parseEpubPackageMetadata(container, opf) {
  const rootfileTag = openingTag(container, 'rootfile');
  const rootfile = xmlAttribute(rootfileTag, 'rootfile', 'full-path').replace(/^\/+/, '');
  if (!rootfile) throw new Error('Missing EPUB package document');
  const packageTag = openingTag(opf, 'package');
  const packageVersion = xmlAttribute(packageTag, 'package', 'version');
  const major = Number.parseInt(packageVersion, 10);
  if (![2, 3].includes(major)) throw new Error('Unsupported EPUB version');
  const manifest = [...opf.matchAll(/<(?:[\w.-]+:)?item\b[^>]*>/gi)].map(match => match[0]);
  const hasNav = manifest.some(item => hasToken(xmlAttribute(item, 'item', 'properties'), 'nav'));
  const spineTag = openingTag(opf, 'spine');
  const hasNcx = Boolean(xmlAttribute(spineTag, 'spine', 'toc')) ||
    manifest.some(item => xmlAttribute(item, 'item', 'media-type') === 'application/x-dtbncx+xml');
  const fixedLayout = [...opf.matchAll(/<(?:[\w.-]+:)?meta\b[^>]*>/gi)].some(match =>
    xmlAttribute(match[0], 'meta', 'property') === 'rendition:layout' &&
    xmlAttribute(match[0], 'meta', 'content') === 'pre-paginated');
  return {
    rootfile,
    packageVersion,
    version: major === 2 ? '2.0' : '3.0',
    containerVersion: xmlAttribute(container, 'container', 'version') || '1.0',
    navigation: hasNav && hasNcx ? 'both' : hasNav ? 'nav' : hasNcx ? 'ncx' : 'none',
    layout: fixedLayout ? 'pre-paginated' : 'reflowable',
  };
}

async function zipEntries(file) {
  configure({ useWebWorkers: false });
  const reader = new ZipReader(new BlobReader(file));
  const entries = await reader.getEntries();
  return { entries: new Map(entries.map(entry => [entry.filename, entry])), reader };
}

async function entryText(entries, name) {
  return entries.get(name)?.getData(new TextWriter()) ?? '';
}

export async function inspectEpubPackage(file) {
  const zip = await zipEntries(file);
  try {
    const { entries } = zip;
    const container = await entryText(entries, 'META-INF/container.xml');
    if (!container) throw new Error('Missing EPUB container');
    const rootfileTag = openingTag(container, 'rootfile');
    const rootfile = xmlAttribute(rootfileTag, 'rootfile', 'full-path').replace(/^\/+/, '');
    const opf = await entryText(entries, rootfile);
    if (!rootfile || !opf || !entries.has(rootfile)) throw new Error('Missing EPUB package document');
    const packageInfo = parseEpubPackageMetadata(container, opf);
    return {
      entries,
      reader: zip.reader,
      container,
      opf,
      ...packageInfo,
    };
  } catch (error) {
    await zip.reader.close().catch(() => {});
    throw error;
  }
}

function loader(entries) {
  return {
    loadText: name => entries.has(name) ? readEpubText(entries, name) : null,
    loadBlob: async (name, type) => entries.get(name)?.getData(new BlobWriter(type)) ?? null,
    getSize: name => entries.get(name)?.uncompressedSize ?? 0,
  };
}

export async function openEpub(file, detection) {
  const packageInfo = await inspectEpubPackage(file);
  let book;
  try {
    book = await new EPUB(loader(packageInfo.entries)).init();
    if (!book.sections.length) throw new Error('Empty spine');
    if (detection.guestImportedBook) {
      book.privateImport = true;
      book.transformTarget.addEventListener('data', ({ detail }) => {
        if (!['application/xhtml+xml', 'text/html'].includes(detail.type)) return;
        detail.data = Promise.resolve(detail.data).then(source => {
          const doc = new DOMParser().parseFromString(source, detail.type);
          const head = doc.querySelector('head');
          if (!head) return source;
          const policy = doc.createElementNS(head.namespaceURI, 'meta');
          policy.setAttribute('http-equiv', 'Content-Security-Policy');
          policy.setAttribute('content', "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob: data:; base-uri 'none'; form-action 'none'");
          head.prepend(policy);
          return new XMLSerializer().serializeToString(doc);
        });
      });
    }
    if (isCatalogNotice(packageInfo.entries, catalogNoticePath)) {
      const section = book.sections.find(item => item.id === catalogNoticePath);
      if (section) section.excludeFromAnalysis = true;
      const notice = book.toc?.find(item => item.href === catalogNoticePath);
      if (notice) notice.label = catalogNoticeTitle;
    }
  } catch (error) {
    await packageInfo.reader.close().catch(() => {});
    throw error;
  }
  const destroy = book.destroy.bind(book);
  book.destroy = () => {
    try { destroy(); }
    finally { void packageInfo.reader.close().catch(() => {}); }
  };
  return {
    book,
    format: {
      ...detection,
      format: 'epub',
      version: packageInfo.version,
      packageVersion: packageInfo.packageVersion,
      containerVersion: packageInfo.containerVersion,
      navigation: packageInfo.navigation,
      layout: packageInfo.layout,
      mediaType: epubMediaType,
      extension: '.epub',
      label: `EPUB ${packageInfo.version}`,
    },
  };
}
