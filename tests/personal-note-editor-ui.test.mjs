import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const reader = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const editorSource = reader.slice(
  reader.indexOf('function personalNoteIsDirty('),
  reader.indexOf('async function markPersonalSelection('),
);
const deleteRequestSource = reader.slice(
  reader.indexOf('function requestDeletePersonalNote('),
  reader.indexOf('async function deletePersonalNote('),
);

function control(value = '') {
  return {
    value,
    textContent: '',
    hidden: false,
    disabled: false,
    dataset: {},
    focusOptions: undefined,
    focus(options) {
      this.focusOptions = options;
    },
  };
}

function setup() {
  const ids = [
    'personal-note-title', 'personal-note-quote', 'personal-note-chapter', 'close-personal-note',
    'personal-note-view', 'personal-note-body-text', 'personal-note-empty',
    'personal-note-body',
    'delete-personal-note', 'edit-personal-note',
    'cancel-personal-note', 'save-personal-note', 'personal-note-status',
  ];
  const elements = Object.fromEntries(ids.map(id => [id, control()]));
  const calls = { closes: 0, deletes: 0, marks: 0, status: [] };
  const personalNote = {
    open: true,
    focus() {},
    close() {
      calls.closes++;
      this.open = false;
    },
  };
  const scope = {
    $: id => elements[id],
    personalNote,
    personalEditor: undefined,
    active: { id: 'sample' },
    calls,
    upsertPersonalAnnotation() {},
    renderPersonalNoteMarks: () => {},
    renderPersonalMarks: () => { calls.marks++; },
    renderPersonalNoteAi() {},
    setStatus: value => calls.status.push(value),
    randomAnnotationId: () => 'new-id',
    sendJson: async () => assert.fail('sendJson stub must be replaced'),
  };
  runInNewContext(editorSource, scope);
  runInNewContext(deleteRequestSource, scope);
  return { elements, scope, calls, personalNote };
}

test('an existing annotation opens as readable content rather than a form field', () => {
  const { elements, scope } = setup();
  scope.personalEditor = {
    annotation: {
      id: 'note-1', body: '这是一次本地批注验收。', quote: '在梅科姆镇执业的头五年',
      chapterLabel: '第五章', revision: 1,
    },
    body: '这是一次本地批注验收。',
    originalBody: '这是一次本地批注验收。',
    reading: true,
    saving: false,
    confirmDelete: false,
    confirmDiscard: false,
    aiItem: null,
  };

  scope.renderPersonalNoteEditor();

  assert.equal(elements['personal-note-title'].textContent, '我的批注');
  assert.equal(elements['personal-note-body-text'].textContent, '这是一次本地批注验收。');
  assert.equal(elements['personal-note-chapter'].textContent, '第五章');
  assert.equal(elements['personal-note-view'].hidden, false);
  assert.equal(elements['personal-note-body'].hidden, true);
  assert.equal(elements['edit-personal-note'].hidden, false);
  assert.equal(elements['cancel-personal-note'].hidden, true);
  assert.equal(elements['save-personal-note'].hidden, true);
  assert.equal(elements['delete-personal-note'].textContent, '删除批注与划线');
});

test('editing is explicit and unchanged text cannot be submitted', () => {
  const { elements, scope } = setup();
  scope.personalEditor = {
    annotation: { id: 'note-1', body: '旧想法', quote: '原文', revision: 1 },
    body: '旧想法',
    originalBody: '旧想法',
    reading: true,
    saving: false,
    confirmDelete: false,
    confirmDiscard: false,
    aiItem: null,
  };
  scope.renderPersonalNoteEditor();

  scope.enterPersonalNoteEdit();
  assert.equal(elements['personal-note-title'].textContent, '编辑批注');
  assert.equal(elements['personal-note-body'].hidden, false);
  assert.equal(elements['personal-note-view'].hidden, true);
  assert.equal(elements['save-personal-note'].textContent, '保存修改');
  assert.equal(elements['save-personal-note'].disabled, true);

  elements['personal-note-body'].value = '新的想法';
  scope.renderPersonalNoteEditor({ syncField: false });
  assert.equal(elements['save-personal-note'].disabled, false);
});

test('saving an edit returns to the reading state without closing the dialog', async () => {
  const { elements, scope, calls } = setup();
  scope.personalEditor = {
    annotation: { id: 'note-1', body: '旧想法', quote: '原文', revision: 1 },
    body: '旧想法',
    originalBody: '旧想法',
    reading: false,
    saving: false,
    confirmDelete: false,
    confirmDiscard: false,
    aiItem: null,
  };
  elements['personal-note-body'].value = '新的想法';
  scope.sendJson = async (_path, method, payload) => {
    assert.equal(method, 'PATCH');
    assert.equal(JSON.stringify(payload), '{"body":"新的想法","revision":1}');
    return { annotation: { id: 'note-1', body: '新的想法', quote: '原文', revision: 2 } };
  };

  await scope.savePersonalNote();

  assert.equal(calls.closes, 0);
  assert.equal(scope.personalEditor.reading, true);
  assert.equal(elements['personal-note-title'].textContent, '我的批注');
  assert.equal(elements['personal-note-body-text'].textContent, '新的想法');
  assert.equal(elements['personal-note-body'].hidden, true);
  assert.equal(elements['edit-personal-note'].hidden, false);
  assert.equal(elements['personal-note-status'].textContent, '');
});

test('deletion requires a second deliberate click', () => {
  const { elements, scope, calls } = setup();
  scope.personalEditor = {
    annotation: { id: 'note-1', body: '旧想法', quote: '原文', revision: 1 },
    body: '旧想法',
    originalBody: '旧想法',
    reading: true,
    saving: false,
    confirmDelete: false,
    confirmDiscard: false,
    aiItem: null,
  };
  scope.deletePersonalNote = () => { calls.deletes++; };

  scope.requestDeletePersonalNote();
  assert.equal(calls.deletes, 0);
  assert.equal(scope.personalEditor.confirmDelete, true);
  assert.equal(elements['delete-personal-note'].textContent, '确认删除');
  assert.match(elements['personal-note-status'].textContent, /同时删除批注和原文划线/);

  scope.requestDeletePersonalNote();
  assert.equal(calls.deletes, 1);
});

test('closing dirty edits preserves the draft until a second close', () => {
  const { elements, scope, calls, personalNote } = setup();
  scope.personalEditor = {
    annotation: { id: 'note-1', body: '旧想法', quote: '原文', revision: 1 },
    body: '旧想法',
    originalBody: '旧想法',
    reading: false,
    saving: false,
    confirmDelete: true,
    confirmDiscard: false,
    aiItem: null,
  };
  elements['personal-note-body'].value = '尚未保存的想法';

  scope.closePersonalEditor();
  assert.equal(calls.closes, 0);
  assert.equal(personalNote.open, true);
  assert.equal(scope.personalEditor.confirmDelete, false);
  assert.equal(elements['cancel-personal-note'].textContent, '放弃修改');
  assert.equal(elements['delete-personal-note'].textContent, '删除批注与划线');
  assert.match(elements['personal-note-status'].textContent, /再次关闭会放弃/);

  scope.closePersonalEditor();
  assert.equal(calls.closes, 1);
});

test('the dialog stays open while a save or delete request is in flight', () => {
  const { elements, scope, calls, personalNote } = setup();
  scope.personalEditor = {
    annotation: { id: 'note-1', body: '旧想法', quote: '原文', revision: 1 },
    body: '旧想法',
    originalBody: '旧想法',
    reading: false,
    saving: true,
    confirmDelete: false,
    confirmDiscard: false,
    aiItem: null,
  };
  scope.renderPersonalNoteEditor();

  scope.closePersonalEditor();

  assert.equal(calls.closes, 0);
  assert.equal(personalNote.open, true);
  assert.equal(elements['close-personal-note'].disabled, true);
  assert.equal(elements['cancel-personal-note'].disabled, true);
  assert.equal(elements['delete-personal-note'].disabled, true);
});

test('the editor is locked while saving and a failed save restores the draft', async () => {
  const { elements, scope } = setup();
  scope.personalEditor = {
    annotation: { id: 'note-1', body: '旧想法', quote: '原文', revision: 1 },
    body: '旧想法',
    originalBody: '旧想法',
    reading: false,
    saving: false,
    confirmDelete: false,
    confirmDiscard: false,
    aiItem: null,
  };
  elements['personal-note-body'].value = '请求期间不能继续覆盖的草稿';
  let rejectSave;
  scope.sendJson = () => new Promise((_resolve, reject) => { rejectSave = reject; });

  const saving = scope.savePersonalNote();
  assert.equal(scope.personalEditor.saving, true);
  assert.equal(elements['personal-note-body'].disabled, true);
  assert.equal(elements['save-personal-note'].disabled, true);

  rejectSave(Object.assign(new Error('保存失败，请重试。'), { status: 500 }));
  await saving;

  assert.equal(scope.personalEditor.saving, false);
  assert.equal(scope.personalEditor.reading, false);
  assert.equal(elements['personal-note-body'].hidden, false);
  assert.equal(elements['personal-note-body'].disabled, false);
  assert.equal(elements['personal-note-body'].value, '请求期间不能继续覆盖的草稿');
  assert.equal(elements['personal-note-status'].textContent, '保存失败，请重试。');
});

test('a second save call is ignored while the first request is pending', async () => {
  const { elements, scope } = setup();
  let requests = 0;
  scope.personalEditor = {
    annotation: { id: 'note-1', body: '旧想法', quote: '原文', revision: 1 },
    body: '旧想法',
    originalBody: '旧想法',
    reading: false,
    saving: false,
    confirmDelete: false,
    confirmDiscard: false,
    aiItem: null,
  };
  elements['personal-note-body'].value = '新的想法';
  scope.sendJson = () => {
    requests++;
    return new Promise(() => {});
  };

  void scope.savePersonalNote();
  await scope.savePersonalNote();

  assert.equal(requests, 1);
});

test('the source excerpt and personal thoughts stay stacked at every viewport width', () => {
  const layoutRules = [...css.matchAll(/\.personal-note-layout\s*\{([^}]*)\}/g)].map(match => match[1]);
  assert.match(html, /<dialog id="personal-note"[^>]*tabindex="-1"/);
  assert.equal(layoutRules.length, 2);
  assert.match(layoutRules[0], /(?:^|;)\s*grid-template-columns:\s*1fr\s*;/);
  assert.equal(layoutRules[0].match(/grid-template-columns:/g)?.length, 1);
  assert.doesNotMatch(layoutRules[1], /grid-template-columns:/);
  assert.match(css, /#personal-note-body\s*\{[^}]*resize:\s*none/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*?\.personal-note-layout\s*\{\s*gap:\s*16px/);
  assert.match(css, /\.settings-head \.quiet-close\s*\{\s*font-size:\s*15px/);
});

test('the personal note editor has no tag controls or tag request fields', () => {
  assert.doesNotMatch(html, /personal-note-tags|例如 人物，伏笔|最多 8 个标签/);
  assert.doesNotMatch(html, /book-notes-filter|option value="tags"|book-notes-tags/);
  assert.doesNotMatch(reader, /function personalNoteTags|equalPersonalNoteTags|noteTag|noteFilter/);
  assert.doesNotMatch(reader, /tags:\s*(deleted|annotation|personalNote)/);
});
