import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createCatalogController } from '../app/catalog.js';

function element(tag = 'div') {
  return {
    tagName: tag.toUpperCase(),
    ownerDocument: null,
    parentElement: null,
    children: [],
    dataset: {},
    style: { setProperty() {} },
    attributes: {},
    listeners: new Map(),
    className: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    focused: false,
    tabIndex: 0,
    append(...items) {
      for (const item of items) item.parentElement = this;
      this.children.push(...items);
    },
    replaceWith(item) {
      item.parentElement = this.parentElement;
      const siblings = this.parentElement.children;
      siblings[siblings.indexOf(this)] = item;
    },
    replaceChildren(...items) {
      for (const item of items) item.parentElement = this;
      this.children = items;
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(type, listener) {
      const list = this.listeners.get(type) || [];
      list.push(listener);
      this.listeners.set(type, list);
    },
    fire(type, event = {}) {
      let prevented = false;
      let propagationStopped = false;
      const value = {
        target: this,
        preventDefault() { prevented = true; },
        stopPropagation() { propagationStopped = true; },
        ...event,
      };
      for (const listener of this.listeners.get(type) || []) listener(value);
      return { event: value, prevented, propagationStopped };
    },
    click() { return this.onclick?.({ target: this, preventDefault() {} }); },
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
      this.focused = true;
    },
    blur() {
      if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = null;
      this.focused = false;
    },
    contains(target) {
      return target === this || this.children.some(child => child.contains?.(target));
    },
    matches(selector) {
      if (selector === ':focus-visible') return this.focused;
      return false;
    },
    closest(selector) {
      if (selector === '.catalog-cover-shell') {
        let node = this;
        while (node) {
          if (node.className?.split(/\s+/).includes('catalog-cover-shell')) return node;
          node = node.parentElement;
        }
      }
      return null;
    },
    querySelectorAll(selector) {
      const found = [];
      const visit = node => {
        for (const child of node.children) {
          if (selector.includes('button') && child.tagName === 'BUTTON' &&
              (!selector.includes(':not(:disabled)') || !child.disabled)) found.push(child);
          if (selector.includes('input') && child.tagName === 'INPUT') found.push(child);
          if (selector.includes('select') && child.tagName === 'SELECT') found.push(child);
          visit(child);
        }
      };
      visit(this);
      return found;
    },
  };
}

function harness(catalogBooks, shelfBooks = [], { publicPreview = false, publicConfig } = {}) {
  const root = element('main');
  const elements = new Map();
  for (const id of [
    'catalog-quick-categories', 'catalog-members', 'catalog-results',
    'catalog-search', 'catalog-category-options', 'catalog-language-options',
    'catalog-dynasty', 'catalog-active-filters', 'catalog-clear', 'catalog-sort',
    'catalog-filter-toggle', 'catalog-filter-panel', 'catalog-filter-backdrop',
    'catalog-filter-close', 'catalog-retry', 'catalog-status', 'catalog-books',
  ]) {
    const item = element(id.includes('search') ? 'input' :
      id.includes('dynasty') || id.includes('sort') ? 'select' :
        id.includes('toggle') || id.includes('close') || id.includes('retry') || id.includes('clear') ? 'button' :
          id.includes('panel') ? 'section' : 'div');
    item.id = id;
    if (id === 'catalog-filter-panel') item.hidden = true;
    elements.set('#' + id, item);
  }
  const requests = [];
  const request = async (url, options = {}) => {
    requests.push({ url, options });
    if (url === '/api/catalog') {
      return { count: catalogBooks.length, books: catalogBooks };
    }
    if (url === '/api/books') return shelfBooks;
    const match = /^\/api\/catalog\/([^/]+)\/add$/.exec(url);
    if (match) {
      const source = catalogBooks.find(book => book.id === match[1]);
      return { book: { ...source, title: source.title, location: null, progress: 0 }, created: true };
    }
    throw new Error('Unexpected request ' + url);
  };
  const doc = {
    activeElement: null,
    listeners: new Map(),
    querySelector(selector) {
      if (selector === 'meta[name="easy2read-mode"]' && publicPreview) {
        return { content: 'public-preview' };
      }
      return null;
    },
    createElement(tag) {
      const value = element(tag);
      value.ownerDocument = doc;
      return value;
    },
    addEventListener(type, listener) {
      const list = this.listeners.get(type) || [];
      list.push(listener);
      this.listeners.set(type, list);
    },
    fire(type, event = {}) {
      for (const listener of this.listeners.get(type) || []) listener({ target: doc, ...event });
    },
    defaultView: {
      EASY2READ_PUBLIC_CONFIG: publicConfig,
      scrollY: 0,
      scrollTo({ top }) { this.scrollY = top; },
      requestAnimationFrame(callback) { callback(); },
    },
  };
  for (const item of elements.values()) item.ownerDocument = doc;
  root.ownerDocument = doc;
  root.dataset = {};
  root.querySelector = selector => elements.get(selector) || null;
  const workspace = element('div');
  root.closest = selector => selector === '.app-workspace' ? workspace : null;
  return { root, workspace, elements, requests, request, doc };
}

function book(id, title, {
  authors = ['作者'],
  category = '文学',
  dynasty = '',
  aliases = [],
  cover = false,
  availability = 'available',
  language = 'zh',
  popularityRank = null,
} = {}) {
  return {
    id,
    title,
    authors,
    aliases,
    category,
    dynasty,
    coverAvailable: cover,
    coverUrl: cover ? `/api/catalog/${id}/cover` : '',
    availability,
    language,
    popularityRank,
  };
}

function descendants(node, className) {
  const found = [];
  for (const child of node.children) {
    if (child.className?.split(/\s+/).includes(className)) found.push(child);
    found.push(...descendants(child, className));
  }
  return found;
}

function coverIn(row) {
  return descendants(row, 'catalog-cover')[0];
}

function actionIn(row, action) {
  return descendants(row, 'catalog-book-action')
    .find(button => button.dataset.action === action);
}

function actionMenu(row) {
  return descendants(row, 'catalog-cover-actions')[0];
}

function rowById(container, id) {
  return container.children.find(row => row.dataset.bookId === id);
}

function choice(container, value) {
  return container.children.find(button => button.dataset.value === value);
}

function openCoverMenu(cover) {
  cover.fire('contextmenu');
}

test('catalog searches title, author and aliases, intersects filters and resets', async () => {
  const books = [
    book('three-kingdoms', '三国志', { category: '历史与地理', dynasty: '晋' }),
    book('romance', '三国演义', { category: '文学', dynasty: '明' }),
    book('records', '史记', { authors: ['司马迁'], category: '历史与地理', dynasty: '汉', aliases: ['太史公书'] }),
    ...Array.from({ length: 28 }, (_, index) => book(`book-${index}`, `其他书${String(index).padStart(2, '0')}`)),
  ];
  const run = harness(books);
  const controller = createCatalogController({ root: run.root, request: run.request });

  await controller.load();
  assert.equal(run.elements.get('#catalog-books').children.length, 31);
  assert.equal(choice(run.elements.get('#catalog-category-options'), '').attributes['aria-pressed'], 'true');

  run.elements.get('#catalog-search').value = '三国';
  run.elements.get('#catalog-search').fire('input');
  assert.equal(run.elements.get('#catalog-books').children.length, 2);

  choice(run.elements.get('#catalog-category-options'), '历史与地理').onclick();
  assert.equal(run.elements.get('#catalog-books').children.length, 1);
  assert.equal(run.elements.get('#catalog-active-filters').children.length, 2);
  assert.equal(run.elements.get('#catalog-clear').disabled, false);

  run.elements.get('#catalog-search').value = '司马迁';
  run.elements.get('#catalog-search').fire('input');
  assert.equal(run.elements.get('#catalog-books').children.length, 1);

  run.elements.get('#catalog-clear').fire('click');
  assert.equal(run.elements.get('#catalog-search').value, '');
  assert.equal(run.elements.get('#catalog-books').children.length, 31);
  assert.equal(run.elements.get('#catalog-active-filters').children.length, 0);
  assert.equal(run.elements.get('#catalog-clear').disabled, true);
});

test('quick categories and shelf membership intersect search and survive a reading trip', async () => {
  const books = [
    book('history', '三国志', { category: '历史与地理' }),
    book('novel', '三国演义'),
    book('other', '西游记'),
  ];
  const run = harness(books, [books[1], books[2], book('private', '私人文章')]);
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  const buttons = run.elements.get('#catalog-quick-categories');
  const panel = run.elements.get('#catalog-category-options');
  const members = run.elements.get('#catalog-members');
  const results = run.elements.get('#catalog-results');
  const search = run.elements.get('#catalog-search');
  const grid = run.elements.get('#catalog-books');
  assert.equal(results.textContent, '3 本');
  choice(buttons, '文学').click();
  assert.equal(choice(panel, '文学').attributes['aria-pressed'], 'true');
  search.value = '三国';
  search.fire('input');
  members.fire('click');
  assert.equal(members.attributes['aria-pressed'], 'true');
  assert.equal(results.textContent, '1 / 3 本');
  assert.equal(grid.children[0].dataset.bookId, 'novel');
  const saved = controller.snapshotState();
  choice(panel, '历史与地理').click();
  assert.equal(choice(buttons, '历史与地理').attributes['aria-pressed'], 'true');
  assert.equal(results.textContent, '0 / 3 本');
  descendants(grid, 'catalog-clear-inline')[0].click();
  assert.equal(results.textContent, '3 本');
  assert.equal(members.attributes['aria-pressed'], 'false');
  await controller.restoreState(saved);
  assert.equal(members.attributes['aria-pressed'], 'true');
  assert.equal(grid.children[0].dataset.bookId, 'novel');
  assert.equal(results.textContent, '1 / 3 本');
  run.elements.get('#catalog-active-filters').children.find(button => button.dataset.filter === 'members').click();
  assert.equal(members.attributes['aria-pressed'], 'false');
  assert.equal(search.value, '三国');
  assert.equal(choice(buttons, '文学').attributes['aria-pressed'], 'true');
});

test('search also matches the displayed English edition title without a duplicate alias', async () => {
  const run = harness([
    { ...book('cities', '双城记'), englishOriginal: { title: 'A Tale of Two Cities' } },
    book('novel', '三国演义'),
  ]);
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  const search = run.elements.get('#catalog-search');
  search.value = 'two cities';
  search.fire('input');
  assert.deepEqual(run.elements.get('#catalog-books').children.map(row => row.dataset.bookId), ['cities']);
});

test('composition text is not searched until the input method finishes', async () => {
  const run = harness([book('one', '三国志'), book('two', '史记')]);
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  const search = run.elements.get('#catalog-search');

  search.fire('compositionstart');
  search.value = '三国';
  search.fire('input');
  assert.equal(run.elements.get('#catalog-books').children.length, 2);
  search.fire('compositionend');
  assert.equal(run.elements.get('#catalog-books').children.length, 1);
});

test('filter and sort controls stay behind one dialog entry', async () => {
  const run = harness([book('one', '第一本')]);
  const overlayStates = [];
  createCatalogController({
    root: run.root,
    request: run.request,
    onOverlayChange: opening => overlayStates.push(opening),
  });
  const toggle = run.elements.get('#catalog-filter-toggle');
  const panel = run.elements.get('#catalog-filter-panel');
  const backdrop = run.elements.get('#catalog-filter-backdrop');
  const close = run.elements.get('#catalog-filter-close');

  toggle.fire('click');
  assert.equal(panel.hidden, false);
  assert.equal(backdrop.hidden, false);
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(run.doc.activeElement, close);
  assert.deepEqual(overlayStates, [true]);
  close.fire('click');
  assert.equal(panel.hidden, true);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.deepEqual(overlayStates, [true, false]);
});

test('a cover click opens a preview without opening the operation menu', async () => {
  const run = harness([book('single', '单本')]);
  const opened = [];
  const controller = createCatalogController({
    root: run.root,
    request: run.request,
    onOpenBook: (value, state) => opened.push({ value, state }),
  });
  await controller.load();
  const row = run.elements.get('#catalog-books').children[0];

  coverIn(row).onclick();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].value.id, 'single');
  assert.equal(opened[0].value.catalogPreview, true);
  assert.equal(opened[0].value.fileUrl, '/api/catalog/single/file');
  assert.equal(actionMenu(row).hidden, true);
});

test('context menu exposes read and add actions instead of hover bubbles', async () => {
  const run = harness([book('single', '单本')]);
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  const row = run.elements.get('#catalog-books').children[0];
  const cover = coverIn(row);
  const menu = actionMenu(row);

  assert.equal(menu.hidden, true);
  openCoverMenu(cover);
  assert.equal(menu.hidden, false);
  assert.equal(run.workspace.attributes['data-cover-actions'], '');
  assert.equal(menu.attributes.role, 'menu');
  assert.equal(cover.attributes['aria-expanded'], 'true');
  assert.deepEqual(
    descendants(row, 'catalog-book-action').map(button => button.dataset.action),
    ['preview', 'add'],
  );
  assert.equal(actionIn(row, 'preview').textContent, '阅读');
  assert.equal(actionIn(row, 'add').textContent, '加入书架');
});

test('opening a catalog cover closes its menu and Escape restores cover focus', async () => {
  const run = harness([book('single', '单本')]);
  const opened = [];
  const controller = createCatalogController({
    root: run.root,
    request: run.request,
    onOpenBook: value => opened.push(value.id),
  });
  await controller.load();
  let row = run.elements.get('#catalog-books').children[0];
  let cover = coverIn(row);
  openCoverMenu(cover);
  cover.onclick();
  assert.deepEqual(opened, ['single']);
  assert.equal('data-cover-actions' in run.workspace.attributes, false);

  row = run.elements.get('#catalog-books').children[0];
  cover = coverIn(row);
  openCoverMenu(cover);
  const firstAction = actionIn(row, 'preview');
  firstAction.focus();
  const escape = actionMenu(row).fire('keydown', { key: 'Escape', target: firstAction });
  assert.equal(actionMenu(row).hidden, true);
  assert.equal(escape.propagationStopped, true);
  assert.equal(run.doc.activeElement, cover);
});

test('adding from the cover menu is idempotent and collapses to one read action', async () => {
  const run = harness([book('single', '单本')]);
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  let row = run.elements.get('#catalog-books').children[0];
  openCoverMenu(coverIn(row));
  const add = actionIn(row, 'add');

  const adding = add.onclick();
  add.onclick();
  await adding;

  row = rowById(run.elements.get('#catalog-books'), 'single');
  assert.deepEqual(
    descendants(row, 'catalog-book-action').map(button => button.dataset.action),
    ['read'],
  );
  assert.equal(actionIn(row, 'read').textContent, '阅读');
  assert.equal(row.dataset.member, 'true');
  assert.match(run.elements.get('#catalog-status').textContent, /《单本》已加入书架/);
  assert.equal(run.requests.filter(item => item.url.endsWith('/add')).length, 1);
});

test('a failed add keeps read and add available for retry', async () => {
  const run = harness([book('single', '单本')]);
  let failAdd = true;
  const request = async (url, options = {}) => {
    if (!url.endsWith('/add')) return run.request(url, options);
    if (failAdd) throw new Error('加入失败，请重试。');
    return { book: { id: 'single', title: '单本', location: null, progress: 0 } };
  };
  const controller = createCatalogController({ root: run.root, request });
  await controller.load();
  let row = run.elements.get('#catalog-books').children[0];
  openCoverMenu(coverIn(row));

  await actionIn(row, 'add').onclick();
  row = rowById(run.elements.get('#catalog-books'), 'single');
  assert.deepEqual(
    descendants(row, 'catalog-book-action').map(button => button.dataset.action),
    ['preview', 'add'],
  );
  assert.equal(actionIn(row, 'add').disabled, false);
  assert.match(run.elements.get('#catalog-status').textContent, /加入失败/);
  assert.equal(run.elements.get('#catalog-status').dataset.state, 'error');

  failAdd = false;
  await actionIn(row, 'add').onclick();
  row = rowById(run.elements.get('#catalog-books'), 'single');
  assert.equal(actionIn(row, 'read').textContent, '阅读');
});

test('membership, unavailable books and broken covers remain usable', async () => {
  const run = harness([
    book('member', '已加入', { cover: true }),
    book('missing', '缺资源', { availability: 'missing' }),
  ], [
    { id: 'member', title: '已加入', location: 'epubcfi(/6/2)', progress: 0.3 },
  ]);
  const opened = [];
  const controller = createCatalogController({
    root: run.root,
    request: run.request,
    onOpenBook: value => opened.push(value.id),
  });
  await controller.load();
  const rows = run.elements.get('#catalog-books').children;
  const member = rowById({ children: rows }, 'member');
  const missing = rowById({ children: rows }, 'missing');

  coverIn(member).onclick();
  assert.deepEqual(opened, ['member']);
  openCoverMenu(coverIn(member));
  assert.equal(actionIn(member, 'read').textContent, '阅读');
  assert.equal(actionIn(member, 'add'), undefined);

  coverIn(missing).onclick();
  assert.match(run.elements.get('#catalog-status').textContent, /暂不可用/);
  openCoverMenu(coverIn(missing));
  assert.equal(actionIn(missing, 'unavailable').disabled, true);

  const image = coverIn(member).children.find(child => child.tagName === 'IMG');
  image.fire('error');
  assert.equal(image.hidden, true);
  assert.equal(coverIn(member).dataset.coverState, 'fallback');
});

test('public preview never offers add and reports the disabled state', async () => {
  const run = harness([book('single', '单本')], [], { publicPreview: true });
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  const row = run.elements.get('#catalog-books').children[0];

  coverIn(row).onclick();
  assert.match(run.elements.get('#catalog-status').textContent, /在线试读准备中/);
  openCoverMenu(coverIn(row));
  assert.equal(actionIn(row, 'unavailable').disabled, true);
  assert.equal(actionIn(row, 'add'), undefined);
});

test('guest catalog can read a new book before adding it to the shelf', async () => {
  const guestRecord = { id: 'red-chamber', title: '红楼梦', location: 'epubcfi(/6/8)', progress: 0.12,
    fileUrl: './books/red-chamber.epub', guestBook: true };
  const run = harness([
    { ...book('red-chamber', '红楼梦'), publicReadable: true,
      whaleReadingCoverage: { coveredPages: 99, totalPages: 600 } },
    { ...book('westward', '西游记'), publicReadable: true, fileUrl: './books/westward.epub' },
    book('listed-only', '未开放的书'),
  ], [guestRecord], { publicPreview: true, publicConfig: { guestReading: true, bookId: 'red-chamber' } });
  const opened = [];
  const controller = createCatalogController({
    root: run.root,
    request: run.request,
    onOpenBook: record => opened.push(record),
  });
  await controller.load();
  const grid = run.elements.get('#catalog-books');
  const readable = rowById(grid, 'red-chamber');
  const newBook = rowById(grid, 'westward');
  const listing = rowById(grid, 'listed-only');
  assert.equal(coverIn(readable).tagName, 'BUTTON');
  assert.match(coverIn(readable).attributes['aria-label'], /红楼梦.*阅读/);
  assert.match(coverIn(readable).attributes['aria-label'], /鲸鱼解读约 17%/);
  assert.equal(descendants(readable, 'book-cover-coverage')[0].textContent, '鲸鱼解读约 17%');
  assert.equal(descendants(newBook, 'book-cover-coverage').length, 0);
  assert.equal(readable.children.length, 1);
  coverIn(readable).click();
  assert.deepEqual(opened, [guestRecord]);
  assert.equal(actionMenu(readable), undefined);

  coverIn(newBook).click();
  assert.equal(opened[1].catalogPreview, true);
  assert.equal(opened[1].fileUrl, './books/westward.epub');
  assert.equal(run.requests.filter(item => item.url.endsWith('/add')).length, 0);
  assert.equal(newBook.children.length, 1);
  await descendants(newBook, 'catalog-cover-band-add')[0].click();
  assert.equal(run.requests.at(-1).url, '/api/catalog/westward/add');
  assert.equal(rowById(grid, 'westward').dataset.member, 'true');
  assert.equal(descendants(rowById(grid, 'westward'), 'catalog-cover-band-add').length, 0);
  assert.equal(descendants(rowById(grid, 'westward'), 'book-cover-band-status')[0].textContent, '已在书架');

  assert.equal(listing.children.length, 1);
  const listingCover = coverIn(listing);
  assert.equal(descendants(listing, 'book-cover-band-status')[0].textContent, '仅展示书目');
  assert.equal(listingCover.attributes.role, 'img');
  assert.match(listingCover.attributes['aria-label'], /未开放的书.*仅展示书目/);
  assert.equal(coverIn(listing).onclick, undefined);
  assert.equal(actionMenu(listing), undefined);
});

test('long press opens actions once, cancels after movement and suppresses the following click', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const books = [book('one', '第一本')];
  const run = harness(books);
  const opened = [];
  const controller = createCatalogController({
    root: run.root,
    request: run.request,
    onOpenBook: value => opened.push(value.id),
  });
  return controller.load().then(() => {
    const row = run.elements.get('#catalog-books').children[0];
    const cover = coverIn(row);

    cover.fire('pointerdown', { pointerType: 'touch', button: 0, clientX: 12, clientY: 18 });
    t.mock.timers.tick(500);
    assert.equal(actionMenu(row).hidden, false);
    cover.onclick({ preventDefault() {} });
    assert.deepEqual(opened, []);
    cover.fire('contextmenu');
    assert.equal(actionMenu(row).hidden, false);

    run.doc.fire('pointerdown', { target: { closest: () => null } });
    controller.render();
    const movedRow = run.elements.get('#catalog-books').children[0];
    const movedCover = coverIn(movedRow);
    movedCover.fire('pointerdown', { pointerType: 'touch', button: 0, clientX: 12, clientY: 18 });
    movedCover.fire('pointermove', { clientX: 30, clientY: 18 });
    t.mock.timers.tick(500);
    assert.equal(actionMenu(movedRow).hidden, true);

    movedCover.fire('keydown', { key: 'F10', shiftKey: true, preventDefault() {} });
    assert.equal(actionMenu(movedRow).hidden, false);
  });
});

test('portrait covers fill the frame while landscape covers preserve the full image', async () => {
  const run = harness([
    book('portrait', '竖版封面', { cover: true }),
    book('landscape', '横版封面', { cover: true }),
    book('broken', '损坏封面', { cover: true }),
  ]);
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  const rows = run.elements.get('#catalog-books').children;
  const coverFor = id => coverIn(rowById({ children: rows }, id));
  const imageFor = cover => cover.children.find(child => child.tagName === 'IMG');

  const portraitImage = imageFor(coverFor('portrait'));
  portraitImage.naturalWidth = 800;
  portraitImage.naturalHeight = 1200;
  portraitImage.fire('load');
  assert.equal(coverFor('portrait').dataset.coverFit, 'cover');

  const landscapeImage = imageFor(coverFor('landscape'));
  landscapeImage.naturalWidth = 1600;
  landscapeImage.naturalHeight = 900;
  landscapeImage.fire('load');
  assert.equal(coverFor('landscape').dataset.coverFit, 'contain');

  const brokenImage = imageFor(coverFor('broken'));
  brokenImage.fire('error');
  assert.equal(brokenImage.hidden, true);
  assert.equal(coverFor('broken').dataset.coverState, 'fallback');
});

test('catalog state restores query, filters and scroll position', async () => {
  const run = harness([
    book('one', '三国志', { category: '历史与地理' }),
    ...Array.from({ length: 30 }, (_, index) => book(`more-${index}`, `后页${index}`)),
  ]);
  const scrollElement = { scrollTop: 0 };
  const controller = createCatalogController({
    root: run.root,
    request: run.request,
    scrollElement,
  });
  await controller.load();
  await controller.restoreState({
    query: '后页',
    category: '文学',
    language: 'zh',
    dynasty: '',
    sort: 'title-desc',
    scrollTop: 713,
  });
  assert.equal(run.elements.get('#catalog-search').value, '后页');
  assert.equal(choice(run.elements.get('#catalog-category-options'), '文学').attributes['aria-pressed'], 'true');
  assert.equal(choice(run.elements.get('#catalog-language-options'), 'zh').attributes['aria-pressed'], 'true');
  assert.equal(run.elements.get('#catalog-sort').value, 'title-desc');
  assert.equal(run.elements.get('#catalog-books').children.length, 30);
  assert.equal(scrollElement.scrollTop, 713);
  assert.equal(run.doc.defaultView.scrollY, 0);
  assert.equal(controller.snapshotState().scrollTop, 713);
});

test('catalog sorting remains available without a view toggle', async () => {
  const run = harness([
    book('history', 'Alpha', {
      authors: ['A Writer'], category: '历史与地理', dynasty: '汉', language: 'en', popularityRank: 2,
    }),
    book('literature', 'Zulu', {
      authors: ['B Writer'], category: '文学', dynasty: '明', language: 'en', popularityRank: 1,
    }),
  ]);
  const controller = createCatalogController({ root: run.root, request: run.request });
  await controller.load();
  const sort = run.elements.get('#catalog-sort');
  const ids = () => run.elements.get('#catalog-books').children.map(row => row.dataset.bookId);

  assert.deepEqual(ids(), ['literature', 'history']);
  sort.value = 'title-desc';
  sort.fire('change');
  assert.deepEqual(ids(), ['literature', 'history']);
  sort.value = 'author';
  sort.fire('change');
  assert.deepEqual(ids(), ['history', 'literature']);
});

test('catalog markup and styles use a responsive cover grid with a desktop popover and mobile sheet', async () => {
  const [html, css] = await Promise.all([
    readFile(new URL('../app/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../app/catalog.css', import.meta.url), 'utf8'),
  ]);
  const [script, sharedCss] = await Promise.all([
    readFile(new URL('../app/catalog.js', import.meta.url), 'utf8'),
    readFile(new URL('../app/shelf.css', import.meta.url), 'utf8'),
  ]);
  const catalog = html.slice(html.indexOf('<main id="catalog"'), html.indexOf('<main id="reader"'));
  assert.match(html, /<div id="app-page-view" class="app-page-view">[\s\S]*?<main id="catalog"/);
  assert.match(catalog, /id="catalog-search"/);
  assert.match(catalog, /id="catalog-filter-toggle"/);
  assert.match(catalog, /id="catalog-filter-panel"[^>]*role="dialog"[^>]*hidden/);
  assert.match(catalog, /id="catalog-category-options"/);
  assert.match(catalog, /id="catalog-language-options"/);
  assert.match(catalog, /id="catalog-dynasty"/);
  assert.match(catalog, /id="catalog-sort"/);
  for (const removed of [
    'catalog-count', 'catalog-grid-view', 'catalog-list-view',
    'catalog-sidebar-count', 'catalog-book-details',
  ]) {
    assert.doesNotMatch(catalog, new RegExp(`id="${removed}"|class="${removed}`));
  }
  assert.match(sharedCss, /:is\(\.books, \.catalog-grid\)\s*\{[^}]*grid-template-columns:\s*repeat\(4/s);
  assert.match(css, /\.catalog-filter-panel\s*\{[^}]*position:\s*absolute/s);
  assert.match(css, /\.catalog-tools\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0/s);
  assert.match(css, /\.catalog-tools\s*\{[^}]*margin:\s*0 0 var\(--ui-section-gap\);[^}]*padding:\s*0;/s);
  assert.match(css, /\.catalog-feedback:not\(:has\(#catalog-status:not\(:empty\), #catalog-retry:not\(\[hidden\]\)\)\)\s*\{[^}]*display:\s*none/s);
  assert.match(css, /\.catalog-cover-actions\s*\{[^}]*position:\s*absolute;[^}]*top:\s*calc\(100% \+ 8px\)/s);
  assert.match(css, /\.catalog-cover-actions\[data-placement="above"\]\s*\{[^}]*bottom:\s*calc\(100% \+ 8px\)/s);
  assert.match(script, /menuRect\.bottom > visibleBottom - 8[\s\S]*?setAttribute\('data-placement', 'above'\)/);
  assert.match(sharedCss, /\.book-cover img\s*\{[^}]*object-fit:\s*cover[^}]*background:\s*var\(--cover-color/s);
  assert.match(sharedCss, /\.book-cover\[data-cover-fit="contain"\] img\s*\{[^}]*object-fit:\s*contain/s);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.catalog-filter-panel\s*\{[^}]*position:\s*fixed;[^}]*bottom:\s*0/s);
  assert.match(sharedCss, /@media \(max-width: 760px\)[\s\S]*grid-template-columns:\s*repeat\(2/s);
  assert.match(sharedCss, /prefers-reduced-motion/);
  assert.doesNotMatch(css, /catalog-book-details|catalog-cover-action\s*\{[^}]*border-radius:\s*50%/);
});

for (const mobile of [false, true]) {
  test(`installed ${mobile ? 'mobile' : 'desktop'} catalog downloads once, retries and opens the local copy`, async () => {
    const source = { ...book('online', '远方', { cover: true }), publicReadable: true,
      coverUrl: 'https://example.org/cover.png', fileUrl: 'https://example.org/file.epub' };
    const run = harness([source], [], { publicPreview: mobile, publicConfig: mobile ? { mobileInstall: true, guestReading: true } : null });
    const opened = [];
    const local = { id: source.id, title: source.title, progress: .3 };
    let downloads = 0;
    const controller = createCatalogController({
      root: run.root,
      request: async (url, options) => {
        if (url === '/api/catalog') return { online: true, books: [source] };
        if (url === '/api/catalog/online/add') {
          assert.equal(options.method, 'POST');
          if (++downloads === 1) throw new Error('下载失败');
          return { book: local };
        }
        return run.request(url, options);
      },
      onOpenBook: record => opened.push(record),
    });
    await controller.load();
    const row = () => run.elements.get('#catalog-books').children[0];
    const add = () => descendants(row(), 'catalog-cover-band-add')[0];
    assert.equal(downloads, 0);
    assert.match(coverIn(row()).attributes['aria-label'], /加入书架并阅读/);
    assert.equal(coverIn(row()).children.find(child => child.tagName === 'IMG').referrerPolicy, 'no-referrer');
    await add().click();
    assert.match(run.elements.get('#catalog-status').textContent, /下载失败/);
    assert.equal(add().disabled, false);
    assert.equal(add().textContent, '重试下载');
    const opening = coverIn(row()).click();
    assert.equal(add().disabled, true);
    await opening;
    assert.equal(downloads, 2);
    assert.equal(add(), undefined);
    assert.deepEqual(opened, [local]);
    await coverIn(row()).click();
    assert.deepEqual(opened, [local, local]);
    assert.equal(downloads, 2);
  });
}

test('leaving an installed catalog during a download never opens the reader later', async () => {
  const run = harness([book('title', '标题')]);
  const opened = [];
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const controller = createCatalogController({
    root: run.root,
    request: async url => url.endsWith('/add') ? pending : url === '/api/catalog'
      ? { online: true, ...await run.request(url) } : run.request(url),
    onOpenBook: record => opened.push(record),
  });
  await controller.load();
  const opening = coverIn(run.elements.get('#catalog-books').children[0]).click();
  controller.closeOverlays();
  finish({ book: { id: 'title' } });
  await opening;
  assert.deepEqual(opened, []);
});

test('members-only results update when a pending online download finishes', async () => {
  const source = book('title', '标题');
  const run = harness([source]);
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const controller = createCatalogController({
    root: run.root,
    request: async url => url.endsWith('/add') ? pending : url === '/api/catalog'
      ? { online: true, ...await run.request(url) } : run.request(url),
  });
  await controller.load();
  const grid = run.elements.get('#catalog-books');
  const results = run.elements.get('#catalog-results');
  const adding = descendants(grid, 'catalog-cover-band-add')[0].click();
  run.elements.get('#catalog-members').fire('click');
  assert.equal(results.textContent, '0 / 1 本');
  finish({ book: source });
  await adding;
  assert.equal(results.textContent, '1 本');
  assert.equal(grid.children[0].dataset.member, 'true');
});
