import assert from 'node:assert/strict';
import test from 'node:test';
import { createGuestModelSettings } from '../app/guest-model-settings.js';

function fixture(t, personalOnly) {
  const elements = new Map();
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', dataset: {}, classList: { remove() {} }, querySelector: get,
      addEventListener(type, fn) { this[type] = fn; },
      replaceChildren() {}, focus() {},
    });
    return elements.get(selector);
  };
  const field = id => get('#guest-model-' + id);
  const original = globalThis.Option;
  globalThis.Option = class {};
  t.after(() => { if (original) globalThis.Option = original; else delete globalThis.Option; });
  let saved = { source: 'personal', hasKey: true };
  const probes = [];
  const writes = [];
  const settings = createGuestModelSettings({
    panel: { querySelector: get }, personalOnly,
    load: () => saved,
    test: async options => { probes.push(options); },
    save: draft => { writes.push(draft); return saved = { ...draft, key: '', hasKey: !draft.clearKey }; },
  });
  function type(id, value) {
    const target = field(id);
    target.value = value;
    field('settings-form').input({ target });
  }
  return { settings, probes, writes, field, type };
}

test('installed AI settings bind saved and typed keys to the intended endpoint', async t => {
  const { settings, probes, writes, field, type } = fixture(t, true);
  await settings.render();
  const url = 'https://api.deepseek.com/chat/completions';
  const other = 'https://example.org/v1/chat/completions';
  assert.equal(field('url').value, url);
  assert.equal(field('name').value, 'deepseek-flash');
  type('name', 'custom');
  await field('test').click();
  assert.equal(probes[0].key, '');
  assert.equal(probes[0].name, 'custom');
  assert.equal(probes[0].url, url);
  type('key', 'fake');
  type('url', other);
  assert.equal(field('key').value, '');
  assert.ok(field('test').disabled && field('save').disabled);
  await field('test').click();
  assert.equal(probes.length, 1);
  type('key', 'fake-another');
  await field('test').click();
  assert.equal(probes[1].key, 'fake-another');
  assert.equal(probes[1].url, other);
  assert.equal(writes.length, 0);
  field('reset').click();
  assert.equal(field('url').value, url);
  assert.equal(field('name').value, 'deepseek-flash');
  assert.equal(field('key').value, '');
  assert.equal(field('test').disabled, false);
  type('url', other);
  type('name', 'custom');
  type('key', 'fake-another');
  await field('settings-form').submit({ preventDefault() {} });
  assert.equal(writes[0].url, other);
  assert.equal(writes[0].name, 'custom');
  assert.equal(field('key').value, '');
  settings.close();
  await settings.render();
  assert.equal(field('url').value, other);
  assert.equal(field('name').value, 'custom');
});

test('hosted guest AI settings keep their existing fixed provider contract', async t => {
  const { settings, probes, field, writes } = fixture(t, false);
  await settings.render();
  await field('test').click();
  assert.equal('url' in probes[0], false);
  await field('settings-form').submit({ preventDefault() {} });
  assert.equal('name' in writes[0], false);
  assert.equal('url' in writes[0], false);
});
