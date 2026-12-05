import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const helperCode = source.slice(
  source.indexOf('const bookRoutePattern'),
  source.indexOf('async function api('),
);
const startCode = source.slice(
  source.indexOf('async function startReader('),
  source.indexOf('async function openBook('),
);
const homeCode = source.slice(
  source.indexOf("$('home').onclick"),
  source.indexOf("$('model-settings-button').onclick"),
);
const sampleId = 'a'.repeat(64);

function routeHarness(hash, href = 'http://localhost/?from=test#book=' + sampleId) {
  const history = {
    state: { marker: true },
    replaceState(state, _title, url) {
      this.last = { state, url };
    },
  };
  const context = { location: { hash, href }, history, URL };
  runInNewContext(helperCode, context);
  return { context, history };
}

function startHarness(hash, books = []) {
  const calls = { api: 0, opened: [], shelf: [], catalog: [], activity: [] };
  let resolveBooks;
  const booksResult = books ? Promise.resolve(books) : new Promise(resolve => { resolveBooks = resolve; });
  const context = {
    guestGuide: null,
    location: { hash, href: 'http://localhost/?from=test' + hash },
    history: {
      state: null,
      replaceState(state, _title, url) {
        this.last = { state, url };
      },
    },
    URL,
    opening: 0,
    api: async () => {
      calls.api++;
      return booksResult;
    },
    openBook: async record => calls.opened.push(record),
    showShelf: async message => calls.shelf.push(message ?? ''),
    showCatalog: async options => calls.catalog.push(options ?? {}),
    recordActivity: action => calls.activity.push(action),
  };
  runInNewContext(helperCode + startCode, context);
  return { context, calls, resolveBooks };
}

test('reading routes accept only the sample book or a book hash', () => {
  const sample = routeHarness('#book=sample');
  assert.equal(sample.context.bookIdFromHash(), 'sample');
  sample.context.setBookRoute(sampleId);
  assert.equal(sample.history.last.url, '/?from=test#book=' + sampleId);
  assert.equal(sample.history.last.state, sample.history.state);
  sample.context.setBookRoute(null);
  assert.equal(sample.history.last.url, '/?from=test');
  sample.context.setPageRoute('catalog');
  assert.equal(sample.history.last.url, '/?from=test#catalog');
  sample.context.setPageRoute('shelf');
  assert.equal(sample.history.last.url, '/?from=test');
  assert.equal(sample.context.bookIdFromHash('#book=' + 'A'.repeat(64)), null);
  assert.equal(sample.context.bookIdFromHash('#book=../other'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(sample.context.routeFromHash('#catalog'))),
    { page: 'catalog', bookId: null });
  assert.deepEqual(JSON.parse(JSON.stringify(sample.context.routeFromHash(''))),
    { page: 'shelf', bookId: null });
});

test('startup without a book route opens the shelf', async () => {
  const run = startHarness('');
  await run.context.startReader();
  assert.equal(run.calls.api, 0);
  assert.deepEqual(run.calls.shelf, ['']);
  assert.deepEqual(run.calls.activity, ['shelf_opened']);
});

test('startup with a saved book route reopens that book', async () => {
  const book = { id: sampleId, title: 'Book', location: 'epubcfi(/6/2)' };
  const run = startHarness('#book=' + sampleId, [book]);
  await run.context.startReader();
  assert.equal(run.calls.api, 1);
  assert.deepEqual(run.calls.opened, [book]);
  assert.deepEqual(run.calls.shelf, []);
});

test('startup on #catalog opens the bookstore without touching the personal shelf list', async () => {
  const run = startHarness('#catalog');
  await run.context.startReader();
  assert.equal(run.calls.api, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(run.calls.catalog)),
    [{ restoreState: null, updateHistory: false }]);
  assert.deepEqual(run.calls.shelf, []);
  assert.deepEqual(run.calls.activity, ['catalog_opened']);
});

test('a stale startup request cannot reopen a book after the user returns', async () => {
  const run = startHarness('#book=' + sampleId, null);
  const starting = run.context.startReader();
  run.context.opening++;
  run.resolveBooks([{ id: sampleId, title: 'Book' }]);
  await starting;
  assert.deepEqual(run.calls.opened, []);
  assert.deepEqual(run.calls.shelf, []);
});

test('a missing saved book clears its route and returns to the shelf', async () => {
  const run = startHarness('#book=' + sampleId, []);
  await run.context.startReader();
  assert.equal(run.context.history.last.url, '/?from=test');
  assert.match(run.calls.shelf[0], /找不到上次阅读的书籍/);
});

test('both home buttons clear the reading route before showing the shelf', () => {
  const buttons = {
    home: {}, 'reader-home': {},
    'nav-shelf': { setAttribute() {} }, 'nav-catalog': { setAttribute() {} },
    'nav-me': { setAttribute() {} },
  };
  const calls = [];
  const context = {
    $: id => buttons[id],
    history: { state: { bookSource: 'shelf' } },
    catalogPage: { hidden: false },
    recordActivity: action => calls.push(['activity', action]),
    showShelf: (_message, options) => calls.push(['shelf', options]),
    showCatalog: options => calls.push(['catalog', options]),
    openMe() {},
  };
  runInNewContext(homeCode, context);
  buttons.home.onclick();
  buttons['reader-home'].onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['activity', 'shelf_opened'], ['shelf', { historyMode: 'push' }],
    ['activity', 'shelf_opened'], ['shelf', { historyMode: 'replace' }],
  ]);
});

test('opening a book records its route before loading starts', () => {
  assert.match(source, /async function openBook\(record, parsed,[\s\S]*?setBookRoute\(record\.id, location, history,[\s\S]*?await bookSettingsWrites/);
  assert.match(source, /bookSource: returnSource/);
  assert.match(source, /history\.state\?\.bookSource === 'catalog'/);
  assert.match(source, /const returnSource = source \|\| history\.state\?\.bookSource/);
  assert.match(source, /if \(returnSource === 'catalog'\)[\s\S]*?else \{\r?\n        setBookRoute\(null\);\r?\n        await showShelf/);
  assert.match(source, /rememberCurrentPageScroll\(\);\s*appWorkspace\.hidden = true;\s*\$\('shelf'\)\.hidden = true;/);
  assert.match(source, /appWorkspace\.hidden = false;[\s\S]*?\$\('shelf'\)\.hidden = false;/);
  assert.match(source, /void startReader\(\);/);
});
