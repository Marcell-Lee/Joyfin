import { openReadingStorage, readingStoreName } from './guest-reading.js';

export const chatAttemptLifetime = 90_000;

const migrations = new Map();
const entryPrefix = bookId => ['chat-entry', bookId];
const entryKey = (bookId, { sentAt, id }) => [...entryPrefix(bookId), sentAt, id];
const identityKey = (bookId, id) => ['chat-id', bookId, id];
const topicPrefix = (bookId, key) => ['chat-topic', bookId, key ?? ''];

export function chatExplanationId({ key, cfi }) {
  return `explanation:${JSON.stringify([key, cfi])}`;
}

export function legacyChatEntries(chat) {
  const turns = Array.isArray(chat?.turns) ? chat.turns : [];
  const { context } = chat ?? {};
  const entries = turns.flatMap((turn, index) => {
    if (typeof turn?.payload?.message !== 'string' || !turn.payload.message.trim()) return [];
    const key = typeof turn.key === 'string' ? turn.key : undefined;
    const id = typeof turn.id === 'string' && turn.id ||
      `legacy:${JSON.stringify([key, turn.answerId, turn.payload.message])}`;
    const reply = typeof turn.reply === 'string' ? turn.reply : '';
    return [{ ...turn, id, key, reply, type: 'turn', sentAt: Number.isFinite(turn.sentAt) ? turn.sentAt : index,
      explicitReferences: Array.isArray(turn.explicitReferences) ? turn.explicitReferences : [],
      status: reply ? 'complete' : 'failed' }];
  });
  if (typeof context?.quote === 'string' && context.quote &&
      typeof context.explanation === 'string' && context.explanation) {
    const firstTurn = entries.find(entry => entry.key === context.key);
    const sentAt = firstTurn ? firstTurn.sentAt - 1 : entries.at(-1)?.sentAt ?? 0;
    entries.push({ id: chatExplanationId(context), sentAt, type: 'explanation', text: context.explanation,
      source: { quote: context.quote, cfi: context.cfi }, context });
  }
  return entries;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withChatStore(mode, operation) {
  const db = await openReadingStorage();
  const transaction = db.transaction(readingStoreName, mode);
  const completion = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error('聊天记录保存失败。'));
  });
  try {
    const [result] = await Promise.all([operation(transaction.objectStore(readingStoreName)), completion]);
    return result;
  } catch (error) {
    try { transaction.abort(); } catch {}
    throw error;
  }
}

async function readEntry(store, bookId, id) {
  const key = await requestResult(store.get(identityKey(bookId, id)));
  return key && requestResult(store.get(key));
}

async function requireCurrentImport(store, bookId, entry) {
  if (!entry.importInstance) return;
  const shelf = await requestResult(store.get('shelf'));
  if (shelf?.imports?.[bookId]?.importInstance !== entry.importInstance) {
    throw new Error('这本书已从书架删除。');
  }
}

function writeEntry(store, bookId, entry) {
  const key = entryKey(bookId, entry);
  const record = { ...entry, bookId };
  store.put(record, key);
  store.put(key, identityKey(bookId, entry.id));
  if (entry.type === 'turn' && entry.status === 'complete') {
    store.put(key, [...topicPrefix(bookId, entry.key), entry.sentAt, entry.id]);
  }
  return record;
}

function migrateChat(bookId, refresh = false) {
  const previous = migrations.get(bookId);
  if (previous && !refresh) return previous;
  // An old tab can finish and write a legacy reply after a new tab opened the book.
  // Reconcile on each first-page load without overwriting any new-format entries.
  const migration = Promise.resolve(previous).catch(() => {}).then(() =>
    withChatStore('readwrite', async store => {
      const record = await requestResult(store.get(`book:${bookId}`));
      for (const entry of legacyChatEntries(record?.chat)) {
        if (!await requestResult(store.get(identityKey(bookId, entry.id)))) writeEntry(store, bookId, entry);
      }
    })).catch(error => {
    if (migrations.get(bookId) === migration) migrations.delete(bookId);
    throw error;
  });
  migrations.set(bookId, migration);
  return migration;
}

function readNewest(store, prefix, limit, before) {
  const upper = before ? [...prefix, ...before] : [...prefix, []];
  const range = IDBKeyRange.bound(prefix, upper, true, true);
  return new Promise((resolve, reject) => {
    const values = [];
    const request = store.openCursor(range, 'prev');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(values);
      values.push(cursor.value);
      if (values.length >= limit) resolve(values);
      else cursor.continue();
    };
  });
}

export async function listChat(bookId, { before, limit = 30 } = {}) {
  await migrateChat(bookId, !before);
  return withChatStore('readonly', async store => {
    const entries = await readNewest(store, entryPrefix(bookId), limit + 1, before);
    const hasMore = entries.length > limit;
    if (hasMore) entries.pop();
    const oldest = entries.at(-1);
    return { entries: entries.reverse(), nextCursor: hasMore ? [oldest.sentAt, oldest.id] : null };
  });
}

export async function getChat(bookId, id) {
  await migrateChat(bookId);
  return withChatStore('readonly', store => readEntry(store, bookId, id));
}

export async function recentChatTurns(bookId, key, limit = 4) {
  await migrateChat(bookId);
  return withChatStore('readonly', async store => {
    const keys = await readNewest(store, topicPrefix(bookId, key), limit);
    return Promise.all(keys.reverse().map(entry => requestResult(store.get(entry))));
  });
}

export async function claimChatTurn(bookId, entry) {
  await migrateChat(bookId);
  return withChatStore('readwrite', async store => {
    await requireCurrentImport(store, bookId, entry);
    const current = await readEntry(store, bookId, entry.id);
    const now = Date.now();
    if (current?.status === 'complete') return null;
    if (current?.status === 'pending' && now - current.startedAt < chatAttemptLifetime) {
      return entry.attemptId === current.attemptId ? current : null;
    }
    return writeEntry(store, bookId, { ...(current ?? entry), type: 'turn', status: 'pending',
      attemptId: entry.attemptId, startedAt: now });
  });
}

export async function saveChat(bookId, entry) {
  await migrateChat(bookId);
  return withChatStore('readwrite', async store => {
    await requireCurrentImport(store, bookId, entry);
    const current = await readEntry(store, bookId, entry.id);
    if (current?.type === 'explanation' || current?.status === 'complete' ||
        (current?.attemptId && current.attemptId !== entry.attemptId)) return current;
    return writeEntry(store, bookId, { ...entry, sentAt: current?.sentAt ?? entry.sentAt });
  });
}
