import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const readerSource = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const viewSource = readFileSync(new URL('../app/vendor/foliate/view.js', import.meta.url), 'utf8');
const overlayerSource = readFileSync(new URL('../app/vendor/foliate/overlayer.js', import.meta.url), 'utf8');
const renderSource = [
  readerSource.slice(
    readerSource.indexOf('function supplementMarkKey('),
    readerSource.indexOf('function upsertPersonalAnnotation('),
  ),
  readerSource.slice(
    readerSource.indexOf('function rangesOverlap('),
    readerSource.indexOf('function saveLocation('),
  ),
  readerSource.slice(
    readerSource.indexOf('function requestSentencePage('),
    readerSource.indexOf('async function enrichSelectionTarget('),
  ),
].join('\n');

function range(start, end, doc) {
  return {
    start,
    end,
    startContainer: { ownerDocument: doc },
    compareBoundaryPoints(how, other) {
      if (how === 1) return Math.sign(this.end - other.start);
      if (how === 3) return Math.sign(this.end - other.start);
      throw new Error('Unexpected comparison');
    },
  };
}

function note(id, cfi, bounds = [0, 1], origin) {
  return {
    id,
    ...(origin && { origin }),
    text: 'Explanation',
    primary: [{ cfi, quote: id, visible: true, range: range(...bounds) }],
  };
}

function setup({ rendered = true } = {}) {
  const calls = { added: [], deleted: [0] };
  const elements = new Map();
  const session = {
    id: 'book',
    version: 0,
    items: new Map(),
    paragraphNotes: new Map(),
    hiddenSupplements: new Set(),
    marksClearing: Promise.resolve(),
    marksRendering: Promise.resolve(),
    view: {
      async addAnnotation({ value }) {
        calls.added.push(value);
        return { rendered: typeof rendered === 'function' ? await rendered(value) : rendered };
      },
      async deleteAnnotation() {
        calls.deleted[0]++;
      },
      resolveCFI: () => ({ index: 3 }),
    },
  };
  const context = {
    guestGuide: null,
    guestReading: false,
    Range: { START_TO_START: 0, START_TO_END: 1, END_TO_END: 2, END_TO_START: 3 },
    $: id => {
      if (!elements.has(id)) {
        elements.set(id, {
          dataset: {},
          disabled: false,
          textContent: '',
          attributes: {},
          setAttribute(name, value) { this.attributes[name] = String(value); },
        });
      }
      return elements.get(id);
    },
    overlapsVisible: (left, right) =>
      left.startContainer.ownerDocument === right.startContainer.ownerDocument &&
      left.start < right.end && right.start < left.end,
    console,
    session,
    calls,
    active: session,
    closeNote() {},
    closePersonalMarkMenu() {},
    setPageLoading() {},
    clearTimeout,
    setTimeout,
    setStatus() {},
    saveLocation() {},
    analyze() {},
  };
  runInNewContext(renderSource, context);
  return context;
}

test('a missing overlay is not reported as applied and is drawn when the overlay is created', async () => {
  const run = setup({ rendered: false });
  run.session.paragraphNotes.set('paragraph', [note('mark', 'cfi-1')]);

  assert.equal(await run.renderParagraphNotes(run.session, 3), 0);
  assert.equal(run.calls.added.length, 1);
  assert.equal(run.session.items.size, 0);

  run.session.view.addAnnotation = async ({ value }) => {
    run.calls.added.push(value);
    return { rendered: true };
  };
  assert.equal(await run.renderParagraphNotes(run.session, 3), 1);
  assert.equal(run.calls.added.length, 2);
  const rendered = run.session.items.get('ai-auto:cfi-1');
  assert.equal(Boolean(rendered), true);
  assert.equal(rendered.cfi, 'cfi-1');
  assert.match(readerSource, /addEventListener\('create-overlay'[\s\S]*renderParagraphNotes\(session, index,/);
});

test('new marks wait for overlayer deletion from the previous page', async () => {
  const run = setup();
  const deleting = Promise.withResolvers();
  run.session.view.deleteAnnotation = () => deleting.promise;
  run.session.items.set('old-cfi', { primary: [] });
  run.session.paragraphNotes.set('paragraph', [note('new', 'new-cfi')]);

  const cleared = run.clearMarks(run.session);
  const rendered = run.renderParagraphNotes(run.session);
  await Promise.resolve();
  assert.equal(run.calls.added.length, 0);

  deleting.resolve();
  await cleared;
  assert.equal(await rendered, 1);
  assert.equal(run.calls.added.at(-1), 'new-cfi');
});

test('opening an overlay and immediately clearing it do not deadlock mark work', async () => {
  const run = setup();
  run.session.paragraphNotes.set('paragraph', [note('old', 'old-cfi')]);
  let current = true;

  const rendering = run.renderParagraphNotes(run.session, 3, () => current);
  current = false;
  const clearing = run.clearMarks(run.session);

  const settled = await Promise.race([
    Promise.all([rendering, clearing]).then(() => true),
    new Promise(resolve => setImmediate(resolve, false)),
  ]);
  assert.equal(settled, true, 'queued painting and clearing must not wait on each other');
  assert.deepEqual(run.calls.added, []);
});

test('an adjacent page is already painted before turning to it and survives the turn', async t => {
  const run = setup();
  const { session } = run;
  t.after(() => clearTimeout(session.timer));
  const doc = {};
  const currentPage = { cfi: 'current-page', range: range(0, 10, doc) };
  const nextPage = { cfi: 'next-page', range: range(10, 20, doc) };
  const target = {
    id: 'next-sentence',
    cfi: 'next-sentence',
    anchors: [{ range: range(11, 15, doc) }],
  };
  const requests = [];
  session.location = currentPage;
  session.view.renderer = {
    getContents: () => [{ doc, index: 3 }],
    getSurroundingVisibleRanges: () => ({ next: nextPage.range }),
  };
  session.view.getCFI = () => nextPage.cfi;
  session.view.getTOCItem = () => ({ label: 'Chapter' });
  run.buildSentenceTargets = async () => [target];
  run.locatePassage = (_view, anchor) => ({ cfi: 'next-mark', quote: 'Next', visible: true, range: anchor.range });
  const analysis = {
    id: target.id,
    state: 'ready',
    covered: true,
    analysisId: 'cached-next',
    items: [{ id: 'next-note', passage: { quote: 'Next', start: 0, end: 4 } }],
  };
  run.sendJson = async (_path, _method, payload) => {
    requests.push(payload);
    return { state: 'ready', sentences: [analysis] };
  };

  run.prefetchSurroundingSentencePages(session, 'Chapter');
  await Promise.all([...session.prefetchedPages.tasks.values()]);
  assert.deepEqual(requests.map(request => request.generate), [false]);
  assert.deepEqual(run.calls.added, ['next-mark'], 'the SVG mark exists while still on the previous page');
  assert.equal(run.visibleSupplementMarks(session).length, 0);

  run.relocate(session, nextPage, false, 0);
  assert.deepEqual(run.calls.added, ['next-mark']);
  assert.equal(run.calls.deleted[0], 0);
  assert.deepEqual(Array.from(run.visibleSupplementMarks(session), mark => mark.cfi), ['next-mark']);

  await run.applySentenceAnalysis(session, target, analysis, () => true);
  assert.deepEqual(run.calls.added, ['next-mark'], 'the same cached result must not redraw its ready mark');
  assert.equal(run.calls.deleted[0], 0);

  const requested = Promise.withResolvers();
  const pending = Promise.withResolvers();
  session.view.getCFI = () => 'resized-page-range';
  run.sendJson = async () => {
    requested.resolve();
    return pending.promise;
  };
  run.prefetchSurroundingSentencePages(session, 'Chapter');
  const latePrefetch = Promise.all([...session.prefetchedPages.tasks.values()]);
  await requested.promise;

  run.relocate(session, { cfi: 'other-chapter', range: range(0, 10, {}) }, false, 0);
  pending.resolve({ state: 'ready', sentences: [analysis] });
  await Promise.all([session.marksClearing, latePrefetch]);
  assert.deepEqual(run.calls.added, ['next-mark'], 'a late response can only paint its original chapter');
  assert.equal(run.calls.deleted[0], 1);
  assert.equal(session.items.size, 0);
  assert.equal(run.visibleSupplementMarks(session).length, 0);
});

test('a render that finishes after leaving the page removes its late mark', async () => {
  const run = setup();
  const adding = Promise.withResolvers();
  run.session.view.addAnnotation = async ({ value }) => {
    run.calls.added.push(value);
    return adding.promise;
  };
  run.session.paragraphNotes.set('paragraph', [note('late', 'late-cfi')]);
  let current = true;

  const rendered = run.renderParagraphNotes(run.session, null, () => current);
  while (!run.calls.added.length) await Promise.resolve();
  current = false;
  adding.resolve({ rendered: true });

  assert.equal(await rendered, 0);
  assert.equal(run.session.items.size, 0);
  assert.equal(run.calls.deleted.at(-1), 1);
});

test('a mark hidden during rendering does not reappear when the draw finishes', async () => {
  const adding = Promise.withResolvers();
  const run = setup({ rendered: () => adding.promise });
  const { session } = run;
  session.paragraphNotes.set('sentence', [{ ...note('mark', 'cfi-1'), supplementKey: 'hidden-key' }]);
  const rendering = run.renderParagraphNotes(session);
  while (!run.calls.added.length) await Promise.resolve();
  session.hiddenSupplements.add('hidden-key');
  adding.resolve(true);
  assert.equal(await rendering, 0);
  assert.equal(session.items.size, 0);
  assert.equal(run.calls.deleted[0], 1);
});

test('overlapping notes from separate analysis windows keep only the first mark', async () => {
  const run = setup();
  run.session.paragraphNotes.set('first-window', [note('first', 'cfi-1', [0, 10])]);
  run.session.paragraphNotes.set('second-window', [note('second', 'cfi-2', [5, 15])]);

  assert.equal(await run.renderParagraphNotes(run.session), 1);
  assert.deepEqual(run.calls.added, ['cfi-1']);
  assert.deepEqual([...run.session.items.keys()], ['ai-auto:cfi-1']);
});

test('adjacent notes from different windows remain available', async () => {
  const run = setup();
  run.session.paragraphNotes.set('first-window', [note('first', 'cfi-1', [0, 10])]);
  run.session.paragraphNotes.set('second-window', [note('second', 'cfi-2', [10, 20])]);

  assert.equal(await run.renderParagraphNotes(run.session), 2);
  assert.deepEqual(run.calls.added, ['cfi-1', 'cfi-2']);
});

test('manual and automatic explanations at the same range use independent marks', async () => {
  const run = setup();
  run.session.paragraphNotes.set('automatic', [note('auto', 'shared-cfi', [0, 10], 'auto')]);
  run.session.paragraphNotes.set('manual', [note('manual', 'shared-cfi', [0, 10], 'manual')]);
  run.session.paragraphNotes.set('overlapping-auto', [note('later-auto', 'later-cfi', [5, 15], 'auto')]);

  assert.equal(await run.renderParagraphNotes(run.session), 2);
  assert.deepEqual(run.calls.added, ['shared-cfi', 'shared-cfi']);
  assert.deepEqual([...run.session.items.keys()], ['ai-auto:shared-cfi', 'ai-manual:shared-cfi']);
  assert.equal(run.session.items.get('ai-auto:shared-cfi').origin, 'auto');
  assert.equal(run.session.items.get('ai-manual:shared-cfi').origin, 'manual');
});

test('hiding one grouped explanation reveals the next explanation at the same sentence', async () => {
  const run = setup();
  const first = {
    ...note('first', 'short-cfi', [0, 10]),
    sentenceCfi: 'sentence-cfi',
    supplementKey: 'hidden-one',
    origin: 'auto',
  };
  const second = {
    ...note('second', 'long-cfi', [0, 20]),
    sentenceCfi: 'sentence-cfi',
    supplementKey: 'visible-two',
    origin: 'auto',
  };
  run.session.hiddenSupplements.add('hidden-one');
  run.session.paragraphNotes.set('sentence-cfi', [first, second]);

  assert.equal(await run.renderParagraphNotes(run.session), 1);
  assert.deepEqual(run.calls.added, ['long-cfi']);
  assert.deepEqual([...run.session.items.keys()], ['ai-auto:visible-two']);
});

test('the Foliate annotation API reports whether an overlay rendered it', () => {
  assert.match(viewSource, /return \{ index, label: '', rendered: false \}/);
  assert.match(viewSource, /return \{ index, label: '', rendered: true \}/);
  assert.match(viewSource, /return \{ index, label, rendered: Boolean\(obj\) && !remove \}/);
});

test('annotation hit testing keeps a small tolerance below the text box', () => {
  assert.match(overlayerSource, /bottom \+ 3 > y/);
});

test('annotation keys let personal and AI marks share one CFI', () => {
  const element = () => ({
    style: {},
    append() {},
    removeChild() {},
  });
  const context = {
    document: { createElementNS: element },
  };
  runInNewContext(
    overlayerSource.replace('export class Overlayer', 'class Overlayer') +
      '\nglobalThis.Overlayer = Overlayer',
    context,
  );
  const overlayer = new context.Overlayer();
  const range = {
    getClientRects: () => [{ left: 0, top: 0, right: 10, bottom: 10 }],
  };
  overlayer.add('cfi:shared', range, () => element());
  overlayer.add('personal:note-1', range, () => element());

  assert.deepEqual(Array.from(overlayer.hitTestAll({ x: 4, y: 4 }), hit => hit.key),
    ['personal:note-1', 'cfi:shared']);
  assert.equal(overlayer.hitTest({ x: 4, y: 4 })[0], 'personal:note-1');
  overlayer.remove('personal:note-1');
  assert.deepEqual(Array.from(overlayer.hitTestAll({ x: 4, y: 4 }), hit => hit.key), ['cfi:shared']);

  assert.match(viewSource, /annotation\.key \?\? value/);
  assert.match(viewSource, /overlayer\.add\(key, range/);
  assert.match(viewSource, /#emit\('show-annotations', \{/);
});

test('manual AI understanding is the first selection action and uses its own dash pattern', () => {
  const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../app/reader.css', import.meta.url), 'utf8');
  const action = html.slice(
    html.indexOf('id="understand-selection"'),
    html.indexOf('id="mark-selection"'),
  );
  assert.ok(html.indexOf('id="understand-selection"') < html.indexOf('id="mark-selection"'));
  assert.match(action, /aria-label="AI 理解"/);
  assert.match(action, /class="whale-mark"/);
  assert.doesNotMatch(action, />AI 理解</);
  assert.match(readerSource, /function dashedUnderline[\s\S]*?stroke-dasharray', '3 3'/);
  assert.match(readerSource, /function manualUnderline[\s\S]*?stroke-dasharray', '7 4'/);
  assert.match(readerSource, /key\?\.startsWith\('ai-manual:'\) \? manualUnderline : dashedUnderline/);
  assert.match(readerSource, /正在理解这段文字…/);
  assert.match(readerSource, /lift\(manualPendingItem\(selection\), selection\.range, undefined, undefined, \{ replace: true \}\)/);
  assert.match(readerSource, /lift\(group, range, notes, undefined, \{ replace: true \}\)/);
  assert.doesNotMatch(readerSource, /button\.textContent = 'AI 理解'/);
  assert.match(css, /#understand-selection \.whale-mark\s*\{/);
  assert.match(css, /\.note\[aria-busy="true"\]/);
});

test('automatic understanding is labelled 会意 while manual understanding remains AI 理解', () => {
  const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
  assert.match(readerSource, /auto:\s*\{\s*title: '会意'/);
  assert.match(readerSource, /manual:\s*\{\s*title: 'AI 理解'/);
  assert.match(readerSource, /\$\('supplement-actions'\)\.hidden = item\.origin !== 'manual'/);
  assert.match(html, /id="hide-supplement"[^>]*>删除这条理解<\/button>/);
  assert.doesNotMatch(html, /收起这条会意/);
  assert.match(readerSource, /\$\('personal-note-ai-title'\)\.textContent = copy\.title/);
  assert.match(html, /<span id="note-title">会意<\/span>/);
  assert.doesNotMatch(html, /id="show-note"/);
  assert.doesNotMatch(html, /读得懂，才有趣/);
});

test('repeating AI understanding restores the hidden mark in the current reading session', async () => {
  const run = setup();
  const { session } = run;
  const selectedRange = range(2, 10, {});
  const selection = { quote: '两棵并生大楝树', range: selectedRange, rangeCfi: 'tree-cfi', index: 3 };
  const target = { cfi: 'tree-cfi', anchors: [{ id: 0 }], preceding: [], text: selection.quote };
  const item = {
    id: 'note-1', supplementKey: 'tree-manual-key', explanation: '两棵楝树挨在一起生长。',
    passage: { quote: selection.quote, start: 0, end: selection.quote.length },
  };
  session.hiddenSupplements.add(item.supplementKey);
  session.paragraphNotes.set('manual:tree-cfi', []);
  let lastNote;
  let lastStatus;
  let archived;
  Object.assign(run, {
    personalSelection: selection,
    fishDisplayMode: 'bubble',
    supplementUndo: { bookId: session.id, item },
    ensureReaderProfileForGeneration: async () => true,
    selectionAnalysisTarget: () => target,
    enrichSelectionTarget: async () => target,
    manualPendingItem: (_selection, text) => ({ text }),
    clearPersonalSelection() {},
    clearUndoPrompts() { run.supplementUndo = undefined; },
    locatePassage: () => ({ cfi: target.cfi, quote: selection.quote, range: selectedRange, visible: true }),
    lift: note => { lastNote = note; },
    archiveFishExplanation: (_session, note) => { archived = note; },
    setStatus: text => { lastStatus = text; },
    sendJson: async () => ({ state: 'ready', selection: { state: 'ready', analysisId: 'saved', restored: true, items: [item] } }),
  });
  runInNewContext(readerSource.slice(
    readerSource.indexOf('async function understandSelection('),
    readerSource.indexOf('async function analyzeSentencePage('),
  ), run);

  await run.understandSelection();

  assert.equal(session.hiddenSupplements.has(item.supplementKey), false);
  assert.equal(run.supplementUndo, undefined);
  assert.deepEqual(run.calls.added, [target.cfi]);
  assert.equal(session.paragraphNotes.size, 1);
  assert.equal(session.paragraphNotes.get('manual:tree-cfi')[0].analysisId, 'saved');
  assert.equal(lastNote.text, item.explanation);
  assert.equal(archived, lastNote);
  assert.equal(lastStatus, 'AI 理解已恢复');
  assert.equal(run.$('understand-selection').disabled, false);
});
