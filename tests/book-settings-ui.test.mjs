import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/app-settings.css', import.meta.url), 'utf8');
const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const start = html.indexOf('<dialog id="book-settings"');
const end = html.indexOf('</dialog>', start);
assert.ok(start >= 0 && end > start, 'book settings dialog must exist');
const dialog = html.slice(start, end);

const requiredIds = [
  'book-settings', 'book-settings-title', 'close-book-settings', 'book-settings-name',
  'book-settings-type', 'book-settings-form', 'spoiler-free', 'spoiler-free-help',
  'generate-book-background', 'save-book-settings', 'reset-book-settings-help',
  'reset-book-settings', 'book-settings-status', 'retry-book-settings', 'book-background',
  'background-reference-heading',
];
for (const id of requiredIds) {
  assert.equal((dialog.match(new RegExp(`id="${id}"`, 'g')) ?? []).length, 1, ` preserve one #${id}`);
}
assert.doesNotMatch(dialog, /use-book-background|使用已保存背景|开启防剧透时不可用/);

const groups = [
  'book-info-heading', 'background-reference-heading', 'book-status-heading',
  'final-actions-heading',
];
let cursor = -1;
for (const heading of groups) {
  const at = dialog.indexOf(`aria-labelledby="${heading}"`);
  assert.ok(at > cursor, `group ${heading} must appear in the intended order`);
  cursor = at;
  assert.ok(dialog.includes(`id="${heading}"`), `group ${heading} needs its heading`);
}

assert.match(dialog, /<h3 id="book-info-heading">书籍信息<\/h3>/);
assert.match(dialog, /<h3 id="background-reference-heading">背景参考<\/h3>/);
assert.match(dialog, /<h3 id="book-status-heading">状态<\/h3>/);
assert.match(dialog, /<h3 id="final-actions-heading">最终操作<\/h3>/);
assert.match(dialog, /id="spoiler-free"[^>]+aria-describedby="spoiler-free-help"/);

const backgroundStart = dialog.indexOf('class="book-setting-group background-reference-group"');
const statusStart = dialog.indexOf('class="book-setting-group status-group"');
const formEnd = dialog.indexOf('</form>', statusStart);
assert.ok(backgroundStart >= 0 && statusStart > backgroundStart && formEnd > statusStart, 'book settings must put background before status');
assert.match(dialog, /<form id="book-settings-form">/);
const background = dialog.slice(backgroundStart, statusStart);
const status = dialog.slice(statusStart, formEnd);
const finalActions = dialog.slice(dialog.indexOf('class="book-setting-group final-actions-group"'), formEnd);
assert.ok(background.includes('id="spoiler-free"') && background.includes('id="generate-book-background"'));
assert.ok(background.indexOf('id="spoiler-free"') < background.indexOf('id="generate-book-background"'));
assert.ok(background.includes('id="book-background"'));
assert.ok(background.indexOf('id="generate-book-background"') < background.indexOf('id="book-background"'), 'background detail must directly follow generation');
assert.ok(status.includes('id="book-settings-status"'));
assert.doesNotMatch(background, /id="save-book-settings"|id="reset-book-settings"|id="book-settings-status"/);
assert.ok(finalActions.includes('id="save-book-settings"') && finalActions.includes('id="reset-book-settings"'));
assert.ok(finalActions.indexOf('id="save-book-settings"') < finalActions.indexOf('id="reset-book-settings"'));
assert.ok(finalActions.indexOf('id="book-background"') < 0 || finalActions.indexOf('id="book-background"') > background.indexOf('id="book-background"'), 'final actions must come after background detail');
assert.doesNotMatch(dialog, /查看背景|背景内容（可能含剧透）|重新生成背景|恢复默认设置/);
assert.doesNotMatch(dialog, /<details id="book-background"|<summary>/);

assert.match(dialog, /id="generate-book-background" class="outlined book-setting-action"/);
assert.match(dialog, /id="save-book-settings" class="primary book-setting-action"/);
assert.doesNotMatch(dialog, /class="settings-footer"/);
assert.match(dialog, /id="reset-book-settings" class="outlined book-setting-action"/);
assert.doesNotMatch(reader, /\$\('use-book-background'\)/);
assert.match(reader, /useBackground: session\.settings\.useBackground === true,/);

const bookSettingsCss = css.slice(css.indexOf('#book-settings {'));
for (const rule of [
  'width: min(760px, calc(100% - 28px))',
  'min-height: 65px',
  'border-top: 1px solid var(--settings-edge)',
  'min-height: 41px',
  'font-size: 13px',
  'line-height: 1.6',
  'height: 100dvh',
  'env(safe-area-inset-bottom)',
]) assert.ok(bookSettingsCss.includes(rule), `book settings CSS should include ${rule}`);
assert.match(bookSettingsCss, /--settings-field: var\(--app-control, #f0eee7\)/);
assert.match(bookSettingsCss, /--settings-edge: var\(--app-line, #dfddd3\)/);
assert.doesNotMatch(bookSettingsCss, /book-settings-columns|book-settings-column/);
assert.match(dialog, /<section class="book-setting-group status-group"/);
assert.match(bookSettingsCss, /#book-settings-form \{ display: block; gap: 0; \}/);
assert.doesNotMatch(bookSettingsCss, /grid-template-columns: minmax\(0, 1\.08fr\)/);
assert.match(
  bookSettingsCss,
  /\.status-group:has\(#book-settings-status:empty\):has\(#retry-book-settings\[hidden\]\) \{ display: none; \}/,
);
assert.match(bookSettingsCss, /#book-background \{[^}]*overflow-wrap: anywhere;/);
assert.match(bookSettingsCss, /#book-background \{[^}]*white-space: pre-wrap;/);
assert.match(bookSettingsCss, /\.book-setting-action \{[^}]*width: auto;/);
assert.doesNotMatch(bookSettingsCss, /use-book-background/);
assert.doesNotMatch(bookSettingsCss, /background-detail-group/);
