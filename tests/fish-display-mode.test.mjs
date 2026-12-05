import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const block = source.slice(
  source.indexOf('const fishDisplayModes ='),
  source.indexOf('let candidateNoteKey;'),
);

function harness(initial = 'bubble') {
  const storage = new Map([['fish-display-mode', initial]]);
  const calls = { closeChat: 0, openChat: 0, closeNote: 0 };
  const chat = { hidden: false };
  const open = {
    title: '', dataset: {}, focus() { this.focused = true; },
    setAttribute(name, value) { this[name] = value; },
    removeAttribute(name) { delete this[name]; },
  };
  const items = ['bubble', 'chat', 'hidden'].map(mode => ({
    dataset: { fishDisplay: mode },
    setAttribute(name, value) { this[name] = value; },
    focus() { this.focused = true; },
  }));
  const menu = {
    hidden: true,
    style: {},
    querySelectorAll(selector) {
      if (selector === '[data-fish-display]') return items;
      if (selector === 'button:not([hidden])') return items;
      return [];
    },
    querySelector(selector) {
      if (selector === '[data-fish-display][aria-checked="true"]') {
        return items.find(item => item['aria-checked'] === 'true') || null;
      }
      if (selector === 'button:not([hidden])') return items[0];
      return null;
    },
    contains() { return false; },
  };
  const collapse = { hidden: false };
  const trigger = {
    focused: false,
    getBoundingClientRect: () => ({ bottom: 40, right: 300 }),
    focus() { this.focused = true; },
    contains() { return false; },
  };
  const document = {
    listeners: [],
    activeElement: null,
    addEventListener(type, handler) { this.listeners.push([type, handler]); },
    removeEventListener(type, handler) {
      this.listeners = this.listeners.filter(entry => entry[0] !== type || entry[1] !== handler);
    },
  };
  const context = {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    $: id => ({
      'fish-display-menu': menu,
      'fish-chat': chat,
      'fish-chat-collapse': collapse,
      'fish-chat-menu': { setAttribute() {} },
      'fish-open': open,
    })[id],
    document,
    window: { innerWidth: 375 },
    active: {},
    openNoteCfi: 'ai-auto:one',
    openNoteFeedback() {},
    closeFishChat() { calls.closeChat += 1; chat.hidden = true; },
    openFishChat() { calls.openChat += 1; chat.hidden = false; },
    closeNote() { calls.closeNote += 1; },
  };
  runInNewContext(block, context);
  return { context, storage, calls, chat, open, items, menu, collapse, trigger, document };
}

test('the fish display menu has three modes and applies the selected one', () => {
  const { context, storage, calls, open, items, chat } = harness('bubble');
  context.setFishDisplayMode('hidden');
  assert.equal(storage.get('fish-display-mode'), 'hidden');
  assert.equal(storage.get('fish-chat-open'), 'false');
  assert.equal(calls.closeChat, 1);
  assert.equal(calls.closeNote, 1);
  assert.equal(chat.hidden, true);
  assert.equal(items.find(item => item.dataset.fishDisplay === 'hidden')['aria-checked'], 'true');
  assert.equal(items.find(item => item.dataset.fishDisplay === 'bubble')['aria-checked'], 'false');
  assert.match(open.title, /显示设置/);

  context.setFishDisplayMode('chat');
  assert.equal(storage.get('fish-chat-open'), 'true');
  assert.equal(calls.openChat, 1);
  assert.equal(chat.hidden, false);
});

test('invalid fish display values are ignored and the menu can be opened and dismissed', () => {
  const { context, storage, trigger, menu, document } = harness('chat');
  context.setFishDisplayMode('loud');
  assert.equal(storage.get('fish-display-mode'), 'chat');
  assert.equal(menu.hidden, true);

  context.openFishDisplayMenu(trigger);
  assert.equal(menu.hidden, false);
  assert.equal(menu.style.top, '46px');
  assert.equal(menu.style.right, '75px');
  assert.ok(document.listeners.some(([type]) => type === 'keydown'));
  const escape = document.listeners.find(([type]) => type === 'keydown')[1];
  let stopped = false;
  escape({
    key: 'Escape',
    preventDefault() {},
    stopPropagation() { stopped = true; },
  });
  assert.equal(stopped, true);
  assert.equal(menu.hidden, true);
  assert.equal(trigger.focused, true);
});

test('choosing the bubble mode returns focus to the visible mini entry', () => {
  const { context, open, trigger, menu } = harness('chat');
  context.openFishDisplayMenu(trigger);
  assert.equal(menu.hidden, false);
  context.setFishDisplayMode('bubble');
  assert.equal(open.focused, true);
});

test('the reader keyboard handler ignores open settings, me and fish mode menu', () => {
  assert.match(source, /me\.open \|\| readerProfilePrompt\.open \|\|\s*!\$\('fish-display-menu'\)\.hidden/);
});

test('the collapse action is only offered while the chat panel is open', () => {
  const { context, collapse, chat } = harness('chat');
  chat.hidden = true;
  context.syncFishDisplayMenu();
  assert.equal(collapse.hidden, true);
  chat.hidden = false;
  context.syncFishDisplayMenu();
  assert.equal(collapse.hidden, false);
});
