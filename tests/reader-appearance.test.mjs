import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');

test('appearance controls apply to the book without rendering a second reading preview', () => {
  assert.doesNotMatch(html, /id="reader-preview"/);
  assert.doesNotMatch(html, /实时预览/);
  assert.doesNotMatch(html, /id="app-reading-preview"/);
  assert.doesNotMatch(html, /排版预览/);
  assert.doesNotMatch(source, /renderReaderPreview|previewReaderParagraph/);
  assert.match(source, /function reflowReaderPreferences\(\)[\s\S]*?applyLayout\(active, true\)/);
});

test('the mobile appearance sheet leaves the live book visible above it', () => {
  const css = readFileSync(new URL('../app/reader-preferences.css', import.meta.url), 'utf8');
  const mobile = css.slice(css.indexOf('@media (max-width: 600px)'));
  assert.match(mobile, /max-height:\s*min\(64dvh/);
  assert.match(mobile, /inset:\s*auto 8px 8px/);
});

test('fish display modes live in the chat header menu instead of the appearance panel', () => {
  const css = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');
  const preferencesCss = readFileSync(new URL('../app/reader-preferences.css', import.meta.url), 'utf8');
  assert.match(html, /id="fish-chat-menu"[^>]*aria-haspopup="menu"/);
  assert.match(html, /id="fish-display-menu"[^>]*role="menu"/);
  for (const mode of ['bubble', 'chat', 'hidden']) {
    assert.match(html, new RegExp(`data-fish-display="${mode}"`));
  }
  assert.match(html, /data-fish-display="chat" aria-checked="true"/);
  assert.match(html, /id="fish-chat-collapse"/);
  assert.match(html, /<header class="fish-chat-head">[\s\S]*?id="fish-chat-menu"[\s\S]*?<\/header>/);
  assert.doesNotMatch(html, /id="fish-display-toggle"/);
  assert.doesNotMatch(html, /fish-display-switch/);
  assert.doesNotMatch(preferencesCss, /fish-display-switch/);
  assert.match(css, /\.fish-display-menu\s*\{/);
  assert.match(css, /button\[aria-checked="true"\]/);
  assert.match(source, /const fishDisplayModes = \['chat', 'bubble', 'hidden'\]/);
  assert.match(source, /function syncFishDisplayMenu\(\)/);
  assert.match(source, /function setFishDisplayMode\(mode\)/);
  assert.match(source, /fishDisplayMode === 'hidden'[\s\S]*?openFishDisplayMenu/);
  assert.match(source, /function openFishDisplayMenu\(trigger\)/);
});

test('dark theme is the default and fish marks use the selected whale line art', () => {
  const palette = readFileSync(new URL('../app/shelf-palette.css', import.meta.url), 'utf8');
  assert.match(source, /appearanceMode = initialAppearanceMode\(\)/);
  assert.match(source, /appearanceLabels = \{ day: '白天', night: '夜晚' \}/);
  assert.doesNotMatch(html, /name="me-appearance" value="(?:system|light|dark)"/);
  assert.match(palette, /color-scheme:\s*light;/);
  assert.match(html, /<span class="whale-mark" aria-hidden="true"/);
  assert.equal((html.match(/class="whale-mark fish-avatar"/g) || []).length, 2);
  assert.doesNotMatch(html, /assets\/icons\/fish-avatar\.png/);
  assert.doesNotMatch(html, /fish-avatar-art/);
});

test('legacy appearance settings resolve to one choice with the application taking precedence', () => {
  const start = source.indexOf('function initialAppearanceMode(');
  const code = source.slice(start, source.indexOf('const spacing =', start));
  for (const [app, reader, dark, expected] of [
    [null, null, false, 'night'],
    [null, 'day', true, 'day'],
    ['dark', 'day', false, 'night'],
    ['light', 'night', true, 'day'],
    ['system', 'night', false, 'day'],
    ['night', 'day', false, 'night'],
  ]) {
    const scope = {
      appearanceStorage: 'app-appearance', appearanceLabels: { day: '白天', night: '夜晚' },
      localStorage: { getItem: key => key === 'app-appearance' ? app : reader },
      matchMedia: () => ({ matches: dark }),
    };
    runInNewContext(code, scope);
    assert.equal(scope.initialAppearanceMode(), expected);
  }
});

test('selecting a reading palette updates the paper, workspace and chat in the same pass', () => {
  const style = () => {
    const colors = new Map();
    return { colors, setProperty: (name, value) => colors.set(name, value) };
  };
  const readerPage = { dataset: {}, style: style() };
  const body = { style: style() };
  const themes = ['original', 'warm', 'gray'];
  const buttons = themes.map(theme => ({
    dataset: { readerTheme: theme }, style: style(),
    setAttribute(key, value) { this[key] = value; },
  }));
  const mode = {};
  const scope = {
    readerPage,
    document: { body },
    $: id => id === 'reader-type' ? { querySelectorAll: () => buttons } : mode,
    appearanceMode: 'day',
    paperTheme: 'original',
  };
  for (const [from, to] of [
    ['const readerPaper =', 'const readerSpacing ='],
    ['function readerPalette(', 'function readerFontOptions('],
    ['function syncReaderPalette(', 'function syncReaderPreferences('],
  ]) runInNewContext(source.slice(source.indexOf(from), source.indexOf(to)), scope);

  const names = ['paper', 'ink', 'chat', 'reply', 'question', 'input'];
  const surfaces = Object.fromEntries(['workspace', ...names].map(name => [name, new Set()]));
  for (const night of [false, true]) {
    scope.appearanceMode = night ? 'night' : 'day';
    for (const theme of themes) {
      scope.paperTheme = theme;
      scope.syncReaderPalette();
      assert.equal(readerPage.dataset.appearanceScheme, night ? 'night' : 'day');
      assert.equal(mode.value, scope.appearanceMode);
      const selected = buttons.filter(button => button['aria-pressed'] === 'true');
      assert.equal(selected.length, 1);
      assert.equal(selected[0].dataset.readerTheme, theme);
      assert.equal(selected[0].style.colors.get('--theme-paper'), readerPage.style.colors.get('--appearance-paper'));
      surfaces.workspace.add(body.style.colors.get('--appearance-workspace'));
      for (const name of names) surfaces[name].add(readerPage.style.colors.get('--appearance-' + name));
    }
  }
  for (const set of Object.values(surfaces)) {
    assert.equal(set.has(undefined), false);
    assert.equal(set.size, 6);
  }
});
