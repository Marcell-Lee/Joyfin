import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdirSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { dirname, extname, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AuthError,
  clearSessionCookieHeader,
  createAuthService,
  parseCookies,
} from './auth.mjs';
import { createQuotaService, QuotaError } from './quota-service.mjs';
import { createHostedModelGenerator } from './model-generator.mjs';
import { createGuestGeneration, guestBudgetMessages } from './guest-generation.mjs';

const jsonType = 'application/json; charset=utf-8';
const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline' blob:",
  "manifest-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "media-src blob: data:",
  "frame-src blob:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
const guestContentSecurityPolicy = contentSecurityPolicy.replace(
  "connect-src 'self'", "connect-src 'self' https://api.deepseek.com",
);
const mime = {
  '.css': 'text/css; charset=utf-8',
  '.epub': 'application/epub+zip',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.icc': 'application/vnd.iccprofile',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function inside(root, target) {
  return target === root || target.startsWith(root + sep);
}

function json(res, value, status = 200, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'Content-Type': jsonType,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

async function readJson(req, limit = 256_000) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('请求内容过大。'), { status: 413 });
    chunks.push(chunk);
  }
  if (!length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('请求内容不是有效 JSON。'), { status: 400 });
  }
}

function sameOrigin(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function clientAddress(req, trustProxy) {
  if (trustProxy) {
    const cloudflare = req.headers['cf-connecting-ip'];
    if (typeof cloudflare === 'string') {
      const address = cloudflare.trim();
      if (address) return address;
    }
  }
  return req.socket.remoteAddress || '';
}

function currentBuild(publicRoot) {
  if (!publicRoot) return null;
  try {
    const summary = JSON.parse(readFileSync(resolve(publicRoot, 'build.json'), 'utf8'));
    return typeof summary.buildId === 'string' && summary.buildId.trim() ? summary : null;
  } catch {
    return null;
  }
}

function generationKeyFor(req, body) {
  const supplied = req.headers['idempotency-key'] || body?.generationKey;
  if (supplied !== undefined) {
    if (typeof supplied !== 'string' || !/^[\w:.-]{8,200}$/.test(supplied)) {
      throw Object.assign(new Error('生成幂等标识无效。'), { status: 400 });
    }
    return supplied;
  }
  return createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
}

function validateGeneration(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !['supplements', 'sentence-supplements', 'paragraph-supplements', 'manual-supplements'].includes(body.kind) ||
      body.bookId !== 'sample' || !body.payload || typeof body.payload !== 'object' ||
      Array.isArray(body.payload)) {
    throw Object.assign(new Error('在线会意请求无效。'), { status: 400 });
  }
  return body;
}

function guestRequestDetails(body) {
  const kind = ['sentence-supplements', 'manual-supplements', 'fish-chat'].find(value => value === body?.kind);
  const targets = body?.payload?.targets;
  const addresses = kind === 'sentence-supplements' && Array.isArray(targets)
    ? targets.slice(0, 12).map(target => target?.cfi)
    : [body?.payload?.selection?.rangeCfi ?? body?.payload?.cfi];
  const cfis = addresses.filter(value => typeof value === 'string' && value.length <= 2048 &&
    /^epubcfi\(\/6\/\d+(?:\[[^\]]*\])?!/.test(value));
  const sectionIndex = Number(/^epubcfi\(\/6\/(\d+)/.exec(cfis[0])?.[1]) / 2 - 1;
  const batchId = cfis.length ? createHash('sha256').update(JSON.stringify(cfis)).digest('hex').slice(0, 12) : undefined;
  return { kind, sectionIndex: Number.isSafeInteger(sectionIndex) && sectionIndex >= 0 ? sectionIndex : undefined,
    batchId, batchSize: kind === 'sentence-supplements' && Array.isArray(targets) ? targets.length : undefined };
}

export function createHostedServer({
  databasePath = ':memory:',
  dailyLimit = process.env.DAILY_INSIGHT_LIMIT ?? 100,
  generate = async () => { throw Object.assign(new Error('托管生成器尚未配置。'), { status: 503 }); },
  publicDir = null,
  now = Date.now,
  sessionTtlMs = 30 * 24 * 60 * 60 * 1000,
  secureCookie = process.env.NODE_ENV === 'production',
  trustProxy = process.env.TRUST_PROXY === '1',
  rateLimit = 20,
  guestLimits,
  readerFailures,
} = {}) {
  if (databasePath !== ':memory:') mkdirSync(dirname(resolve(databasePath)), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2500; PRAGMA journal_mode = WAL;');
  const auth = createAuthService(db, { now, sessionTtlMs, secureCookie, rateLimit });
  const quota = createQuotaService(db, { dailyLimit, now });
  const publicRoot = publicDir ? resolve(publicDir) : null;
  const inFlight = new Map();
  const guestGeneration = createGuestGeneration(db, { publicRoot, generate, now, limits: guestLimits });

  async function serveStatic(res, pathname) {
    if (!publicRoot) return false;
    const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const path = resolve(publicRoot, requested);
    if (!inside(publicRoot, path)) return false;
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return false;
    const extension = extname(path);
    res.writeHead(200, {
      'Content-Type': mime[extension] || 'application/octet-stream',
      'Content-Length': info.size,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': ['.html', '.js', '.mjs', '.css', '.json', '.webmanifest'].includes(extension)
        ? 'no-cache'
        : 'public, max-age=3600',
    });
    createReadStream(path).pipe(res);
    return true;
  }

  const server = createServer(async (req, res) => {
    try {
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const entry = url.pathname === '/' || url.pathname.endsWith('.html');
      const build = entry || url.pathname.startsWith('/api/') ? currentBuild(publicRoot) : null;
      res.setHeader('Content-Security-Policy', entry && build?.guestReading
        ? guestContentSecurityPolicy : contentSecurityPolicy);
      if (url.pathname === '/api/health' && req.method === 'GET') {
        return json(res, {
          ok: true,
          app: '鱼悦读 · Joyfin',
          version: build?.buildId || 'public-preview',
          mode: 'public-preview',
        });
      }
      if (url.pathname.startsWith('/api/') && !sameOrigin(req)) {
        return json(res, { error: '请求来源不正确。', code: 'invalid_origin' }, 403);
      }
      if (url.pathname === '/api/reader-failures') {
        if (req.method !== 'POST') return json(res, { error: '接口未找到。', code: 'not_found' }, 404);
        const body = await readJson(req, 1024);
        const localPreview = !trustProxy && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
          ['127.0.0.1', '[::1]', 'localhost'].includes(new URL(req.headers.origin).hostname);
        if (readerFailures && localPreview) {
          readerFailures.record(body);
          return json(res, { ok: true }, 201);
        }
        return json(res, { ok: true });
      }
      if (build?.guestReading && (url.pathname.startsWith('/api/auth/') ||
          url.pathname === '/api/insight-quota')) {
        return json(res, { error: '登录暂未开放。', code: 'not_found' }, 404);
      }
      if (build?.guestReading && url.pathname === '/api/insights/generate' && req.method === 'POST') {
        const requestId = randomUUID();
        const headers = { 'X-Easy2Read-Request-Id': requestId };
        if (req.headers['x-easy2read-build'] !== build.buildId) {
          return json(res, { error: '鱼悦读已更新，请刷新页面后重试。', code: 'stale_build' }, 409, headers);
        }
        const address = clientAddress(req, trustProxy);
        const sourceAddress = isIP(address) ? address : req.socket.remoteAddress || '';
        let body;
        try {
          body = await readJson(req, 65_536);
          return json(res, await guestGeneration.run({ body, build, sourceAddress }), 200, headers);
        } catch (error) {
          const status = error.status || 500;
          const code = error.code || 'guest_failed';
          if (status >= 500 || status === 429 || status === 422) {
            console.warn('Guest AI unavailable', { requestId, ...guestRequestDetails(body), status, code,
              upstreamStatus: error.upstreamStatus });
          }
          const budgetMessage = Object.hasOwn(guestBudgetMessages, error.code) ? guestBudgetMessages[error.code] : null;
          return json(res, {
            error: budgetMessage ?? (status >= 500 ? '在线伴读暂时不可用，请稍后重试。' : error.message),
            code,
          }, status, { ...headers, ...(error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {}) });
        }
      }
      const token = parseCookies(req.headers.cookie).fish_session;
      const session = build?.guestReading || !url.pathname.startsWith('/api/') ? null : auth.current(token);
      if (url.pathname === '/api/auth/register' && req.method === 'POST') {
        const body = await readJson(req, 20_000);
        const result = await auth.register(body.username, body.password, clientAddress(req, trustProxy));
        return json(res, result.session, 201, { 'Set-Cookie': result.cookie });
      }
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await readJson(req, 20_000);
        const result = await auth.login(body.username, body.password, clientAddress(req, trustProxy));
        return json(res, result.session, 200, { 'Set-Cookie': result.cookie });
      }
      if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
        auth.logout(token);
        return json(res, { ok: true }, 200, {
          'Set-Cookie': clearSessionCookieHeader({ secure: secureCookie }),
        });
      }
      if (url.pathname === '/api/auth/session' && req.method === 'GET') {
        return session ? json(res, session) : json(res, {
          authenticated: false,
          error: '请先登录。',
          code: 'unauthenticated',
        }, 401);
      }
      if (url.pathname === '/api/insight-quota' && req.method === 'GET') {
        if (!session) return json(res, { error: '请先登录。', code: 'unauthenticated' }, 401);
        return json(res, quota.quotaFor(session.user.id));
      }
      if (url.pathname === '/api/insights/generate' && req.method === 'POST') {
        if (!session) return json(res, { error: '登录后才能生成新的会意。', code: 'unauthenticated' }, 401);
        const body = validateGeneration(await readJson(req, 3_500_000));
        const generationKey = generationKeyFor(req, body);
        const flightKey = session.user.id + ':' + generationKey;
        if (inFlight.has(flightKey)) return json(res, await inFlight.get(flightKey));
        const task = (async () => {
          const executionToken = randomUUID();
          let reserved = quota.reserve(session.user.id, generationKey, 1, { executionToken });
          if (reserved.existing) {
            if (reserved.state === 'settled' && reserved.result) {
              return { ...reserved.result, quota: reserved.quota, idempotent: true };
            }
            if (reserved.state === 'reserved' && reserved.claimed === false) {
              for (let attempt = 0; attempt < 1_300; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 50));
                const current = quota.find(session.user.id, generationKey);
                if (current?.state === 'settled' && current.result) {
                  return { ...current.result, quota: current.quota, idempotent: true };
                }
                if (current?.state === 'released') break;
              }
              const current = quota.find(session.user.id, generationKey);
              if (current?.state === 'settled' && current.result) {
                return { ...current.result, quota: current.quota, idempotent: true };
              }
              if (current?.state === 'reserved') {
                throw new QuotaError('这次生成仍在处理中，请稍后重试。', 409, 'generation_in_progress');
              }
              reserved = quota.reserve(session.user.id, generationKey, 1, { executionToken });
            } else if (reserved.state !== 'reserved') {
              throw new QuotaError('这次生成已经结束，请重新发起。', 409, 'generation_finished');
            }
          }
          try {
            const generated = await generate({
              userId: session.user.id,
              session,
              kind: body.kind,
              bookId: body.bookId,
              payload: body.payload,
              generationKey,
            });
            const count = Array.isArray(generated?.items) ? generated.items.length :
              Number.isInteger(generated?.count) ? generated.count : 0;
            if (!count) {
              const emptyResult = {
                ...(generated?.result || generated || {}),
                items: generated?.items || [],
                generationKey,
              };
              const settled = quota.settle(reserved.id, 0, emptyResult);
              return { ...emptyResult, quota: settled.quota };
            }
            const result = {
              ...(generated.result || generated),
              items: generated.items || [],
              generationKey,
            };
            const settled = quota.settle(reserved.id, count, result);
            return { ...result, quota: settled.quota };
          } catch (error) {
            quota.release(reserved.id);
            throw error;
          }
        })().finally(() => inFlight.delete(flightKey));
        inFlight.set(flightKey, task);
        return json(res, await task);
      }
      if (req.method === 'GET' && await serveStatic(res, url.pathname)) return;
      json(res, { error: '接口未找到。', code: 'not_found' }, 404);
    } catch (error) {
      const status = error.status || (error instanceof AuthError ? error.status : 500);
      if (status >= 500) console.error(error);
      json(res, {
        error: status >= 500 ? '服务暂时不可用，请稍后重试。' : error.message,
        ...(error.code && { code: error.code }),
        ...(error.resetAt && { resetAt: error.resetAt }),
      }, status);
    }
  });
  function pruneGuestRecords() {
    try {
      guestGeneration.prune();
    } catch {
      console.warn('Guest AI accounting cleanup did not run');
    }
  }
  pruneGuestRecords();
  const guestPruneTimer = setInterval(pruneGuestRecords, 60_000).unref();
  server.on('close', () => {
    clearInterval(guestPruneTimer);
    db.close();
  });
  return Object.assign(server, { auth, quota, database: db });
}

if (import.meta.main) {
  const port = Number(process.env.HOSTED_PORT || 12440);
  const host = process.env.HOSTED_HOST || '127.0.0.1';
  const server = createHostedServer({
    databasePath: resolve(process.env.HOSTED_DATA_DIR || './hosted-data', 'hosted.sqlite'),
    publicDir: process.env.PUBLIC_DIR || resolve('./dist/public'),
    generate: createHostedModelGenerator(),
  });
  server.listen(port, host, () => {
    console.log(`鱼悦读 · Joyfin官网服务：http://${host}:${port}/`);
  });
}
