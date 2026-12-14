import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('const modelPresets ='), source.indexOf('function closeNote('));
const handlers = source.slice(source.indexOf("$('model-settings-button').onclick"), source.indexOf("$('import').onclick"));
const tick = () => new Promise(resolve => setImmediate(resolve));

test('model settings offers the prototype template, provider and connection steps', () => {
  assert.match(html, /id="model-key"[^>]*type="password"/);
  for (const id of ['model-template-chat', 'model-template-responses', 'model-provider-deepseek', 'model-provider-opencode']) {
    assert.match(html, new RegExp(`type="radio"[^>]+id="${id}"`));
  }
  assert.match(html, /https:\/\/opencode\.ai\/inference\/go\/openai\/v1\/chat\/completions/);
  assert.match(html, /value="deepseek-v4\.1-flash"/);
  const keyAt = html.indexOf('id="model-key"');
  const detailsAt = html.indexOf('<details id="model-settings-advanced" class="settings-advanced">');
  assert.ok(keyAt > 0 && detailsAt > keyAt, 'API key should be visible before advanced settings');
  assert.match(html, /<details id="model-settings-advanced" class="settings-advanced">\s*<summary>高级设置<\/summary>/);
});

function setup() {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', checked: false, disabled: false, textContent: '', hidden: false,
      focus() { this.focused = true; },
      append(element) { element.parent = this; },
      checkValidity() { return true; },
      reportValidity() { return true; },
    });
    return elements.get(id);
  };
  const listeners = {};
  const modelSettings = {
    open: false,
    append(element) { element.parent = this; },
    showModal() { this.open = true; },
    addEventListener(name, callback) { listeners[name] = callback; },
    close() { this.open = false; listeners.close(); },
  };
  $('model-form').reset = () => {
    $('model-url').value = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
    $('model-name').value = 'deepseek-v4.1-flash';
    $('model-key').value = '';
  };
  const requests = [];
  const api = (path, options) => new Promise((resolve, reject) => requests.push({ path, options, resolve, reject }));
  const bookSettings = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  const me = { open: false };
  const scope = {
    $, me, modelSettings, bookSettings, api, URL, AbortSignal,
    renderMeModelSummary() {}, recordActivity() {}, closeNote() {}, relocate() {},
  };
  runInNewContext('let settingsVersion = 0, settingsSave, active, bookSettingsSession; const bookSettingsWrites = new Map();\n' + functions + '\n' + handlers, scope);
  return {
    $, me, modelSettings, bookSettings, requests,
    openBook: scope.openBookSettings, open: scope.openModelSettings, leave: scope.leaveModelSettingsPage,
    submit: () => $('model-form').onsubmit({ preventDefault() {} }),
  };
}

test('inline templates select a real transport and provider changes discard a typed key', async () => {
  const ui = setup();
  ui.me.open = true;
  const loading = ui.open({ inline: true });
  await tick();
  ui.requests[0].resolve({
    url: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    name: 'deepseek-v4.1-flash', hasKey: true,
  });
  await loading;
  assert.equal(ui.$('model-form').parent, ui.$('me-model-mount'));
  assert.equal(ui.modelSettings.open, false);
  assert.equal(ui.$('model-template-chat').checked, true);
  ui.$('model-template-responses').onclick();
  assert.equal(ui.$('clear-model-key-label').hidden, false);
  assert.match(ui.$('model-url').value, /opencode\.ai.+\/responses$/);
  ui.$('model-key').value = 'unsaved-source-key';
  ui.$('model-provider-deepseek').onclick();
  assert.equal(ui.$('model-key').value, '');
  assert.equal(ui.$('clear-model-key-label').hidden, true);
  assert.equal(ui.$('model-name').value, 'deepseek-flash');
  assert.equal(ui.requests.length, 1);
  const saving = ui.submit();
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), {
    url: 'https://api.deepseek.com/responses', name: 'deepseek-flash', apiKey: '', clearKey: false,
    protocol: 'responses',
  });
  ui.leave();
  ui.requests[1].resolve({ url: 'https://api.deepseek.com/responses', name: 'deepseek-flash', hasKey: false, protocol: 'responses' });
  await saving;
  assert.equal(ui.$('model-form').parent, ui.modelSettings);
  assert.equal(ui.$('me-model-heading').hidden, true);
});

test('a failed settings read permits an explicit save and clears stale errors after success', async () => {
  const ui = setup();
  const loading = ui.open();
  await tick();
  ui.requests[0].reject(Object.assign(new Error('Missing route'), { status: 404 }));
  await loading;
  assert.equal(ui.$('save-model').disabled, false);
  assert.match(ui.$('model-settings-status').textContent, /重启/);
  ui.$('model-key').value = 'test-only-key';
  const saving = ui.submit();
  assert.equal(ui.$('save-model').disabled, true);
  assert.equal(JSON.parse(ui.requests[1].options.body).apiKey, 'test-only-key');
  ui.requests[1].resolve({
    url: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    name: 'deepseek-v4.1-flash',
    hasKey: true,
  });
  await saving;
  assert.equal(ui.$('model-settings-status').textContent, '已保存。');
  assert.equal(ui.$('model-key').value, '');
  assert.equal(ui.$('save-model').disabled, false);
  assert.equal(ui.$('model-settings-advanced').open, false);
});

test('a stale read cannot overwrite a reopened settings form', async () => {
  const ui = setup();
  const old = ui.open();
  await tick();
  ui.modelSettings.close();
  const fresh = ui.open();
  await tick();
  ui.requests[1].resolve({ url: 'https://new.invalid', name: 'new', hasKey: true });
  await fresh;
  ui.requests[0].resolve({ url: 'https://old.invalid', name: 'old', hasKey: false });
  await old;
  assert.equal(ui.$('model-name').value, 'new');
  assert.equal(ui.$('clear-model-key-label').hidden, false);
});

test('reopening waits for an in-flight save before reading persisted configuration', async () => {
  const ui = setup();
  const initial = ui.open();
  await tick();
  ui.requests[0].resolve({ url: 'https://first.invalid', name: 'first', hasKey: false });
  await initial;
  const saving = ui.submit();
  ui.modelSettings.close();
  const reopening = ui.open();
  await tick();
  assert.equal(ui.requests.length, 2);
  ui.requests[1].resolve({ url: 'https://first.invalid', name: 'first', hasKey: true });
  await saving;
  await tick();
  assert.equal(ui.requests.length, 3);
  ui.requests[2].resolve({ url: 'https://first.invalid', name: 'first', hasKey: true });
  await reopening;
  assert.equal(ui.$('save-model').disabled, false);
  assert.equal(ui.$('model-settings-status').textContent, '');
  assert.equal(ui.$('clear-model-key-label').hidden, false);
});

test('background button generates directly and allows retry without saving an unsaved preference', async () => {
  const ui = setup();
  const initial = { generateBackground: false, useBackground: false, background: null };
  ui.openBook({ id: 'book', title: 'Book' });
  await tick();
  ui.requests[0].resolve(initial);
  await tick();
  const button = ui.$('generate-book-background');
  assert.equal(button.disabled, false);
  button.onclick();
  assert.equal(ui.requests[1].path, '/api/books/book/background');
  assert.equal(button.disabled, true);
  ui.requests[1].reject(Object.assign(new Error('Generation failed'), { status: 500 }));
  await tick();
  assert.equal(button.disabled, false);
  assert.match(ui.$('book-settings-status').textContent, /Generation failed/);
  button.onclick();
  ui.requests[2].resolve({ ...initial, background: 'Background' });
  await tick();
  assert.equal(button.textContent, '重新生成');
  assert.equal(ui.$('book-background').textContent, 'Background');
  assert.equal(button.disabled, false);
});

test('book spoiler protection defaults on and preserves the persisted background preference', async () => {
  const ui = setup();
  const book = { id: 'book', title: 'Book' };
  const initial = { generateBackground: false, useBackground: true, background: 'Stored context', spoilerFree: true };
  ui.openBook(book);
  await tick();
  ui.requests[0].resolve(initial);
  await tick();
  const mode = ui.$('spoiler-free');
  assert.equal(mode.checked, true);
  mode.checked = false;
  ui.$('book-settings-form').onsubmit({ preventDefault() {} });
  assert.equal(mode.disabled, true);
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), {
    generateBackground: false, useBackground: true, spoilerFree: false,
  });
  ui.requests[1].reject(Object.assign(new Error('Save failed'), { status: 500 }));
  await tick();
  assert.equal(mode.checked, false);
  assert.equal(mode.disabled, false);
  assert.match(ui.$('book-settings-status').textContent, /Save failed/);
  ui.$('book-settings-form').onsubmit({ preventDefault() {} });
  ui.bookSettings.close();
  ui.requests[2].resolve({ ...initial, spoilerFree: false });
  await tick();
  assert.equal(book.spoilerFree, false);
  ui.openBook(book);
  await tick();
  ui.requests[3].resolve({ ...initial, spoilerFree: false });
  await tick();
  assert.equal(mode.checked, false);
});

test('reset restores the form and shelf setting, and can be retried after failure', async () => {
  const ui = setup();
  const book = { id: 'book', title: 'Book', spoilerFree: false };
  const original = { generateBackground: false, useBackground: true, background: 'Stored context', spoilerFree: false };
  ui.openBook(book);
  const reset = ui.$('reset-book-settings');
  assert.equal(reset.disabled, true);
  await tick();
  ui.requests[0].resolve(original);
  await tick();

  assert.equal(reset.disabled, false);
  reset.onclick();
  assert.equal(ui.requests[1].options.method, 'DELETE');
  assert.equal(ui.requests[1].path, '/api/books/book/settings');
  assert.equal(reset.disabled, true);
  ui.requests[1].reject(Object.assign(new Error('Reset failed'), { status: 500 }));
  await tick();
  assert.match(ui.$('book-settings-status').textContent, /Reset failed/);
  assert.equal(reset.disabled, false);
  assert.equal(ui.$('spoiler-free').checked, false);

  reset.onclick();
  ui.requests[2].resolve({ ...original, spoilerFree: true, useBackground: false });
  await tick();
  assert.equal(book.spoilerFree, true);
  assert.equal(ui.$('spoiler-free').checked, true);
  assert.equal(ui.$('book-background').textContent, 'Stored context');
  assert.match(ui.$('book-settings-status').textContent, /已恢复/);
  assert.equal(reset.disabled, false);
});

test('manual desktop endpoint edits discard a typed key', () => {
  const ui = setup();
  ui.$('model-key').value = 'unsaved-test';
  ui.$('model-url').value = 'https://model.example/chat/completions';
  ui.$('model-url').oninput();
  assert.equal(ui.$('model-key').value, '');
});
