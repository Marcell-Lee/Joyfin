import {
  addGuestBook, guestBookApi, guestBooks, guestProfile, readGuestImportedBook, readGuestImportedFile,
  readGuestInsights, removeGuestBook, removeGuestImportedBook, saveGuestImportedBook, saveGuestInsights, saveGuestSupplement,
} from './guest-reading.js';
import { defaultGuestEndpoint, defaultGuestModelName, generateGuestModel, readGuestModel } from './guest-model.js';

export function publicPreviewConfig() {
  const mode = document.querySelector('meta[name="easy2read-mode"]')?.content;
  if (mode !== 'public-preview') return null;
  return {
    mode,
    hostedApi: false,
    dailyLimit: 100,
    ...(globalThis.EASY2READ_PUBLIC_CONFIG || {}),
  };
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: { ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.error || '请求失败，请重试。'), {
      status: response.status,
      payload,
      retryAfter: response.headers?.get?.('Retry-After'),
    });
  }
  return payload;
}

let sampleNotesPromise;

async function sampleNotes(config) {
  sampleNotesPromise ??= requestJson(config.notesUrl || './sample-notes.json').catch(() => ({}));
  return sampleNotesPromise;
}

async function publicHash(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function sampleItems(anchors, notes) {
  return anchors.flatMap(anchor => {
    const explanation = notes[anchor.quote];
    if (!explanation) return [];
    return [{
      id: 'note-1',
      passage: {
        anchorId: anchor.id,
        start: 0,
        end: anchor.quote.length,
        quote: anchor.quote,
        cfi: anchor.cfi,
      },
      evidenceAnchorIds: [anchor.id],
      relatedNoteIds: [],
      explanation,
    }];
  }).slice(0, 1).map((item, index) => ({ ...item, id: `note-${index + 1}` }));
}

export async function publicApiRequest(path, options, config, { allowGeneration = false } = {}) {
  if (config.guestReading) return guestRequest(path, options, config, allowGeneration);
  const method = options?.method || 'GET';
  const body = options?.body ? JSON.parse(options.body) : undefined;
  if (path === '/api/catalog') return requestJson(config.catalogUrl || './api/catalog.json');
  if (path === '/api/books' && method === 'GET') return requestJson(config.booksUrl || './api/books.json');
  if (path === '/api/reader-profile') {
    return {
      languageDepth: 'daily',
      companionPreference: '',
      surveyStatus: 'skipped',
      version: 1,
      updatedAt: null,
    };
  }
  if (/^\/api\/books\/sample\/annotations/.test(path)) return { annotations: [] };
  if (/^\/api\/books\/sample\/bookmarks/.test(path)) return { bookmarks: [] };
  if (/^\/api\/books\/sample\/location$/.test(path)) return { ok: true };
  if (/^\/api\/books\/sample\/settings$/.test(path)) {
    return { generateBackground: false, useBackground: false, spoilerFree: true, background: null };
  }
  if (/^\/api\/books\/sample\/note-feedback/.test(path)) {
    return method === 'PUT' ? { vote: body?.vote ?? null, comment: body?.comment || '' } :
      { vote: null, comment: '' };
  }
  const generationPath = /^\/api\/books\/sample\/(supplements|sentence-supplements|paragraph-supplements|manual-supplements)$/.exec(path);
  if (generationPath) {
    const kind = generationPath[1];
    if (allowGeneration && body?.generate && config.hostedApi && config.generationUrl) {
      return requestJson(config.generationUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, bookId: 'sample', payload: body }),
      });
    }
    const notes = await sampleNotes(config);
    if (kind === 'supplements') {
      const items = (body?.candidates || []).flatMap(candidate => {
        const explanation = notes[candidate.quote];
        return explanation ? [{ cfi: candidate.cfi, quote: candidate.quote, kind: 'text', text: explanation }] : [];
      });
      return { state: 'ready', items };
    }
    if (kind === 'sentence-supplements') {
      return {
        state: 'ready',
        sentences: await Promise.all((body?.targets || []).map(async target => {
          const items = sampleItems(target.anchors || [], notes);
          const analysisId = await publicHash(['public-sample', target.cfi, items]);
          return {
            id: target.id,
            cfi: target.cfi,
            paragraphId: await publicHash(['public-paragraph', target.cfi]),
            analysisId: items.length ? analysisId : null,
            state: items.length ? 'ready' : 'insufficient',
            items: items.map(item => ({
              ...item,
              analysisId,
              supplementKey: null,
              supplementPassageCfi: item.passage.cfi,
            })),
            origin: 'auto',
            traceId: null,
            covered: true,
          };
        })),
      };
    }
    if (kind === 'paragraph-supplements') {
      return {
        state: 'ready',
        paragraphs: await Promise.all((body?.paragraphs || []).map(async paragraph => {
          const items = sampleItems((paragraph.anchors || []).filter(anchor =>
            body.targetAnchorIds?.includes?.(anchor.id) || !body.targetAnchorIds), notes);
          const analysisId = await publicHash(['public-sample', paragraph.cfi, items]);
          return {
            cfi: paragraph.cfi,
            paragraphId: await publicHash(['public-paragraph', paragraph.cfi]),
            analysisId: items.length ? analysisId : null,
            state: items.length ? 'ready' : 'insufficient',
            items: items.map(item => ({
              ...item,
              analysisId,
              supplementKey: null,
              supplementPassageCfi: item.passage.cfi,
            })),
            traceId: null,
          };
        })),
      };
    }
    return {
      state: 'idle',
      selection: {
        ...(body?.selection || {}),
        analysisId: null,
        traceId: null,
        state: 'idle',
        items: [],
      },
    };
  }
  throw Object.assign(new Error('当前公开试读仅提供样书与预制会意。'), { code: 'public_preview_only' });
}

const publicBookRoute = /^\/api\/books\/(sample|[a-f0-9]{64})\/(.+)$/;
const catalogAddRoute = /^\/api\/catalog\/([a-f0-9]{64})\/add$/;
const shelfBookRoute = /^\/api\/books\/([a-f0-9]{64})$/;
const guestLocalPaths = new Set(['/api/books', '/api/catalog', '/api/reader-profile', '/api/model-settings', '/api/activity']);
const readableBookActions = new Set(['location', 'bookmarks', 'annotations', 'settings', 'guest-chat', 'note-feedback',
  'supplements', 'sentence-supplements', 'paragraph-supplements', 'manual-supplements', 'fish-chat', 'background']);

function guestUnavailable(message = '当前只能阅读已开放的书籍。', status = 404) {
  return Object.assign(new Error(message), { status, payload: { error: message } });
}

const guestCatalogRequests = new Map();

// Mobile shelf entries contain their own bytes. The online directory is only
// used by the catalog page and explicit downloads, never to reopen a local book.
let mobileBooks = new Map();
const mobileDownloads = new Map();

async function refreshMobileCatalog() {
  const { loadOnlineCatalog } = await import('./online-catalog.js');
  const catalog = await loadOnlineCatalog();
  mobileBooks = new Map(catalog.books.map(book => [book.id, book]));
  return { ...catalog, online: true };
}

async function downloadMobileBook(id) {
  const existing = await readGuestImportedBook(id, { withReading: true });
  if (existing) return { book: existing, created: false };
  if (!mobileBooks.has(id)) await refreshMobileCatalog();
  const item = mobileBooks.get(id);
  if (!item) throw guestUnavailable('这本书已下架，请刷新书城。');
  const { downloadCatalogBook } = await import('./online-catalog.js');
  const bytes = await downloadCatalogBook(item);
  const mediaType = 'application/epub+zip';
  const book = await saveGuestImportedBook(new Blob([bytes], { type: mediaType }), {
    id, title: item.title, author: item.author, bookSource: 'catalog', format: 'epub', mediaType,
  });
  return { book, created: !book.alreadyImported };
}

function addMobileBook(id) {
  if (!mobileDownloads.has(id)) {
    mobileDownloads.set(id, downloadMobileBook(id).finally(() => mobileDownloads.delete(id)));
  }
  return mobileDownloads.get(id);
}

function guestCatalog(config) {
  const key = config.catalogUrl;
  if (!guestCatalogRequests.has(key)) {
    const request = requestJson(key).then(catalog => {
      const readable = new Map((catalog.books ?? [])
        .filter(book => book.publicReadable === true &&
          /^[a-f0-9]{64}$/.test(book.id) && book.fileUrl === `./books/${book.id}.epub`)
        .map(book => [book.id, book]));
      return { catalog, readable };
    }).catch(error => {
      guestCatalogRequests.delete(key);
      throw error;
    });
    guestCatalogRequests.set(key, request);
  }
  return guestCatalogRequests.get(key);
}

async function guestGenerate(config, model, kind, bookId, payload, signal) {
  if (model.source === 'personal') {
    const health = await requestJson('/api/health', { cache: 'no-store', signal });
    if (health.version !== config.buildId) throw guestUnavailable('鱼悦读已更新，请刷新页面后重试。', 409);
    return generateGuestModel(kind, payload, model, { signal });
  }
  if (config.mobileInstall || bookId !== config.bookId) {
    throw guestUnavailable('这本书可使用个人 API Key 进行 AI 伴读。', 503);
  }
  if (!config.generationUrl) throw guestUnavailable('在线 AI 暂不可用，可以继续阅读。', 503);
  return requestJson(config.generationUrl, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Easy2Read-Build': config.buildId },
    body: JSON.stringify({ kind, bookId, payload }),
  });
}

const guestInsightBatch = 12;
const guestInsightJobs = new Map();
const guestInsightBundles = new Map();

function guestRetryDelay(error, attempt) {
  const code = error.payload?.code;
  if ((typeof code === 'string' && code.startsWith('guest_budget_')) || ['guest_source_unavailable', 'guest_model_unavailable',
    'guest_model_unconfigured', 'guest_model_upstream_rejected', 'guest_model_incomplete',
    'guest_model_invalid_format'].includes(code)) return null;
  if (![408, 429, 500, 502, 503, 504].includes(error.status) && !(error instanceof TypeError)) return null;
  const header = error.retryAfter?.trim();
  const delay = !header ? NaN : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Math.max(500 * 2 ** (attempt - 1), Number.isFinite(delay) ? delay : 0);
}

async function generateGuestBatch(generate, signal, retry) {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await generate();
    } catch (error) {
      signal?.throwIfAborted();
      const delay = retry && attempt < 3 ? guestRetryDelay(error, attempt) : null;
      if (delay === null) throw error;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', abort);
          resolve();
        }, Math.min(delay, 2 ** 31 - 1));
        function abort() {
          clearTimeout(timer);
          reject(signal.reason);
        }
        signal?.addEventListener('abort', abort, { once: true });
      });
    }
  }
}

function sharedGuestInsights(config, bookId) {
  const url = config.guestInsightsUrl;
  if (bookId !== config.bookId || !url) return undefined;
  if (!guestInsightBundles.has(url)) {
    const pending = requestJson(url, { cache: 'force-cache', signal: AbortSignal.timeout(5000) }).then(bundle => {
      if (bundle.schemaVersion !== 1 || bundle.bookId !== bookId ||
          !bundle.entries || typeof bundle.entries !== 'object' || Array.isArray(bundle.entries)) {
        throw new Error('Invalid shared guest insights');
      }
      return bundle.entries;
    }).catch(() => {
      guestInsightBundles.delete(url);
      return undefined;
    });
    guestInsightBundles.set(url, pending);
  }
  return guestInsightBundles.get(url);
}

async function guestInsights(config, model, bookId, body, { signal, onBatch } = {}) {
  const targets = (body?.targets ?? []).filter(target => target.anchors?.[0]?.quote?.length <= 2000);
  // Keep the original DeepSeek cache and isolate other providers without storing credentials.
  const custom = config.mobileInstall && (model.url !== defaultGuestEndpoint || model.name !== defaultGuestModelName);
  const source = custom ? 'personal:' + await publicHash([model.url, model.name])
    : bookId === config.bookId ? model.source : 'personal';
  const shared = source === 'official' && targets.length ? sharedGuestInsights(config, bookId) : undefined;
  const cached = await readGuestInsights(bookId, source, targets, shared);
  if (!body.generate) return { state: 'ready', sentences: cached };
  const candidates = targets.filter((target, index) => !cached[index].covered && !target.readOnly &&
    target.anchors[0].quote.length <= 600);
  for (let offset = 0; offset < candidates.length; offset += guestInsightBatch) {
    signal?.throwIfAborted();
    const batch = candidates.slice(offset, offset + guestInsightBatch);
    const requestKey = JSON.stringify([bookId, source, batch.map(target => target.cfi), Boolean(onBatch)]);
    let job = guestInsightJobs.get(requestKey);
    if (!job || job.signal?.aborted) {
      const selected = batch.map(({ id, cfi, anchors }) => ({
        id, cfi, ...(model.source === 'official' ? { text: anchors[0].quote } :
          { anchors: [anchors[0]] }),
      }));
      const entry = { signal };
      entry.promise = Promise.resolve().then(() => generateGuestBatch(() => guestGenerate(config, model,
        'sentence-supplements', bookId, { targets: selected }, signal), signal, Boolean(onBatch)))
        .then(result => saveGuestInsights(bookId, source, batch, result.sentences ?? []))
        .finally(() => {
          if (guestInsightJobs.get(requestKey) === entry) guestInsightJobs.delete(requestKey);
        });
      guestInsightJobs.set(requestKey, entry);
      job = entry;
    }
    await job.promise;
    signal?.throwIfAborted();
    if (onBatch) await onBatch(await readGuestInsights(bookId, source, batch, shared));
  }
  return { state: 'ready', sentences: candidates.length ? await readGuestInsights(bookId, source, targets, shared) : cached };
}

async function guestRequest(path, options, config, allowGeneration) {
  const [pathname, query = ''] = path.split('?');
  const method = options?.method?.toUpperCase() || 'GET';
  const body = options?.body ? JSON.parse(options.body) : undefined;
  if (pathname === '/api/books' && method === 'GET') {
    return guestBooks(config, requestJson, async () => (await guestCatalog(config)).readable);
  }
  if (pathname === '/api/catalog' && method === 'GET') {
    return config.mobileInstall ? refreshMobileCatalog() : (await guestCatalog(config)).catalog;
  }
  if (pathname === '/api/reader-profile') return guestProfile(method, body);
  if (pathname === '/api/model-settings') return { url: '', name: '', hasKey: false, publicPreview: true };
  if (pathname === '/api/activity') return { ok: true };
  const [, addId] = catalogAddRoute.exec(pathname) ?? [];
  const [, removeId] = shelfBookRoute.exec(pathname) ?? [];
  if ((addId && method === 'POST') || (removeId && method === 'DELETE')) {
    const id = addId ?? removeId;
    if (id === config.bookId) throw guestUnavailable('默认样书已在书架上。', 405);
    if (removeId && await readGuestImportedBook(id)) return removeGuestImportedBook(id);
    if (config.mobileInstall) {
      if (addId) return addMobileBook(addId);
      throw guestUnavailable('书架上没有这本书。');
    }
    const book = (await guestCatalog(config)).readable.get(id);
    if (!book) throw guestUnavailable();
    return addId ? addGuestBook(book) : removeGuestBook(book);
  }
  const [, bookId, action] = publicBookRoute.exec(pathname) ?? [];
  const imported = bookId && bookId !== config.bookId && bookId !== 'sample' && await readGuestImportedBook(bookId);
  if (!bookId || (bookId !== config.bookId && bookId !== 'sample' && !imported &&
      (config.mobileInstall || !(await guestCatalog(config)).readable.has(bookId)))) throw guestUnavailable();
  const local = await guestBookApi(bookId, action, method, new URLSearchParams(query), body);
  if (local !== undefined) return local;

  const directGeneration = action === 'fish-chat' || (action === 'manual-supplements' && allowGeneration && body?.generate);
  if (method === 'POST' && directGeneration) {
    if (bookId === 'sample' && !config.mobileInstall) throw guestUnavailable('当前书籍暂未开放在线 AI。', 503);
    const result = await guestGenerate(config, readGuestModel(), action, bookId, body, options?.signal);
    if (action === 'manual-supplements') {
      await saveGuestSupplement(bookId, { ...body.selection, ...result.selection, items: result.selection?.items ?? [] },
        imported?.importInstance);
    }
    return result;
  }
  if (bookId === 'sample') return publicApiRequest(pathname, options, { ...config, guestReading: false });

  const emptyAnalysis = target => ({
    id: target.id, cfi: target.cfi, paragraphId: null, analysisId: null,
    state: 'insufficient', items: [], origin: 'auto', traceId: null, covered: true,
  });
  if (action === 'sentence-supplements') {
    const model = readGuestModel();
    return guestInsights(config, model, bookId, {
      ...body, generate: (!imported || config.mobileInstall && Boolean(model.key)) &&
        allowGeneration && model.automatic && body?.generate &&
        (model.source === 'personal' || bookId === config.bookId),
    }, options);
  }
  if (action === 'paragraph-supplements') {
    return { state: 'ready', paragraphs: (body?.paragraphs ?? []).map(emptyAnalysis) };
  }
  if (action === 'supplements') return { state: 'ready', items: [] };
  if (action === 'manual-supplements') return {
    state: 'idle', selection: { ...body?.selection, analysisId: null, state: 'idle', items: [] },
  };
  throw guestUnavailable('当前公开阅读模式暂未开放这个操作。', 503);
}

export async function publicGuestFetch(input, init, config, nativeFetch) {
  const request = input instanceof Request ? input : null;
  const url = new URL(request?.url ?? String(input), location.href);
  // Custom WKWebView schemes can serialize their URL origin as "null".
  const local = config.mobileInstall ? url.protocol === location.protocol && url.host === location.host
    : url.origin === location.origin;
  if (!local) return nativeFetch(input, init);
  const [, bookId, bookAction] = publicBookRoute.exec(url.pathname) ?? [];
  if (bookAction === 'file') {
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) return Response.json({ error: '此操作不可用。' }, { status: 405 });
    if (bookId === config.bookId) return nativeFetch(config.bookUrl, init);
    if (bookId === 'sample') return nativeFetch(config.sampleUrl, init);
    const imported = await readGuestImportedFile(bookId);
    if (imported) return new Response(method === 'HEAD' ? null : imported, {
      headers: { 'Content-Type': imported.type, 'Content-Length': String(imported.size), 'Cache-Control': 'no-store' },
    });
    if (config.mobileInstall) return Response.json({ error: '本机没有这本书，请从书城重新下载。' }, { status: 404 });
    const book = (await guestCatalog(config)).readable.get(bookId);
    if (book) return nativeFetch(book.fileUrl, init);
    return Response.json({ error: '当前只能阅读已开放的书籍。' }, { status: 404 });
  }
  if (url.pathname === '/api/health' && !config.hostedApi) {
    return Response.json({ ok: true, app: '鱼悦读 · Joyfin', version: config.buildId, mode: config.mode, guestReading: true });
  }
  if (!guestLocalPaths.has(url.pathname) && !readableBookActions.has(bookAction?.split('/')[0]) &&
      !catalogAddRoute.test(url.pathname) && !shelfBookRoute.test(url.pathname)) {
    return nativeFetch(input, init);
  }
  const options = {
    method: init?.method ?? request?.method ?? 'GET',
    body: init?.body ?? (request && !['GET', 'HEAD'].includes(request.method) ? await request.clone().text() : undefined),
    signal: init?.signal ?? request?.signal,
  };
  try {
    return Response.json(await guestRequest(url.pathname + url.search, options, config, true));
  } catch (error) {
    return Response.json(error.payload ?? { error: error.message }, { status: error.status ?? 500 });
  }
}

export function createPublicAccount({
  button,
  dialog,
  config,
  request = requestJson,
  onChange = () => {},
}) {
  const $ = id => document.getElementById(id);
  let session = null;
  let quota = null;
  let resolveGate;
  let gatePromise;
  let busy = false;

  function signedIn() {
    return Boolean(session?.authenticated && session?.user?.username);
  }

  function setStatus(message, error = false) {
    const status = $('public-account-status');
    status.textContent = message;
    status.dataset.state = error ? 'error' : '';
  }

  function render() {
    button.hidden = !config?.hostedApi;
    button.textContent = signedIn()
      ? `${session.user.username}${quota ? ` · 今日 ${quota.remaining}/${quota.limit}` : ''}`
      : '登录';
    $('public-account-guest').hidden = signedIn();
    $('public-account-signed').hidden = !signedIn();
    $('public-account-name').textContent = session?.user?.username || '';
    $('public-daily-limit').textContent = String(quota?.limit ?? config?.dailyLimit ?? 100);
    $('public-account-quota').textContent = quota
      ? `今日已生成 ${quota.used} 条，还剩 ${quota.remaining} 条。${quota.resetAt ? `下次恢复：${new Date(quota.resetAt).toLocaleString('zh-CN', { hour12: false })}` : ''}`
      : '正在读取今日额度…';
    for (const id of ['public-login', 'public-register', 'public-logout']) $(id).disabled = busy;
    onChange({ signedIn: signedIn(), session, quota });
  }

  async function loadQuota() {
    if (!signedIn()) {
      quota = null;
      return null;
    }
    quota = await request('/api/insight-quota');
    return quota;
  }

  async function load() {
    if (!config?.hostedApi) return null;
    try {
      session = await request('/api/auth/session');
      await loadQuota();
    } catch (error) {
      session = null;
      quota = null;
      if (error.status !== 401) setStatus(error.message || '账号状态读取失败。', true);
    }
    render();
    return session;
  }

  function closeGate(value) {
    const resolve = resolveGate;
    resolveGate = undefined;
    gatePromise = undefined;
    if (dialog.open) dialog.close();
    resolve?.(value);
  }

  function openGate() {
    if (!config?.hostedApi) {
      throw Object.assign(new Error('官网在线生成尚未开通，当前可以浏览书城、翻开样书和查看预制会意。'), {
        code: 'hosted_unavailable',
      });
    }
    if (gatePromise) return gatePromise;
    setStatus('');
    gatePromise = new Promise(resolve => {
      resolveGate = resolve;
    });
    if (!dialog.open) dialog.showModal();
    $('public-username').focus();
    return gatePromise;
  }

  async function authenticate(action) {
    if (busy) return;
    const username = $('public-username').value.trim();
    const password = $('public-password').value;
    if (!username || password.length < 8) {
      setStatus('请输入用户名，密码至少 8 位。', true);
      return;
    }
    busy = true;
    setStatus(action === 'register' ? '正在注册…' : '正在登录…');
    render();
    try {
      session = await request(`/api/auth/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      $('public-password').value = '';
      await loadQuota();
      setStatus('');
      busy = false;
      render();
      closeGate(true);
    } catch (error) {
      busy = false;
      setStatus(error.message || (action === 'register' ? '注册失败，请重试。' : '登录失败，请重试。'), true);
      render();
    }
  }

  $('public-account-form').onsubmit = event => {
    event.preventDefault();
    void authenticate('login');
  };
  $('public-register').onclick = () => void authenticate('register');
  $('public-logout').onclick = async () => {
    if (busy) return;
    busy = true;
    render();
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } finally {
      session = null;
      quota = null;
      busy = false;
      render();
    }
  };
  button.onclick = () => {
    setStatus('');
    if (!dialog.open) dialog.showModal();
    $('public-username').focus();
  };
  $('close-public-account').onclick = () => closeGate(false);
  dialog.addEventListener('close', () => {
    const resolve = resolveGate;
    resolveGate = undefined;
    gatePromise = undefined;
    resolve?.(false);
  });
  render();
  void load();

  return {
    load,
    loadQuota,
    ensureSignedIn: async () => {
      await load();
      return signedIn() || openGate();
    },
    get session() { return session; },
    get quota() { return quota; },
    clear() {
      session = null;
      quota = null;
      render();
    },
  };
}
