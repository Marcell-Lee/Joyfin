import { setTimeout as delay } from 'node:timers/promises';

const bookId = '848b3cabcdc3ac0691e2769c407fe3d522ee61893aa67b323ad50113e61c9947';
const title = '红楼梦';
const startHref = 'OEBPS/Chapter3277.html';
const viewport = { width: 1440, height: 1000 };
const defaultAddress = 'http://127.0.0.1:12437';
const sentencePath = `/api/books/${bookId}/sentence-supplements`;

function loopbackOrigin(address) {
  const url = URL.parse(address);
  if (!url || url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('分页采集需要本机鱼悦读地址，例如 http://127.0.0.1:12437。');
  }
  return url.origin;
}

function pendingPage(number) {
  return { number, layout: Promise.withResolvers(), probe: Promise.withResolvers(), generation: Promise.withResolvers() };
}

function neutralResult(targets) {
  return {
    state: 'ready',
    sentences: targets.map(({ id, cfi }) => ({ id, cfi, covered: true, state: 'insufficient', items: [] })),
  };
}

async function waitForRequest(request, message, signal, timeout = 10_000) {
  const timer = new AbortController();
  try {
    const value = await Promise.race([
      request.promise,
      delay(timeout, undefined, { signal: AbortSignal.any([timer.signal, ...(signal ? [signal] : [])]), ref: false })
        .then(() => { throw new Error(message); }),
    ]);
    if (value.error) throw value.error;
    return value;
  } finally {
    timer.abort();
  }
}

export async function captureRedChamberPages({ pageCount, address = defaultAddress, log = console.log,
  analyzePages = [], signal } = {}) {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('页数必须是正整数。');
  if (!Array.isArray(analyzePages) || analyzePages.some(page => !Number.isSafeInteger(page) || page < 1 || page > pageCount)) {
    throw new Error('对照页必须在采集范围内。');
  }
  const origin = loopbackOrigin(address);
  const port = new URL(origin).port;
  if (analyzePages.length && (!port || port === '12437')) {
    throw new Error('真实翻页对照需要单独启动的隔离阅读器服务。');
  }
  const selected = new Set(analyzePages);
  const response = await fetch(origin + '/api/books', {
    redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]),
  }).catch(error => { throw new Error('无法连接本机鱼悦读，请先启动服务。', { cause: error }); });
  if (!response.ok) throw new Error(`无法读取本机书架（HTTP ${response.status}）。`);
  const books = await response.json();
  const book = Array.isArray(books) && books.find(record => record.id === bookId && record.title === title);
  if (!book) throw new Error('请先从本机书城把公版《红楼梦》加入书架。');
  const spoilerFree = book.spoilerFree !== false;
  const { chromium } = await import('@playwright/test').catch(error => {
    throw new Error('自动分页需要 Playwright，请先运行 npm ci 和 npx playwright install chromium。', { cause: error });
  });
  const browser = await chromium.launch().catch(error => {
    throw new Error('无法启动分页采集用的 Chromium，请先运行 npx playwright install chromium。', { cause: error });
  });
  let current = pendingPage(1);
  try {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await context.addInitScript(() => {
      localStorage.setItem('reader-font', '20');
      localStorage.setItem('reader-columns', 'one');
      localStorage.setItem('fish-display-mode', 'bubble');
    });
    await context.route(/^https?:\/\//, async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() === 'GET') {
        if (url.pathname === '/api/books') return route.fulfill({ json: [{ ...book, location: startHref, progress: 0 }] });
        return route.continue();
      }
      if (request.method() !== 'POST' || url.pathname !== sentencePath) {
        return route.fulfill({ json: { ok: true } });
      }
      const body = request.postDataJSON();
      if (!body.traceClient || body.strategy?.name !== 'page-sentence-coverage' || body.refresh) {
        return route.fulfill({ json: neutralResult(body.targets) });
      }
      const slot = current;
      const layout = await slot.layout.promise;
      const expected = body.generate ? layout.writable : layout.targets;
      const matches = body.generate
        ? body.targets.length > 0 && body.targets.every(({ cfi }) => expected.has(cfi))
        : body.targets.length === expected.size && body.targets.every(({ cfi, readOnly }) => expected.get(cfi) === readOnly);
      if (!matches || (body.generate && !selected.has(slot.number))) {
        return route.fulfill({ json: neutralResult(body.targets) });
      }
      const completion = body.generate ? slot.generation : slot.probe;
      try {
        if (selected.has(slot.number)) {
          const actual = await route.fetch({ timeout: 0, maxRedirects: 0 });
          const result = await actual.json();
          await route.fulfill({ response: actual, json: result });
          completion.resolve({ request: body, response: result, status: actual.status() });
        } else {
          await route.fulfill({ json: neutralResult(body.targets) });
          completion.resolve({ request: body });
        }
      } catch (error) {
        completion.resolve({ error });
        await route.abort().catch(() => {});
      }
    });

    const page = await context.newPage();
    await page.goto(`${origin}/#book=${bookId}`);
    await page.waitForFunction(() => {
      const view = document.querySelector('foliate-view');
      return view?.lastLocation?.range && view.renderer.scrolled &&
        document.getElementById('chapter').textContent.includes('第一回');
    }, undefined, { timeout: 10000 });
    const pages = [];
    const seen = new Set();
    for (let number = 1; number <= pageCount; number++) {
      signal?.throwIfAborted();
      const layout = await page.evaluate(async spoilerFree => {
        const { pageSentenceTargets } = await import('/page-text.js');
        const view = document.querySelector('foliate-view');
        const { cfi, range, tocItem } = view.lastLocation;
        const { index } = view.resolveCFI(cfi);
        // This check only matches a request to its viewport. Save the actual
        // reader's serialized request, including its source-note enrichment.
        const targets = view.book.sections[index].excludeFromAnalysis ? [] :
          pageSentenceTargets(view, index, range, { spoilerFree }).map(({ cfi, readOnly }) => [cfi, readOnly]);
        return { index, location: cfi, chapter: tocItem?.label?.slice(0, 180) ?? '', targets };
      }, spoilerFree);
      if (seen.has(layout.location)) throw new Error(`第 ${number} 页的正文位置重复。`);
      seen.add(layout.location);
      const { targets, ...pageState } = layout;
      const writable = new Set(targets.filter(([, readOnly]) => !readOnly).map(([cfi]) => cfi));
      current.layout.resolve({ targets: new Map(targets), writable });
      const row = { number, ...pageState };
      if (targets.length) {
        const probe = await waitForRequest(current.probe, `未收到第 ${number} 页的阅读器缓存请求。`, signal);
        row.request = probe.request;
        if (selected.has(number)) {
          row.probe = probe;
          if (probe.response.sentences?.some(item => writable.has(item.cfi) && item.state === 'idle' && !item.covered)) {
            row.generation = await waitForRequest(current.generation, `未完成第 ${number} 页的阅读器生成对照。`,
              signal, 60 * 60 * 1000);
          }
        }
      } else {
        row.request = { targets: [], chapter: layout.chapter, generate: false, refresh: false, spoilerFree,
          traceClient: true, strategy: { name: 'page-sentence-coverage', version: 1 } };
      }
      pages.push(row);
      if (number % 10 === 0 || number === pageCount) log(`已定位 ${number}/${pageCount} 页正文。`);
      if (number === pageCount) break;

      current = pendingPage(number + 1);
      await page.locator('#next').dispatchEvent('click');
      const moved = await page.waitForFunction(previous =>
        document.querySelector('foliate-view')?.lastLocation?.cfi !== previous,
      layout.location, { timeout: 1500 }).then(() => true, async error => {
        if (error.name !== 'TimeoutError') throw error;
        return page.evaluate(async previous => {
          const view = document.querySelector('foliate-view');
          const renderer = view.renderer;
          // An extra scroll at a chapter boundary can still describe the old visible range.
          if (view.lastLocation.cfi === previous && renderer.viewSize - renderer.end <= 2) {
            await renderer.nextSection();
          }
          return view.lastLocation.cfi !== previous;
        }, layout.location);
      });
      if (!moved) throw new Error(`无法翻到第 ${number + 1} 页，当前正文只有 ${number} 页可采集。`);
    }
    return { bookId, title, viewport, pages };
  } finally {
    current.layout.resolve({ targets: new Map(), writable: new Set() });
    await browser.close();
  }
}
