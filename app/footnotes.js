const epubNamespace = 'http://www.idpf.org/2007/ops';
const noteToken = /(?:^|[\s_-])(?:footnotes?|endnotes?|notes?|fn)(?:[\s_\d-]|$)/i;
const maxFootnoteContextLength = 4000;

function tokens(element) {
  return [element?.getAttribute?.('epub:type'), element?.getAttributeNS?.(epubNamespace, 'type'),
    element?.getAttribute?.('role'), element?.getAttribute?.('id'), element?.getAttribute?.('class')]
    .filter(Boolean).join(' ');
}

export function isNoteReference(element) {
  const value = tokens(element);
  return /(?:^|\s)(?:noteref|doc-noteref)(?:\s|$)/i.test(value) || noteToken.test(value);
}

export function noteReferenceRange(source) {
  const doc = source.ownerDocument;
  const range = doc.createRange();
  range.selectNodeContents(source);
  // A numeric marker often follows its sentence directly. Include only text from
  // that same text node, never guessing across markup or paragraph boundaries.
  const marker = source.parentElement?.localName === 'span' ? source.parentElement : source;
  const preceding = marker.previousSibling;
  if (/^[\s\[\]()（）【】注\d*†‡]+$/.test(source.textContent) && preceding?.nodeType === 3) {
    const text = preceding.data;
    const trimmed = text.replace(/\s+$/, '');
    const ending = trimmed.replace(/[。！？!?；;]+$/, '');
    const boundary = Math.max(...['。', '！', '？', '!', '?', '；', ';', '\n'].map(mark => ending.lastIndexOf(mark)));
    const start = Math.max(boundary + 1, trimmed.length - 80);
    if (trimmed.slice(start).trim()) {
      range.setStart(preceding, start);
      range.setEndAfter(source);
    }
  }
  return range;
}

function isNoteTarget(element) {
  const value = tokens(element);
  return /(?:^|\s)(?:footnote|endnote|rearnote|doc-footnote|doc-endnote)(?:\s|$)/i.test(value)
    || noteToken.test(value);
}

// Only fragments can identify a single note. Ordinary chapter links retain their navigation.
export async function readFootnote(book, href, source, sourcePath) {
  if (typeof href !== 'string' || !href.includes('#')) return null;
  const reference = isNoteReference(source);
  const resolved = book.resolveHref(href);
  const section = book.sections[resolved?.index];
  let load = section?.createDocument;
  let anchor = resolved?.anchor;
  // Notes are often deliberately excluded from the reading spine.
  if (!load && book.resources?.getItemByHref && book.loadDocument) {
    const [path, fragment] = href.split('#');
    const item = book.resources.getItemByHref(decodeURI(path));
    if (item) {
      load = () => book.loadDocument(item);
      anchor = doc => doc.getElementById(decodeURIComponent(fragment));
    }
  }
  if (!load || typeof anchor !== 'function') {
    if (reference) throw new Error('无法读取注释，请重试。');
    return null;
  }
  const doc = await load();
  const target = anchor(doc);
  if (!target?.cloneNode) {
    if (reference) throw new Error('无法找到注释内容。');
    return null;
  }
  let container = target;
  // EPUB 2 commonly places the destination on an empty anchor inside the note paragraph.
  if (!target.textContent?.trim() && target.parentElement) container = target.parentElement;
  const semanticParent = target.closest?.('aside, li, p, div');
  // Some EPUB 2 books use an untyped 注 marker paired with a return link.
  // Require the reciprocal fragment as well, so ordinary links retain navigation.
  const sourceId = source.getAttribute?.('id');
  let reciprocal = false;
  try {
    const base = new URL(href, 'https://epub.invalid/');
    const back = new URL(target.getAttribute?.('href'), base);
    const origin = new URL(sourcePath, 'https://epub.invalid/');
    reciprocal = Boolean(sourceId && sourcePath && target.localName === 'a' &&
      /^[\s\[\]（）()【】]*注[\s\[\]（）()【】]*$/.test(source.textContent || '') &&
      back.origin === origin.origin && back.pathname === origin.pathname &&
      decodeURIComponent(back.hash.slice(1)) === sourceId);
  } catch { /* Invalid book links are not evidence of a reciprocal note. */ }
  if (!reference && !reciprocal && !isNoteTarget(target) && !isNoteTarget(semanticParent)) return null;
  if (semanticParent && (isNoteTarget(semanticParent) || container === target && target.localName === 'a'))
    container = semanticParent;
  const clone = container.cloneNode(true);
  for (const link of clone.querySelectorAll('a[href]')) {
    const value = tokens(link);
    if ((reciprocal && link.getAttribute('href') === target.getAttribute('href')) || /(?:backlink|backref|doc-backlink)/i.test(value) || /^(?:↩|↵|返回|back)$/i.test(link.textContent.trim())) link.remove();
  }
  const text = clone.textContent.replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('注释内容为空。');
  return text;
}

export async function readRangeFootnotes(book, section, range) {
  if (!section) return [];
  const root = range.commonAncestorContainer;
  const element = root.nodeType === 1 ? root : root.parentElement;
  const enclosingLink = element?.closest('a[href]');
  const links = enclosingLink ? [enclosingLink] : Array.from(element?.querySelectorAll('a[href]') ?? []);
  const targets = new Map();
  for (const link of links) {
    if (!range.intersectsNode(link)) continue;
    const raw = link.getAttribute('href');
    if (!raw?.includes('#')) continue;
    let href;
    try {
      href = section.resolveHref?.(raw) ?? raw;
    } catch {
      continue;
    }
    if (!book.isExternal?.(href) && !targets.has(href)) {
      targets.set(href, readFootnote(book, href, link, section.id));
    }
  }
  const results = await Promise.allSettled(targets.values());
  return [...new Set(results.flatMap(result =>
    result.status === 'fulfilled' && result.value ? [result.value] : []))];
}

export async function withParagraphFootnotes(book, view, documentFor, paragraph) {
  const anchors = await Promise.all(paragraph.anchors.map(async anchor => {
    try {
      const resolved = view.resolveCFI?.(anchor.cfi);
      const doc = typeof documentFor === 'function'
        ? await documentFor(resolved.index)
        : documentFor;
      const range = resolved?.anchor?.(doc);
      if (!range) return anchor;
      const notes = await readRangeFootnotes(book, book.sections?.[resolved.index], range);
      const unique = [...new Set(notes.map(text => text.trim()).filter(Boolean))];
      if (!unique.length) return anchor;
      const note = unique.join('；');
      anchor.note = note.length > maxFootnoteContextLength
        ? note.slice(0, maxFootnoteContextLength - 1) + '…'
        : note;
      return anchor;
    } catch {
      // A malformed note must not prevent the surrounding sentence from being analyzed.
      return anchor;
    }
  }));
  return { ...paragraph, anchors };
}
