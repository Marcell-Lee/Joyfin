import { BlobReader, ZipReader } from '../vendor/foliate/vendor/zip.js';

const office = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
const text = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const odtMeta = 'urn:oasis:names:tc:opendocument:xmlns:meta:1.0';
const dc = 'http://purl.org/dc/elements/1.1/';
const MB = 1024 * 1024;

class OfficeError extends Error {}

async function readXML(entry, limit) {
  if (!entry) return null;
  if (entry.encrypted) throw new OfficeError('不支持加密文档，请先另存为不加密的副本。');
  if (entry.uncompressedSize > limit) throw new OfficeError('文档内容过大，请拆分后再导入。');
  // Limit actual output too, even when an archive understates its size.
  const data = new Uint8Array(entry.uncompressedSize);
  let offset = 0;
  await entry.getData(new WritableStream({
    write(chunk) {
      data.set(chunk, offset);
      offset += chunk.length;
    },
  }), { useWebWorkers: false, checkSignature: true });
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le'
    : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
  const xml = new TextDecoder(encoding, { fatal: true }).decode(data);
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml)) throw new OfficeError('不支持含外部声明的文档。');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new OfficeError('无法读取文档，请检查文件是否完整。');
  return doc;
}

function first(root, ns, name) {
  return root?.getElementsByTagNameNS(ns, name)[0];
}

// Read visible text in document order, including lists and table cells.
// Source XML, resource references and attributes never enter the EPUB.
function extractBlocks(body) {
  const blocks = [];
  function walk(node, runs, depth) {
    if (depth > 128) throw new OfficeError('不支持嵌套过深的文档。');
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      runs?.push(node.data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.localName;
    if (node.namespaceURI === office && ['annotation', 'binary-data', 'scripts'].includes(tag)) return;
    const relevant = node.namespaceURI === text;
    if (relevant && ['tracked-changes', 'note', 'ruby-text', 'script'].includes(tag)) return;
    const paragraph = relevant && (tag === 'p' || tag === 'h');
    if (paragraph) {
      if (runs) return;
      runs = [];
    } else if (relevant && runs) {
      if (tag === 's' || tag === 'tab') runs.push(' ');
      if (tag === 'line-break') runs.push('\n');
    }
    for (const child of node.childNodes) walk(child, runs, depth + 1);
    if (paragraph) {
      const level = node.getAttributeNS(text, 'outline-level');
      const heading = /^[1-6]$/.test(level) ? 'h' + level : 'h1';
      for (const line of runs.join('').split('\n')) {
        if (!line.trim()) continue;
        blocks.push({ tag: tag === 'h' ? heading : 'p', text: line.trim() });
        if (blocks.length > 200000) throw new OfficeError('段落太多，请拆分文档后再导入。');
      }
    }
  }
  walk(body, null, 0);
  return blocks;
}

export async function readOdt(file) {
  if (file.size > 40 * MB) throw new OfficeError('ODT 文档请控制在 40 MiB 以内。');
  const archive = new ZipReader(new BlobReader(file));
  try {
    const entries = new Map();
    let count = 0;
    for await (const entry of archive.getEntriesGenerator()) {
      if (++count > 4096) throw new OfficeError('文档附件过多，请精简后再导入。');
      if (entry.filename === 'content.xml' || entry.filename === 'meta.xml') {
        if (entries.has(entry.filename)) throw new OfficeError('ODT 文档内容重复，请检查文件。');
        entries.set(entry.filename, entry);
      }
    }
    const main = await readXML(entries.get('content.xml'), 16 * MB);
    const body = first(first(main, office, 'body'), office, 'text');
    if (!body) throw new OfficeError('请选择有效的 ODT 文档。');
    const meta = await readXML(entries.get('meta.xml'), MB);
    return {
      title: first(meta, dc, 'title')?.textContent,
      author: first(meta, odtMeta, 'initial-creator')?.textContent.trim() || first(meta, dc, 'creator')?.textContent,
      blocks: extractBlocks(body),
    };
  } catch (error) {
    if (error instanceof OfficeError) throw error;
    throw new Error('无法读取 ODT 文档。请确认文件完整且未加密。');
  } finally {
    await archive.close();
  }
}
