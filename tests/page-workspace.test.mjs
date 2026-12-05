import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultPageRect,
  initPageWorkspace,
  pageArea,
  resizePageRect,
} from '../app/page-workspace.js';

class Element {
  constructor(documentFor, tag = 'div') {
    this.ownerDocument = documentFor;
    this.tagName = tag.toUpperCase();
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.children = [];
    this.hidden = false;
    this.tabIndex = 0;
    this.captured = new Set();
    this.style = {
      values: new Map(),
      set left(value) { this.values.set('left', value); },
      get left() { return this.values.get('left') || ''; },
      set top(value) { this.values.set('top', value); },
      get top() { return this.values.get('top') || ''; },
      set width(value) { this.values.set('width', value); },
      get width() { return this.values.get('width') || ''; },
      set height(value) { this.values.set('height', value); },
      get height() { return this.values.get('height') || ''; },
      removeProperty(name) { this.values.delete(name); },
    };
  }

  append(...elements) {
    for (const element of elements) element.parentNode = this;
    this.children.push(...elements);
    return elements.at(-1);
  }

  insertBefore(element, before) {
    const index = this.children.indexOf(before);
    if (index < 0) return this.append(element);
    this.children.splice(index, 0, element);
    return element;
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  setPointerCapture(pointer) { this.captured.add(pointer); }
  hasPointerCapture(pointer) { return this.captured.has(pointer); }
  releasePointerCapture(pointer) { this.captured.delete(pointer); }
  closest() { return null; }
  focus() { this.focused = true; }
  querySelector(selector) {
    if (selector !== '.app-page-view') return null;
    return this.children.find(child => child.className === 'app-page-view') || null;
  }

  fire(type, details = {}) {
    let defaultPrevented = false;
    let propagationStopped = false;
    const event = {
      type,
      button: 0,
      pointerId: 1,
      target: this,
      clientX: 0,
      clientY: 0,
      preventDefault() { defaultPrevented = true; },
      stopPropagation() { propagationStopped = true; },
      ...details,
    };
    for (const listener of this.listeners.get(type) || []) listener(event);
    return { event, defaultPrevented, propagationStopped };
  }
}

function harness({
  width = 1440,
  height = 1000,
  saved = new Map(),
  moveTarget = null,
} = {}) {
  const documentFor = {
    defaultView: {
      innerWidth: width,
      innerHeight: height,
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      addEventListener() {},
    },
    createElement(tag) {
      return new Element(documentFor, tag);
    },
  };
  const workspace = new Element(documentFor);
  workspace.clientWidth = width;
  workspace.clientHeight = height;
  const page = new Element(documentFor);
  const content = new Element(documentFor);
  content.className = 'app-page-view';
  page.append(content);
  const moveSurface = new Element(documentFor, 'header');
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  };
  const controller = initPageWorkspace({ workspace, page, moveSurface, storage });
  return {
    workspace,
    page,
    content,
    moveSurface,
    storage,
    saved,
    controller,
    resize(direction) {
      return page.children.find(handle => handle.dataset.pageResize === direction);
    },
    moveTarget,
  };
}

const number = (value) => Number.parseFloat(value);

test('the default page is centered at a 4:5 ratio and about 90% of the viewport tall', () => {
  const run = harness();
  const rect = run.controller.getRect();
  assert.ok(Math.abs(rect.width / rect.height - .8) < .0001);
  assert.ok(rect.height >= 880 && rect.height <= 920);
  assert.ok(Math.abs(rect.x + rect.width / 2 - 720) < .01);
  assert.ok(Math.abs(rect.y + rect.height / 2 - 500) < .01);
  assert.equal(run.page.dataset.pageMode, 'floating');
  assert.equal(run.page.children.filter(handle => handle.dataset.pageResize && !handle.hidden).length, 8);
  const contentIndex = run.page.children.indexOf(run.content);
  for (const handle of run.page.children.filter(child => child.dataset.pageResize)) {
    assert.ok(run.page.children.indexOf(handle) < contentIndex,
      'keyboard resize handles must precede the scrollable content');
  }
});

test('the header moves the page, clamps it to the workspace, and persists the result', () => {
  const run = harness();
  const start = run.controller.getRect();
  run.moveSurface.fire('pointerdown', { clientX: 300, clientY: 100 });
  run.workspace.fire('pointermove', { clientX: -1000, clientY: -1000 });
  run.workspace.fire('pointerup', { clientX: -1000, clientY: -1000 });
  const area = pageArea(run.workspace);
  assert.equal(run.controller.getRect().x, area.x);
  assert.equal(run.controller.getRect().y, area.y);
  assert.ok(run.saved.has('easy2read-page-workspace-v1'));

  run.moveSurface.fire('pointerdown', { clientX: 300, clientY: 100 });
  run.workspace.fire('pointermove', { clientX: 6000, clientY: 6000 });
  run.workspace.fire('pointerup', { clientX: 6000, clientY: 6000 });
  const moved = run.controller.getRect();
  assert.equal(moved.x + moved.width, area.x + area.width);
  assert.equal(moved.y + moved.height, area.y + area.height);
  assert.notEqual(moved.x, start.x);

  const reopened = harness({ saved: run.saved });
  assert.deepEqual(reopened.controller.getRect(), moved);
});

test('horizontal and vertical handles resize width and height independently', () => {
  const area = pageArea(harness().workspace);
  const start = defaultPageRect(area);
  const deltas = {
    n: [0, -36],
    ne: [28, -24],
    e: [38, 0],
    se: [42, 30],
    s: [0, 34],
    sw: [-40, 28],
    w: [-36, 0],
    nw: [-30, -26],
  };
  for (const [direction, [dx, dy]] of Object.entries(deltas)) {
    const rect = resizePageRect(start, direction, dx, dy, area);
    const horizontal = /[ew]/.test(direction);
    const vertical = /[ns]/.test(direction);
    if (horizontal) assert.notEqual(rect.width, start.width, direction);
    else assert.equal(rect.width, start.width, direction);
    if (vertical) assert.notEqual(rect.height, start.height, direction);
    else assert.equal(rect.height, start.height, direction);
    assert.ok(rect.x >= area.x && rect.y >= area.y, direction);
    assert.ok(rect.x + rect.width <= area.x + area.width + .001, direction);
    assert.ok(rect.y + rect.height <= area.y + area.height + .001, direction);
  }
});

test('keyboard movement and resize use a 12px step with a 32px shift step', () => {
  const run = harness();
  const start = run.controller.getRect();
  run.moveSurface.fire('keydown', { key: 'ArrowRight', shiftKey: true });
  assert.equal(run.controller.getRect().x, start.x + 32);
  const east = run.resize('e');
  const beforeResize = run.controller.getRect();
  east.fire('keydown', { key: 'ArrowRight' });
  assert.equal(run.controller.getRect().width, beforeResize.width + 12);
  assert.equal(run.controller.getRect().height, beforeResize.height);
  const north = run.resize('n');
  north.fire('keydown', { key: 'ArrowUp' });
  assert.equal(run.controller.getRect().height, beforeResize.height + 12);
});

test('viewport resize clamps the restored layout and narrow screens become full screen', () => {
  const saved = new Map([['easy2read-page-workspace-v1', JSON.stringify({
    rect: { x: 2_000, y: 1_200, width: 1_600, height: 2_000 },
  })]]);
  const run = harness({ saved });
  const area = pageArea(run.workspace);
  const rect = run.controller.getRect();
  assert.ok(rect.x + rect.width <= area.x + area.width + .001);
  assert.ok(rect.y + rect.height <= area.y + area.height + .001);

  run.workspace.clientWidth = 390;
  run.workspace.clientHeight = 844;
  run.controller.layout();
  assert.equal(run.controller.isCompact(), true);
  assert.equal(run.page.dataset.pageMode, 'compact');
  assert.equal(run.page.style.left, '');
  assert.equal(run.page.style.width, '');
  assert.equal(run.page.children.filter(handle => handle.dataset.pageResize && !handle.hidden).length, 0);
});

test('interactive header controls never start a page drag', () => {
  const run = harness();
  const control = {
    closest(selector) {
      return selector.includes('button') ? {} : null;
    },
  };
  const result = run.moveSurface.fire('pointerdown', { target: control, clientX: 40, clientY: 40 });
  assert.equal(result.defaultPrevented, false);
  assert.equal('pageDrag' in run.workspace.dataset, false);
});
