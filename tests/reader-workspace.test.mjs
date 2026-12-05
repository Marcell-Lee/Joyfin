import assert from 'node:assert/strict';
import test from 'node:test';
import { initReaderWorkspace } from '../app/reader-workspace.js';

class Element {
  style = {};
  dataset = {};
  attributes = new Map();
  listeners = new Map();
  children = [];
  selectors = new Map();
  classList = { add() {} };

  append(element) { this.children.push(element); }
  setPointerCapture() {}
  focus() { this.focused = true; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, value) {
    if (value) this.setAttribute(name, '');
    else this.removeAttribute(name);
  }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  querySelector(selector) { return this.selectors.get(selector); }
  getBoundingClientRect() { return { top: 0, left: 0 }; }
  fire(type, details = {}) {
    this.listeners.get(type)?.({
      type, button: 0, pointerId: 1, target: { closest: () => null },
      preventDefault() {}, stopPropagation() {}, ...details,
    });
  }
}

function openWorkspace(width, height = 800) {
  globalThis.document = { createElement: () => new Element() };
  globalThis.ResizeObserver = globalThis.MutationObserver = class { observe() {} };
  const reader = new Element(), book = new Element(), chat = new Element(), title = new Element();
  reader.clientWidth = width;
  reader.clientHeight = height;
  reader.selectors = new Map([['#book-window', book], ['#fish-chat', chat]]);
  book.selectors.set('[data-window-move]', title);
  let relayouts = 0;
  const workspace = initReaderWorkspace(reader, { onLayout: () => { relayouts++; } });
  const toggle = open => {
    reader.toggleAttribute('data-fish-chat', open);
    workspace.layout();
  };
  return { reader, book, chat, title, workspace, toggle, relayouts: () => relayouts };
}

const px = (element, name) => parseFloat(element.style[name]);
const box = element => ['left', 'top', 'width', 'height'].map(name => px(element, name));
const edge = (book, direction) => book.children.find(handle => handle.dataset.windowResize === direction);

test('desktop reader and chat use a 64:36 split and fill the available height', () => {
  const { book, chat, title, workspace, toggle } = openWorkspace(1200);
  assert.equal(workspace.isSideBySide(), true);
  toggle(true);
  assert.equal(px(book, 'top'), 12);
  assert.equal(px(chat, 'top'), 12);
  assert.equal(px(book, 'height'), 776);
  assert.equal(px(chat, 'height'), 776);
  assert.equal(px(book, 'width') / 1144, .64);
  assert.equal(px(chat, 'left'), px(book, 'left') + px(book, 'width') + 16);
  assert.equal(px(chat, 'left') + px(chat, 'width'), 1180);
  assert.equal(title.tabIndex, -1);
  assert.ok(book.children.every(handle => handle.hidden));
  assert.equal(chat.children.length, 0);
});

test('closing chat fills the reader and an ordinary reopen restores both defaults', () => {
  const { book, title, toggle } = openWorkspace(1200);
  toggle(true);
  toggle(false);
  assert.deepEqual(box(book), [20, 12, 1160, 776]);
  assert.equal(title.tabIndex, -1);
  assert.deepEqual(book.children.map(handle => handle.dataset.windowResize), ['w', 'e']);
  assert.ok(book.children.every(handle => !handle.hidden));
  edge(book, 'e').fire('keydown', { key: 'ArrowLeft' });
  assert.equal(px(book, 'width'), 1148);
  assert.equal(title.tabIndex, 0);
  toggle(true);
  toggle(false);
  assert.deepEqual(box(book), [20, 12, 1160, 776]);
});

test('solo edge handles resize only horizontally and title movement waits for spare width', () => {
  const { reader, book, title, relayouts } = openWorkspace(1200);
  title.fire('pointerdown', { clientX: 500, clientY: 30 });
  reader.fire('pointerup', { clientX: 610, clientY: 210 });
  assert.deepEqual(box(book), [20, 12, 1160, 776]);
  edge(book, 'e').fire('pointerdown', { clientX: 1179, clientY: 400 });
  assert.equal(reader.dataset.workspaceDrag, 'resize');
  reader.fire('pointermove', { clientX: 929, clientY: 510 });
  assert.deepEqual(box(book), [20, 12, 910, 776]);
  reader.fire('pointerup', { clientX: 929, clientY: 510 });
  assert.equal(relayouts(), 1);

  title.fire('pointerdown', { clientX: 500, clientY: 30 });
  reader.fire('pointerup', { clientX: 610, clientY: 210 });
  assert.deepEqual(box(book), [130, 12, 910, 776]);
  title.fire('keydown', { key: 'ArrowDown' });
  title.fire('keydown', { key: 'ArrowLeft' });
  assert.deepEqual(box(book), [118, 12, 910, 776]);
  edge(book, 'w').fire('keydown', { key: 'ArrowRight' });
  assert.deepEqual(box(book), [130, 12, 898, 776]);
});

test('resizing respects minimum width and canceling restores the committed layout', () => {
  const { reader, book } = openWorkspace(1200);
  const right = edge(book, 'e');
  right.fire('pointerdown', { clientX: 1179, clientY: 300 });
  reader.fire('pointermove', { clientX: 80, clientY: 300 });
  assert.equal(px(book, 'width'), 480);
  reader.fire('pointercancel');
  assert.equal(px(book, 'width'), 1160);
  assert.equal('workspaceDrag' in reader.dataset, false);
  right.fire('pointerdown', { clientX: 1179, clientY: 300 });
  reader.fire('pointerup', { clientX: 80, clientY: 300 });
  assert.equal(px(book, 'width'), 480);
});

test('narrow workspace stacks chat and covers its full height without resize controls', () => {
  const { book, chat, title, workspace, toggle } = openWorkspace(390);
  assert.equal(workspace.isSideBySide(), false);
  toggle(true);
  assert.equal(px(chat, 'left'), px(book, 'left'));
  assert.equal(px(chat, 'width'), px(book, 'width'));
  assert.equal(px(chat, 'top'), px(book, 'top') + px(book, 'height') + 10);
  assert.ok(Math.abs(px(chat, 'height') - 774 * .55) < 0.01);
  assert.ok(px(chat, 'top') < 400);
  assert.equal(px(chat, 'top') + px(chat, 'height'), 792);
  assert.equal(title.tabIndex, -1);
  assert.ok(book.children.every(handle => handle.hidden));
  toggle(false);
  assert.deepEqual(box(book), [8, 8, 374, 784]);
});

test('a short stacked viewport keeps at least half of the available height for chat', () => {
  const { book, chat, toggle } = openWorkspace(390, 400);
  toggle(true);
  assert.ok(px(book, 'height') >= 176);
  assert.ok(px(chat, 'height') >= 187);
  assert.equal(px(chat, 'top') + px(chat, 'height'), 392);
});


test('a viewport change during a pointer gesture abandons the obsolete geometry', () => {
  const { reader, book, workspace } = openWorkspace(1200);
  edge(book, 'w').fire('pointerdown', { clientX: 20, clientY: 300 });
  reader.fire('pointermove', { clientX: 200, clientY: 300 });
  reader.clientWidth = 390;
  reader.fire('pointerup', { clientX: 210, clientY: 310 });
  assert.deepEqual(box(book), [8, 8, 374, 784]);
  assert.equal('workspaceDrag' in reader.dataset, false);
  reader.clientWidth = 1200;
  workspace.layout();
  assert.deepEqual(box(book), [20, 12, 1160, 776]);
});
