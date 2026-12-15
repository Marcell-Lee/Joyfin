import { renderBookCover, renderBookCoverBand, visibleBookAuthor, whaleReadingLabel } from './shelf.js';

const catalogCollator = new Intl.Collator('zh-CN', { sensitivity: 'base' });
const categoryOrder = ['文学', '历史与地理', '经学与哲学', '科技与医药', '兵学与政论', '宗教', '其他'];
const dynastyOrder = ['先秦', '秦', '汉', '三国', '晋', '南北朝', '隋', '唐', '五代', '宋', '辽', '金', '元', '明', '清'];
const sortValues = new Set(['popular', 'title', 'title-desc', 'author', 'category', 'dynasty']);
const languageOptions = [
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' },
];

function normalizeSearch(value) {
  return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
}

function authorsOf(book) {
  if (Array.isArray(book.authors)) return book.authors.map(value => String(value).trim()).filter(Boolean);
  if (typeof book.author === 'string') return [book.author.trim()].filter(Boolean);
  return [];
}

function categoryOf(book) {
  return String(book.category || '').trim() || '其他';
}

function dynastyOf(book) {
  return String(book.dynasty || '').trim();
}

function languageOf(book) {
  return String(book.language || book.languages?.[0] || '').trim();
}

function searchableText(book) {
  return [
    book.title,
    book.englishOriginal?.title,
    ...authorsOf(book),
    ...(Array.isArray(book.aliases) ? book.aliases : []),
  ].map(normalizeSearch).join('\n');
}

function displayAuthor(book) {
  return authorsOf(book).map(visibleBookAuthor).filter(Boolean).join('、');
}

function orderedValues(values, preferred = []) {
  const present = new Set(values.map(value => String(value ?? '').trim()).filter(Boolean));
  return [
    ...preferred.filter(value => present.has(value)),
    ...[...present].filter(value => !preferred.includes(value)).sort(catalogCollator.compare),
  ];
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.error || '请求失败，请重试。'), {
      status: response.status,
      payload,
    });
  }
  return payload;
}

export function createCatalogController({
  root,
  request = requestJson,
  onOpenBook = () => {},
  onAdded = () => {},
  scrollElement = null,
  onOverlayChange = () => {},
} = {}) {
  if (!root) throw new Error('Catalog root is required');
  const documentFor = root.ownerDocument || document;
  const workspace = root.closest?.('.app-workspace');
  const publicPreview =
    documentFor.querySelector?.('meta[name="easy2read-mode"]')?.content === 'public-preview';
  const guestCatalog = publicPreview && documentFor.defaultView?.EASY2READ_PUBLIC_CONFIG?.guestReading === true;
  const addText = (parent, tag, className, text) => {
    const element = documentFor.createElement(tag);
    element.className = className;
    element.textContent = text;
    parent.append(element);
    return element;
  };
  const $ = id => root.querySelector('#' + id);
  const elements = {
    search: $('catalog-search'),
    results: $('catalog-results'),
    quickCategories: $('catalog-quick-categories'),
    members: $('catalog-members'),
    categoryOptions: $('catalog-category-options'),
    languageOptions: $('catalog-language-options'),
    dynasty: $('catalog-dynasty'),
    activeFilters: $('catalog-active-filters'),
    clear: $('catalog-clear'),
    sort: $('catalog-sort'),
    filterToggle: $('catalog-filter-toggle'),
    filterPanel: $('catalog-filter-panel'),
    filterBackdrop: $('catalog-filter-backdrop'),
    filterClose: $('catalog-filter-close'),
    retry: $('catalog-retry'),
    status: $('catalog-status'),
    grid: $('catalog-books'),
  };
  for (const [name, element] of Object.entries(elements)) {
    if (!element) throw new Error(`Catalog element missing: ${name}`);
  }

  const scrollSurface = scrollElement || root.closest?.('.app-page-view') || root;
  let savedSort;
  try {
    savedSort = documentFor.defaultView?.localStorage?.getItem('catalog-sort-v2');
  } catch {}
  const state = {
    books: [],
    memberBooks: new Map(),
    membersOnly: false,
    query: '',
    category: '',
    language: '',
    dynasty: '',
    sort: sortValues.has(savedSort) ? savedSort : 'popular',
    phase: 'idle',
    message: '',
    loadToken: 0,
    composing: false,
    openActionsId: null,
    addingIds: new Set(),
    failedDownloads: new Set(),
    online: false,
    openToken: 0,
  };
  const actionRows = new Map();

  function setStatus(message, { error = false } = {}) {
    state.message = message;
    elements.status.textContent = message;
    elements.status.dataset.state = error ? 'error' : message ? 'status' : '';
  }

  function memberFor(book) {
    return state.memberBooks.get(book.id) || null;
  }

  function fillSelect(select, label, values) {
    const previous = select.value;
    const all = documentFor.createElement('option');
    all.value = '';
    all.textContent = label;
    select.replaceChildren(all, ...values.map(value => {
      const option = documentFor.createElement('option');
      option.value = value;
      option.textContent = value;
      return option;
    }));
    select.value = values.includes(previous) ? previous : '';
  }

  function choiceButton({ value, label, count, selected, onSelect }) {
    const button = documentFor.createElement('button');
    button.type = 'button';
    button.className = 'catalog-choice';
    button.dataset.value = value;
    button.setAttribute('aria-pressed', String(selected));
    const text = documentFor.createElement('span');
    text.textContent = label;
    const badge = documentFor.createElement('small');
    badge.textContent = String(count);
    button.append(text, badge);
    button.onclick = () => onSelect(value);
    return button;
  }

  function renderChoices(container, allLabel, options, selected, onSelect, countFor) {
    container.replaceChildren(
      choiceButton({
        value: '', label: allLabel, count: state.books.length, selected: selected === '', onSelect,
      }),
      ...options.map(value => choiceButton({
        value, label: value, count: countFor(value), selected: selected === value, onSelect,
      })),
    );
  }

  function renderLanguageChoices() {
    elements.languageOptions.replaceChildren(
      choiceButton({
        value: '', label: '全部', count: state.books.length, selected: state.language === '',
        onSelect: setLanguage,
      }),
      ...languageOptions.map(({ value, label }) => choiceButton({
        value,
        label,
        count: state.books.filter(book => languageOf(book) === value).length,
        selected: state.language === value,
        onSelect: setLanguage,
      })),
    );
  }

  function updateChoiceSelection(container, value) {
    for (const button of container.children) {
      button.setAttribute('aria-pressed', String(button.dataset.value === value));
    }
  }

  function syncCategorySelection() {
    updateChoiceSelection(elements.categoryOptions, state.category);
    const strip = elements.quickCategories;
    updateChoiceSelection(strip, state.category);
    // Show the choice made inside the advanced panel without moving the page.
    const selected = [...strip.children].find(button => button.dataset.value === state.category);
    if (!selected || !strip.clientWidth) return;
    if (selected.offsetLeft < strip.scrollLeft) strip.scrollLeft = selected.offsetLeft;
    const end = selected.offsetLeft + selected.offsetWidth;
    if (end > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = end - strip.clientWidth;
  }

  function syncFilters() {
    const categories = orderedValues(state.books.map(categoryOf), categoryOrder);
    if (!categories.includes(state.category)) state.category = '';
    elements.quickCategories.replaceChildren(...['', ...categories].map(value => {
      const button = documentFor.createElement('button');
      button.type = 'button';
      button.textContent = value || '全部';
      button.dataset.value = value;
      button.onclick = () => setCategory(value);
      return button;
    }));
    renderChoices(
      elements.categoryOptions,
      '全部',
      categories,
      state.category,
      setCategory,
      value => state.books.filter(book => categoryOf(book) === value).length,
    );
    syncCategorySelection();
    if (!languageOptions.some(option => option.value === state.language)) state.language = '';
    renderLanguageChoices();
    fillSelect(elements.dynasty, '全部时代', orderedValues(state.books.map(dynastyOf), dynastyOrder));
    state.dynasty = elements.dynasty.value;
  }

  function compareMetric(left, right, read, preferred = []) {
    const leftValue = read(left);
    const rightValue = read(right);
    if (!leftValue && rightValue) return 1;
    if (leftValue && !rightValue) return -1;
    if (!leftValue && !rightValue) return 0;
    if (preferred.length) {
      const leftIndex = preferred.indexOf(leftValue);
      const rightIndex = preferred.indexOf(rightValue);
      if (leftIndex !== rightIndex) {
        if (leftIndex < 0) return 1;
        if (rightIndex < 0) return -1;
        return leftIndex - rightIndex;
      }
    }
    return catalogCollator.compare(leftValue, rightValue);
  }

  function sortBooks(books) {
    return books.sort((left, right) => {
      const title = catalogCollator.compare(left.title || '', right.title || '');
      if (state.sort === 'popular') {
        const leftRank = Number.isInteger(left.popularityRank) ? left.popularityRank : Infinity;
        const rightRank = Number.isInteger(right.popularityRank) ? right.popularityRank : Infinity;
        return leftRank - rightRank || title || catalogCollator.compare(left.id, right.id);
      }
      if (state.sort === 'title-desc') return -title || catalogCollator.compare(left.id, right.id);
      if (state.sort === 'author') {
        return compareMetric(left, right, book => authorsOf(book).join('、')) ||
          title || catalogCollator.compare(left.id, right.id);
      }
      if (state.sort === 'category') {
        return compareMetric(left, right, categoryOf, categoryOrder) || title ||
          catalogCollator.compare(left.id, right.id);
      }
      if (state.sort === 'dynasty') {
        return compareMetric(left, right, dynastyOf, dynastyOrder) || title ||
          catalogCollator.compare(left.id, right.id);
      }
      return title || catalogCollator.compare(left.id, right.id);
    });
  }

  function filteredBooks() {
    const query = normalizeSearch(state.query);
    const books = state.books.filter(book => {
      if (state.membersOnly && !memberFor(book)) return false;
      if (query && !searchableText(book).includes(query)) return false;
      if (state.category && categoryOf(book) !== state.category) return false;
      if (state.language && languageOf(book) !== state.language) return false;
      if (state.dynasty && dynastyOf(book) !== state.dynasty) return false;
      return true;
    });
    return sortBooks(books);
  }

  function syncOpenActions() {
    for (const [bookId, { row, cover, menu }] of actionRows) {
      const open = state.openActionsId === bookId;
      if (open) {
        row.dataset.actions = 'open';
        menu.hidden = false;
        cover.setAttribute('aria-expanded', 'true');
      } else {
        delete row.dataset.actions;
        menu.hidden = true;
        cover.setAttribute('aria-expanded', 'false');
      }
    }
  }

  function openActions(bookId) {
    state.openActionsId = bookId;
    syncOpenActions();
    workspace?.setAttribute('data-cover-actions', '');
    const menu = actionRows.get(bookId)?.menu;
    if (menu && typeof menu.getBoundingClientRect === 'function') {
      menu.removeAttribute('data-placement');
      const menuRect = menu.getBoundingClientRect();
      const page = root.closest?.('.app-page');
      const pageRect = page?.getBoundingClientRect?.();
      const visibleBottom = Math.min(
        documentFor.defaultView?.innerHeight || menuRect.bottom,
        pageRect?.bottom || menuRect.bottom,
      );
      if (menuRect.bottom > visibleBottom - 8) menu.setAttribute('data-placement', 'above');
    }
    [...(menu?.querySelectorAll?.('button:not(:disabled)') || [])]
      .at(0)?.focus({ preventScroll: true });
  }

  function closeActions({ restoreFocus = false } = {}) {
    if (!state.openActionsId) return;
    const trigger = actionRows.get(state.openActionsId)?.cover;
    state.openActionsId = null;
    syncOpenActions();
    for (const { menu } of actionRows.values()) menu.removeAttribute('data-placement');
    workspace?.removeAttribute('data-cover-actions');
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }

  function toggleFilterPanel(opening = elements.filterPanel.hidden) {
    elements.filterPanel.hidden = !opening;
    elements.filterBackdrop.hidden = !opening;
    elements.filterToggle.setAttribute('aria-expanded', String(opening));
    root.dataset.filters = opening ? 'open' : 'closed';
    onOverlayChange(opening);
    if (opening) elements.filterClose.focus({ preventScroll: true });
  }

  function previewRecord(book, member) {
    return member ?? {
      ...book,
      author: authorsOf(book).join('；'),
      location: null,
      progress: 0,
      format: 'epub',
      formatVersion: book.formatVersion || null,
      mediaType: 'application/epub+zip',
      storageExt: 'epub',
      spoilerFree: true,
      catalogPreview: true,
      fileUrl: guestCatalog ? book.fileUrl : `/api/catalog/${book.id}/file`,
    };
  }

  function catalogState(book) {
    const member = memberFor(book);
    if (publicPreview) return { kind: 'public', member };
    if (book.availability && book.availability !== 'available') return { kind: 'unavailable', member };
    return { kind: member ? 'member' : 'preview', member };
  }

  function openBookFromCover(book) {
    const availability = catalogState(book);
    if (availability.kind === 'public') {
      setStatus('在线试读准备中。');
      return;
    }
    if (availability.kind === 'unavailable') {
      setStatus(`《${book.title}》暂不可用。`, { error: true });
      return;
    }
    onOpenBook(previewRecord(book, availability.member), snapshotState());
  }

  function bindCoverGestures(cover, book) {
    let press;
    let suppressClick = false;
    let ignoreContextMenu = false;
    let contextMenuTimer;
    cover.onclick = event => {
      if (suppressClick) {
        suppressClick = false;
        event?.preventDefault?.();
        return;
      }
      closeActions();
      openBookFromCover(book);
    };
    const cancelPress = () => {
      if (!press) return;
      clearTimeout(press.timer);
      press = undefined;
    };
    cover.addEventListener('pointerdown', event => {
      if (!['touch', 'pen'].includes(event.pointerType) || (event.button ?? 0) !== 0) return;
      cancelPress();
      press = {
        x: event.clientX,
        y: event.clientY,
        timer: setTimeout(() => {
          press = undefined;
          suppressClick = true;
          ignoreContextMenu = true;
          clearTimeout(contextMenuTimer);
          contextMenuTimer = setTimeout(() => { ignoreContextMenu = false; }, 900);
          openActions(book.id);
        }, 500),
      };
    });
    cover.addEventListener('pointermove', event => {
      if (!press) return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 10) return;
      cancelPress();
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      cover.addEventListener(type, cancelPress);
    }
    cover.addEventListener('contextmenu', event => {
      event.preventDefault();
      cancelPress();
      if (ignoreContextMenu) {
        ignoreContextMenu = false;
        clearTimeout(contextMenuTimer);
        return;
      }
      openActions(book.id);
    });
    cover.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        openActions(book.id);
        return;
      }
      if (!['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      openBookFromCover(book);
    });
  }

  async function openOnlineBook(book, trigger) {
    if (state.addingIds.has(book.id)) return;
    const token = ++state.openToken;
    const local = memberFor(book) || await addBookToShelf(book, trigger);
    if (local && token === state.openToken && !root.hidden) onOpenBook(local, snapshotState());
  }

  function makeCover(book, guestMember, status, coverage, unavailable) {
    const shell = documentFor.createElement('div');
    shell.className = 'catalog-cover-shell';
    const cover = documentFor.createElement(state.online || guestMember ? 'button' : 'div');
    cover.className = 'book-cover catalog-cover';
    cover.dataset.bookId = book.id;
    const author = displayAuthor(book);
    const english = book.englishOriginal;
    renderBookCover(documentFor, cover, {
      id: book.id,
      title: english?.title ?? book.title,
      author,
      url: book.coverAvailable ? book.coverUrl : null,
    });
    const identity = [english?.title ?? (book.title || '未命名'), author, english && '英文原著',
      english?.description, coverage, status].filter(Boolean).join('，');
    if (state.online) {
      cover.type = 'button';
      const action = memberFor(book) ? '阅读' : '加入书架并阅读';
      cover.disabled = unavailable;
      cover.setAttribute('aria-disabled', String(unavailable || state.addingIds.has(book.id)));
      cover.setAttribute('aria-label', unavailable ? identity : `${identity}。${action}`);
      cover.title = unavailable ? identity : action;
      cover.onclick = () => openOnlineBook(book, cover);
    } else if (guestMember) {
      cover.type = 'button';
      cover.setAttribute('aria-label', `${identity}。阅读`);
      cover.onclick = () => onOpenBook(guestMember, snapshotState());
    } else if (guestCatalog) {
      cover.setAttribute('role', 'img');
      cover.setAttribute('aria-label', identity);
    } else {
      cover.tabIndex = 0;
      cover.setAttribute('role', 'button');
      cover.setAttribute('aria-haspopup', 'menu');
      cover.setAttribute('aria-expanded', 'false');
      cover.setAttribute('aria-label', `${identity}。单击阅读，长按或右键打开操作`);
      cover.title = identity;
      bindCoverGestures(cover, book);
    }

    shell.append(cover);
    return { shell, cover };
  }

  function actionButton(book, label, action, disabled, onclick) {
    const button = documentFor.createElement('button');
    button.type = 'button';
    button.className = 'catalog-book-action catalog-cover-action';
    button.setAttribute('role', 'menuitem');
    button.dataset.bookId = book.id;
    button.dataset.action = action;
    button.disabled = disabled;
    button.textContent = label;
    button.setAttribute('aria-label', `${label}：${book.title}`);
    button.onclick = () => onclick(button);
    return button;
  }

  function actionsFor(book) {
    const member = memberFor(book);
    const available = !book.availability || book.availability === 'available';
    const actions = documentFor.createElement('div');
    actions.className = 'catalog-cover-actions';
    actions.hidden = true;
    actions.setAttribute('role', 'menu');
    actions.setAttribute('aria-label', `${book.title}的阅读操作`);
    const openBook = () => onOpenBook(previewRecord(book, member), snapshotState());
    if (member) {
      actions.append(actionButton(
        book,
        '阅读',
        'read',
        false,
        openBook,
      ));
    } else if (publicPreview) {
      actions.append(actionButton(book, '在线试读准备中', 'unavailable', true, () => {}));
    } else if (!available) {
      actions.append(actionButton(book, '暂不可用', 'unavailable', true, () => {}));
    } else {
      actions.append(
        actionButton(book, '阅读', 'preview', false, openBook),
        actionButton(
          book,
          state.addingIds.has(book.id) ? '加入中…' : '加入书架',
          'add',
          state.addingIds.has(book.id),
          button => addBookToShelf(book, button),
        ),
      );
    }
    actions.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeActions({ restoreFocus: true });
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = [...actions.children].filter(button => !button.disabled);
      if (!buttons.length) return;
      event.preventDefault();
      const current = buttons.indexOf(event.target);
      let next;
      if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % buttons.length;
      if (event.key === 'ArrowUp') next = current < 0 ? buttons.length - 1 :
        (current - 1 + buttons.length) % buttons.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = buttons.length - 1;
      buttons[next]?.focus({ preventScroll: true });
    });
    return actions;
  }

  async function addBookToShelf(book, trigger) {
    if (state.addingIds.has(book.id)) return;
    const restoreFocus = Boolean(trigger?.matches?.(':focus-visible'));
    const fromBand = trigger?.dataset.coverBand === 'true';
    state.failedDownloads.delete(book.id);
    state.addingIds.add(book.id);
    if (!fromBand && !state.online) state.openActionsId = book.id;
    updateBook(book);
    const catalogButton = (action) => [...elements.grid.querySelectorAll('button')].find(
      button => button.dataset.bookId === book.id && button.dataset.action === action &&
        (action !== 'add' || button.dataset.coverBand === 'true'),
    );
    const cover = () => state.online || guestCatalog ? catalogButton(undefined) : actionRows.get(book.id)?.cover;
    const pendingFocus = restoreFocus ? cover() : null;
    pendingFocus?.focus({ preventScroll: true });
    try {
      const result = await request(`/api/catalog/${book.id}/add`, { method: 'POST' });
      if (!result?.book) throw new Error('加入书架失败，请重试。');
      state.memberBooks.set(book.id, result.book);
      setStatus(`《${book.title}》已加入书架。`);
      if (state.online) onAdded(result.book);
      return result.book;
    } catch (error) {
      if (state.online) state.failedDownloads.add(book.id);
      setStatus(error.message || '加入书架失败，请重试。', { error: true });
    } finally {
      const keepFocus = pendingFocus && documentFor.activeElement === pendingFocus;
      state.addingIds.delete(book.id);
      updateBook(book);
      if (keepFocus) {
        const member = state.memberBooks.has(book.id);
        const focus = fromBand || state.online
          ? (member || !fromBand ? cover() : catalogButton('add'))
          : actionRows.get(book.id)?.buttons.get(member ? 'read' : 'add');
        focus?.focus({ preventScroll: true });
      }
    }
  }

  function updateBook(book) {
    // Joining the shelf may make an item visible while a download is in flight.
    if (!state.online || state.membersOnly) return render();
    const row = [...elements.grid.children].find(item => item.dataset.bookId === book.id);
    if (row) row.replaceWith(renderBook(book));
  }

  function renderBook(book) {
    const row = documentFor.createElement('li');
    row.className = 'catalog-book';
    row.dataset.bookId = book.id;
    const member = memberFor(book);
    row.dataset.member = String(Boolean(member));
    if (state.openActionsId === book.id) row.dataset.actions = 'open';
    const guestReader = !state.online && guestCatalog && book.publicReadable === true && (member || book.fileUrl)
      ? previewRecord(book, member)
      : null;
    const missing = book.availability && book.availability !== 'available';
    const unavailable = state.online ? !member && (book.publicReadable === false || missing) :
      guestCatalog ? !guestReader : !member && (publicPreview || missing);
    let status = member ? '已在书架' : '';
    if (unavailable) {
      status = state.online || !publicPreview ? '暂不可用' : guestCatalog ? '仅展示书目' : '在线试读准备中';
    }
    const coverage = whaleReadingLabel(book.whaleReadingCoverage ?? undefined);
    const { shell, cover } = makeCover(book, guestReader, status, coverage, unavailable);
    row.append(shell);
    let add;
    if (!unavailable && !member) {
      const adding = state.addingIds.has(book.id);
      const label = state.failedDownloads.has(book.id) ? '重试下载' : '加入书架';
      add = actionButton(book, adding ? '加入中…' : label, 'add', adding,
        button => addBookToShelf(book, button));
      add.className = 'catalog-cover-band-add';
      add.dataset.coverBand = 'true';
      add.removeAttribute('role');
    }
    shell.append(renderBookCoverBand(documentFor, {
      englishOriginal: book.englishOriginal, coverage, status, action: add,
    }));
    if (state.online || guestCatalog) {
      if (unavailable) row.dataset.catalogOnly = '';
      return row;
    }
    const actions = actionsFor(book);
    shell.append(actions);
    const buttons = new Map();
    for (const button of actions.children) buttons.set(button.dataset.action, button);
    actionRows.set(book.id, { row, cover, buttons, menu: actions });
    if (state.openActionsId === book.id) {
      actions.hidden = false;
      cover.setAttribute('aria-expanded', 'true');
    }
    return row;
  }

  function emptyResult() {
    const empty = documentFor.createElement('li');
    empty.className = 'catalog-empty';
    if (state.books.length === 0) {
      addText(empty, 'h3', '', '书城暂无书目');
      addText(empty, 'p', '', '可以在书架打开内置样书，或导入自己的书。');
      return empty;
    }
    addText(empty, 'h3', '', '没有符合当前条件的书');
    addText(empty, 'p', '', '减少一个条件，或清除筛选查看全部书目。');
    const clear = documentFor.createElement('button');
    clear.type = 'button';
    clear.className = 'catalog-clear-inline';
    clear.textContent = '清除筛选';
    clear.onclick = resetFilters;
    empty.append(clear);
    return empty;
  }

  function renderActiveFilters() {
    const filters = [
      state.query && { type: 'query', label: `搜索：${state.query}` },
      state.membersOnly && { type: 'members', label: '只看已入架' },
      state.category && { type: 'category', label: state.category },
      state.language && {
        type: 'language',
        label: languageOptions.find(option => option.value === state.language)?.label || state.language,
      },
      state.dynasty && { type: 'dynasty', label: state.dynasty },
    ].filter(Boolean);
    elements.activeFilters.replaceChildren(...filters.map(filter => {
      const button = documentFor.createElement('button');
      button.type = 'button';
      button.className = 'catalog-active-filter';
      button.dataset.filter = filter.type;
      button.textContent = `${filter.label} ×`;
      button.setAttribute('aria-label', `移除筛选：${filter.label}`);
      button.onclick = () => removeFilter(filter.type);
      return button;
    }));
    elements.clear.disabled = filters.length === 0;
    elements.filterToggle.dataset.active = String(Boolean(state.language || state.dynasty || state.sort !== 'popular'));
    elements.members.setAttribute('aria-pressed', String(state.membersOnly));
  }

  function render() {
    const books = filteredBooks();
    const count = books.length === state.books.length
      ? `${books.length} 本` : `${books.length} / ${state.books.length} 本`;
    elements.results.textContent = state.phase === 'ready' ? count : '';
    if (state.openActionsId && !books.some(book => book.id === state.openActionsId)) {
      state.openActionsId = null;
    }
    actionRows.clear();
    elements.grid.replaceChildren(...(books.length ? books.map(renderBook) : [emptyResult()]));
    elements.grid.className = 'catalog-grid';
    renderActiveFilters();
    root.dataset.phase = state.phase;
  }

  function applyBooks(records) {
    state.memberBooks = new Map(records.map(book => [book.id, book]));
  }

  async function load({ force = false } = {}) {
    if (state.phase === 'ready' && !force) return;
    const token = ++state.loadToken;
    state.phase = 'loading';
    elements.retry.hidden = true;
    elements.grid.setAttribute('aria-busy', 'true');
    setStatus('正在加载书城…');
    try {
      const [catalog, books] = await Promise.all([
        request('/api/catalog'),
        request('/api/books'),
      ]);
      if (token !== state.loadToken) return;
      if (catalog.error) {
        throw new Error(catalog.error === 'catalog_invalid'
          ? '书城目录损坏，请重新安装资源包。'
          : '书城资源包尚未安装，请按 README 安装后重试。');
      }
      state.online = catalog.online === true;
      state.books = Array.isArray(catalog.books) ? catalog.books : [];
      applyBooks(Array.isArray(books) ? books : []);
      syncFilters();
      state.phase = 'ready';
      elements.grid.removeAttribute('aria-busy');
      setStatus('');
      render();
    } catch (error) {
      if (token !== state.loadToken) return;
      state.phase = 'error';
      elements.results.textContent = '';
      elements.grid.removeAttribute('aria-busy');
      elements.retry.hidden = false;
      elements.grid.replaceChildren();
      setStatus(error.message || '书城目录加载失败，请重试。', { error: true });
    }
  }

  async function refreshMembership() {
    try {
      const books = await request('/api/books');
      applyBooks(Array.isArray(books) ? books : []);
      if (state.phase === 'ready') render();
    } catch (error) {
      setStatus(error.message || '暂时无法刷新书架状态。', { error: true });
    }
  }

  function updateFromControls() {
    if (state.composing) return;
    state.query = elements.search.value;
    state.dynasty = elements.dynasty.value;
    showFirstResults();
  }

  function showFirstResults() {
    closeActions();
    scrollSurface.scrollTop = 0;
    render();
  }

  function setCategory(value) {
    state.category = value;
    syncCategorySelection();
    showFirstResults();
  }

  function setLanguage(value) {
    state.language = value;
    updateChoiceSelection(elements.languageOptions, value);
    showFirstResults();
  }

  function removeFilter(type) {
    if (type === 'members') state.membersOnly = false;
    if (type === 'query') elements.search.value = '';
    if (type === 'category') setCategory('');
    else if (type === 'language') setLanguage('');
    else if (type === 'dynasty') {
      elements.dynasty.value = '';
      updateFromControls();
    } else {
      state.query = elements.search.value;
      showFirstResults();
    }
  }

  function resetFilters() {
    state.query = '';
    state.membersOnly = false;
    state.category = '';
    state.language = '';
    state.dynasty = '';
    elements.search.value = '';
    elements.dynasty.value = '';
    syncCategorySelection();
    updateChoiceSelection(elements.languageOptions, '');
    showFirstResults();
  }

  function snapshotState() {
    const scrollTop = Number.isFinite(scrollSurface?.scrollTop) ? scrollSurface.scrollTop : 0;
    return {
      query: state.query,
      membersOnly: state.membersOnly,
      category: state.category,
      language: state.language,
      dynasty: state.dynasty,
      sort: state.sort,
      scrollTop,
    };
  }

  async function restoreState(saved = null) {
    const loaded = state.phase === 'ready';
    if (!loaded) await load();
    if (state.phase !== 'ready') return;
    if (saved && typeof saved === 'object') {
      state.query = String(saved.query || '');
      state.membersOnly = saved.membersOnly === true;
      state.category = String(saved.category || '');
      state.language = String(saved.language || '');
      state.dynasty = String(saved.dynasty || '');
      const sort = sortValues.has(saved.sort) ? saved.sort : state.sort;
      state.sort = sort;
      elements.search.value = state.query;
      elements.dynasty.value = state.dynasty;
      elements.sort.value = state.sort;
      if (!elements.dynasty.value) state.dynasty = '';
      if (!orderedValues(state.books.map(categoryOf), categoryOrder).includes(state.category)) {
        state.category = '';
      }
      if (!languageOptions.some(option => option.value === state.language)) state.language = '';
      syncCategorySelection();
      updateChoiceSelection(elements.languageOptions, state.language);
      render();
      if (Number.isFinite(saved.scrollTop)) {
        const restoreScroll = () => {
          scrollSurface.scrollTop = saved.scrollTop;
        };
        restoreScroll();
        root.ownerDocument?.defaultView?.requestAnimationFrame?.(restoreScroll);
      }
    }
    if (loaded) await refreshMembership();
  }

  elements.search.addEventListener('compositionstart', () => { state.composing = true; });
  elements.sort.value = state.sort;
  elements.search.addEventListener('compositionend', () => {
    state.composing = false;
    updateFromControls();
  });
  elements.search.addEventListener('input', updateFromControls);
  elements.members.addEventListener('click', () => {
    state.membersOnly = !state.membersOnly;
    showFirstResults();
  });
  elements.dynasty.addEventListener('change', updateFromControls);
  elements.clear.addEventListener('click', resetFilters);
  elements.filterToggle.addEventListener('click', () => {
    toggleFilterPanel(elements.filterPanel.hidden);
  });
  elements.filterClose.addEventListener('click', () => {
    toggleFilterPanel(false);
    elements.filterToggle.focus({ preventScroll: true });
  });
  elements.filterBackdrop.addEventListener('click', () => {
    toggleFilterPanel(false);
    elements.filterToggle.focus({ preventScroll: true });
  });
  elements.filterPanel.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const focusable = [
      ...elements.filterPanel.querySelectorAll('button:not(:disabled), input, select'),
    ].filter(element => !element.hidden);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && documentFor.activeElement === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && documentFor.activeElement === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  });
  elements.sort.addEventListener('change', () => {
    state.sort = sortValues.has(elements.sort.value) ? elements.sort.value : 'popular';
    elements.sort.value = state.sort;
    try {
      documentFor.defaultView?.localStorage?.setItem('catalog-sort-v2', state.sort);
    } catch {}
    showFirstResults();
  });
  elements.retry.addEventListener('click', () => void load({ force: true }));
  documentFor.addEventListener?.('pointerdown', event => {
    if (!state.openActionsId || event.target?.closest?.('.catalog-cover-shell')) return;
    closeActions();
  }, true);
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!elements.filterPanel.hidden) {
      event.preventDefault();
      toggleFilterPanel(false);
      elements.filterToggle.focus({ preventScroll: true });
      return;
    }
    const focused = documentFor.activeElement;
    const inCoverActions = Boolean(focused?.closest?.('.catalog-cover-shell'));
    if (!state.openActionsId && !inCoverActions) return;
    event.preventDefault();
    event.stopPropagation();
    closeActions({ restoreFocus: true });
  });

  return {
    load,
    refreshMembership,
    setMessage(message) { setStatus(message, { error: true }); },
    render,
    resetFilters,
    closeOverlays() {
      state.openToken++;
      closeActions();
      if (!elements.filterPanel.hidden) toggleFilterPanel(false);
    },
    snapshotState,
    restoreState,
    getState: snapshotState,
  };
}
