import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  bookRemovalActionLabel,
  bookRemovalDescription,
  coverFitFor,
  createShelfBookActionMenu,
  createShelfBookRemovalDialog,
  renderShelfBooks,
  shelfColor,
  shelfProgressLabel,
  visibleBookAuthor,
} from '../app/shelf.js';

function element(tag) {
  return interactiveElement(tag);
}

function interactiveElement(tag = 'div', doc = null) {
  const node = {
    tagName: tag.toUpperCase(),
    ownerDocument: doc,
    children: [],
    dataset: {},
    attributes: {},
    listeners: new Map(),
    style: {
      properties: {},
      priorities: {},
      setProperty(name, value, priority = '') {
        this.properties[name] = value;
        this.priorities[name] = priority;
      },
    },
    className: '',
    textContent: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    open: false,
    focused: false,
    append(...items) {
      for (const item of items) item.parentElement = node;
      node.children.push(...items);
    },
    replaceChildren(...items) { node.children = items; },
    setAttribute(name, value) { node.attributes[name] = String(value); },
    removeAttribute(name) { delete node.attributes[name]; },
    addEventListener(type, listener) { node.listeners.set(type, listener); },
    removeEventListener(type) { node.listeners.delete(type); },
    fire(type, event = {}) {
      let prevented = false;
      const value = {
        target: node,
        ...event,
        preventDefault() { prevented = true; },
      };
      node.listeners.get(type)?.(value);
      return { event: value, prevented };
    },
    contains(target) {
      return target === node || node.children.some(child => child.contains?.(target));
    },
    focus() {
      if (node.ownerDocument) node.ownerDocument.activeElement = node;
      node.focused = true;
    },
    getBoundingClientRect() {
      return node.rect || { left: 20, right: 60, top: 20, bottom: 80, width: 40, height: 60 };
    },
  };
  return node;
}

function interactiveDocument() {
  const doc = {
    activeElement: null,
    listeners: new Map(),
    addEventListener(type, listener) { doc.listeners.set(type, listener); },
    removeEventListener(type) { doc.listeners.delete(type); },
    fire(type, event = {}) {
      let prevented = false;
      const value = {
        target: doc,
        ...event,
        preventDefault() { prevented = true; },
      };
      doc.listeners.get(type)?.(value);
      return { event: value, prevented };
    },
    createElement(tag) {
      const node = interactiveElement(tag, doc);
      return node;
    },
  };
  doc.defaultView = {
    innerWidth: 390,
    innerHeight: 700,
    listeners: new Map(),
    addEventListener(type, listener) { this.listeners.set(type, listener); },
    removeEventListener(type) { this.listeners.delete(type); },
    fire(type, event = {}) { this.listeners.get(type)?.({ target: doc, ...event }); },
  };
  return doc;
}

function actionMenuHarness() {
  const doc = interactiveDocument();
  const menu = interactiveElement('div', doc);
  menu.hidden = true;
  const settingsItem = interactiveElement('button', doc);
  const removeItem = interactiveElement('button', doc);
  menu.append(settingsItem, removeItem);
  const settings = [];
  const removals = [];
  const actions = createShelfBookActionMenu({
    menu,
    settingsItem,
    removeItem,
    onSettings: book => settings.push(book.title),
    onRemove: book => removals.push(book.title),
  });
  return { doc, menu, settingsItem, removeItem, settings, removals, actions };
}

function removalDialogHarness(remove) {
  const doc = interactiveDocument();
  const dialog = interactiveElement('dialog', doc);
  dialog.showModal = () => {
    dialog.returnFocus = doc.activeElement;
    dialog.open = true;
  };
  dialog.close = () => {
    if (!dialog.open) return;
    dialog.open = false;
    dialog.fire('close');
    dialog.returnFocus?.focus();
  };
  const title = interactiveElement('h2', doc);
  const bookName = interactiveElement('p', doc);
  const description = interactiveElement('p', doc);
  const status = interactiveElement('p', doc);
  const cancel = interactiveElement('button', doc);
  const confirm = interactiveElement('button', doc);
  const removed = [];
  const controller = createShelfBookRemovalDialog({
    dialog,
    title,
    bookName,
    description,
    status,
    cancel,
    confirm,
    remove,
    onRemoved: (book, result) => removed.push({ book, result }),
  });
  return {
    doc, dialog, title, bookName, description, status, cancel, confirm, removed, controller,
  };
}

test('shelf renders one cover per book and opens settings from the cover menu gesture', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const opened = [];
    const configured = [];
    const books = [{ id: 'first', title: '很长的中文书名', author: '作者' }, { id: 'sample', title: '样书', author: '' }];
    const rows = renderShelfBooks(books, {
      openBook: book => opened.push(book.id),
      openBookSettings: book => configured.push(book.id),
      openImport() {},
    });
    assert.equal(shelfColor('first'), shelfColor('first'));
    assert.match(rows[0].children[0].attributes['aria-label'], /很长的中文书名，作者/);
    assert.equal(rows[0].children[0].attributes['aria-haspopup'], 'menu');
    assert.equal(rows[0].children.length, 1);
    assert.equal(rows[1].children[0].children[0].children.length, 1);
    rows[0].children[0].fire('contextmenu');
    assert.deepEqual(configured, ['first']);
    assert.deepEqual(opened, []);
    rows[0].children[0].onclick();
    assert.deepEqual(opened, ['first']);
    assert.equal(rows[1].children[0].attributes['aria-haspopup'], undefined);
  } finally { globalThis.document = previous; }
});

test('default cover color follows book identity across shelf reordering', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const books = Array.from({ length: 5 }, (_, index) => ({ id: `book-${index}`, title: `书${index}` }));
    const options = { openBook() {}, openBookSettings() {}, openImport() {} };
    const colors = rows => rows.map(row => row.children[0].style.properties['--cover-color']);
    assert.deepEqual(colors(renderShelfBooks(books, options)), books.map(book => shelfColor(book.id)));
    assert.deepEqual(colors(renderShelfBooks(books, options)), colors(renderShelfBooks(books.toReversed(), options)).reverse());
  } finally {
    globalThis.document = previous;
  }
});

test('empty shelf offers import', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    let imported = false;
    const rows = renderShelfBooks([], { openImport: () => { imported = true; } });
    rows[0].children[0].onclick();
    assert.equal(imported, true);
  } finally { globalThis.document = previous; }
});

test('a filtered empty shelf explains the result and can clear filters', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    let reset = 0;
    const rows = renderShelfBooks([], {
      emptyMessage: '没有找到符合条件的书籍。',
      onClearFilters: () => { reset++; },
    });
    assert.match(rows[0].className, /shelf-filter-empty-row/);
    assert.equal(rows[0].children[0].children[0].textContent, '没有找到符合条件的书籍。');
    rows[0].children[0].children[1].onclick();
    assert.equal(reset, 1);
  } finally { globalThis.document = previous; }
});

test('book covers contain the title, author and progress', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const [row] = renderShelfBooks([{
      id: 'progress', title: '进度测试', author: '作者', progress: 0.42,
    }], { openBook() {}, openBookSettings() {}, openImport() {} });
    assert.equal(row.children.length, 1);
    const copy = row.children[0].children[0];
    assert.equal(copy.children[0].className, 'book-name');
    assert.equal(copy.children[0].textContent, '进度测试');
    assert.equal(copy.children[1].className, 'book-cover-author');
    assert.equal(copy.children[1].textContent, '作者');
    const band = row.children[0].children[1];
    assert.equal(band.className, 'book-cover-band');
    assert.equal(band.children[0].children[1].textContent, '已读 42%');
    assert.match(row.children[0].attributes['aria-label'], /进度测试，作者，42%/);
    assert.equal(shelfProgressLabel(0), '尚未阅读');
    assert.equal(shelfProgressLabel(0.004), '0%');
    assert.equal(shelfProgressLabel(0.995), '已读完');
    assert.equal(shelfProgressLabel(null), '尚未阅读');
  } finally { globalThis.document = previous; }
});

test('a shelf with one book renders a single cover', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const rows = renderShelfBooks([{ id: 'one', title: '唯一一本书', author: '作者' }], {
      openBook() {}, openBookSettings() {}, openImport() {},
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].className, 'shelf-book');
    assert.equal(rows[0].children.length, 1);
  } finally { globalThis.document = previous; }
});

test('shelf covers show verified whale reading coverage separately from personal progress', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const options = { openBook() {}, openBookSettings() {}, openImport() {} };
    const book = { id: 'red-chamber', title: '红楼梦', progress: 0.42 };
    const cases = [
      [{ coveredPages: 99, totalPages: 600 }, '鲸鱼解读约 17%'],
      [{ coveredPages: 1, totalPages: 600 }, '鲸鱼解读不足 1%'],
      [{ coveredPages: 599, totalPages: 600 }, '鲸鱼解读约 99%'],
      [{ coveredPages: 600, totalPages: 600 }, '鲸鱼解读约 100%'],
      [{ coveredPages: 0, totalPages: 600 }, undefined],
      [{ coveredPages: 601, totalPages: 600 }, undefined],
      [undefined, undefined],
    ];
    for (const [whaleReadingCoverage, expected] of cases) {
      const [row] = renderShelfBooks([{ ...book, whaleReadingCoverage }], options);
      assert.equal(row.children.length, 1);
      const [cover] = row.children;
      const band = cover.children.find(child => child.className === 'book-cover-band');
      const badge = band.children.find(child => child.className === 'book-cover-coverage');
      assert.equal(badge?.textContent, expected);
      assert.equal(band.children.at(-1).children[1].textContent, '已读 42%');
      if (expected) assert.ok(cover.attributes['aria-label'].includes(expected));
    }
  } finally { globalThis.document = previous; }
});

test('guest shelf keeps the onboarding cover target and offers continued reading after saving', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const guest = { id: 'red-chamber', title: '红楼梦', author: '曹雪芹', guestBook: true };
    const opened = [];
    const options = { openBook: value => opened.push(value), bookActions: { close() {} } };
    const [fresh] = renderShelfBooks([guest], options);
    const [cover] = fresh.children;
    assert.equal(cover.dataset.bookId, guest.id);
    assert.equal(cover.dataset.shelfActionsFor, undefined);
    assert.match(cover.attributes['aria-label'], /尚未阅读。阅读/);
    assert.ok(cover.children.every(child => child.className !== 'book-cover-band'));
    cover.onclick();
    assert.deepEqual(opened, [guest]);

    const previousPosition = { ...guest, location: 'epubcfi(/6/8)', progress: 0.12 };
    const [started] = renderShelfBooks([previousPosition], options);
    assert.equal(started.children[0].children.at(-1).children[0].children[1].textContent, '已读 12%');
    assert.match(started.children[0].attributes['aria-label'], /继续阅读 · 12%/);
    started.children[0].onclick();
    assert.equal(opened.at(-1).location, previousPosition.location);
  } finally { globalThis.document = previous; }
});

test('shelf cover keeps an English original image and has a Chinese title and introduction in its band', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const [row] = renderShelfBooks([{
      id: 'cities', title: 'A Tale of Two Cities', author: 'Charles Dickens',
      catalogCover: { url: './covers/cities.jpg' },
      englishOriginal: { title: '双城记', description: '法国大革命与两座城' },
    }], { openBook() {} });
    const [cover] = row.children;
    const [fallback, image, band] = cover.children;
    assert.equal(fallback.children[0].textContent, '双城记');
    assert.equal(image.src, './covers/cities.jpg');
    assert.equal(band.children[0].children[0].textContent, '双城记');
    assert.equal(band.children[0].children[1].textContent, '英文原著');
    assert.equal(band.children[1].textContent, '法国大革命与两座城');
    assert.match(cover.attributes['aria-label'], /双城记，Charles Dickens，英文原著，法国大革命与两座城/);
  } finally { globalThis.document = previous; }
});

test('books without a cover source render the shared fallback', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const [row] = renderShelfBooks([{
      id: 'text-only', title: '只显示文字', author: '作者', progress: 0.2,
    }], { openBook() {}, openBookSettings() {}, openImport() {} });
    const descendants = [];
    const visit = node => {
      descendants.push(node);
      for (const child of node.children) visit(child);
    };
    visit(row);
    assert.equal(descendants.some(node => node.tagName === 'IMG'), false);
    assert.equal(row.children[0].className.includes('book-cover'), true);
  } finally {
    globalThis.document = previous;
  }
  assert.equal(coverFitFor(256, 360), 'cover');
  assert.equal(coverFitFor(500, 500), 'cover');
  assert.equal(coverFitFor(1600, 900), 'contain');
  assert.equal(coverFitFor(0, 0), 'cover');
});

test('shelf brand uses Joyfin while legacy sample authors display the Chinese name', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
  assert.equal((html.match(/<strong class="brand-name">鱼悦读 · Joyfin<\/strong>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /Inkfin|brand-slogan|会书中之意，懂读书之人/);
  assert.equal(visibleBookAuthor('Inkfin 鱼悦读'), '鱼悦读');
});

test('book action menus distinguish imported and catalog books and omit sample books', () => {
  const previous = globalThis.document;
  const run = actionMenuHarness();
  globalThis.document = run.doc;
  try {
    const opened = [];
    const rows = renderShelfBooks([
      { id: 'imported', title: '本机书', bookSource: 'imported' },
      { id: 'catalog', title: '书城书', bookSource: 'catalog' },
      { id: 'sample', title: '样书', bookSource: 'sample' },
    ], {
      openBook: book => opened.push(book.id),
      openBookSettings() {},
      bookActions: run.actions,
    });

    assert.equal(rows[2].children.length, 1);
    const importedTrigger = rows[0].children[0];
    assert.equal(importedTrigger.attributes['aria-haspopup'], 'menu');
    assert.equal(importedTrigger.attributes['aria-expanded'], 'false');
    importedTrigger.fire('contextmenu');
    assert.equal(run.menu.hidden, false);
    assert.equal(importedTrigger.attributes['aria-expanded'], 'true');
    assert.equal(run.removeItem.textContent, '删除书籍');
    assert.equal(bookRemovalActionLabel({ bookSource: 'imported' }), '删除书籍');
    assert.match(bookRemovalDescription({ bookSource: 'imported' }), /本机永久删除.*无法恢复/);
    assert.deepEqual(opened, []);

    run.actions.close({ restoreFocus: true });
    const catalogTrigger = rows[1].children[0];
    catalogTrigger.fire('contextmenu');
    assert.equal(run.menu.hidden, false);
    assert.equal(run.removeItem.textContent, '移出书架');
    assert.equal(bookRemovalActionLabel({ bookSource: 'catalog' }), '移出书架');
    assert.match(bookRemovalDescription({ bookSource: 'catalog' }), /仍可在书城找到.*阅读进度、笔记和设置/);
    assert.deepEqual(opened, []);
  } finally {
    globalThis.document = previous;
  }
});

test('book action menu supports keyboard navigation and restores focus on Escape and outside click', () => {
  const run = actionMenuHarness();
  const imported = { id: 'imported', title: '本机书', bookSource: 'imported' };
  const trigger = interactiveElement('button', run.doc);
  trigger.rect = { left: 330, right: 370, top: 90, bottom: 120, width: 40, height: 30 };
  trigger.setAttribute('aria-expanded', 'false');

  run.actions.open(imported, trigger);
  assert.equal(run.menu.hidden, false);
  assert.equal(run.doc.activeElement, run.settingsItem);
  assert.ok(parseFloat(run.menu.style.left) >= 8);
  assert.ok(parseFloat(run.menu.style.left) + parseFloat(run.menu.style.width) <= 390 - 8);

  let key = run.doc.fire('keydown', { key: 'ArrowDown', target: run.settingsItem });
  assert.equal(run.doc.activeElement, run.removeItem);
  assert.equal(key.prevented, true);
  key = run.doc.fire('keydown', { key: 'Escape', target: run.removeItem });
  assert.equal(run.menu.hidden, true);
  assert.equal(trigger.attributes['aria-expanded'], 'false');
  assert.equal(run.doc.activeElement, trigger);
  assert.equal(key.prevented, true);

  run.actions.open(imported, trigger);
  const outside = interactiveElement('button', run.doc);
  run.doc.fire('click', { target: outside });
  assert.equal(run.menu.hidden, true);
  assert.equal(run.doc.activeElement, trigger);
});

test('shelf cover long press opens actions, cancels on movement and suppresses the following click', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const opened = [];
    const menuOpens = [];
    const [row] = renderShelfBooks([{
      id: 'press', title: '长按测试', author: '作者', bookSource: 'imported',
    }], {
      openBook: book => opened.push(book.id),
      bookActions: {
        close() {},
        open: (_book, trigger) => menuOpens.push(trigger),
      },
      openImport() {},
    });
    const cover = row.children[0];

    cover.fire('pointerdown', { pointerType: 'touch', button: 0, clientX: 12, clientY: 18 });
    t.mock.timers.tick(500);
    assert.deepEqual(menuOpens, [cover]);
    cover.onclick({ preventDefault() {} });
    assert.deepEqual(opened, []);
    cover.fire('contextmenu');
    assert.equal(menuOpens.length, 1);

    cover.fire('pointerdown', { pointerType: 'touch', button: 0, clientX: 12, clientY: 18 });
    cover.fire('pointermove', { clientX: 30, clientY: 18 });
    t.mock.timers.tick(500);
    assert.equal(menuOpens.length, 1);

    t.mock.timers.tick(900);
    cover.fire('contextmenu');
    cover.fire('keydown', { key: 'F10', shiftKey: true, preventDefault() {} });
    assert.equal(menuOpens.length, 3);
  } finally {
    globalThis.document = previous;
  }
});

test('clicking a shelf cover closes an already open action menu before reading', () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    let closes = 0;
    const opened = [];
    const [row] = renderShelfBooks([{
      id: 'menu-click', title: '菜单后阅读', author: '作者', bookSource: 'imported',
    }], {
      openBook: book => opened.push(book.id),
      bookActions: {
        close() { closes++; },
        open() {},
      },
      openImport() {},
    });
    closes = 0;
    row.children[0].onclick({ preventDefault() {} });
    assert.equal(closes, 1);
    assert.deepEqual(opened, ['menu-click']);
  } finally {
    globalThis.document = previous;
  }
});

test('book removal dialog uses source-specific copy and disables actions during success', async () => {
  for (const [source, label, progress] of [
    ['imported', '删除书籍', '正在删除书籍…'],
    ['catalog', '移出书架', '正在移出书架…'],
  ]) {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const result = { deleted: { id: source, title: source, bookSource: source } };
    const run = removalDialogHarness(() => pending);
    const opener = interactiveElement('button', run.doc);
    run.doc.activeElement = opener;
    const book = { id: source, title: source === 'catalog' ? '书城书' : '本机书', bookSource: source };

    run.controller.open(book);
    assert.equal(run.dialog.open, true);
    assert.equal(run.title.textContent, `${label}？`);
    assert.equal(run.bookName.textContent, `《${book.title}》`);
    assert.match(run.description.textContent, source === 'catalog' ? /仍可在书城找到/ : /本机永久删除/);
    assert.equal(run.confirm.textContent, label);
    assert.equal(run.doc.activeElement, run.cancel);

    const saving = run.controller.submit();
    assert.equal(run.cancel.disabled, true);
    assert.equal(run.confirm.disabled, true);
    assert.equal(run.confirm.textContent, progress);
    assert.equal(run.dialog.attributes['aria-busy'], 'true');
    finish(result);
    await saving;

    assert.equal(run.dialog.open, false);
    assert.equal(run.removed.length, 1);
    assert.equal(run.removed[0].book, book);
    assert.equal(run.removed[0].result, result);
    assert.equal(run.doc.activeElement, opener);
  }
});

test('book removal failures restore both actions and allow retry', async () => {
  let attempts = 0;
  const run = removalDialogHarness(async book => {
    attempts++;
    if (attempts === 1) throw Object.assign(new Error('服务暂不可用'), { status: 500 });
    return { deleted: { id: book.id, title: book.title, bookSource: book.bookSource } };
  });
  const book = { id: 'imported', title: '本机书', bookSource: 'imported' };

  run.controller.open(book);
  await run.controller.submit();
  assert.equal(run.dialog.open, true);
  assert.equal(run.cancel.disabled, false);
  assert.equal(run.confirm.disabled, false);
  assert.equal(run.confirm.textContent, '删除书籍');
  assert.equal(run.status.dataset.error, 'true');
  assert.equal(run.status.textContent, '删除书籍失败：服务暂不可用。');

  await run.controller.submit();
  assert.equal(attempts, 2);
  assert.equal(run.dialog.open, false);
  assert.equal(run.removed.length, 1);
});

test('book removal reports a network failure in Chinese and remains retryable', async () => {
  let attempts = 0;
  const run = removalDialogHarness(async book => {
    attempts++;
    if (attempts === 1) throw new TypeError('Failed to fetch');
    return { deleted: { id: book.id, title: book.title, bookSource: book.bookSource } };
  });
  const book = { id: 'imported', title: '本机书', bookSource: 'imported' };

  run.controller.open(book);
  await run.controller.submit();
  assert.equal(run.dialog.open, true);
  assert.equal(run.cancel.disabled, false);
  assert.equal(run.confirm.disabled, false);
  assert.equal(run.status.textContent, '删除书籍失败：无法连接服务，请重试。');
  assert.doesNotMatch(run.status.textContent, /Failed to fetch/);

  await run.controller.submit();
  assert.equal(attempts, 2);
  assert.equal(run.dialog.open, false);
  assert.equal(run.removed.length, 1);
});

test('reader reconciles already-deleted and response-lost removals without leaving a stale card', async () => {
  const source = await readFile(new URL('../app/reader.js', import.meta.url), 'utf8');
  const code = source.slice(
    source.indexOf('async function removeShelfBook('),
    source.indexOf('async function shelfBookRemoved('),
  );
  const book = { id: 'book', title: '本机书', bookSource: 'imported' };

  const stale = {
    api: async (path, options) => {
      if (options.method === 'DELETE') {
        throw Object.assign(new Error('书籍未找到。'), { status: 404 });
      }
      return [book];
    },
    AbortSignal,
  };
  runInNewContext(code, stale);
  await assert.rejects(stale.removeShelfBook(book), {
    status: 409,
    message: '书架状态已变化，请刷新后重试。',
  });

  const missing = {
    api: async (path, options) => {
      if (options.method === 'DELETE') {
        throw Object.assign(new Error('书籍未找到。'), { status: 404 });
      }
      return [];
    },
    AbortSignal,
  };
  runInNewContext(code, missing);
  assert.equal(JSON.stringify(await missing.removeShelfBook(book)), JSON.stringify({
    deleted: { id: 'book', title: '本机书', bookSource: 'imported' },
  }));

  const calls = [];
  const lostResponse = {
    api: async (path, options) => {
      calls.push({ path, method: options.method });
      if (String(path).includes('/api/books/book')) {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      }
      return [];
    },
    AbortSignal,
  };
  runInNewContext(code, lostResponse);
  assert.equal(JSON.stringify(await lostResponse.removeShelfBook(book)), JSON.stringify({
    deleted: { id: 'book', title: '本机书', bookSource: 'imported' },
  }));
  assert.deepEqual(calls, [
    { path: '/api/books/book', method: 'DELETE' },
    { path: '/api/books', method: undefined },
  ]);
});

test('reader wires the delete request and updates the shelf without a page reload', async () => {
  const [reader, html] = await Promise.all([
    readFile(new URL('../app/reader.js', import.meta.url), 'utf8'),
    readFile(new URL('../app/index.html', import.meta.url), 'utf8'),
  ]);
  assert.match(reader, /api\(`\/api\/books\/\$\{encodeURIComponent\(book\.id\)\}`,\s*\{\s*method:\s*'DELETE'/);
  assert.match(reader, /shelfBooks = shelfBooks\.filter\(item => item\.id !== book\.id\);\s*renderShelf\(\);\s*await shelfCovers\.remove\(book\.id\);/);
  assert.match(reader, /status\.tabIndex = -1;\s*status\.focus\(\{ preventScroll: true \}\);/);
  assert.doesNotMatch(reader, /window\.confirm\s*\(/);
  assert.match(html, /<div id="shelf-book-actions"[^>]*role="menu"[^>]*hidden>/);
  assert.match(html, /id="shelf-book-settings-action"[^>]*role="menuitem"/);
  assert.match(html, /id="shelf-book-remove-action"[^>]*role="menuitem"/);
  assert.match(html, /<dialog id="shelf-book-remove-dialog"[^>]*aria-describedby="shelf-book-remove-book shelf-book-remove-description"/);
});

test('shelf removes the floating page while keeping header and My import actions reachable', async () => {
  const reader = await readFile(new URL('../app/reader.js', import.meta.url), 'utf8');
  assert.doesNotMatch(reader, /initPageWorkspace|pageWorkspace|mobile-room-nav|openCatalogSearch/);
  assert.match(reader, /initShelfImportMenu/);
  assert.match(reader, /openImport:\s*\(\)\s*=>\s*\$\('file'\)\.click\(\)/);
  assert.match(reader, /\$\('import'\)\.onclick\s*=\s*openFileImport/);
  assert.match(reader, /\$\('shelf-import-file'\)\.onclick\s*=\s*openFileImport/);
  assert.match(reader, /\$\('import-article'\)\.onclick\s*=\s*openArticleImport/);
  assert.match(reader, /\$\('shelf-import-article'\)\.onclick\s*=\s*openArticleImport/);
});
