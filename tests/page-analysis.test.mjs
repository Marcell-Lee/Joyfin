import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const refreshSource = source.slice(
  source.indexOf('async function refreshReading('),
  source.indexOf('function dispose('),
);
const applySentenceSource = [
  source.slice(
    source.indexOf('function supplementMarkKey('),
    source.indexOf('function upsertPersonalAnnotation('),
  ),
  source.slice(
    source.indexOf('function groupSentenceNotes('),
    source.indexOf('function overlapsExistingMark('),
  ),
  source.slice(
    source.indexOf('function queueMarkWork('),
    source.indexOf('function visibleSupplementMarks('),
  ),
  source.slice(
    source.indexOf('function applySentenceAnalysis('),
    source.indexOf('async function analyzeSentencePage('),
  ),
].join('\n');

function harness() {
  const calls = { builds: 0, analyses: [], statuses: [] };
  const doc = {};
  const range = { startContainer: { ownerDocument: doc } };
  const session = {
    version: 3,
    location: { range, tocItem: { label: 'Chapter' } },
    indices: new Map([[doc, 4]]),
  };
  const context = {
    session,
    setTimeout,
    clearTimeout,
    active: session,
    $: () => ({ disabled: false }),
    closeNote() {},
    setPageLoading() {},
    setStatus: text => calls.statuses.push(text),
    ensureReaderProfileForGeneration: async () => true,
    buildSentenceTargets: async () => {
      calls.builds++;
      return [{ id: 'sentence', cfi: 'sentence-cfi', readOnly: false }];
    },
    withParagraphFootnotes: async (_book, _view, _doc, paragraph) => paragraph,
    analyzeSentencePage: async (_session, _version, targets, _chapter, generate, scope) => {
      calls.analyses.push({ targets, generate, scope });
    },
    analyzeParagraphs: async (_session, _version, paragraphs, _chapter, generate, scope) => {
      calls.analyses.push({ paragraphs, generate, scope });
    },
  };
  runInNewContext(refreshSource, context);
  return { calls, context, session };
}

test('automatic and page-click analysis share sentence page preparation', () => {
  assert.match(source, /async function analyze\([\s\S]*?await buildSentenceTargets\(session, index, range\)/);
  assert.match(refreshSource, /scope === 'page'[\s\S]*?await buildSentenceTargets\(session, index, range\)/);
});

test('reanalyzing the page ignores old visible chunks and rebuilds sentence targets', async () => {
  const run = harness();
  await run.context.refreshReading(run.session, [{ cfi: 'old-one' }, { cfi: 'old-two' }], 'page');
  assert.equal(run.calls.builds, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(run.calls.analyses)), [{
    targets: [{ id: 'sentence', cfi: 'sentence-cfi', readOnly: false }],
    generate: true,
    scope: 'page',
  }]);
});

test('reanalyzing one selected paragraph does not build a page window', async () => {
  const run = harness();
  const selected = { cfi: 'selected', anchors: [{ id: 0, cfi: 'anchor', quote: 'Text.' }] };
  await run.context.refreshReading(run.session, [selected], 'paragraph');
  assert.equal(run.calls.builds, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(run.calls.analyses)), [{
    paragraphs: [selected],
    generate: true,
    scope: 'paragraph',
  }]);
});

test('multiple explanations from one sentence use one primary marker', async () => {
  const session = {
    items: new Map(),
    paragraphNotes: new Map(),
    marksClearing: Promise.resolve(),
    view: {
      deleteAnnotation: async () => {},
      addAnnotation: async () => {},
    },
  };
  const target = { cfi: 'sentence-cfi', anchors: [{ id: 0, cfi: 'sentence-cfi', quote: 'Source sentence.' }] };
  const analysis = {
    analysisId: 'analysis-id',
    paragraphId: 'paragraph-id',
    items: [{
      id: 'note-1',
      explanation: 'Short explanation.',
      passage: { cfi: 'source-anchor-cfi', start: 0, end: 6, quote: 'Source' },
      evidence: [],
      relatedNoteIds: [],
    }, {
      id: 'note-2',
      explanation: 'Long explanation.',
      passage: { cfi: 'source-anchor-cfi', start: 0, end: 12, quote: 'Source sente' },
      evidence: [],
      relatedNoteIds: [],
    }],
  };
  const context = {
    session,
    setTimeout,
    clearTimeout,
    locatePassage: (_view, _anchor, passage) => ({
      cfi: passage.quote,
      quote: passage.quote,
      visible: true,
    }),
    renderMark: async (_session, item) => {
      session.items.set(item.primary[0].cfi, item);
      return true;
    },
  };
  runInNewContext(applySentenceSource, context);
  assert.equal(await context.applySentenceAnalysis(session, target, analysis, () => true), 1);
  assert.equal(session.items.size, 1);
  const group = session.items.get('Source sente');
  assert.equal(group.explanations.length, 2);
  assert.equal(group.cfi, 'Source sente');
  assert.equal(group.primary[0].quote, 'Source sente');
  assert.equal(group.supplementPassageCfi, 'source-anchor-cfi');
  assert.equal(group.supplementQuote, 'Source sente');
});

test('a cached cross-page sentence still renders from a read-only page target', async () => {
  const session = {
    items: new Map(),
    paragraphNotes: new Map(),
    marksClearing: Promise.resolve(),
    view: {
      deleteAnnotation: async () => {},
      addAnnotation: async () => {},
    },
  };
  const target = {
    cfi: 'cross-page-sentence',
    readOnly: true,
    anchors: [{ id: 0, cfi: 'cross-page-sentence', quote: 'Cross-page source sentence.' }],
  };
  const analysis = {
    analysisId: 'analysis-id',
    paragraphId: 'paragraph-id',
    items: [{
      id: 'note-1',
      explanation: 'Explanation.',
      passage: { start: 0, end: 10, quote: 'Cross-page' },
      evidence: [],
      relatedNoteIds: [],
    }],
  };
  const context = {
    session,
    setTimeout,
    clearTimeout,
    locatePassage: () => ({
      cfi: 'cross-page-passage',
      quote: 'Cross-page',
      visible: true,
    }),
    renderMark: async (_session, item) => {
      session.items.set(item.primary[0].cfi, item);
      return true;
    },
  };
  runInNewContext(applySentenceSource, context);
  assert.equal(await context.applySentenceAnalysis(session, target, analysis, () => true), 1);
  assert.ok(session.items.has('cross-page-passage'));
});

test('annotation layout events do not restart analysis while real resize events do', () => {
  assert.match(source, /detail\.reason === 'layout' && !session\.layoutAnalysisPending/);
  assert.match(source, /detail\.reason === 'layout' && !session\.layoutAnalysisPending && session\.location/);
  assert.match(source, /active\.layoutAnalysisPending = true/);
});

test('a grouped explanation resolves its CFI before footnote checks and note display', () => {
  assert.match(source, /function supplementCfi\(item\)/);
  assert.match(source, /cfi: supplementCfi\(ordered\[0\]\)/);
  assert.match(source, /supplementCfi\(item\)\.startsWith\('footnote:'\)/);
  assert.doesNotMatch(source, /item\.cfi\.startsWith\('footnote:'\)/);
});
