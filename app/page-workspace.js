const storageKey = 'easy2read-page-workspace-v1';
const pageRatio = 4 / 5;
const narrowBreakpoint = 760;
const minimumPageWidth = 520;
const minimumPageHeight = 420;
const directions = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const directionLabels = {
  n: '上边缘',
  ne: '右上角',
  e: '右边缘',
  se: '右下角',
  s: '下边缘',
  sw: '左下角',
  w: '左边缘',
  nw: '左上角',
};
const arrowDeltas = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

function viewportSize(workspace) {
  const view = workspace.ownerDocument?.defaultView;
  return {
    width: Math.max(1, workspace.clientWidth || view?.innerWidth || 0),
    height: Math.max(1, workspace.clientHeight || view?.innerHeight || 0),
  };
}

export function pageArea(workspace) {
  const viewport = viewportSize(workspace);
  const desktop = viewport.width > narrowBreakpoint;
  const gutter = desktop
    ? Math.max(12, Math.min(24, Math.round(Math.min(viewport.width, viewport.height) * .02)))
    : 0;
  return {
    desktop,
    x: gutter,
    y: gutter,
    width: Math.max(1, viewport.width - gutter * 2),
    height: Math.max(1, viewport.height - gutter * 2),
  };
}

export function defaultPageRect(area) {
  const maxWidth = Math.min(area.width, area.height * pageRatio);
  const width = Math.max(1, Math.min(area.height * .92 * pageRatio, maxWidth));
  const height = width / pageRatio;
  return {
    x: area.x + (area.width - width) / 2,
    y: area.y + (area.height - height) / 2,
    width,
    height,
  };
}

export function constrainPageRect(area, candidate) {
  const minWidth = Math.min(minimumPageWidth, area.width);
  const minHeight = Math.min(minimumPageHeight, area.height);
  const width = clamp(Number(candidate.width) || minWidth, minWidth, area.width);
  const height = clamp(Number(candidate.height) || minHeight, minHeight, area.height);
  return {
    x: clamp(Number(candidate.x) || area.x, area.x, area.x + area.width - width),
    y: clamp(Number(candidate.y) || area.y, area.y, area.y + area.height - height),
    width,
    height,
  };
}

export function resizePageRect(start, direction, dx, dy, area) {
  const hasWest = direction.includes('w');
  const hasEast = direction.includes('e');
  const hasNorth = direction.includes('n');
  const hasSouth = direction.includes('s');
  const minWidth = Math.min(minimumPageWidth, area.width);
  const minHeight = Math.min(minimumPageHeight, area.height);
  let x = start.x;
  let y = start.y;
  let width = start.width;
  let height = start.height;
  if (hasWest) {
    x = clamp(start.x + dx, area.x, start.x + start.width - minWidth);
    width = start.x + start.width - x;
  } else if (hasEast) {
    width = clamp(start.width + dx, minWidth, area.x + area.width - start.x);
  }
  if (hasNorth) {
    y = clamp(start.y + dy, area.y, start.y + start.height - minHeight);
    height = start.y + start.height - y;
  } else if (hasSouth) {
    height = clamp(start.height + dy, minHeight, area.y + area.height - start.y);
  }
  return constrainPageRect(area, { x, y, width, height });
}

function place(page, rect) {
  page.style.left = `${rect.x}px`;
  page.style.top = `${rect.y}px`;
  page.style.width = `${rect.width}px`;
  page.style.height = `${rect.height}px`;
}

function clearPlacement(page) {
  for (const property of ['left', 'top', 'width', 'height']) page.style.removeProperty(property);
}

function interactiveTarget(target, surface) {
  return target !== surface && Boolean(target?.closest?.(
    'button, input, textarea, select, a, [contenteditable]:not([contenteditable="false"])',
  ));
}

export function initPageWorkspace({
  workspace,
  page,
  moveSurface,
  storage = globalThis.localStorage,
  narrowWidth = narrowBreakpoint,
} = {}) {
  if (!workspace || !page || !moveSurface) throw new Error('Page workspace elements are required');
  const documentFor = page.ownerDocument || document;
  const view = documentFor.defaultView;
  let preferences = (() => {
    try {
      const parsed = JSON.parse(storage?.getItem?.(storageKey));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  })();
  let current;
  let drag;
  let compact = false;
  const handles = new Map();

  function save() {
    if (!current) return;
    preferences = { ...preferences, rect: current };
    try {
      storage?.setItem?.(storageKey, JSON.stringify(preferences));
    } catch {
      // Keep the current layout in memory.
    }
  }

  function area() {
    const measured = pageArea(workspace);
    if (narrowWidth !== narrowBreakpoint) {
      const viewport = viewportSize(workspace);
      measured.desktop = viewport.width > narrowWidth;
      const gutter = measured.desktop
        ? Math.max(12, Math.min(24, Math.round(Math.min(viewport.width, viewport.height) * .02)))
        : 0;
      Object.assign(measured, {
        x: gutter,
        y: gutter,
        width: Math.max(1, viewport.width - gutter * 2),
        height: Math.max(1, viewport.height - gutter * 2),
      });
    }
    return measured;
  }

  function setDesktopControls(enabled) {
    for (const handle of handles.values()) {
      handle.hidden = !enabled;
      handle.tabIndex = enabled ? 0 : -1;
    }
    moveSurface.tabIndex = enabled ? 0 : -1;
    moveSurface.setAttribute('aria-disabled', String(!enabled));
    if (enabled) {
      moveSurface.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
    } else {
      moveSurface.setAttribute('aria-keyshortcuts', '');
    }
  }

  function layout() {
    if (workspace.hidden) return current;
    const measured = area();
    compact = !measured.desktop;
    page.dataset.pageMode = compact ? 'compact' : 'floating';
    setDesktopControls(!compact);
    if (compact) {
      current = undefined;
      clearPlacement(page);
      return undefined;
    }
    const saved = preferences.rect;
    const valid = saved && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(saved[key]));
    current = constrainPageRect(measured, valid ? saved : defaultPageRect(measured));
    place(page, current);
    return current;
  }

  function cancelDrag() {
    if (!drag) return;
    const operation = drag;
    drag = undefined;
    delete workspace.dataset.pageDrag;
    delete page.dataset.pageDrag;
    if (operation.handle.hasPointerCapture?.(operation.pointer)) {
      operation.handle.releasePointerCapture(operation.pointer);
    }
    layout();
  }

  function start(event, kind, direction = '') {
    if (compact || event.button !== 0 || drag || !current || workspace.hidden) return;
    if (kind === 'move' && interactiveTarget(event.target, moveSurface)) return;
    const handle = kind === 'move' ? moveSurface : handles.get(direction);
    if (!handle) return;
    drag = {
      kind,
      direction,
      handle,
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rect: current,
      moved: false,
    };
    workspace.dataset.pageDrag = kind;
    page.dataset.pageDrag = kind;
    handle.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function update(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    const measured = area();
    current = drag.kind === 'move'
      ? constrainPageRect(measured, {
          ...drag.rect,
          x: drag.rect.x + dx,
          y: drag.rect.y + dy,
        })
      : resizePageRect(drag.rect, drag.direction, dx, dy, measured);
    place(page, current);
    event.preventDefault();
  }

  function finish(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const operation = drag;
    drag = undefined;
    delete workspace.dataset.pageDrag;
    delete page.dataset.pageDrag;
    if (operation.handle.hasPointerCapture?.(operation.pointer)) {
      operation.handle.releasePointerCapture(operation.pointer);
    }
    if (operation.moved && event.type !== 'pointercancel') save();
    else if (event.type === 'pointercancel') layout();
  }

  function moveByKey(event) {
    if (compact || !current || interactiveTarget(event.target, moveSurface)) return;
    const delta = arrowDeltas[event.key];
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const distance = event.shiftKey ? 32 : 12;
    current = constrainPageRect(area(), {
      ...current,
      x: current.x + delta[0] * distance,
      y: current.y + delta[1] * distance,
    });
    place(page, current);
    save();
  }

  function resizeByKey(event, direction) {
    if (compact || !current) return;
    const delta = arrowDeltas[event.key];
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const distance = event.shiftKey ? 32 : 12;
    current = resizePageRect(current, direction, delta[0] * distance, delta[1] * distance, area());
    place(page, current);
    save();
  }

  moveSurface.addEventListener('pointerdown', event => start(event, 'move'));
  moveSurface.addEventListener('keydown', moveByKey);
  workspace.addEventListener('pointermove', update);
  workspace.addEventListener('pointerup', finish);
  workspace.addEventListener('pointercancel', finish);
  workspace.addEventListener('lostpointercapture', finish);
  workspace.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !drag) return;
    event.preventDefault();
    cancelDrag();
  }, { capture: true });

  for (const direction of directions) {
    const handle = documentFor.createElement('button');
    handle.type = 'button';
    handle.className = 'page-resize';
    handle.dataset.pageResize = direction;
    handle.setAttribute('aria-label', `缩放页面：${directionLabels[direction]}`);
    handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
    handle.title = `拖动${directionLabels[direction]}调整页面大小，或使用方向键`;
    handle.addEventListener('pointerdown', event => start(event, 'resize', direction));
    handle.addEventListener('keydown', event => resizeByKey(event, direction));
    const content = page.querySelector?.('.app-page-view');
    if (content?.parentNode === page && typeof page.insertBefore === 'function') {
      page.insertBefore(handle, content);
    } else {
      page.append(handle);
    }
    handles.set(direction, handle);
  }

  let resizeObserver;
  if (typeof view?.ResizeObserver === 'function') {
    resizeObserver = new view.ResizeObserver(() => {
      if (drag) cancelDrag();
      else layout();
    });
    resizeObserver.observe(workspace);
  }
  view?.addEventListener?.('resize', () => {
    if (drag) cancelDrag();
    else layout();
  });
  workspace.dataset.pageWorkspace = 'ready';
  layout();

  return {
    layout,
    reset() {
      preferences = {};
      current = undefined;
      try {
        storage?.removeItem?.(storageKey);
      } catch {
        // The current session can still return to the default layout.
      }
      return layout();
    },
    getRect: () => current && { ...current },
    isCompact: () => compact,
    destroy() {
      cancelDrag();
      resizeObserver?.disconnect?.();
    },
  };
}
