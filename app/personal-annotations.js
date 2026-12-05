import { compare } from './vendor/foliate/epubcfi.js';

const maxQuoteLength = 2000;

export const personalAnnotationKey = id => `personal:${id}`;

export function normalizeAnnotationText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function comparePersonalAnnotations(left, right) {
  const section = (left.sectionIndex ?? 0) - (right.sectionIndex ?? 0);
  if (section) return section;
  try {
    const position = compare(left.rangeCfi, right.rangeCfi);
    if (position) return position;
  } catch {
    // Invalid legacy positions remain visible and are ordered by creation time.
  }
  return (left.createdAt ?? 0) - (right.createdAt ?? 0);
}

export function captureSelection(view, index, doc = view.renderer?.getContents?.()
  ?.find(content => content.index === index)?.doc) {
  const selection = doc?.getSelection?.();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!range || range.collapsed ||
      range.startContainer.ownerDocument !== doc ||
      range.endContainer.ownerDocument !== doc) return null;
  const quote = normalizeAnnotationText(range.toString());
  if (!quote || quote.length > maxQuoteLength) return null;
  const rangeCfi = view.getCFI(index, range);
  if (!rangeCfi || rangeCfi.length > 2048) return null;
  return { index, quote, range, rangeCfi };
}

export function selectionToolbarPosition(rects, boundary) {
  if (!rects.length) return null;
  const top = rects.reduce((first, rect) => rect.top < first.top ? rect : first);
  const firstLine = rects.filter(rect => rect.top < (top.top + top.bottom) / 2);
  return {
    left: (Math.min(...firstLine.map(rect => rect.left)) + Math.max(...firstLine.map(rect => rect.right))) / 2 - boundary.left,
    top: top.top - boundary.top,
  };
}

export function placeSelectionToolbar(toolbar, rects, boundary) {
  const point = selectionToolbarPosition(rects, boundary);
  if (!point) {
    toolbar.hidden = true;
    return;
  }
  toolbar.hidden = false;
  const width = toolbar.offsetWidth;
  const inset = Math.min(width / 2 + 6, boundary.width / 2);
  const left = Math.max(inset, Math.min(point.left, boundary.width - inset));
  toolbar.style.left = `${left}px`;
  toolbar.style.top = `${Math.max(toolbar.offsetHeight + 2, point.top - 8)}px`;
}
