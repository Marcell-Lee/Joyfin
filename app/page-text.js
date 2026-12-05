const blocks = 'p, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6, pre, td, div, section, article';
const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

export function pageText(view, index, visible) {
  const doc = visible.startContainer.ownerDocument;
  if (!doc?.body) return null;
  const startRange = visible.cloneRange();
  const endRange = visible.cloneRange();
  startRange.collapse(true);
  endRange.collapse(false);

  const groups = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let group;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!visible.intersectsNode(node)) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest('script, style, noscript, svg, [hidden], [aria-hidden="true"]')) continue;
    const from = node === visible.startContainer ? visible.startOffset : 0;
    const to = node === visible.endContainer ? visible.endOffset : node.length;
    if (from >= to) continue;
    const probe = doc.createRange();
    probe.setStart(node, from);
    probe.setEnd(node, to);
    const style = doc.defaultView.getComputedStyle(parent);
    if (style.visibility !== 'visible' || !probe.getClientRects().length) continue;
    const block = parent.closest(blocks) || doc.body;
    if (!group || group.block !== block) {
      group = { block, text: '', pieces: [] };
      groups.push(group);
    }
    const value = node.data.slice(from, to);
    group.pieces.push({ node, from, start: group.text.length, end: group.text.length + value.length });
    group.text += value;
  }

  const candidates = [];
  for (const { text, pieces } of groups) {
    for (const { segment, index: offset } of segmenter.segment(text)) {
      const trimmed = segment.trim();
      const quote = trimmed.replace(/\s+/g, ' ');
      if (quote.length < 8 || quote.length > 360) continue;
      const start = offset + segment.length - segment.trimStart().length;
      const end = start + trimmed.length;
      const first = pieces.find(piece => piece.end > start);
      const last = pieces.find(piece => piece.end >= end);
      const range = doc.createRange();
      range.setStart(first.node, first.from + start - first.start);
      range.setEnd(last.node, last.from + end - last.start);
      candidates.push({ id: candidates.length, cfi: view.getCFI(index, range), quote });
      if (candidates.length === 48) break;
    }
    if (candidates.length === 48) break;
  }
  return { start: view.getCFI(index, startRange), end: view.getCFI(index, endRange), candidates };
}

const excluded = 'script, style, noscript, svg, math, template, rt, rp, [hidden], [aria-hidden="true"]';
const proseBlocks = 'p, li, blockquote, dd, dt, pre, td, th, address';
const proseContainers = 'div, section, article';
const excludedProse = excluded + ', h1, h2, h3, h4, h5, h6, nav, header, footer, aside, ' +
  '[role="navigation"], [role="doc-toc"], [role="doc-footnote"]';
const maxParagraphLength = 100_000;
const maxAnchors = 400;
const maxAnchorLength = 2_000;
const maxCfiLength = 2_048;
const anchorSources = new WeakMap();

export function locatePassage(view, anchor, passage) {
  const source = anchorSources.get(anchor);
  if (!source || !passage || passage.anchorId !== anchor.id ||
      !Number.isInteger(passage.start) || !Number.isInteger(passage.end) ||
      passage.start < 0 || passage.end > anchor.quote.length || passage.start >= passage.end ||
      typeof passage.quote !== 'string' || passage.quote.trim() !== passage.quote ||
      anchor.quote.slice(passage.start, passage.end) !== passage.quote) return null;

  const { doc, index, text, pieces, start, end, visible } = source;
  // The model sees collapsed whitespace, while a DOM Range uses raw text offsets.
  const offsets = new Map([[0, start]]);
  let normalized = 0;
  for (const match of text.slice(start, end).matchAll(/\s+|\S/gu)) {
    normalized += /^\s/.test(match[0]) ? 1 : match[0].length;
    offsets.set(normalized, start + match.index + match[0].length);
    if (normalized >= passage.end) break;
  }
  if (!offsets.has(passage.start) || !offsets.has(passage.end)) return null;
  const range = textRange(doc, pieces, offsets.get(passage.start), offsets.get(passage.end));
  const cfi = view.getCFI(index, range);
  if (cfi.length > maxCfiLength) return null;
  return { cfi, quote: passage.quote, sentenceCfi: anchor.cfi, visible: overlapsVisible(range, visible), range };
}

export function overlapsVisible(range, visible) {
  if (range.startContainer.ownerDocument !== visible.startContainer.ownerDocument) return false;
  const visibleStart = visible.cloneRange();
  const visibleEnd = visible.cloneRange();
  visibleStart.collapse(true);
  visibleEnd.collapse(false);
  return range.compareBoundaryPoints(Range.START_TO_START, visibleEnd) < 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, visibleStart) > 0;
}

function analysisBlock(element) {
  if (!element?.closest) return null;
  if (element.closest(excludedProse)) return null;
  const prose = element.closest(proseBlocks);
  if (prose) return prose;
  const container = element.closest(proseContainers);
  if (!container || container.querySelector(proseBlocks + ', h1, h2, h3, h4, h5, h6')) return null;
  return container;
}

function paragraphGroups(doc, bounds = null) {
  const groups = [];
  let group;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        const style = doc.defaultView?.getComputedStyle(node.parentElement);
        return !style || style.visibility === 'visible' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
      if (node.matches(excludedProse) || doc.defaultView?.getComputedStyle(node).display === 'none') {
        return NodeFilter.FILTER_REJECT;
      }
      return node.localName === 'br' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE && bounds && !bounds.intersectsNode(node)) continue;
    const lineBreak = node.nodeType !== Node.TEXT_NODE;
    const block = analysisBlock(node.parentElement);
    if (!block) continue;
    if (group?.block !== block) {
      group = { block, text: '', pieces: [], lineBreak: false };
      groups.push(group);
    }
    if (lineBreak) {
      if (group.lineBreak) {
        group = { block, text: '', pieces: [], lineBreak: false };
        groups.push(group);
      } else {
        group.text += '\n';
        group.lineBreak = true;
      }
      continue;
    }
    if (node.data.trim()) group.lineBreak = false;
    const start = group.text.length;
    const from = bounds && node === bounds.startContainer ? bounds.startOffset : 0;
    const to = bounds && node === bounds.endContainer ? bounds.endOffset : node.data.length;
    const value = node.data.slice(from, to);
    group.text += value;
    if (value.length) group.pieces.push({ node, from, start, end: group.text.length });
  }
  return groups;
}

function textRange(doc, pieces, start, end) {
  const first = pieces.find(piece => piece.end > start);
  const last = pieces.find(piece => piece.end >= end);
  const range = doc.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

export function startsInsideSentence(prefix) {
  const value = prefix.trimEnd();
  return Boolean(value) && !/[。！？!?；;][”’"』」】）)]*$/u.test(value);
}

function advanceTextPosition(root, startNode, startOffset, count) {
  if (!root || !startNode || count <= 0) return [startNode, startOffset];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  let started = false;
  let remaining = count;
  while ((node = walker.nextNode())) {
    if (!started) {
      if (node !== startNode) continue;
      started = true;
    }
    const offset = node === startNode ? startOffset : 0;
    const available = node.data.length - offset;
    if (remaining <= available) return [node, offset + remaining];
    remaining -= available;
  }
  return null;
}

function* anchorOffsets(text) {
  for (const { segment, index } of segmenter.segment(text)) {
    let offset = 0;
    while (offset < segment.length) {
      let limit = Math.min(offset + maxAnchorLength, segment.length);
      if (limit < segment.length) {
        const chunk = segment.slice(offset, limit);
        const boundary = Math.max(chunk.lastIndexOf(' '), chunk.lastIndexOf('，'), chunk.lastIndexOf('；'));
        if (boundary >= maxAnchorLength / 2) limit = offset + boundary + 1;
        const next = segment.charCodeAt(limit);
        if (next >= 0xdc00 && next <= 0xdfff) limit--;
      }
      const part = segment.slice(offset, limit);
      const trimmed = part.trim();
      if (trimmed) {
        const start = index + offset + part.length - part.trimStart().length;
        yield { start, end: start + trimmed.length, quote: trimmed.replace(/\s+/g, ' ') };
      }
      offset = limit;
    }
  }
}

export function pageParagraphs(view, index, visible) {
  const doc = visible.startContainer.ownerDocument;
  if (!doc?.body || visible.collapsed) return [];
  const visibleStart = visible.cloneRange();
  const visibleEnd = visible.cloneRange();
  visibleStart.collapse(true);
  visibleEnd.collapse(false);
  const overlaps = range =>
    range.compareBoundaryPoints(Range.START_TO_START, visibleEnd) < 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, visibleStart) > 0;

  const paragraphs = [];
  for (const { text, pieces } of paragraphGroups(doc)) {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > maxParagraphLength) continue;
    const start = text.length - text.trimStart().length;
    const paragraph = textRange(doc, pieces, start, start + trimmed.length);
    if (!overlaps(paragraph)) continue;
    const cfi = view.getCFI(index, paragraph);
    if (cfi.length > maxCfiLength) continue;

    const anchors = [];
    const visibleAnchorIds = [];
    for (const { start, end, quote } of anchorOffsets(text)) {
      const range = textRange(doc, pieces, start, end);
      const anchorCfi = view.getCFI(index, range);
      if (anchorCfi.length > maxCfiLength || anchors.length === maxAnchors) {
        anchors.length = 0;
        break;
      }
      const id = anchors.length;
      const anchor = { id, cfi: anchorCfi, quote };
      anchorSources.set(anchor, { doc, index, text, pieces, start, end, visible });
      anchors.push(anchor);
      if (overlaps(range)) visibleAnchorIds.push(id);
    }
    if (anchors.length && visibleAnchorIds.length) {
      paragraphs.push({ cfi, text: trimmed, anchors, visibleAnchorIds });
    }
  }
  return paragraphs;
}

// A sentence can start on the previous page, but its ending must be visible.
export function spoilerSafeParagraphs(view, index, visible) {
  const doc = visible.startContainer.ownerDocument;
  if (!doc?.body || visible.collapsed) return [];
  const visibleStart = visible.cloneRange();
  const visibleEnd = visible.cloneRange();
  visibleStart.collapse(true);
  visibleEnd.collapse(false);
  const results = [];
  for (const { text, pieces } of paragraphGroups(doc)) {
    if (!text.trim() || text.length > maxParagraphLength) continue;
    const block = textRange(doc, pieces, pieces[0].start, pieces.at(-1).end);
    if (block.compareBoundaryPoints(Range.START_TO_START, visibleEnd) >= 0 ||
        block.compareBoundaryPoints(Range.END_TO_END, visibleStart) <= 0) continue;
    let prior = [];
    for (const { segment, index: offset } of segmenter.segment(text)) {
      const trimmed = segment.trim();
      if (!trimmed) continue;
      if (trimmed.length > maxAnchorLength) { prior = []; continue; }
      const start = offset + segment.length - segment.trimStart().length;
      const range = textRange(doc, pieces, start, start + trimmed.length);
      if (range.compareBoundaryPoints(Range.END_TO_END, visible) > 0) break;
      const cfi = view.getCFI(index, range);
      if (cfi.length > maxCfiLength) { prior = []; continue; }
      const anchors = [...prior, { cfi, quote: trimmed.replace(/\s+/g, ' ') }]
        .map((anchor, id) => ({ ...anchor, id }));
      if (range.compareBoundaryPoints(Range.END_TO_END, visibleStart) > 0) {
        anchorSources.set(anchors.at(-1), { doc, index, text, pieces, start,
          end: start + trimmed.length, visible });
        results.push({ cfi, text: anchors.map(anchor => anchor.quote).join(' '), anchors,
          visibleAnchorIds: [anchors.length - 1] });
      }
      prior = anchors.slice(-2);
    }
  }
  return results;
}

export function pageSentenceTargets(view, index, visible, { spoilerFree = false } = {}) {
  const doc = visible.startContainer.ownerDocument;
  if (!doc?.body || visible.collapsed) return [];
  const visibleStart = visible.cloneRange();
  const visibleEnd = visible.cloneRange();
  visibleStart.collapse(true);
  visibleEnd.collapse(false);
  const startsInPage = range =>
    range.compareBoundaryPoints(Range.START_TO_START, visibleStart) >= 0 &&
    range.compareBoundaryPoints(Range.START_TO_START, visibleEnd) < 0;

  const targets = [];
  for (const { text, pieces } of paragraphGroups(doc)) {
    if (!text.trim() || text.length > maxParagraphLength || !pieces.length) continue;
    const blockRange = textRange(doc, pieces, pieces[0].start, pieces.at(-1).end);
    if (blockRange.compareBoundaryPoints(Range.START_TO_START, visibleEnd) >= 0) break;
    if (blockRange.compareBoundaryPoints(Range.END_TO_END, visibleStart) <= 0) continue;
    const paragraphCfi = view.getCFI(index, blockRange);
    const previous = [];
    const remember = sentence => {
      if (!spoilerFree) return;
      previous.push(sentence);
      if (previous.length > 2) previous.shift();
    };
    for (const { segment, index: offset } of segmenter.segment(text)) {
      const trimmed = segment.trim();
      if (!trimmed) continue;
      if (trimmed.length > maxAnchorLength) {
        previous.length = 0;
        continue;
      }
      const start = offset + segment.length - segment.trimStart().length;
      const range = textRange(doc, pieces, start, start + trimmed.length);
      if (range.compareBoundaryPoints(Range.START_TO_START, visibleEnd) >= 0) break;
      const quote = trimmed.replace(/\s+/g, ' ');
      if (range.compareBoundaryPoints(Range.END_TO_END, visibleStart) <= 0) {
        remember({ range, quote });
        continue;
      }
      const cfi = view.getCFI(index, range);
      if (cfi.length > maxCfiLength) {
        previous.length = 0;
        continue;
      }
      const preceding = [];
      for (const sentence of previous) {
        sentence.cfi ??= view.getCFI(index, sentence.range);
        if (sentence.cfi.length > maxCfiLength) preceding.length = 0;
        else preceding.push({ cfi: sentence.cfi, quote: sentence.quote });
      }
      const analyze = startsInPage(range);
      const anchor = { id: 0, cfi, quote };
      anchorSources.set(anchor, {
        doc,
        index,
        text,
        pieces,
        start,
        end: start + trimmed.length,
        visible,
      });
      targets.push({
        id: cfi,
        cfi,
        text: quote,
        anchors: [anchor],
        paragraphCfi,
        preceding,
        readOnly: !analyze,
      });
      remember({ cfi, quote });
    }
  }
  return targets;
}

function positionInPieces(pieces, node, offset) {
  const piece = pieces.find(candidate => candidate.node === node);
  if (!piece) return null;
  return piece.start + Math.max(0, Math.min(offset, piece.end - piece.start + piece.from) - piece.from);
}

export function selectionChatContext(range, quote) {
  const limit = Math.min(300, 1200 - quote.length);
  const doc = range?.startContainer.ownerDocument;
  if (limit <= 0 || !doc?.body) return '';
  const groups = paragraphGroups(doc);
  const index = groups.findIndex(group => group.pieces.some(piece => piece.node === range.startContainer));
  if (index < 0) return '';
  const group = groups[index];
  const start = positionInPieces(group.pieces, range.startContainer, range.startOffset);
  const previous = groups[index - 1]?.text.slice(-limit) ?? '';
  const prefix = (previous + ' ' + group.text.slice(0, start)).replace(/\s+/gu, ' ').slice(-limit);
  return prefix.trim() ? (prefix + quote).trim() : '';
}

export function selectionAnalysisTarget(view, index, range, { spoilerFree = false, rangeCfi = null } = {}) {
  const doc = range?.startContainer?.ownerDocument;
  if (!doc?.body || !range || range.collapsed ||
      range.startContainer.ownerDocument !== doc || range.endContainer.ownerDocument !== doc) return null;
  const startParent = range.startContainer.nodeType === Node.TEXT_NODE
    ? range.startContainer.parentElement
    : range.startContainer;
  const block = analysisBlock(startParent);
  if (!block) return null;
  const group = paragraphGroups(doc).find(candidate => candidate.block === block);
  if (!group?.pieces.length) return null;
  const start = positionInPieces(group.pieces, range.startContainer, range.startOffset);
  const end = positionInPieces(group.pieces, range.endContainer, range.endOffset);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end) return null;

  while (start < end && /\s/u.test(group.text[start])) start++;
  while (end > start && /\s/u.test(group.text[end - 1])) end--;
  if (start >= end) return null;
  const selectedRange = textRange(doc, group.pieces, start, end);
  const cfi = rangeCfi || view.getCFI(index, selectedRange);
  const quote = selectedRange.toString().replace(/\s+/g, ' ').trim();
  if (!quote || quote.length > maxAnchorLength || !cfi || cfi.length > maxCfiLength) return null;
  const anchor = { id: 0, cfi, quote };
  anchorSources.set(anchor, {
    doc,
    index,
    text: group.text,
    pieces: group.pieces,
    start,
    end,
    visible: range,
  });

  const previous = [];
  if (spoilerFree) {
    for (const { segment, index: offset } of segmenter.segment(group.text)) {
      const trimmed = segment.trim();
      if (!trimmed || offset + segment.length > start) break;
      if (trimmed.length > maxAnchorLength) {
        previous.length = 0;
        continue;
      }
      const sentenceStart = offset + segment.length - segment.trimStart().length;
      const sentenceRange = textRange(doc, group.pieces, sentenceStart, sentenceStart + trimmed.length);
      const sentenceCfi = view.getCFI(index, sentenceRange);
      if (!sentenceCfi || sentenceCfi.length > maxCfiLength) {
        previous.length = 0;
        continue;
      }
      previous.push({ cfi: sentenceCfi, quote: trimmed.replace(/\s+/g, ' ') });
      if (previous.length > 2) previous.shift();
    }
  }

  const paragraphRange = textRange(doc, group.pieces, group.pieces[0].start, group.pieces.at(-1).end);
  const paragraphCfi = view.getCFI(index, paragraphRange);
  if (!paragraphCfi || paragraphCfi.length > maxCfiLength) return null;
  return {
    id: cfi,
    cfi,
    text: quote,
    anchors: [anchor],
    paragraphCfi,
    preceding: previous,
    contextText: (spoilerFree ? group.text.slice(0, end) : group.text).trim().slice(0, 4000),
    readOnly: false,
  };
}

export function selectReadingAnchors(groups, { min = 1000, max = 2000 } = {}) {
  const selected = [];
  let total = 0;
  for (const group of groups) {
    if (total >= min) break;
    for (const anchor of group) {
      const addition = anchor.quote.length + (selected.length ? 1 : 0);
      if (total + addition > max) return selected;
      anchor.id = selected.length;
      selected.push(anchor);
      total += addition;
      if (total >= min) break;
    }
  }
  return selected;
}

export async function forwardReadingWindow(view, book, index, visible, options = {}) {
  const currentDoc = visible.startContainer.ownerDocument;
  const documents = new Map();
  const groups = [];
  let accumulated = 0;
  const skipPartialFirst = visible.startContainer.nodeType === 3 &&
    startsInsideSentence(visible.startContainer.data.slice(0, visible.startOffset));
  let partialSkipped = false;
  for (let sectionIndex = index; sectionIndex < book.sections.length; sectionIndex++) {
    const section = book.sections[sectionIndex];
    if (!section?.createDocument || section.linear === 'no') continue;
    let doc;
    try {
      doc = sectionIndex === index ? currentDoc : await section.createDocument();
    } catch {
      continue;
    }
    if (!doc?.body) continue;
    documents.set(sectionIndex, doc);
    const bounds = doc.createRange();
    bounds.selectNodeContents(doc.body);
    if (sectionIndex === index) {
      bounds.setStart(visible.startContainer, visible.startOffset);
    }
    let firstGroupInSection = true;
    for (const { block, text, pieces } of paragraphGroups(doc, bounds)) {
      const firstPageGroup = sectionIndex === index && firstGroupInSection;
      firstGroupInSection = false;
      const trimmed = text.trim();
      if (!trimmed || trimmed.length > maxParagraphLength) continue;
      const start = text.length - text.trimStart().length;
      const anchors = [];
      for (const anchorOffset of anchorOffsets(text)) {
        if (firstPageGroup && !partialSkipped && skipPartialFirst) {
          partialSkipped = true;
          continue;
        }
        const range = textRange(doc, pieces, anchorOffset.start, anchorOffset.end);
        if (firstPageGroup) {
          const startAt = advanceTextPosition(block, visible.startContainer, visible.startOffset,
            anchorOffset.start);
          if (startAt) range.setStart(...startAt);
        }
        const cfi = view.getCFI(sectionIndex, range);
        if (cfi.length > maxCfiLength || anchors.length === maxAnchors) break;
        const anchor = { id: anchors.length, cfi, quote: anchorOffset.quote };
        anchorSources.set(anchor, {
          doc,
          index: sectionIndex,
          text,
          pieces,
          start,
          end: start + trimmed.length,
          visible,
        });
        anchors.push(anchor);
      }
      if (!anchors.length) continue;
      groups.push(anchors);
      accumulated += anchors.reduce((sum, anchor) => sum + anchor.quote.length + 1, 0);
      if (accumulated >= (options.max ?? 2000)) break;
    }
    if (accumulated >= (options.max ?? 2000)) break;
  }
  const anchors = selectReadingAnchors(groups, options);
  if (!anchors.length) return { window: null, documents };
  return {
    documents,
    window: {
      cfi: anchors[0].cfi,
      text: anchors.map(anchor => anchor.quote).join(' '),
      anchors,
      window: true,
    },
  };
}
