import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const guestOutputTokens = 512;
const maxSentenceTargets = 12;
const modelTimeoutMs = 55_000;
const sourceWindowMs = 60_000;
const leaseMs = modelTimeoutMs + 10_000;
const dayKey = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

export { guestOutputTokens };

export const guestBudgetMessages = Object.freeze({
  guest_budget_paused: '全站官方模型的共享日预算已耗尽，请明天重试，或配置个人 DeepSeek API Key。',
  guest_budget_disabled: '全站官方模型已暂停，可以配置个人 DeepSeek API Key 继续使用。',
});

function failure(status, code, message, retryAfter) {
  return Object.assign(new Error(message), { status, code, retryAfter });
}

function invalid(message = '在线会意请求无效。') {
  return failure(400, 'invalid_guest_request', message);
}

function boundedText(value, limit) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length > limit) throw invalid('输入内容过长，请缩短后重试。');
  return trimmed;
}

const compact = value => value.normalize('NFC').replace(/\s+/gu, '');

function sourceSelection(source, quote, cfi, quoteLimit = 1200, contextText) {
  const address = boundedText(cfi, 2048);
  const part = /^epubcfi\(\/6\/(\d+)(?:\[[^\]]*\])?!/.exec(address);
  const index = Number(part?.[1]) / 2 - 1;
  const chapter = source.chapters[index];
  const key = compact(boundedText(quote, quoteLimit));
  if (!key || !Number.isInteger(index) || typeof chapter !== 'string') return null;
  const hint = compact(boundedText(contextText, 1200));
  const hintStart = hint ? chapter.indexOf(hint) : -1;
  const hintQuote = hint.lastIndexOf(key);
  // Use the hint only to locate a matching occurrence. The prompt uses published text.
  const matchingHint = hintStart >= 0 && hintStart === chapter.lastIndexOf(hint) && hintQuote >= 0 &&
    (hint.endsWith(key) || hintQuote === hint.indexOf(key));
  const offset = matchingHint ? hintStart + hintQuote : chapter.indexOf(key);
  if (offset < 0) return null;
  return { address, index, key, context: chapter.slice(Math.max(0, offset - 240), offset + key.length) };
}

function verifySentenceTargets(source, targets) {
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > maxSentenceTargets) {
    throw invalid('每次最多分析 12 句原文。');
  }
  const ids = new Set();
  const addresses = new Set();
  let section;
  return targets.map(target => {
    const id = boundedText(target?.id, 2048);
    const quote = boundedText(target?.text, 2000);
    const selection = sourceSelection(source, quote, target?.cfi, 2000);
    if (!id || ids.has(id) || !selection || addresses.has(selection.address) ||
        (section !== undefined && section !== selection.index)) {
      throw invalid('自动洞察只能分析同一章节内可定位的原文。');
    }
    ids.add(id);
    addresses.add(selection.address);
    section = selection.index;
    return { id, cfi: selection.address, quote };
  });
}

function chatConversation(input) {
  const message = boundedText(input.message, 2000);
  const history = input.history ?? [];
  if (!message || !Array.isArray(history) || history.length > 8) throw invalid();
  return {
    message,
    history: history.map(turn => {
      if (!['user', 'assistant'].includes(turn?.role)) throw invalid();
      return { role: turn.role, content: boundedText(turn.content, 4000).slice(0, 800) };
    }).filter(turn => turn.content).slice(-4),
  };
}

function guestPayload(source, build, body) {
  if (!body || body.bookId !== build.publicBookId ||
      !['fish-chat', 'manual-supplements', 'sentence-supplements'].includes(body.kind) ||
      !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) throw invalid();
  const input = body.payload;
  if (input.scope !== undefined && (body.kind !== 'fish-chat' || input.scope !== 'about-joyfin')) throw invalid();
  if (body.kind === 'sentence-supplements') return { targets: verifySentenceTargets(source, input.targets) };
  if (body.kind === 'manual-supplements') {
    const quote = boundedText(input.selection?.quote, 1200);
    const selection = sourceSelection(source, quote, input.selection?.rangeCfi);
    if (!selection || input.selection.sectionIndex !== selection.index) throw invalid('请先在《红楼梦》中选中一句原文。');
    const paragraphCfi = boundedText(input.selection.paragraphCfi, 2048);
    if (!paragraphCfi.startsWith('epubcfi(')) throw invalid();
    return {
      selection: { quote, rangeCfi: selection.address, paragraphCfi, sectionIndex: selection.index },
      target: { cfi: selection.address, text: quote },
      contextText: selection.context,
    };
  }

  const references = input.references ?? [];
  if (!Array.isArray(references) || references.length > 8) throw invalid();
  if (input.scope === 'about-joyfin') {
    if (references.length || [input.quote, input.cfi, input.explanation, input.contextText]
      .some(value => value !== undefined && value !== '')) throw invalid();
    return { scope: 'about-joyfin', ...chatConversation(input) };
  }
  const originals = new Map();
  for (const reference of references) {
    if (reference?.role !== 'source') continue;
    const selected = sourceSelection(source, reference.quote, reference.cfi, 1200, reference.contextText);
    if (!selected || compact(boundedText(reference.text, 1200)) !== selected.key) {
      throw invalid('引用的原文暂时无法定位，请重新选取。');
    }
    originals.set(reference, selected);
  }
  const selection = originals.values().next().value ?? [input, ...references].reduce((found, item) =>
    found || sourceSelection(source, item?.quote, item?.cfi), null);
  if (!selection) throw invalid('请先引用或点开一句原文，再继续提问。');
  const { message, history } = chatConversation(input);
  const tutorial = selection.key === compact(source.tutorial?.quote || '');
  return {
    message,
    quote: selection.key,
    contextText: selection.context,
    explanation: tutorial ? source.tutorial.explanation : boundedText(input.explanation, 1000),
    history,
    references: references.slice(-3).map(reference => {
      const original = originals.get(reference);
      return original
        ? { role: 'source', text: original.key.slice(0, 600), contextText: original.context }
        : { role: reference?.role === 'assistant' ? 'assistant' : 'user',
          text: boundedText(reference?.text, 2400).slice(0, 600) };
    }).filter(reference => reference.text),
  };
}

function safeLimit(value, name, minimum = 1) {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < minimum) throw new TypeError(`Invalid guest AI limit: ${name}`);
  return count;
}

export function createGuestGeneration(db, {
  publicRoot,
  generate,
  now,
  limits: {
    dailyTokens = process.env.HOSTED_GUEST_DAILY_TOKEN_BUDGET ?? 250_000,
    concurrent = process.env.HOSTED_GUEST_CONCURRENT ?? 12,
    sourceConcurrent = process.env.HOSTED_GUEST_SOURCE_CONCURRENT ?? 6,
    sourceRequests = process.env.HOSTED_GUEST_SOURCE_REQUESTS_PER_MINUTE ?? 60,
  } = {},
}) {
  const budget = safeLimit(dailyTokens, 'dailyTokens', 0);
  const simultaneous = safeLimit(concurrent, 'concurrent');
  const simultaneousAtSource = safeLimit(sourceConcurrent, 'sourceConcurrent');
  const requestsBySource = safeLimit(sourceRequests, 'sourceRequests');
  db.exec(`
    CREATE TABLE IF NOT EXISTS guest_ai_key (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      secret TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS guest_ai_calls (
      id INTEGER PRIMARY KEY,
      day TEXT NOT NULL,
      charged INTEGER NOT NULL,
      started INTEGER NOT NULL,
      source_key TEXT,
      request_key TEXT,
      expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS guest_ai_call_day ON guest_ai_calls(day);
    CREATE INDEX IF NOT EXISTS guest_ai_call_source ON guest_ai_calls(source_key, started);
  `);
  db.prepare('INSERT OR IGNORE INTO guest_ai_key VALUES (1, ?)').run(randomBytes(32).toString('hex'));
  const { secret } = db.prepare('SELECT secret FROM guest_ai_key WHERE id = 1').get();
  const digest = value => createHmac('sha256', secret).update(value).digest('hex');
  const inFlight = new Map();
  const billed = db.prepare(`
    SELECT coalesce(sum(charged), 0) AS total,
           coalesce(sum(CASE WHEN expires <= ? THEN charged ELSE 0 END), 0) AS settled
    FROM guest_ai_calls WHERE day = ?
  `);
  const active = db.prepare('SELECT count(*) AS total FROM guest_ai_calls WHERE expires > ?');
  const activeBySource = db.prepare('SELECT count(*) AS total FROM guest_ai_calls WHERE source_key = ? AND expires > ?');
  const recentBySource = db.prepare('SELECT count(*) AS total FROM guest_ai_calls WHERE source_key = ? AND started > ?');
  const duplicate = db.prepare('SELECT id FROM guest_ai_calls WHERE request_key = ? AND expires > ?');
  const admit = db.prepare('INSERT INTO guest_ai_calls (day, charged, started, source_key, request_key, expires) VALUES (?, ?, ?, ?, ?, ?)');
  const settle = db.prepare('UPDATE guest_ai_calls SET charged = ?, request_key = NULL, expires = 0 WHERE id = ?');
  const expire = db.prepare(`
    UPDATE guest_ai_calls SET source_key = NULL, request_key = NULL
    WHERE source_key IS NOT NULL AND started <= ? AND expires <= ?
  `);
  const clean = db.prepare('DELETE FROM guest_ai_calls WHERE started < ?');
  const busy = (seconds = 5) => failure(429, 'guest_rate_limited', '请求较多，请稍后重试。', seconds);
  let cachedSource;

  function prune() {
    const time = now();
    expire.run(time - sourceWindowMs, time);
    clean.run(time - 3 * 24 * 60 * 60_000);
  }

  async function loadSource(build) {
    if (!cachedSource || cachedSource.buildId !== build.buildId) {
      const value = {
        buildId: build.buildId,
        pending: readFile(join(publicRoot, 'books/guest-source.json'), 'utf8').then(JSON.parse).then(source => {
          if (source.bookId !== build.publicBookId || !Array.isArray(source.chapters)) throw new Error('Invalid source manifest');
          return { ...source, chapters: source.chapters.map(chapter => typeof chapter === 'string' ? compact(chapter) : null) };
        }),
      };
      cachedSource = value;
      value.pending.catch(() => {
        if (cachedSource === value) cachedSource = null;
      });
    }
    try {
      return await cachedSource.pending;
    } catch {
      throw failure(503, 'guest_source_unavailable', '在线伴读暂时不可用，请稍后重试。');
    }
  }

  function reserve(sourceKey, requestKey, ceiling) {
    const time = now();
    const day = dayKey.format(new Date(time));
    db.exec('BEGIN IMMEDIATE');
    try {
      if (duplicate.get(requestKey, time)) throw busy(2);
      if (recentBySource.get(sourceKey, time - sourceWindowMs).total >= requestsBySource) throw busy(60);
      if (activeBySource.get(sourceKey, time).total >= simultaneousAtSource || active.get(time).total >= simultaneous) {
        throw busy();
      }
      const usage = billed.get(time, day);
      if (usage.total + ceiling > budget) {
        if (usage.settled + ceiling <= budget) throw busy();
        throw failure(503, 'guest_budget_paused', guestBudgetMessages.guest_budget_paused);
      }
      const id = admit.run(day, ceiling, time, sourceKey, requestKey, time + leaseMs).lastInsertRowid;
      db.exec('COMMIT');
      return id;
    } catch (cause) {
      db.exec('ROLLBACK');
      throw cause;
    }
  }

  async function run({ body, build, sourceAddress }) {
    if (!build.hostedApi) throw failure(503, 'guest_model_unavailable', '在线伴读暂时不可用，请稍后重试。');
    const source = await loadSource(build);
    const payload = guestPayload(source, build, body);
    if (budget === 0) throw failure(503, 'guest_budget_disabled', guestBudgetMessages.guest_budget_disabled);
    const sourceKey = digest(sourceAddress);
    const requestKey = digest(JSON.stringify([sourceKey, build.buildId, body.kind, payload]));
    if (inFlight.has(requestKey)) return inFlight.get(requestKey);
    // UTF-8 bytes provide a conservative input ceiling for the model's byte-pair tokenizer.
    const ceiling = Buffer.byteLength(JSON.stringify(payload)) + 1024 + guestOutputTokens;
    const id = reserve(sourceKey, requestKey, ceiling);
    const task = (async () => {
      let actual = ceiling;
      try {
        const { usageTokens, ...result } = await generate({
          kind: body.kind, payload, bookId: build.publicBookId,
          generationKey: requestKey, guest: true, signal: AbortSignal.timeout(modelTimeoutMs),
        });
        if (Number.isSafeInteger(usageTokens) && usageTokens >= 0) actual = usageTokens;
        return result;
      } finally {
        settle.run(actual, id);
      }
    })().finally(() => inFlight.delete(requestKey));
    inFlight.set(requestKey, task);
    return task;
  }
  return { run, prune };
}
