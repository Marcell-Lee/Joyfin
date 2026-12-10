import { getDocument, GlobalWorkerOptions, TextLayer } from '../vendor/pdfjs/pdf.mjs';

const assets = new URL('../vendor/pdfjs/', import.meta.url);
const type = 'application/pdf';
GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', assets).href;

const pageId = index => 'pdf-page-' + (index + 1);
const labelFor = index => '第 ' + (index + 1) + ' 页';
const originalStyles = `
html, body { margin: 0; padding: 0; background: white; overflow: hidden; }
[data-pdf-image] { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
[data-pdf-text] { position: absolute; inset: 0 auto auto 0; transform-origin: 0 0;
  color: transparent; text-size-adjust: none; -webkit-text-size-adjust: none; line-height: 1;
  letter-spacing: normal; word-spacing: normal; --min-font-size: 1; }
[data-pdf-text] p { margin: 0; padding: 0; }
[data-pdf-text] span { position: absolute; white-space: pre; transform-origin: 0 0; cursor: text;
  font-size: calc(var(--unit) * var(--min-font-size) * var(--font-height, 0px));
  transform: rotate(var(--rotate, 0deg)) scaleX(var(--scale-x, 1)) scale(calc(1 / var(--min-font-size))); }
[data-pdf-text] span::selection { background: rgba(62, 126, 198, .35); color: transparent; }`;

function errorForPdf(error) {
  if (error?.name === 'PasswordException') return new Error('这个 PDF 需要密码，请先解锁后再导入。', { cause: error });
  return new Error('无法打开这个 PDF，请检查文件是否完整。', { cause: error });
}

async function outline(pdf, items) {
  const entries = [];
  for (const item of items ?? []) {
    const children = await outline(pdf, item.items);
    let index;
    try {
      const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
      const target = dest?.[0];
      if (target && typeof target === 'object') index = await pdf.getPageIndex(target);
      else if (Number.isInteger(target)) index = target;
    } catch {
      // An invalid bookmark is skipped while valid nested bookmarks remain available.
    }
    if (Number.isInteger(index) && index >= 0 && index < pdf.numPages) {
      entries.push({ label: item.title || labelFor(index), href: pageId(index), subitems: children });
    } else {
      entries.push(...children);
    }
  }
  return entries;
}

function taggedOrder(tree) {
  const order = new Map();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'content' && node.id && !order.has(node.id)) order.set(node.id, order.size);
    node.children?.forEach(visit);
  };
  visit(tree);
  return order;
}

function groupText(content, structure, viewport) {
  const ranks = taggedOrder(structure);
  const runs = [];
  const parents = [];
  for (const item of content.items) {
    if (item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps') {
      parents.push(item.id);
    } else if (item.type === 'endMarkedContent') {
      parents.pop();
    } else if (typeof item.str === 'string' && item.str.length) {
      const rank = parents.findLast(id => ranks.has(id));
      runs.push({ item, order: ranks.get(rank) ?? Infinity, index: runs.length });
    }
  }

  if (runs.some(run => Number.isFinite(run.order))) {
    return [runs.toSorted((left, right) => left.order - right.order || left.index - right.index)];
  }

  // Detect a persistent center gutter. A heading or footer spanning that gutter
  // stays in source order and separates the two-column blocks on either side.
  const { pageX, pageWidth } = viewport.rawDims;
  const middle = pageX + pageWidth / 2;
  const gutter = pageWidth * 0.015;
  const column = ({ item }) => {
    if (!item.str.trim()) return null;
    if (item.transform[4] + item.width <= middle - gutter) return 'left';
    if (item.transform[4] >= middle + gutter) return 'right';
    return 'full';
  };
  if (viewport.rotation !== 0 || runs.some(({ item }) => item.dir !== 'ltr')) return [runs];
  const groups = [];
  let block = [];
  let hasColumns = false;
  const flush = () => {
    const left = block.filter(run => column(run) === 'left');
    const right = block.filter(run => column(run) === 'right');
    const baseline = run => run.item.transform[5];
    const overlap = left.some(l => right.some(r => Math.abs(baseline(l) - baseline(r)) <= 8));
    if (left.length >= 2 && right.length >= 2 && overlap) {
      hasColumns = true;
      groups.push(block.filter(run => (column(run) ?? run.column) !== 'right'),
        block.filter(run => (column(run) ?? run.column) === 'right'));
    } else if (block.length) {
      groups.push(block);
    }
    block = [];
  };
  let previous = 'left';
  for (const run of runs) {
    const side = column(run);
    if (side === 'full') {
      flush();
      groups.push([run]);
    } else {
      run.column = side ?? previous;
      previous = run.column;
      block.push(run);
    }
  }
  flush();
  return hasColumns ? groups : [runs];
}

async function raster(page, maxDimension) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, maxDimension / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  try {
    await page.render({ canvas, viewport }).promise;
    return await new Promise((resolve, reject) => canvas.toBlob(blob =>
      blob ? resolve(blob) : reject(new Error('PDF 页面绘制失败。')), 'image/png'));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function nextCharacterNeedsSpace(left, right) {
  return !/\s$/u.test(left) && !/^\s/u.test(right) &&
    !(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(left) &&
      /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(right));
}

async function pageDocument(page, original, display = false) {
  const viewport = page.getViewport({ scale: 1 });
  const [content, structure] = await Promise.all([
    page.getTextContent({ includeMarkedContent: true }),
    page.getStructTree().catch(() => null),
  ]);
  const groups = groupText(content, structure, viewport);
  const hasText = groups.some(group => group.some(({ item }) => item.str.trim()));
  const doc = document.implementation.createHTMLDocument('');
  if (content.lang) doc.documentElement.lang = content.lang;
  const meta = doc.createElement('meta');
  meta.name = 'viewport';
  meta.content = 'width=' + viewport.width + ',height=' + viewport.height;
  doc.head.append(meta);
  const image = doc.createElement('img');
  image.dataset.pdfImage = '';
  image.alt = '';
  image.setAttribute('aria-hidden', 'true');
  image.hidden = true;
  const layer = doc.createElement('div');
  layer.dataset.pdfText = '';
  if (!hasText) layer.dataset.pdfNoText = '';
  doc.body.append(image, layer);
  let imageUrl;

  try {
    if (original) {
      const style = doc.createElement('style');
      style.textContent = originalStyles;
      doc.head.append(style);
    }
    if (original || (display && !hasText)) {
      imageUrl = URL.createObjectURL(await raster(page, 2600));
      image.src = imageUrl;
      image.hidden = false;
      if (!original) image.style.cssText = 'display:block;max-width:100%;max-height:100%;object-fit:contain;margin:auto';
    }

    const runs = groups.flat();
    let textDivs = [];
    if (original && runs.length) {
      const container = document.createElement('div');
      const textLayer = new TextLayer({
        textContentSource: { ...content, items: runs.map(({ item }) => item) }, container, viewport,
      });
      await textLayer.render();
      textDivs = textLayer.textDivs;
      layer.style.setProperty('--min-font-size', container.style.getPropertyValue('--min-font-size') || '1');
    }
    if (original) {
      const unit = page.userUnit || 1;
      layer.style.setProperty('--unit', String(unit));
      layer.style.width = viewport.rawDims.pageWidth * unit + 'px';
      layer.style.height = viewport.rawDims.pageHeight * unit + 'px';
      layer.style.transform = ({
        90: 'translateX(' + viewport.width + 'px) rotate(90deg)',
        180: 'translate(' + viewport.width + 'px,' + viewport.height + 'px) rotate(180deg)',
        270: 'translateY(' + viewport.height + 'px) rotate(270deg)',
      })[viewport.rotation] || '';
    }

    let index = 0;
    for (const group of groups) {
      const paragraph = doc.createElement('p');
      group.forEach(({ item }, position) => {
        const text = doc.createElement('span');
        text.dir = item.dir;
        const following = group[position + 1]?.item.str;
        text.textContent = item.str + (item.hasEOL && following && nextCharacterNeedsSpace(item.str, following) ? ' ' : '');
        if (original && textDivs[index]) text.style.cssText = textDivs[index].style.cssText;
        index++;
        paragraph.append(text);
      });
      layer.append(paragraph);
    }
    return { doc, imageUrl };
  } catch (error) {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    throw error;
  }
}

export async function openPdf(file, detection) {
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
    iccUrl: new URL('iccs/', assets).href,
    useWasm: false,
    isEvalSupported: false,
    enableXfa: false,
    stopAtErrors: true,
  });
  try {
    const pdf = await task.promise;
    if (!pdf.numPages) throw new Error('PDF document has no pages');
    const [{ info }, rawOutline] = await Promise.all([
      pdf.getMetadata().catch(() => ({ info: {} })),
      pdf.getOutline().catch(() => null),
      pdf.getPage(1),
    ]);
    const pdfLayout = detection.pdfLayout === 'text' ? 'text' : 'original';
    const original = pdfLayout === 'original';
    const urls = new Map();
    const pending = new Map();
    let closed = false;
    const unload = index => {
      const entry = urls.get(index);
      if (!entry) return;
      URL.revokeObjectURL(entry.url);
      if (entry.imageUrl) URL.revokeObjectURL(entry.imageUrl);
      urls.delete(index);
    };
    const load = index => {
      if (closed) throw new Error('PDF 已关闭。');
      if (urls.has(index)) return urls.get(index).url;
      if (pending.has(index)) return pending.get(index);
      const work = (async () => {
        const page = await pdf.getPage(index + 1);
        try {
          const { doc, imageUrl } = await pageDocument(page, original, true);
          if (closed) {
            if (imageUrl) URL.revokeObjectURL(imageUrl);
            throw new Error('PDF 已关闭。');
          }
          const url = URL.createObjectURL(new Blob(['<!doctype html>', doc.documentElement.outerHTML], { type: 'text/html' }));
          urls.set(index, { url, imageUrl });
          return url;
        } finally {
          page.cleanup();
        }
      })().finally(() => pending.delete(index));
      pending.set(index, work);
      return work;
    };

    const sections = Array.from({ length: pdf.numPages }, (_, index) => ({
      id: pageId(index),
      size: 1,
      pageSpread: 'center',
      load: () => load(index),
      unload: () => unload(index),
      createDocument: async () => {
        const page = await pdf.getPage(index + 1);
        try {
          return (await pageDocument(page, false)).doc;
        } finally {
          page.cleanup();
        }
      },
    }));
    const pageList = sections.map(({ id }, index) => ({ href: id, label: labelFor(index) }));
    const book = {
      isPDF: true,
      privateImport: true,
      pdfLayout,
      metadata: { title: info?.Title || '', author: info?.Author || '', language: info?.Language || '' },
      rendition: { layout: original ? 'pre-paginated' : 'reflowable', spread: 'none' },
      sections,
      pageList,
      toc: await outline(pdf, rawOutline),
      splitTOCHref: href => [href, null],
      getTOCFragment: doc => doc.querySelector('[data-pdf-text]'),
      resolveHref(href) {
        const index = Number(/^pdf-page-(\d+)$/.exec(href)?.[1]) - 1;
        return Number.isInteger(index) && sections[index] ? { index } : null;
      },
      async getCover() {
        const page = await pdf.getPage(1);
        try {
          return await raster(page, 320);
        } finally {
          page.cleanup();
        }
      },
      destroy() {
        if (closed) return;
        closed = true;
        for (const index of urls.keys()) unload(index);
        task.destroy().catch(() => {});
      },
    };
    return { book, format: { ...detection, format: 'pdf', mediaType: type, extension: '.pdf', label: 'PDF' } };
  } catch (error) {
    await task.destroy().catch(() => {});
    throw errorForPdf(error);
  }
}
