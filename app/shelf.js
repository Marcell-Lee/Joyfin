const coverColors = ['#b9cbbf', '#cdb9b4', '#bfcdd1', '#d6c9ae', '#c9c3d2'];

function coverHash(id) {
  let hash = 2166136261;
  for (const char of String(id)) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return hash >>> 0;
}

export function shelfColor(id) {
  return coverColors[coverHash(id) % coverColors.length];
}

export function shelfProgressLabel(progress) {
  const value = Number(progress);
  if (!Number.isFinite(value) || value <= 0) return '尚未阅读';
  if (value >= 0.995) return '已读完';
  return `${Math.round(value * 100)}%`;
}

function readingState(book) {
  if (Number(book.progress) >= .995) return 'done';
  return book.location || Number(book.progress) > 0 ? 'reading' : 'unread';
}

export function shelfSelection(books, view = 'all', query = '') {
  const term = query.trim().normalize('NFKC').toLowerCase();
  const visible = books.filter(book => {
    if (view !== 'all' && readingState(book) !== view) return false;
    return !term || [book.title, book.author, book.englishOriginal?.title, book.catalogCover?.title]
      .some(value => value?.normalize('NFKC').toLowerCase().includes(term));
  });
  // The local API returns most recently opened first. Guest books carry timestamps.
  const latest = books.filter(book => readingState(book) === 'reading')
    .reduce((last, book) => !last || (book.opened || 0) > (last.opened || 0) ? book : last, null);
  const featured = latest ?? books.find(book => readingState(book) === 'unread') ?? books[0];
  return { visible, featured };
}

export function updateShelfLead(book, openBook) {
  const byId = id => document.getElementById(id);
  byId('reading-lead').hidden = !book;
  if (!book) {
    byId('lead-read').onclick = null;
    return;
  }
  const state = readingState(book);
  const title = book.englishOriginal?.title || book.title || '未命名';
  const detail = [visibleBookAuthor(book.author)];
  if (book.progress > 0 && state === 'reading') detail.push('已读 ' + shelfProgressLabel(book.progress));
  byId('lead-kicker').textContent = { reading:'最近在读', unread:'书架选读', done:'重温旧书' }[state];
  byId('lead-title').textContent = title;
  byId('lead-title').title = title;
  byId('lead-detail').textContent = detail.filter(Boolean).join('　·　');
  byId('lead-label').textContent = { reading:'继续阅读', unread:'开始阅读', done:'打开书籍' }[state];
  byId('lead-read').onclick = () => openBook(book);
}

export function coverFitFor(width, height) {
  const coverWidth = Number(width);
  const coverHeight = Number(height);
  if (!Number.isFinite(coverWidth) || !Number.isFinite(coverHeight) || coverHeight <= 0) return 'cover';
  return coverWidth > coverHeight ? 'contain' : 'cover';
}

export function visibleBookAuthor(author) {
  return String(author ?? '')
    .replace(/Inkfin\s*鱼悦读/gi, '鱼悦读')
    .replace(/Inkfin/gi, '鱼悦读')
    .trim();
}

export function whaleReadingLabel({ coveredPages, totalPages } = {}) {
  if (!Number.isSafeInteger(coveredPages) || !Number.isSafeInteger(totalPages) ||
      coveredPages < 1 || coveredPages > totalPages) return '';
  const percentage = 100 * coveredPages / totalPages;
  if (percentage < 1) return '鲸鱼解读不足 1%';
  const rounded = coveredPages === totalPages ? 100 : Math.min(99, Math.round(percentage));
  return `鲸鱼解读约 ${rounded}%`;
}

export function renderBookCover(document, cover, { id, title, author, url }) {
  cover.style.setProperty('--cover-color', shelfColor(id));
  const fallback = document.createElement('span');
  fallback.className = 'book-cover-default';
  const imageIndex = (coverHash(id) >>> 8) % 4;
  cover.style.setProperty('--cover-ink-position', ['left top', 'right top', 'left bottom', 'right bottom'][imageIndex]);
  fallback.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'book-name';
  name.textContent = title || '未命名';
  fallback.append(name);
  if (author) {
    const byline = document.createElement('span');
    byline.className = 'book-cover-author';
    byline.textContent = author;
    fallback.append(byline);
  }
  cover.append(fallback);
  if (!url) return;

  const image = document.createElement('img');
  image.loading = 'lazy';
  image.referrerPolicy = 'no-referrer';
  image.decoding = 'async';
  image.alt = '';
  image.addEventListener('load', () => {
    cover.dataset.coverFit = coverFitFor(image.naturalWidth, image.naturalHeight);
    cover.dataset.coverState = 'image';
  }, { once: true });
  image.addEventListener('error', () => {
    image.hidden = true;
    delete cover.dataset.coverFit;
    cover.dataset.coverState = 'fallback';
  }, { once: true });
  image.src = url;
  cover.append(image);
}

export function renderBookCoverBand(document, { englishOriginal, coverage, status, progress, action }) {
  const band = document.createElement('span');
  band.className = 'book-cover-band';
  const text = (className, value, parent = band) => {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = value;
    span.setAttribute('aria-hidden', 'true');
    parent.append(span);
    return span;
  };

  if (englishOriginal) {
    const heading = text('book-cover-edition', '');
    text('book-cover-translation', englishOriginal.title, heading);
    text('book-cover-language', '英文原著', heading);
    text('book-cover-intro', englishOriginal.description);
  }
  if (coverage) text('book-cover-coverage', coverage);
  if (status) text('book-cover-band-status', status);
  if (progress != null) {
    const line = text('book-cover-reading', '');
    const track = text('book-cover-track', '', line);
    const fill = text('book-cover-fill', '', track);
    fill.style.setProperty('--reading-progress', `${Math.max(0, Math.min(100, Number(progress) * 100))}%`);
    text('book-cover-reading-value', `已读 ${shelfProgressLabel(progress)}`, line);
  }
  if (action) band.append(action);
  return band;
}

export function isSampleBook(book) {
  return book?.bookSource === 'sample' || book?.id === 'sample';
}

function canManageShelfBook(book) {
  return Boolean(book && !book.guestBook && !isSampleBook(book));
}

export function bookRemovalActionLabel(book) {
  return book?.bookSource === 'catalog' ? '移出书架' : '删除书籍';
}

export function bookRemovalDescription(book) {
  if (book?.guestImportedBook && book.bookSource !== 'catalog') return '将从当前浏览器删除书籍、进度、笔记和伴读记录，无法恢复。';
  if (book?.publicCatalogBook) return '移出后仍可在书城打开，重新加入时会恢复阅读进度、笔记和设置。';
  return book?.bookSource === 'catalog'
    ? '从当前书架移除后，仍可在书城找到，并会清除本书阅读进度、笔记和设置。'
    : '将从本机永久删除书籍，同时清除进度、笔记和设置，无法恢复。';
}

export function createShelfBookActionMenu({
  menu, settingsItem, removeItem, onSettings, onRemove,
}) {
  const items = [settingsItem, removeItem];
  const doc = menu.ownerDocument || document;
  const view = doc.defaultView;
  let session;

  function position() {
    if (!session) return;
    const rect = session.trigger.getBoundingClientRect();
    const viewWidth = Math.max(0, view?.innerWidth || 1024);
    const viewHeight = Math.max(0, view?.innerHeight || 768);
    const width = Math.max(0, Math.min(220, viewWidth - 16));
    const estimatedHeight = 116;
    const left = Math.max(8, Math.min(rect.right - width, viewWidth - width - 8));
    let top = rect.bottom + 8;
    if (top + estimatedHeight > viewHeight - 8 && rect.top > estimatedHeight + 16) {
      top = rect.top - estimatedHeight - 8;
    }
    menu.style.width = `${width}px`;
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, top)}px`;
  }

  function onViewportChange() {
    if (!session?.trigger.isConnected) {
      close();
      return;
    }
    position();
  }

  function onPointerOutside(event) {
    if (menu.contains(event.target) || session?.trigger.contains(event.target)) return;
    close({ restoreFocus: true });
  }

  function onMenuKey(event) {
    if (!session) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close({ restoreFocus: true });
      return;
    }
    if (event.key === 'Tab') {
      close({ restoreFocus: true });
      return;
    }
    const current = items.indexOf(event.target);
    if (current < 0) return;
    let next;
    if (event.key === 'ArrowDown') next = (current + 1) % items.length;
    if (event.key === 'ArrowUp') next = (current - 1 + items.length) % items.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = items.length - 1;
    if (next == null) return;
    event.preventDefault();
    items[next].focus({ preventScroll: true });
  }

  function close({ restoreFocus = false } = {}) {
    const previous = session;
    if (!previous) return undefined;
    session = undefined;
    menu.hidden = true;
    previous.trigger.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', onPointerOutside, true);
    doc.removeEventListener('click', onPointerOutside, true);
    doc.removeEventListener('keydown', onMenuKey, true);
    view?.removeEventListener('resize', onViewportChange);
    view?.removeEventListener('scroll', onViewportChange, true);
    if (restoreFocus && previous.trigger.isConnected) {
      previous.trigger.focus({ preventScroll: true });
    }
    return previous.book.id;
  }

  function open(book, trigger, { focus = 'first' } = {}) {
    if (!canManageShelfBook(book) || !trigger) return;
    if (session?.trigger === trigger && !menu.hidden) {
      close({ restoreFocus: true });
      return;
    }
    close();
    session = { book, trigger };
    removeItem.textContent = bookRemovalActionLabel(book);
    menu.setAttribute('aria-label', `《${book.title}》的操作`);
    trigger.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    position();
    const item = focus === 'last' ? removeItem : settingsItem;
    item.focus({ preventScroll: true });
    doc.addEventListener('pointerdown', onPointerOutside, true);
    doc.addEventListener('click', onPointerOutside, true);
    doc.addEventListener('keydown', onMenuKey, true);
    view?.addEventListener('resize', onViewportChange);
    view?.addEventListener('scroll', onViewportChange, true);
  }

  settingsItem.onclick = () => {
    const book = session?.book;
    if (!book) return;
    close({ restoreFocus: true });
    onSettings(book);
  };
  removeItem.onclick = () => {
    const book = session?.book;
    if (!book) return;
    close({ restoreFocus: true });
    onRemove(book);
  };

  return {
    open,
    close,
    focusedBookId() {
      const focused = doc.activeElement;
      if (!session || !(menu.contains(focused) || session.trigger === focused)) return undefined;
      return session.book.id;
    },
  };
}

export function createShelfBookRemovalDialog({
  dialog, title, bookName, description, status, cancel, confirm, remove, onRemoved,
}) {
  let session;
  let version = 0;

  function render() {
    if (!session) return;
    const label = bookRemovalActionLabel(session.book);
    cancel.disabled = session.busy;
    confirm.disabled = session.busy;
    confirm.textContent = session.busy
      ? (session.book.bookSource === 'catalog' ? '正在移出书架…' : '正在删除书籍…')
      : label;
    dialog.setAttribute('aria-busy', String(session.busy));
    status.dataset.error = 'false';
  }

  function open(book) {
    if (!canManageShelfBook(book) || dialog.open) return;
    version++;
    session = { book, busy: false };
    title.textContent = `${bookRemovalActionLabel(book)}？`;
    bookName.textContent = `《${book.title}》`;
    description.textContent = bookRemovalDescription(book);
    status.textContent = '';
    render();
    dialog.showModal();
    cancel.focus({ preventScroll: true });
  }

  function close() {
    if (!session || session.busy || !dialog.open) return;
    dialog.close();
  }

  async function submit() {
    if (!session || session.busy || !dialog.open) return;
    const current = session;
    const requestVersion = version;
    const label = bookRemovalActionLabel(current.book);
    current.busy = true;
    status.textContent = label === '移出书架' ? '正在从书架移除…' : '正在从本机删除…';
    render();
    try {
      const result = await remove(current.book);
      if (session !== current || requestVersion !== version) return;
      session = undefined;
      dialog.close();
      await onRemoved(current.book, result);
    } catch (error) {
      if (session !== current || requestVersion !== version) return;
      current.busy = false;
      render();
      status.dataset.error = 'true';
      const message = error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? '操作超时，请重试'
        : !error?.status
          ? '无法连接服务，请重试'
          : String(error?.message || '操作失败，请重试').replace(/[。！？!?]+$/, '');
      status.textContent = `${label}失败：${message}。`;
    }
  }

  cancel.onclick = close;
  confirm.onclick = () => void submit();
  dialog.addEventListener('cancel', event => {
    if (session?.busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (!session?.busy) session = undefined;
  });

  return { open, close, submit };
}

export function bindShelfCoverInteraction(
  cover,
  book,
  {
    openBook,
    openBookSettings,
    bookActions,
    longPressMs = 500,
    moveTolerance = 10,
  } = {},
) {
  const menuAvailable = canManageShelfBook(book) && Boolean(bookActions || openBookSettings);
  let press;
  let suppressNextClick = false;
  let ignoreContextMenu = false;
  let contextMenuTimer;

  function openActions(focus = 'first') {
    if (!menuAvailable) return;
    if (bookActions) bookActions.open(book, cover, { focus });
    else openBookSettings?.(book);
  }

  function cancelPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press = undefined;
  }

  cover.onclick = event => {
    if (suppressNextClick) {
      suppressNextClick = false;
      event?.preventDefault?.();
      return;
    }
    bookActions?.close();
    openBook?.(book);
  };

  if (menuAvailable) {
    cover.dataset.shelfActionsFor = book.id;
    cover.setAttribute('aria-haspopup', 'menu');
    cover.setAttribute('aria-expanded', 'false');
    cover.setAttribute('aria-controls', 'shelf-book-actions');
    cover.addEventListener('pointerdown', event => {
      if (!['touch', 'pen'].includes(event.pointerType) || (event.button ?? 0) !== 0) return;
      cancelPress();
      const current = {
        x: event.clientX,
        y: event.clientY,
        timer: setTimeout(() => {
          press = undefined;
          suppressNextClick = true;
          ignoreContextMenu = true;
          clearTimeout(contextMenuTimer);
          contextMenuTimer = setTimeout(() => { ignoreContextMenu = false; }, 900);
          openActions();
        }, longPressMs),
      };
      press = current;
    });
    cover.addEventListener('pointermove', event => {
      if (!press) return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= moveTolerance) return;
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
      openActions();
    });
    cover.addEventListener('keydown', event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      openActions();
    });
  }

  return { openActions, cancelPress };
}

export function renderShelfBooks(books, {
  openBook, openBookSettings, bookActions, openImport, emptyMessage = '', onClearFilters,
}) {
  bookActions?.close();
  if (!books.length) {
    const row = document.createElement('li');
    row.className = 'shelf-book shelf-empty';
    if (emptyMessage) {
      row.className += ' shelf-filter-empty-row';
      const empty = document.createElement('div');
      empty.className = 'shelf-filter-empty';
      const message = document.createElement('p');
      message.textContent = emptyMessage;
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'shelf-primary';
      reset.textContent = '查看全部藏书';
      reset.onclick = onClearFilters;
      empty.append(message, reset);
      row.append(empty);
      return [row];
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'book-cover shelf-empty-cover';
    button.textContent = '＋ 导入';
    button.onclick = openImport;
    row.append(button);
    return [row];
  }
  return books.map(book => {
    const row = document.createElement('li');
    row.className = 'shelf-book';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'book-button book-cover';
    button.dataset.bookId = book.id;
    const authorName = visibleBookAuthor(book.author);
    const progressLabel = shelfProgressLabel(book.progress);
    const canResume = book.guestBook && (book.location || Number(book.progress) > 0);
    const detail = canResume
      ? `继续阅读 · ${progressLabel === '尚未阅读' ? '0%' : progressLabel}`
      : progressLabel;
    renderBookCover(document, button, {
      id: book.id,
      title: book.englishOriginal?.title ?? book.title,
      author: authorName,
      ...book.catalogCover,
    });
    const coverage = whaleReadingLabel(book.whaleReadingCoverage ?? undefined);
    const english = book.englishOriginal;
    const description = [english?.title ?? book.title, authorName, english && '英文原著',
      english?.description, detail, coverage].filter(Boolean).join('，');
    button.setAttribute(
      'aria-label',
      canResume
        ? description
        : canManageShelfBook(book)
          ? `${description}。单击阅读，长按或右键打开书籍操作`
          : `${description}。阅读`,
    );
    button.title = description;
    const complete = progressLabel === '已读完';
    const progress = progressLabel === '尚未阅读' || complete ? null : book.progress;
    const status = complete ? '已读完' : book.location && progress == null ? '继续阅读' : '';
    if (english || coverage || status || progress != null) {
      button.append(renderBookCoverBand(document, {
        englishOriginal: english,
        coverage,
        status,
        progress,
      }));
    }
    bindShelfCoverInteraction(button, book, {
      openBook,
      openBookSettings,
      bookActions,
    });
    row.append(button);
    return row;
  });
}

export function initShelfImportMenu({ toggle, menu, file, article }) {
  function close() {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  }
  toggle.onclick = () => {
    const opening = menu.hidden;
    menu.hidden = !opening;
    toggle.setAttribute('aria-expanded', String(opening));
  };
  for (const button of [file, article]) button.addEventListener('click', close);
  document.addEventListener('click', event => {
    if (!menu.hidden && !menu.contains(event.target) && !toggle.contains(event.target)) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      close();
      toggle.focus();
    }
  });
  return { close };
}
