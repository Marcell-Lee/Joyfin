import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { shelfSelection } from '../app/shelf.js';

const source = await readFile(new URL('../app/reader.js', import.meta.url), 'utf8');
const relocateCode = source.slice(source.indexOf('function relocate('), source.indexOf('function saveLocation('));
const progressCode = source.slice(source.indexOf('function saveLocation('), source.indexOf('async function analyze('));
const shelfCode = source.slice(source.indexOf('function dispose('), source.indexOf('async function openBook('));

function harness() {
  const calls = [];
  const elements = new Map();
  const session = {
    id: 'book', location: { cfi: 'first', fraction: 0.1 }, timer: 1,
    view: { close() {}, remove() {} }, book: { destroy() {} },
  };
  const context = {
    guestGuide: null,
    guestReading: false,
    guestProgressError: '',
    active: session, opening: 0, progressWrites: new Map(), console, Promise,
    document: { querySelectorAll: () => [] }, publicConfig: null,
    location: { href: 'http://localhost/' }, history: { state: null },
    catalogPage: { hidden: true }, appPageView: { scrollTop: 0 }, appWorkspace: { hidden: false },
    shelfScrollTop: 0,
    catalogController: { snapshotState: () => ({}), closeOverlays() {} },
    clearTimeout: () => {}, closeNote: () => {}, closePersonalMarkMenu: () => {},
    syncFishButtonState: () => {}, setToc: () => {}, resetTools: () => {},
    clearUndoPrompts: () => {}, setPageNavigation: () => {}, setPageRoute: () => {},
    clearMarks() {}, updateSupplementButton() {}, setPageLoading() {}, setStatus() {},
    reportReaderFailure: code => calls.push({ type: 'failure', code }),
    setTimeout: callback => { calls.push({ type: 'analysisTimer', callback }); },
    readerSearch: { reset() {} },
    shelfCovers: { dispose() {}, mount() {} },
    shelfBookActions: undefined,
    shelfSelection, updateShelfLead: () => {}, renderShelfBooks: () => [], openBook: () => {}, openBookSettings: () => {},
    shelfImportMenu: { open() {} },
    shelfViewLabels: { all: '全部藏书', reading: '正在阅读', unread: '尚未阅读', done: '已读完' },
    shelfBooks: [], shelfView: 'all', shelfQuery: '', shelfSort: 'default',
    shelfLayout: 'grid', shelfCurrentBookId: undefined,
    $: id => {
      if (!elements.has(id)) elements.set(id, {
        className: '', dataset: {}, hidden: false, style: {},
        replaceChildren() {}, setAttribute() {}, querySelectorAll() { return []; },
        querySelector() { return null; },
      });
      return elements.get(id);
    },
    sendJson: (path, method, payload, keepalive) => new Promise((resolve, reject) => {
      calls.push({ path, method, payload, keepalive, resolve, reject });
    }),
    api: async () => { calls.push({ type: 'books' }); return []; },
  };
  runInNewContext(relocateCode + progressCode + shelfCode, context);
  return { context, calls, session };
}

test('entering a page starts saving before the analysis timer or any close event', async () => {
  const { context, calls, session } = harness();
  context.relocate(session, { cfi: 'next', fraction: 0.2, reason: 'scroll' }, false, 180);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].payload.location, 'next');
  assert.equal(calls[1].type, 'analysisTimer');
  const pending = context.saveLocation(session);
  calls[0].resolve();
  await pending;
  await context.saveLocation(session);
  assert.equal(calls.filter(call => call.method === 'PUT').length, 1);
});

test('serializes progress and coalesces rapid updates to the latest position', async () => {
  const { context, calls, session } = harness();
  const first = context.saveLocation(session);
  session.location = { cfi: 'second', fraction: 0.2 };
  const second = context.saveLocation(session);
  session.location = { cfi: 'third', fraction: 0.3 };
  context.saveLocation(session);
  assert.equal(calls.length, 1);
  assert.equal(first, second);
  calls[0].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].payload.location, 'third');
  calls[1].resolve();
  await first;
  assert.equal(context.progressWrites.size, 0);
});

test('returning to the previous page saves it even if a later save lost its response', async () => {
  const { context, calls, session } = harness();
  const firstPosition = session.location;
  const first = context.saveLocation(session);
  calls[0].resolve();
  await first;

  session.location = { cfi: 'second', fraction: 0.2 };
  const pending = context.saveLocation(session);
  session.location = firstPosition;
  context.saveLocation(session);
  calls[1].reject(new Error('Response lost'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[2].code, 'reading_progress');
  assert.equal(calls[3].payload.location, 'first');
  calls[3].resolve();
  await pending;
});

test('returning to the shelf waits for the final progress write', async () => {
  const { context, calls } = harness();
  const pending = context.showShelf();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(context.active, undefined);
  calls[0].resolve();
  await pending;
  assert.equal(calls[1].type, 'books');
});

test('leaving the page flushes the pending debounce position with keepalive', async () => {
  const { context, calls } = harness();
  context.flushReadingProgress();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.location, 'first');
  assert.equal(calls[0].keepalive, true);
  calls[0].resolve();
  await Promise.resolve();
  assert.match(source, /addEventListener\('pagehide', flushReadingProgress\)/);
  assert.match(source, /visibilityState === 'hidden'\) flushReadingProgress\(\)/);
});

test('saving during a search detour keeps the original reading position', async () => {
  const { context, calls, session } = harness();
  session.searchReturn = session.location;
  session.location = { cfi: 'search-hit', fraction: 0.8 };
  const pending = context.saveLocation(session);
  assert.equal(calls[0].payload.location, 'first');
  assert.equal(calls[0].payload.progress, 0.1);
  calls[0].resolve();
  await pending;
});
