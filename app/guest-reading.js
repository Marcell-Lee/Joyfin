import { LANGUAGE_DEPTHS } from './reader-profile.js';

const databaseName = 'inkfin-public-reading';
export const readingStoreName = 'reading';
const defaultProfile = {
  languageDepth: 'daily', companionPreference: '', surveyStatus: 'skipped', version: 1, updatedAt: null,
};
const defaultSettings = { generateBackground: false, useBackground: false, spoilerFree: true, background: null };
let database;

function apiError(message, status, extra = {}) {
  return Object.assign(new Error(message), { status, payload: { error: message, ...extra } });
}

export function openReadingStorage() {
  if (database) return database;
  database = new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(readingStoreName);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Browser storage upgrade blocked'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        database = null;
        db.close();
      };
      db.onclose = () => { database = null; };
      resolve(db);
    };
  }).catch(error => {
    database = null;
    throw error;
  });
  return database;
}

async function accessReading(key, update) {
  const db = await openReadingStorage().catch(() => { throw apiError('浏览器无法保存阅读记录。', 503); });
  return new Promise((resolve, reject) => {
    const tx = db.transaction(readingStoreName, update ? 'readwrite' : 'readonly');
    const store = tx.objectStore(readingStoreName);
    const request = store.get(key);
    let value;
    let failure;
    request.onsuccess = () => {
      try {
        value = request.result;
        if (update) {
          const record = value ?? {};
          value = update(record, store);
          store.put(record, key);
        }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(failure ?? apiError('浏览器无法保存阅读记录。', 503));
  });
}

const readReading = key => accessReading(key).catch(() => undefined);
const bookKey = id => 'book:' + id;
const importFileKey = id => 'import-file:' + id;

function shelfBook(book, added) {
  return {
    id: book.id, title: book.title, author: book.authors.join('、'),
    added, location: null, progress: 0, fileUrl: book.fileUrl,
    bookSource: 'catalog', publicCatalogBook: true, catalogCover: { url: book.coverUrl },
    ...(book.englishOriginal && { englishOriginal: book.englishOriginal }),
    format: 'epub', mediaType: 'application/epub+zip', storageExt: 'epub',
  };
}

export async function addGuestBook(book) {
  const entry = await accessReading('shelf', record => {
    const imported = record.imports?.[book.id];
    if (imported) return { imported, created: false };
    const additions = record.additions ??= {};
    const created = !Object.hasOwn(additions, book.id);
    if (created) additions[book.id] = Date.now();
    return { added: additions[book.id], created };
  });
  const reading = await readReading(bookKey(book.id));
  if (entry.imported) return { book: withBookReading(entry.imported, reading), created: false };
  return { book: { ...shelfBook(book, entry.added), ...reading?.position }, created: entry.created };
}

export function removeGuestBook(book) {
  return accessReading('shelf', record => {
    if (!Object.hasOwn(record.additions ?? {}, book.id)) throw apiError('书架上没有这本书。', 404);
    delete record.additions[book.id];
    return { deleted: { id: book.id, title: book.title, bookSource: 'catalog' } };
  });
}

function withBookReading(book, reading) {
  return { ...book, ...reading?.position,
    ...(reading?.settings && { spoilerFree: reading.settings.spoilerFree }) };
}

export async function saveGuestImportedBook(file, record) {
  const { id, title, author = '', format, formatVersion, mediaType, spoilerFree, type } = record ?? {};
  const storageExt = String(record?.storageExt || record?.extension || format).replace(/^\./, '');
  const validFormat = (format === 'epub' && storageExt === 'epub' && mediaType === 'application/epub+zip') ||
    (format === 'pdf' && storageExt === 'pdf' && mediaType === 'application/pdf');
  if (!(file instanceof Blob) || !file.size || file.size > 40 * 1024 * 1024 || !isIdentifier(id) ||
      !validFormat || !shortText(title, 300) || !title.trim() || !shortText(author, 300)) {
    throw apiError('无法导入这个文档，请检查文件和书籍信息。', 400);
  }
  // Some WebKit stores abort the whole transaction when asked to persist a Blob.
  // Prepare bytes first, before the transaction can auto-close.
  const content = globalThis.EASY2READ_PUBLIC_CONFIG?.mobileInstall
    ? { bytes: await file.arrayBuffer(), mediaType }
    : file.slice(0, file.size, mediaType);
  return accessReading('shelf', (shelf, store) => {
    const imports = shelf.imports ??= {};
    if (imports[id]) return { ...imports[id], alreadyImported: true };
    const book = { id, title: title.trim(), author: author.trim(), format,
      formatVersion: shortText(formatVersion, 50) ? formatVersion : null, mediaType, storageExt,
      added: Date.now(), location: null, progress: 0, spoilerFree: spoilerFree !== false,
      bookSource: record.bookSource === 'catalog' ? 'catalog' : 'imported',
      guestImportedBook: true, importInstance: crypto.randomUUID() };
    const request = store.get(bookKey(id));
    request.onsuccess = () => {
      try {
        const reading = request.result ?? {};
        reading.importInstance = book.importInstance;
        reading.settings = { ...defaultSettings, ...reading.settings, spoilerFree: book.spoilerFree,
          ...(shortText(type, 32) && { type }) };
        store.put(reading, bookKey(id));
      } catch {
        store.transaction.abort();
      }
    };
    store.put(content, importFileKey(id));
    imports[id] = book;
    return book;
  }).then(async book => withBookReading(book, await readReading(bookKey(id)))).catch(error => {
    throw apiError(error.name === 'QuotaExceededError' ? '浏览器空间不足，请清理后重试。' :
      '无法保存到当前浏览器，请重试。', 503);
  });
}

export async function readGuestImportedBook(id, { withReading = false } = {}) {
  const book = isIdentifier(id) ? (await readReading('shelf'))?.imports?.[id] : undefined;
  return book && withReading ? withBookReading(book, await readReading(bookKey(id))) : book;
}

export async function readGuestImportedFile(id) {
  if (!isIdentifier(id)) return;
  const content = await readReading(importFileKey(id));
  if (content?.bytes instanceof ArrayBuffer) return new Blob([content.bytes], { type: content.mediaType });
  return content; // Existing installations and the web app store Blobs directly.
}

export function removeGuestImportedBook(id) {
  return accessReading('shelf', (shelf, store) => {
    const book = shelf.imports?.[id];
    if (!book) throw apiError('书架上没有这本书。', 404);
    delete shelf.imports[id];
    store.delete(importFileKey(id));
    store.delete(bookKey(id));
    for (const kind of ['chat-entry', 'chat-id', 'chat-topic']) {
      store.delete(IDBKeyRange.bound([kind, id], [kind, id, []], true, true));
    }
    return { deleted: { id, title: book.title, bookSource: book.bookSource || 'imported' } };
  });
}

export async function guestBooks(config, getJson, getCatalog) {
  const [defaults, shelf] = await Promise.all([getJson(config.booksUrl), readReading('shelf')]);
  const books = new Map(defaults.map(book => [book.id, book]));
  for (const book of Object.values(shelf?.imports ?? {})) {
    if (!books.has(book.id)) books.set(book.id, book);
  }
  const additions = Object.entries(shelf?.additions ?? {});
  if (additions.length && !config.mobileInstall) {
    const catalog = await getCatalog();
    for (const [id, added] of additions) {
      const book = catalog.get(id);
      if (book && !books.has(id)) books.set(id, shelfBook(book, added));
    }
  }
  const records = await Promise.all([...books.values()].map(async book =>
    withBookReading(book, await readReading(bookKey(book.id)))));
  const legacy = await readReading(bookKey('sample'));
  if (legacy && config.legacyBookUrl) {
    records.push({ ...await getJson(config.legacyBookUrl), ...legacy.position });
  }
  return records;
}

export async function guestProfile(method, body) {
  if (method === 'GET') return (await readReading('profile'))?.value ?? defaultProfile;
  if (method !== 'PUT' && method !== 'DELETE') throw apiError('操作不可用。', 405);
  return accessReading('profile', record => {
    const current = record.value ?? defaultProfile;
    if (body?.version !== current.version) throw apiError('阅读偏好已在其他页面更新。', 409);
    if (method === 'PUT' && (!LANGUAGE_DEPTHS.includes(body.languageDepth) ||
        typeof body.companionPreference !== 'string' || body.companionPreference.length > 120 ||
        !['skipped', 'completed'].includes(body.surveyStatus))) {
      throw apiError('阅读偏好无效。', 400);
    }
    record.value = method === 'DELETE' ? { ...defaultProfile } : {
      languageDepth: body.languageDepth,
      companionPreference: body.companionPreference.trim(),
      surveyStatus: body.surveyStatus,
    };
    record.value.version = current.version + 1;
    record.value.updatedAt = Date.now();
    return record.value;
  });
}

const validCfi = value => typeof value === 'string' && value.startsWith('epubcfi(') && value.length <= 16000;
const isIdentifier = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validSection = value => Number.isSafeInteger(value) && value >= 0;
const shortText = (value, length) => typeof value === 'string' && value.length <= length;

function getAnnotations(record, id, search) {
  const annotations = record?.annotations ?? [];
  if (id) {
    const annotation = annotations.find(item => item.id === id);
    if (!annotation) throw apiError('个人批注未找到。', 404);
    return { annotation };
  }
  const section = search.get('sectionIndex');
  return { annotations: section === null ? annotations : annotations.filter(item => item.sectionIndex === Number(section)) };
}

function writeAnnotation(record, bookId, id, method, body) {
  record.annotations ??= [];
  const now = Date.now();
  if (!id && method === 'POST') {
    if (!isIdentifier(body?.id) || !validCfi(body.rangeCfi) || !validSection(body.sectionIndex) ||
        !shortText(body.quote, 10000) || !body.quote.trim() || !shortText(body.body ?? '', 10000)) {
      throw apiError('个人批注内容无效。', 400);
    }
    const existing = record.annotations.find(item => item.id === body.id || item.rangeCfi === body.rangeCfi);
    if (existing) return { annotation: existing };
    const annotation = {
      id: body.id, bookId, rangeCfi: body.rangeCfi, sectionIndex: body.sectionIndex,
      chapterLabel: String(body.chapterLabel ?? '').trim().slice(0, 300), quote: body.quote.trim(), body: (body.body ?? '').trim(),
      revision: 1, createdAt: now, updatedAt: now,
    };
    record.annotations.push(annotation);
    return { annotation };
  }
  if (!isIdentifier(id) || !['PATCH', 'DELETE'].includes(method)) throw apiError('批注标识无效。', 400);
  const { annotation } = getAnnotations(record, id);
  if (annotation.revision !== body?.revision) throw apiError('批注已在其他页面更新。', 409, { annotation });
  if (method === 'DELETE') {
    record.annotations = record.annotations.filter(item => item !== annotation);
    return { deleted: annotation };
  }
  if (!shortText(body?.body, 10000)) throw apiError('批注内容无效。', 400);
  annotation.body = body.body.trim();
  annotation.revision++;
  annotation.updatedAt = now;
  return { annotation };
}

function manualSelections(record, sectionIndex) {
  return (record?.manual ?? []).filter(item => item.sectionIndex === Number(sectionIndex)).map(item => ({
    ...item,
    items: item.items.map(note => ({
      ...note,
      hidden: Boolean(record.visibility?.[note.supplementKey]?.hidden),
    })),
  }));
}

function feedbackKey(body) {
  return JSON.stringify([body?.answerId, body?.analysisId, body?.noteId, body?.pageStart, body?.pageEnd, body?.cfi, body?.text]);
}

export async function guestBookApi(bookId, action, method, search, body) {
  const key = bookKey(bookId);
  const [area, id] = action.split('/');
  if (area === 'annotations' && method === 'GET') return getAnnotations(await readReading(key), id, search);
  if (area === 'annotations' && ['POST', 'PATCH', 'DELETE'].includes(method)) {
    return accessReading(key, record => writeAnnotation(record, bookId, id, method, body));
  }
  if (area === 'location' && method === 'PUT') {
    if (!validCfi(body?.location) || !Number.isFinite(body.progress) || body.progress < 0 || body.progress > 1) {
      throw apiError('阅读位置无效。', 400);
    }
    return accessReading(key, record => {
      record.position = { location: body.location, progress: body.progress, opened: Date.now() };
      return { ok: true };
    });
  }
  if (area === 'bookmarks' && method === 'GET') return { bookmarks: (await readReading(key))?.bookmarks ?? [] };
  if (area === 'bookmarks' && method === 'PUT') {
    if (!validCfi(body?.cfi) || typeof body.saved !== 'boolean' || (body.saved && !validSection(body.sectionIndex))) {
      throw apiError('书签位置无效。', 400);
    }
    return accessReading(key, record => {
      const bookmarks = (record.bookmarks ?? []).filter(item => item.cfi !== body.cfi);
      if (body.saved) bookmarks.unshift({
        bookId, cfi: body.cfi, sectionIndex: body.sectionIndex,
        chapterLabel: String(body.chapterLabel ?? '').slice(0, 300),
        quote: String(body.quote ?? '').slice(0, 300), createdAt: Date.now(),
      });
      record.bookmarks = bookmarks;
      return { bookmarks };
    });
  }
  if (area === 'settings' && method === 'GET') return (await readReading(key))?.settings ?? defaultSettings;
  if (area === 'settings' && (method === 'PUT' || method === 'DELETE')) {
    return accessReading(key, record => {
      record.settings = { ...defaultSettings, spoilerFree: method === 'DELETE' || body?.spoilerFree !== false };
      return record.settings;
    });
  }
  if (area === 'guest-chat' && method === 'GET') {
    return (await readReading(key))?.chat ?? { turns: [], context: null };
  }
  if (area === 'guest-chat' && method === 'PUT') {
    if (!body || (body.turns !== undefined && !Array.isArray(body.turns))) {
      throw apiError('对话记录无效。', 400);
    }
    return accessReading(key, record => {
      const chat = record.chat ?? { turns: [], context: null };
      if (body.context !== undefined) chat.context = body.context;
      if (body.turns?.length) {
        const keyFor = turn => turn.id ?? JSON.stringify([turn.key, turn.answerId, turn.payload?.message]);
        const turns = new Map(chat.turns.map(turn => [keyFor(turn), turn]));
        for (const turn of body.turns) turns.set(keyFor(turn), turn);
        chat.turns = [...turns.values()].sort((left, right) => (left.sentAt ?? 0) - (right.sentAt ?? 0));
      }
      record.chat = chat;
      return chat;
    });
  }
  if (area === 'manual-supplements' && method === 'GET') {
    const record = await readReading(key);
    return { selections: manualSelections(record, search.get('sectionIndex')) };
  }
  if (area === 'supplements' && id && method === 'PATCH') {
    if (!isIdentifier(id) || typeof body?.hidden !== 'boolean') throw apiError('会意状态无效。', 400);
    return accessReading(key, record => {
      record.visibility ??= {};
      const current = record.visibility[id];
      if (body.revision !== undefined && body.revision !== current?.revision) {
        throw apiError('会意已在其他页面更新。', 409);
      }
      const next = { hidden: body.hidden, revision: (current?.revision ?? 0) + 1 };
      record.visibility[id] = next;
      return { supplement: next };
    });
  }
  if (area === 'note-feedback') {
    const id = feedbackKey(body);
    if (method === 'PUT') return accessReading(key, record => {
      record.feedback ??= {};
      record.feedback[id] = { vote: body?.vote ?? null, comment: body?.comment ?? '' };
      return record.feedback[id];
    });
    if (method === 'POST' && action.endsWith('/read')) {
      return (await readReading(key))?.feedback?.[id] ?? { vote: null, comment: '' };
    }
  }
  return undefined;
}

export async function saveGuestSupplement(bookId, selection, importInstance) {
  if (!validCfi(selection?.rangeCfi) || !validSection(selection.sectionIndex) || !selection.items?.length) return;
  return accessReading(bookKey(bookId), record => {
    if (importInstance && record.importInstance !== importInstance) throw apiError('这本书已从书架删除。', 404);
    const selections = (record.manual ?? []).filter(item => item.rangeCfi !== selection.rangeCfi);
    record.manual = [...selections, selection];
  });
}

export async function readGuestInsights(bookId, source, targets, sharedInsights) {
  const [record, shared] = await Promise.all([readReading(bookKey(bookId)), sharedInsights]);
  const cache = record?.insights?.[source] ?? {};
  return targets.map(target => {
    const quote = target.anchors?.[0]?.quote;
    const local = cache[target.cfi];
    const bundled = source === 'official' ? shared?.[target.cfi] : undefined;
    const saved = bundled?.quote === quote ? bundled : local;
    if (saved && saved.quote === quote) {
      return { ...saved.analysis, id: target.id,
        items: saved.analysis.items.filter(item => !record?.visibility?.[item.supplementKey]?.hidden) };
    }
    return { id: target.id, cfi: target.cfi, state: 'idle', covered: false, items: [] };
  });
}

export function saveGuestInsights(bookId, source, targets, analyses) {
  const byCfi = new Map(targets.map(target => [target.cfi, target]));
  return accessReading(bookKey(bookId), record => {
    record.insights ??= {};
    const cache = record.insights[source] ??= {};
    for (const analysis of analyses) {
      const quote = byCfi.get(analysis.cfi)?.anchors?.[0]?.quote;
      if (quote && analysis.covered) cache[analysis.cfi] = { quote, analysis };
    }
  });
}
