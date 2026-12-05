import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseJsonContent, previewStringParts } from '../app/json-view.js';

test('structured model content is parsed with or without a JSON code fence', () => {
  assert.deepEqual(parseJsonContent('{"candidates":[],"insufficient":false}'), {
    candidates: [],
    insufficient: false,
  });
  assert.deepEqual(parseJsonContent('```json\n{"decisions":[{"candidateId":0}]}\n```'), {
    decisions: [{ candidateId: 0 }],
  });
});

test('plain prompt text and malformed JSON remain text', () => {
  assert.equal(parseJsonContent('你是阅读助手。\n只返回 JSON。'), null);
  assert.equal(parseJsonContent('{"candidates":['), null);
  assert.equal(parseJsonContent('"text"'), null);
});

test('existing structured values are displayed without re-stringifying', () => {
  const value = { usage: { total_tokens: 10 } };
  assert.equal(parseJsonContent(value), value);
});

test('preview keeps text newlines and formats JSON embedded in a prompt', () => {
  const parts = previewStringParts(
    '请按规则返回。\nJSON 对象 {decisions}:\n[{"candidateId":0,"decision":"keep"}]\n不要输出解释。',
  );

  assert.equal(parts.length, 3);
  assert.deepEqual(parts[0], {
    type: 'text',
    text: '请按规则返回。\nJSON 对象 {decisions}:\n',
  });
  assert.equal(parts[1].type, 'json');
  assert.equal(parts[1].text,
    '[\n  {\n    "candidateId": 0,\n    "decision": "keep"\n  }\n]');
  assert.deepEqual(parts[2], { type: 'text', text: '\n不要输出解释。' });
});

test('preview formats a whole JSON string and preserves plain prompt text', () => {
  assert.deepEqual(previewStringParts('```json\n{"decisions":[]}\n```'), [{
    type: 'json',
    text: '{\n  "decisions": []\n}',
  }]);
  assert.deepEqual(previewStringParts('第一行\n第二行'), [{
    type: 'text',
    text: '第一行\n第二行',
  }]);
});

test('JSON leaves wrap normally and preview blocks preserve whitespace', async () => {
  const css = await readFile(new URL('../app/ai-admin.css', import.meta.url), 'utf8');
  const leafRule = css.match(/\.json-leaf\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.doesNotMatch(leafRule, /display:\s*flex/);
  assert.match(css, /\.json-preview-part\s*\{[^}]*white-space:\s*pre-wrap/);
});
