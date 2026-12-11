import { BlobReader, ZipReader } from '../vendor/foliate/vendor/zip.js';

const xhtml = 'http://www.w3.org/1999/xhtml';
const typesNamespace = 'http://schemas.openxmlformats.org/package/2006/content-types';
const mainContentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const coreContentType = 'application/vnd.openxmlformats-package.core-properties+xml';
const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const maxFileBytes = 40 * 1024 * 1024;
const maxDocumentBytes = 12 * 1024 * 1024;
const maxSupportBytes = 1024 * 1024;
const maxEntries = 4096;
const fileError = '无法打开这个 DOCX，请检查文件是否完整。';
const lockError = '这个 DOCX 已加密或受密码保护，请解锁后再导入。';

class DocxError extends Error {}

function word(node, name) {
  return node?.localName === name && wordNamespaces.has(node.namespaceURI);
}

function child(node, name) {
  return node && Array.from(node.children).find(item => word(item, name));
}

function value(node, name = 'val') {
  return node?.getAttributeNS(node.namespaceURI, name);
}

function enabled(node) {
  return node && !['0', 'false', 'off', 'none'].includes(value(node));
}

function fromPartName(partName) {
  if (!partName?.startsWith('/')) return null;
  const path = decodeURIComponent(partName.slice(1));
  if (/[\\?#\u0000-\u001f]/u.test(path) || !path.split('/').every(part => part && part !== '.' && part !== '..')) return null;
  return path;
}

async function part(entries, name, limit, required = false) {
  const entry = entries.get(name);
  if (!entry) {
    if (required) throw new DocxError(fileError);
    return null;
  }
  if (entry.encrypted) throw new DocxError(lockError);
  const sizeError = () => new DocxError('这个 DOCX 的正文或结构数据过大，无法安全导入。');
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize > limit) throw sizeError();

  let size = 0;
  const chunks = [];
  const stream = new WritableStream({
    write(chunk) {
      size += chunk.byteLength;
      if (size > limit) throw sizeError();
      chunks.push(chunk);
    },
  });
  await entry.getData(stream, { checkSignature: true, useWebWorkers: false });
  const blob = new Blob(chunks);
  const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const encoding = header[0] === 0xff && header[1] === 0xfe ? 'utf-16le'
    : header[0] === 0xfe && header[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding, { fatal: true }).decode(await blob.arrayBuffer());
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new DocxError(fileError);
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (!doc.documentElement || doc.getElementsByTagName('parsererror').length) throw new DocxError(fileError);
  return doc.documentElement;
}

function guardStructure(root) {
  let depth = 0;
  let nodes = 0;
  let node = root;
  while (node) {
    if (++nodes > 150000 || depth > 64) throw new DocxError('这个 DOCX 的结构过于复杂，无法安全导入。');
    if (node.firstElementChild) {
      node = node.firstElementChild;
      depth++;
      continue;
    }
    while (node !== root && !node.nextElementSibling) {
      node = node.parentElement;
      depth--;
    }
    if (node === root) break;
    node = node.nextElementSibling;
  }
}

function headingStyles(root) {
  const result = new Map();
  for (const style of Array.from(root?.children ?? []).filter(node => word(node, 'style'))) {
    const id = value(style, 'styleId');
    const outline = value(child(child(style, 'pPr'), 'outlineLvl'));
    const standard = /^heading\s*([1-9])$/i.exec(id ?? '')?.[1];
    if (outline !== null && outline !== undefined && /^[0-8]$/.test(outline)) result.set(id, Number(outline) + 1);
    else if (standard) result.set(id, Number(standard));
  }
  return result;
}

function numberingStyles(root) {
  const definitions = new Map();
  const result = new Map();
  for (const item of root?.children ?? []) {
    if (word(item, 'abstractNum')) {
      const levels = new Map();
      for (const level of Array.from(item.children).filter(node => word(node, 'lvl'))) {
        levels.set(value(level, 'ilvl'), value(child(level, 'numFmt')));
      }
      definitions.set(value(item, 'abstractNumId'), levels);
    }
  }
  for (const item of root?.children ?? []) {
    if (word(item, 'num')) result.set(value(item, 'numId'), definitions.get(value(child(item, 'abstractNumId'))));
  }
  return result;
}

function convertBody(body, styles, numbering) {
  const output = document.implementation.createDocument(xhtml, 'div');
  const fragment = output.documentElement;
  const element = tag => output.createElementNS(xhtml, tag);

  function inline(source, target) {
    for (const node of source.children) {
      if (word(node, 'r')) {
        const properties = child(node, 'rPr');
        const run = output.createDocumentFragment();
        let destination = run;
        const vertical = value(child(properties, 'vertAlign'));
        for (const [apply, tag] of [
          [enabled(child(properties, 'b')), 'strong'],
          [enabled(child(properties, 'i')), 'em'],
          [enabled(child(properties, 'u')), 'u'],
          [enabled(child(properties, 'strike')), 's'],
          [vertical === 'superscript', 'sup'],
          [vertical === 'subscript', 'sub'],
        ]) {
          if (!apply) continue;
          const mark = element(tag);
          destination.append(mark);
          destination = mark;
        }
        for (const runPart of node.children) {
          if (word(runPart, 't')) destination.append(runPart.textContent);
          else if (word(runPart, 'br') || word(runPart, 'cr')) destination.append(element('br'));
          else if (word(runPart, 'tab')) destination.append('\u2003');
          else if (word(runPart, 'noBreakHyphen')) destination.append('\u2011');
        }
        if (run.textContent || destination.childElementCount) target.append(run);
      } else if (word(node, 'sdt')) {
        const content = child(node, 'sdtContent');
        if (content) inline(content, target);
      } else if (['hyperlink', 'ins', 'moveTo', 'smartTag', 'fldSimple'].some(name => word(node, name))) {
        inline(node, target);
      }
    }
  }

  function blocks(source, target) {
    let lists = [];
    const appendParagraph = paragraph => {
      const props = child(paragraph, 'pPr');
      const styleId = value(child(props, 'pStyle'));
      const outline = value(child(props, 'outlineLvl'));
      const standard = /^heading\s*([1-9])$/i.exec(styleId ?? '')?.[1];
      const heading = outline !== null && outline !== undefined && /^[0-8]$/.test(outline)
        ? Number(outline) + 1 : styles.get(styleId) ?? Number(standard || 0);
      const num = child(props, 'numPr');
      const numId = value(child(num, 'numId'));
      const level = Math.min(8, Number(value(child(num, 'ilvl'))) || 0);
      if (numId && numId !== '0') {
        while (lists.length && (lists.at(-1).level > level || lists.at(-1).id !== numId)) lists.pop();
        if (lists.at(-1)?.level !== level) {
          const type = numbering.get(numId)?.get(String(level));
          const list = element(type && !['bullet', 'none'].includes(type) ? 'ol' : 'ul');
          const parentItem = lists.at(-1)?.list.lastElementChild;
          (parentItem ?? target).append(list);
          lists.push({ list, id: numId, level });
        }
        const item = element('li');
        inline(paragraph, item);
        lists.at(-1).list.append(item);
      } else {
        lists = [];
        const block = element(heading ? 'h' + Math.min(6, heading) : 'p');
        inline(paragraph, block);
        if (!block.childNodes.length) block.append(element('br'));
        target.append(block);
      }
    };

    for (const node of source.children) {
      if (word(node, 'p')) {
        appendParagraph(node);
      } else if (word(node, 'tbl')) {
        lists = [];
        const table = element('table');
        const tableBody = element('tbody');
        for (const row of Array.from(node.children).filter(item => word(item, 'tr'))) {
          const tr = element('tr');
          const header = enabled(child(child(row, 'trPr'), 'tblHeader'));
          for (const cell of Array.from(row.children).filter(item => word(item, 'tc'))) {
            const td = element(header ? 'th' : 'td');
            const span = Number(value(child(child(cell, 'tcPr'), 'gridSpan')));
            if (Number.isInteger(span) && span > 1 && span <= 100) td.setAttribute('colspan', String(span));
            blocks(cell, td);
            tr.append(td);
          }
          tableBody.append(tr);
        }
        table.append(tableBody);
        target.append(table);
      } else if (word(node, 'sdt') || word(node, 'ins') || word(node, 'moveTo')) {
        lists = [];
        const content = word(node, 'sdt') ? child(node, 'sdtContent') : node;
        if (content) blocks(content, target);
      }
    }
  }

  blocks(body, fragment);
  if (!fragment.textContent.trim()) throw new DocxError('这个 DOCX 没有可导入的正文文字。');
  const serializer = new XMLSerializer();
  return Array.from(fragment.children, node => serializer.serializeToString(node)).join('');
}

function property(root, name) {
  const dc = 'http://purl.org/dc/elements/1.1/';
  const node = root && Array.from(root.children).find(item => item.namespaceURI === dc && item.localName === name);
  return node?.textContent.trim() ?? '';
}

export async function readDocx(file) {
  if (!(file instanceof Blob) || !file.size) throw new DocxError(fileError);
  if (file.size > maxFileBytes) throw new DocxError('单个文档不能超过 40 MB。');
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if ([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, index) => header[index] === byte)) {
    throw new DocxError('这个文件可能已加密或使用旧版 Word 格式，请另存为未加密的 DOCX 后再导入。');
  }
  if (header[0] !== 0x50 || header[1] !== 0x4b) throw new DocxError(fileError);

  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = new Map();
    for await (const entry of reader.getEntriesGenerator()) {
      if (entries.size >= maxEntries) throw new DocxError('这个 DOCX 包含过多文件，无法安全导入。');
      if (entry.encrypted) throw new DocxError(lockError);
      if (entries.has(entry.filename)) throw new DocxError(fileError);
      entries.set(entry.filename, entry);
    }
    const types = await part(entries, '[Content_Types].xml', maxSupportBytes, true);
    const overrides = Array.from(types.children).filter(node =>
      node.namespaceURI === typesNamespace && node.localName === 'Override');
    const main = overrides.filter(node => node.getAttribute('ContentType') === mainContentType);
    if (types.namespaceURI !== typesNamespace || types.localName !== 'Types' || main.length !== 1) throw new DocxError(fileError);
    const mainPath = fromPartName(main[0].getAttribute('PartName'));
    if (!mainPath) throw new DocxError(fileError);
    const source = await part(entries, mainPath, maxDocumentBytes, true);
    const body = word(source, 'document') && child(source, 'body');
    if (!body) throw new DocxError(fileError);
    guardStructure(body);

    const directory = mainPath.slice(0, mainPath.lastIndexOf('/') + 1);
    const coreOverride = overrides.find(node => node.getAttribute('ContentType') === coreContentType);
    const corePath = fromPartName(coreOverride?.getAttribute('PartName')) ?? 'docProps/core.xml';
    const [styles, numbers, core] = await Promise.all([
      part(entries, directory + 'styles.xml', maxSupportBytes),
      part(entries, directory + 'numbering.xml', maxSupportBytes),
      part(entries, corePath, maxSupportBytes),
    ]);
    return {
      title: property(core, 'title'),
      author: property(core, 'creator'),
      markup: convertBody(body, headingStyles(styles), numberingStyles(numbers)),
    };
  } catch (error) {
    if (error instanceof DocxError) throw error;
    throw new DocxError(fileError, { cause: error });
  } finally {
    await reader.close().catch(() => {});
  }
}
