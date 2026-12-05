import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const feedbackHtml = readFileSync(new URL('../app/feedback.html', import.meta.url), 'utf8');
const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const profile = readFileSync(new URL('../app/reader-profile.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const settingsCss = readFileSync(new URL('../app/app-settings.css', import.meta.url), 'utf8');
const feedbackCss = readFileSync(new URL('../app/feedback.css', import.meta.url), 'utf8');
const readerCss = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');

test('the A settings center keeps a single reader profile and grouped app settings', () => {
  const me = html.slice(html.indexOf('<dialog id="me"'), html.indexOf('<dialog id="public-account"'));
  for (const id of [
    'reader-profile-depth-options', 'reader-profile-companion', 'save-reader-profile',
    'skip-reader-profile', 'clear-reader-profile', 'reader-profile-status',
  ]) assert.match(me, new RegExp(`id="${id}"`));
  for (const depth of ['plain', 'daily', 'professional', 'academic']) {
    assert.match(me, new RegExp(`name="reader-profile-depth" value="${depth}"`));
  }
  assert.match(me, /name="reader-profile-depth" value="daily" checked/);
  assert.match(me, /自己偏好的语言深度/);
  assert.match(me, /maxlength="120"/);
  assert.doesNotMatch(me, /reader-profile-level/);
  assert.doesNotMatch(me, /name="reader-profile-depth" value="(?:primary|middle|university|graduate|doctorate)"/);

  const settings = me.slice(me.indexOf('<section id="app-settings"'), me.indexOf('<section id="me-model-panel"'));
  assert.match(settings, /id="app-appearance"/);
  assert.match(settings, /id="model-settings-button"/);
  assert.doesNotMatch(settings, /app-reader-paper|app-reader-font|app-reader-size|app-reader-line/);
  assert.doesNotMatch(settings, /阅读默认值|我的阅读偏好|反馈与联系/);

  assert.match(me, /id="me-overview-title"[^>]*>按你的方式读书/);
  assert.match(me, /id="me-settings"[^>]*data-me-go="application"/);
  for (const view of ['model', 'lab', 'feedback']) assert.match(me, new RegExp(`data-me-panel="${view}"[^>]*data-local-only`));
  assert.match(me, /id="me-feedback"[^>]*data-me-go="feedback"/);
  assert.match(me, /id="me-feedback-form"/);
  assert.match(me, /id="me-model-mount"/);
  assert.match(reader, /'me-feedback-form'\)\.onsubmit[\s\S]*?api\('\/api\/app-feedback'/);
  assert.match(reader, /\$\('me-back'\)\.onclick = \(\) => showMeView\(meParentViews\[meView\]\)/);
  assert.match(settingsCss, /\.reader-depth-options/);
  assert.match(settingsCss, /\.reader-depth-option:has\(input:checked\)/);
  assert.match(settingsCss, /#me\s*\{/);
});

test('the standalone feedback page submits locally and keeps optional contacts', () => {
  for (const id of [
    'feedback-form', 'feedback-message', 'feedback-contact', 'feedback-submit',
    'feedback-status',
  ]) assert.match(feedbackHtml, new RegExp(`id="${id}"`));
  assert.match(feedbackHtml, /联系方式 <span>选填<\/span>/);
  assert.match(feedbackHtml, /保存在这台电脑上/);
  assert.match(server, /pathname === '\/feedback'/);
  assert.match(server, /'\/api\/app-feedback'/);
});

test('first active generation asks once with the daily language depth selected', () => {
  assert.match(reader, /ensureReaderProfileForGeneration\(\)/);
  assert.match(reader, /profile\.surveyStatus !== 'unanswered'/);
  assert.match(reader, /readerProfilePrompt\.showModal\(\)/);
  assert.match(reader, /reader-profile-prompt-depth-options/);
  assert.match(reader, /DEFAULT_LANGUAGE_DEPTH/);
  assert.match(profile, /api\/reader-profile/);
  assert.match(profile, /languageDepth/);
  assert.match(profile, /surveyStatus:\s*'skipped'/);
  assert.doesNotMatch(profile, /READER_LEVELS|READER_LEVEL_LABELS/);
});

test('answer votes use line SVG controls and local feedback identity', () => {
  assert.match(html, /id="note-up"[^>]*aria-label="有帮助"/);
  assert.match(html, /id="note-down"[^>]*aria-label="有问题"/);
  assert.doesNotMatch(html, /👍|👎/);
  assert.match(html, /<button id="note-up"[\s\S]*?<svg viewBox="0 0 24 24"/);
  assert.match(reader, /fishFeedbackIcon/);
  assert.match(reader, /sourceSentence: target\.text/);
  assert.match(reader, /sourceSentence: paragraph\.text/);
  assert.match(server, /answerId: hashValue/);
  assert.match(readerCss, /\.fish-feedback button svg/);
});
