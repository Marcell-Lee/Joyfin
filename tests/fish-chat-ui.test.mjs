import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const feedbackSource = readFileSync(new URL('../app/feedback.js', import.meta.url), 'utf8');
const sendSource = source.slice(source.indexOf('function sendFishMessage('), source.indexOf('function showFishMessage('));

function setup(options = {}) {
  const input = { value: '' };
  const turns = [];
  const bubbles = [];
  const session = { fishContext: { key: 'C', quote: '无关原句 C', explanation: '解读 C' } };
  const scope = {
    guestGuide: null,
    guestReading: Boolean(options.guestGuide),
    mobileInstall: false,
    publicAccount: null,
    randomAnnotationId: randomUUID,
    active: session,
    $: () => input,
    document: { createElement: () => ({ setAttribute() {}, append() {} }) },
    fishReferenceText: reference => reference.text,
    fishTextBubble(text, fromUser) {
      const row = { text, fromUser, bubble: { prepend() {} } };
      bubbles.push(row);
      return row;
    },
    makeFishMessageReferencable() {},
    renderFishTurn(_session, turn) { return scope.fishTextBubble(turn.payload.message, true); },
    renderFishReferences() {},
    requestFishReply(_session, turn) { turns.push(turn); },
    showLatestFishMessage() {},
    ...options,
  };
  runInNewContext(sendSource, scope);
  const send = () => scope.sendFishMessage({ preventDefault() {} });
  return { session, input, turns, bubbles, send };
}

test('reference-only drafts stay unsent, and sending snapshots the ordered references', () => {
  const { session, input, turns, bubbles, send } = setup();
  const reference = { id: 'first', role: 'assistant', text: '解读 A', quote: '原文 A' };
  session.fishReferences = [reference, { id: 'second', role: 'user', text: '问题 B' }];
  send();
  assert.equal(bubbles.length, 0);
  assert.equal(session.fishReferences.length, 2);

  input.value = 'A 和 B 有什么区别？';
  send();
  reference.text = 'modified after sending';
  assert.equal(turns[0].payload.references[0].text, '解读 A');
  assert.equal(turns[0].payload.references[1].id, 'second');
  assert.equal(turns[0].payload.quote, undefined);
  assert.equal(bubbles[0].text, 'A 和 B 有什么区别？');
  assert.equal(input.value, '');
  assert.equal(session.fishReferences.length, 0);
});

test('a follow-up reuses the original flat references and topic', () => {
  const { session, input, turns, send } = setup();
  session.fishReferences = [{ id: 'A', role: 'assistant', text: '解读 A' }];
  input.value = '这句话和前面有何关系？';
  send();
  turns[0].reply = '它承接了前文。';
  session.fishContext = { key: turns[0].key, references: turns[0].explicitReferences };
  input.value = '展开说说。';
  send();
  assert.equal(turns[1].explicitReferences.length, 0);
  assert.equal(turns[1].payload.references, turns[0].payload.references);
  assert.equal(turns[1].key, turns[0].key);
  assert.equal(turns[1].payload.history, undefined);
});

test('a visitor can ask about quoted text and follow up without a preexisting explanation', () => {
  const { session, input, turns, send } = setup({
    guestGuide: { step: 0, questionSent() {} },
    guestModelAvailableFor: () => true,
    crypto: { randomUUID: () => 'test-turn' },
  });
  const reference = {
    id: 'original',
    role: 'source',
    text: '故将真事隐去',
    quote: '故将真事隐去',
    cfi: 'epubcfi(/6/8!/4/2,/1:2,/1:8)',
    contextText: '作者自云，故将真事隐去',
  };
  session.fishContext = undefined;
  session.fishReferences = [reference];
  send();
  assert.equal(turns.length, 0);
  assert.equal(session.fishReferences.length, 1);

  input.value = '为什么这么写？';
  send();
  assert.deepEqual({ ...turns[0].payload.references[0] }, reference);
  turns[0].reply = '作者把真实经历融进了故事。';
  session.fishContext = { key: turns[0].key, references: turns[0].explicitReferences };
  input.value = '再讲具体一点。';
  send();
  assert.equal(turns[1].payload.references, turns[0].payload.references);
  assert.equal(turns[1].key, turns[0].key);
});

test('a saved front matter reference cannot be sent and the draft is retained', () => {
  const { session, input, turns, bubbles, send } = setup();
  session.book = { sections: [{ excludeFromAnalysis: true }, {}] };
  session.view = { resolveCFI: () => ({ index: 0 }) };
  session.fishContext = { references: [{ cfi: 'epubcfi(/6/2!)', text: '书前说明' }] };
  input.value = '我想接着问';
  send();
  assert.equal(turns.length, 0);
  assert.equal(bubbles.length, 0);
  assert.equal(input.value, '我想接着问');
});

test('about-page chat sends the typed question without the page or a previous source', () => {
  const { session, input, turns, send } = setup({
    guestGuide: { step: 0, questionSent() {} },
    guestModelAvailableFor: () => true,
  });
  session.analysisExcluded = true;
  session.fishReferences = [{ id: 'previous', role: 'source', text: '另一页的原文' }];
  input.value = '如何调整阅读字号？';
  send();
  assert.equal(turns[0].key, 'about-joyfin');
  assert.deepEqual({ ...turns[0].payload }, { message: '如何调整阅读字号？', scope: 'about-joyfin' });
  assert.equal(session.fishReferences.length, 1);
});

test('a follow-up keeps the complete source sentence separately from the highlighted phrase', () => {
  const { session, input, turns, send } = setup();
  session.fishContext = {
    key: 'C',
    quote: '江湖郎中',
    cfi: 'epubcfi(/6/2!/4/2/1:0,/1:4)',
    explanation: '这个称呼指走乡串镇行医的人。',
    sourceSentence: '那个江湖郎中背着药箱走过了整条街。',
    anchorText: '江湖郎中',
  };
  input.value = '他为什么这样称呼？';
  send();
  assert.equal(turns[0].source.quote, '江湖郎中');
  assert.equal(turns[0].source.anchorText, '江湖郎中');
  assert.equal(turns[0].source.sourceSentence, '那个江湖郎中背着药箱走过了整条街。');
  assert.equal(turns[0].payload.cfi, 'epubcfi(/6/2!/4/2/1:0,/1:4)');
});

test('the chat header shows the whale without a visible title and automatic notes keep their bubble clean', () => {
  const header = /<header class="fish-chat-head">([\s\S]*?)<\/header>/.exec(html)?.[1];
  assert.ok(header);
  assert.match(html, /id="fish-chat"[^>]*aria-label="伴读聊天"/);
  assert.match(header, /<span class="whale-mark fish-avatar" aria-hidden="true"><\/span>/);
  assert.doesNotMatch(header, /<h2\b|小鱼|大鱼/);
  assert.match(source, /if \(item\.origin === 'manual'\) \{[\s\S]*?fish-source-label[\s\S]*?\}/);
  assert.doesNotMatch(source, /sourceLabel\.textContent = supplementCopyFor\(item\)\.title;\s*row\.bubble\.prepend\(sourceLabel\);\s*const reference/);
});

test('rating and feedback acknowledgements no longer mention device storage', () => {
  assert.doesNotMatch(source, /保存在此设备/);
  assert.doesNotMatch(feedbackSource, /保存在此设备/);
});
