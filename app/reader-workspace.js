const minimumBookWidth = 480;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function place(element, { x, y, width, height }) {
  Object.assign(element.style, {
    left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px',
  });
}

function adjustBook(rect, area, direction, delta) {
  const right = rect.x + rect.width;
  const edge = area.x + area.width;
  const minimum = Math.min(area.width, minimumBookWidth);
  if (direction === 'w') {
    const x = clamp(rect.x + delta, area.x, right - minimum);
    return { ...rect, x, width: right - x };
  }
  if (direction === 'e') {
    return { ...rect, width: clamp(rect.width + delta, minimum, edge - rect.x) };
  }
  return { ...rect, x: clamp(rect.x + delta, area.x, edge - rect.width) };
}

export function initReaderWorkspace(reader, { onLayout }) {
  const book = reader.querySelector('#book-window');
  const chat = reader.querySelector('#fish-chat');
  const title = book.querySelector('[data-window-move]');
  const handles = [];
  let current;
  let solo;
  let drag;

  function isSideBySide() {
    const { clientWidth: width, clientHeight: height } = reader;
    return width >= 851 || (width >= 680 && width > height);
  }

  function measure() {
    const desktop = isSideBySide();
    const x = reader.clientWidth >= 851 ? 20 : 8;
    const y = desktop ? 12 : 8;
    return { desktop, area: { x, y,
      width: Math.max(1, reader.clientWidth - 2 * x),
      height: Math.max(1, reader.clientHeight - 2 * y),
    } };
  }

  function endDrag() {
    const operation = drag;
    drag = undefined;
    delete reader.dataset.workspaceDrag;
    if (operation?.handle.hasPointerCapture?.(operation.pointer)) {
      operation.handle.releasePointerCapture(operation.pointer);
    }
    return operation;
  }

  function layout({ notify = true } = {}) {
    if (reader.hidden) {
      if (drag) endDrag();
      solo = undefined;
      current = undefined;
      return;
    }
    const { desktop, area } = measure();
    const chatOpen = reader.hasAttribute('data-fish-chat');
    const soloDesktop = desktop && !chatOpen;
    if (drag && (!soloDesktop || drag.area.width !== area.width || drag.area.height !== area.height)) endDrag();
    if (chatOpen) solo = undefined;

    let bookRect = area;
    if (chatOpen) {
      const gap = desktop ? 16 : 10;
      if (desktop) {
        const usable = area.width - gap;
        const width = usable * .64;
        bookRect = { ...area, width };
        place(chat, { ...area, x: area.x + width + gap, width: usable - width });
      } else {
        const usable = Math.max(1, area.height - gap);
        const minimumBookHeight = Math.min(210, usable * .48);
        const height = Math.max(usable * .45, minimumBookHeight);
        bookRect = { ...area, height };
        place(chat, { ...area, y: area.y + height + gap, height: usable - height });
      }
    } else if (soloDesktop && solo) {
      const width = clamp(solo.width, Math.min(area.width, minimumBookWidth), area.width);
      bookRect = { ...area, x: clamp(solo.x, area.x, area.x + area.width - width), width };
      solo = bookRect;
    }
    const canResize = soloDesktop && area.width > minimumBookWidth;
    const canMove = canResize && bookRect.width < area.width;
    for (const handle of handles) handle.hidden = !canResize;
    title.tabIndex = canMove ? 0 : -1;
    title.toggleAttribute('data-can-move', canMove);
    const previous = current;
    current = bookRect;
    place(book, current);
    if (notify && (!previous || previous.width !== current.width || previous.height !== current.height)) {
      onLayout();
    }
  }

  function start(event, handle, direction = '') {
    if (event.button !== 0 || drag || !current || reader.hidden ||
        reader.hasAttribute('data-fish-chat')) return;
    const { area, desktop } = measure();
    if (!desktop || area.width <= minimumBookWidth ||
        (!direction && !title.hasAttribute('data-can-move'))) return;
    drag = { handle, direction, area, pointer: event.pointerId, x: event.clientX, start: current };
    reader.dataset.workspaceDrag = direction ? 'resize' : 'move';
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function updateDrag(event) {
    if (drag?.pointer !== event.pointerId || !Number.isFinite(event.clientX)) return;
    const { desktop, area } = measure();
    if (reader.hidden || !desktop || reader.hasAttribute('data-fish-chat') ||
        area.width !== drag.area.width || area.height !== drag.area.height) {
      layout();
      return;
    }
    const delta = event.clientX - drag.x;
    drag.rect = adjustBook(drag.start, drag.area, drag.direction, delta);
    place(book, drag.rect);
  }

  function finish(event) {
    if (drag?.pointer !== event.pointerId) return;
    if (event.type === 'pointerup') updateDrag(event);
    const operation = endDrag();
    if (!operation) return;
    if (event.type === 'pointerup' && operation.rect) solo = operation.rect;
    layout();
  }

  function adjustByKey(event, direction = '') {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || !current ||
        reader.hasAttribute('data-fish-chat') || !isSideBySide() ||
        (!direction && !title.hasAttribute('data-can-move'))) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = (event.shiftKey ? 32 : 12) * (event.key === 'ArrowLeft' ? -1 : 1);
    solo = adjustBook(current, measure().area, direction, delta);
    layout();
  }

  title.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight');
  title.addEventListener('pointerdown', event => start(event, title));
  title.addEventListener('keydown', event => adjustByKey(event));
  for (const [direction, label] of [['w', '左'], ['e', '右']]) {
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'workspace-resize';
    handle.dataset.windowResize = direction;
    handle.setAttribute('aria-label', `拖动书籍窗口${label}边缘调整宽度`);
    handle.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight');
    handle.title = '拖动调整宽度';
    handle.addEventListener('pointerdown', event => start(event, handle, direction));
    handle.addEventListener('keydown', event => adjustByKey(event, direction));
    book.append(handle);
    handles.push(handle);
  }

  reader.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !drag) return;
    event.preventDefault();
    event.stopPropagation();
    endDrag();
    layout();
  }, { capture: true });
  reader.addEventListener('pointermove', updateDrag);
  reader.addEventListener('pointerup', finish);
  reader.addEventListener('pointercancel', finish);
  reader.addEventListener('lostpointercapture', finish);
  reader.classList.add('reader-workspace');
  new ResizeObserver(() => layout()).observe(reader);
  new MutationObserver(() => layout()).observe(reader, {
    attributes: true, attributeFilter: ['data-fish-chat', 'hidden'],
  });
  layout({ notify: false });
  return { layout, isSideBySide };
}
