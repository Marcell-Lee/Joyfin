import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const functions = source.slice(
  source.indexOf('function candidateRange('),
  source.indexOf('function lift('),
);

function harness(mode = 'bubble') {
  const calls = { lift: 0, chat: 0, markMenu: 0, editor: 0, status: [] };
  const queued = [];
  const item = { id: 'note-1', markKey: 'ai-auto:one', cfi: 'epubcfi(/6/2!/4/2/1:0)', text: '解释' };
  const session = {
    annotationClick: undefined,
    items: new Map([['ai-auto:one', item]]),
    personalItems: new Map(),
  };
  const context = {
    active: session,
    fishDisplayMode: mode,
    openNoteCfi: undefined,
    candidateNoteKey: undefined,
    supplementCfi: value => value.cfi,
    supplementMarkKey: value => value.markKey,
    setStatus: (...args) => calls.status.push(args),
    showFishMessage: () => { calls.chat += 1; },
    lift: () => { calls.lift += 1; return true; },
    openPersonalEditor: () => { calls.editor += 1; },
    openPersonalMarkMenu: () => { calls.markMenu += 1; },
    closePersonalMarkMenu() {},
    personalAnnotationKey: () => 'personal:one',
    queueMicrotask: callback => queued.push(callback),
  };
  runInNewContext(functions, context);
  return { context, session, item, calls, queued };
}

test('one dashed-line click opens the bubble only once even when both foliate events fire', () => {
  const { context, session, calls, queued } = harness('bubble');
  context.handleAnnotationHits(session, [{ key: 'ai-auto:one', range: {} }], { x: 20, y: 30 });
  context.handleAnnotationPress(session, 'ai-auto:one', {});
  assert.equal(calls.lift, 1);
  assert.equal(calls.chat, 0);
  assert.equal(calls.status.length, 0);
  while (queued.length) queued.shift()();
  assert.equal(session.annotationClick, null);
});

test('one dashed-line click opens the chat once and hidden mode opens nothing', () => {
  const chat = harness('chat');
  chat.context.handleAnnotationHits(chat.session, [{ key: 'ai-auto:one', range: {} }], { x: 1, y: 2 });
  chat.context.handleAnnotationPress(chat.session, 'ai-auto:one', {});
  assert.equal(chat.calls.chat, 1);
  assert.equal(chat.calls.lift, 0);

  const hidden = harness('hidden');
  hidden.context.handleAnnotationHits(hidden.session, [{ key: 'ai-auto:one', range: {} }], { x: 1, y: 2 });
  hidden.context.handleAnnotationPress(hidden.session, 'ai-auto:one', {});
  assert.equal(hidden.calls.chat, 0);
  assert.equal(hidden.calls.lift, 0);
  assert.equal(hidden.calls.status.length, 0);
});

test('a repeated click can close and reopen the same bubble', () => {
  const { context, session, calls } = harness('bubble');
  const click = () => {
    session.annotationClick = { hit: false, skip: false, stacked: false };
    context.handleAnnotationHits(session, [{ key: 'ai-auto:one', range: {} }], { x: 1, y: 2 });
    context.handleAnnotationPress(session, 'ai-auto:one', {});
  };
  click();
  click();
  assert.equal(calls.lift, 2);
});

test('a highlight without a written note opens the compact delete menu', () => {
  const { context, session, calls } = harness('bubble');
  session.personalItems.set('one', {
    id: 'one',
    body: '',
    quote: '原文',
    rangeCfi: 'epubcfi(/6/2!/4/2,/1:0,/1:8)',
  });

  context.handleAnnotationHits(session, [{ key: 'personal:one', range: {} }], { x: 4, y: 6 });

  assert.equal(calls.markMenu, 1);
  assert.equal(calls.editor, 0);
  assert.equal(calls.lift, 0);
});

test('a written personal annotation still opens as a reading note', () => {
  const { context, session, calls } = harness('bubble');
  session.personalItems.set('one', {
    id: 'one',
    body: '我的想法',
    quote: '原文',
    rangeCfi: 'epubcfi(/6/2!/4/2,/1:0,/1:8)',
  });

  context.handleAnnotationHits(session, [{ key: 'personal:one', range: {} }], { x: 4, y: 6 });

  assert.equal(calls.lift, 1);
  assert.equal(calls.markMenu, 0);
  assert.equal(calls.editor, 0);
});

test('a missing range reports a visible error instead of failing silently', () => {
  const { context, session, calls } = harness('bubble');
  const removed = session.items.get('ai-auto:one');
  removed.cfi = '';
  context.openCandidateExplanation(session, removed, undefined, undefined);
  assert.equal(calls.lift, 0);
  assert.equal(calls.status.length, 1);
  assert.match(calls.status[0][0], /无法定位/);
});

test('opening feedback uses the document index instead of treating the index map as entries', () => {
  const fn = source.slice(
    source.indexOf('function openNoteFeedback('),
    source.indexOf('async function saveNoteFeedback('),
  );
  const doc = {};
  const indices = new WeakMap([[doc, 3]]);
  let captured;
  const context = {
    noteFeedback: undefined,
    active: {
      indices,
      location: { tocItem: { label: '第一章' } },
      view: { renderer: { getContents: () => [{ index: 3, doc }] } },
    },
    $: id => id === 'note-feedback' ? { hidden: true } : { value: '' },
    loadNoteFeedback: state => { captured = state; },
  };
  runInNewContext(fn, context);
  assert.doesNotThrow(() => context.openNoteFeedback('sample', {
    pageStart: 'epubcfi(/6/2!/4/2)',
    pageEnd: 'epubcfi(/6/2!/4/10)',
    cfi: 'epubcfi(/6/2!/4/6,/1:0,/1:17)',
    text: '解释正文',
    primary: [{ range: { startContainer: { ownerDocument: doc } } }],
  }));
  assert.equal(captured.snapshot.sectionIndex, 3);
  assert.equal(captured.snapshot.answerText, '解释正文');
});
