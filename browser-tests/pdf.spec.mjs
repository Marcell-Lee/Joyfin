import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPublic } from '../scripts/build-public.mjs';
import { createHostedServer } from '../hosted/server.mjs';
import { expect, test } from '@playwright/test';
import { readingPdf } from './pdf-fixture.mjs';

const secondPage = 'The river carries fresh sediment.';
const excerpt = 'fresh sediment';
const note = '记住河流沉积物';
const question = '为什么河流会带来沉积物？';
const reply = '水流会把上游的细小颗粒带到下游。';

async function selectText(page, quote) {
  await expect.poll(() => page.locator('foliate-view').evaluate((view, text) => {
    for (const { doc } of view.renderer?.getContents() ?? []) {
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const offset = node.data.indexOf(text);
        if (offset < 0) continue;
        const range = doc.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + text.length);
        const selection = doc.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return selection.toString();
      }
    }
    return '';
  }, quote)).toBe(quote);
}

function pageText(page) {
  return page.locator('foliate-view').evaluate(view => view.renderer?.getContents()
    .map(({ doc }) => doc.body.textContent).join(' ') ?? '');
}

function pdfLayout(page) {
  return page.locator('foliate-view').evaluate(view => view.book?.pdfLayout);
}

async function scrollPdfDown(page, testInfo) {
  const view = page.locator('foliate-view');
  const frame = await view.evaluate(element => {
    const { doc } = element.renderer.getContents()[0];
    const bounds = doc.defaultView.frameElement.getBoundingClientRect();
    const host = element.getBoundingClientRect();
    const left = Math.max(bounds.left, host.left);
    const right = Math.min(bounds.right, host.right);
    const top = Math.max(bounds.top, host.top);
    const bottom = Math.min(bounds.bottom, host.bottom);
    return {
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
      dy: Math.ceil(bounds.height + 12),
    };
  });
  if (testInfo.project.name === 'mobile') {
    const client = await page.context().newCDPSession(page);
    try {
      await client.send('Input.synthesizeScrollGesture', {
        x: frame.x, y: frame.y, yDistance: -frame.dy, gestureSourceType: 'touch', speed: 900,
      });
    } finally {
      await client.detach();
    }
  } else {
    await page.mouse.move(frame.x, frame.y);
    await page.mouse.wheel(0, frame.dy);
  }
}

async function goToPage(page, index) {
  await page.locator('#reader-appearance').click();
  await page.locator('#pdf-page').fill(String(index));
  await page.locator('#pdf-page-form button').click();
}

test('PDF 保留版面、原页位置和批注，文字版可继续向小鱼提问', async ({ page, baseURL, context }, testInfo) => {
  const title = `PDF reading ${testInfo.project.name}`;
  const file = { name: 'reading.pdf', mimeType: 'application/pdf', buffer: readingPdf(title) };
  const modelRequests = [];
  const unauthorized = [];
  const clientErrors = [];
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:\/\//, route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unauthorized.push(route.request().url());
    return route.abort();
  });
  page.on('pageerror', error => clientErrors.push(error.message));
  await page.route('**/api/books/*/fish-chat', route => {
    modelRequests.push(route.request().postDataJSON());
    return route.fulfill({ json: { reply, answerId: 'c'.repeat(64) } });
  });

  await page.goto('/');
  await page.locator('#file').setInputFiles(file);
  await expect(page.locator('#import-title')).toHaveValue(title);
  await page.locator('#confirm-import').click();
  await expect(page.locator('foliate-view')).toBeVisible();
  await expect.poll(() => pageText(page)).toContain('The first page');
  await expect.poll(() => pdfLayout(page)).toBe('original');

  await scrollPdfDown(page, testInfo);
  await expect.poll(() => pageText(page)).toContain(secondPage);
  await selectText(page, excerpt);
  await page.getByRole('button', { name: '写批注' }).click();
  await expect(page.locator('#personal-note-quote')).toHaveText(excerpt);
  await page.locator('#personal-note-body').fill(note);
  await page.locator('#save-personal-note').click();
  await expect(page.locator('#personal-note-body-text')).toHaveText(note);
  await page.locator('#close-personal-note').click();

  await page.locator('#reader-appearance').click();
  await expect(page.locator('#pdf-page')).toHaveValue('2');
  await page.locator('#pdf-layout').selectOption('text');
  await expect.poll(() => pdfLayout(page)).toBe('text');
  await expect.poll(() => pageText(page)).toContain(secondPage);

  const chat = page.getByRole('complementary', { name: '伴读聊天', exact: true });
  if (await chat.isVisible()) await page.locator('#fish-open').click();
  await selectText(page, excerpt);
  await page.getByRole('button', { name: '引用', exact: true }).click();
  await expect(chat).toBeVisible();
  await page.locator('#fish-input').fill(question);
  await page.locator('#fish-send').click();
  await expect(chat).toContainText(reply);
  expect(modelRequests).toHaveLength(1);
  expect(JSON.stringify(modelRequests[0])).toContain(excerpt);

  await page.reload();
  await expect.poll(() => pdfLayout(page)).toBe('text');
  await expect.poll(() => pageText(page)).toContain(secondPage);
  if (await chat.isVisible()) await page.locator('#fish-open').click();
  await page.locator('#toc-toggle').click();
  await page.locator('#notes-tab').click();
  await expect(page.locator('#book-notes-list').getByRole('button', { name: new RegExp(note) })).toContainText(excerpt);
  await page.locator('#toc-toggle').click();

  await page.locator('#reader-appearance').click();
  await page.locator('#pdf-layout').selectOption('original');
  await expect.poll(() => pdfLayout(page)).toBe('original');
  await expect.poll(() => pageText(page)).toContain(secondPage);
  await goToPage(page, 3);
  await expect(page.locator('#reader')).toContainText('本页没有可提取的文字');
  await page.locator('#toc-toggle').click();
  await page.locator('#notes-tab').click();
  await page.locator('#book-notes-list').getByRole('button', { name: new RegExp(note) }).click();
  await expect.poll(() => pageText(page)).toContain(secondPage);
  await page.screenshot({ path: testInfo.outputPath('pdf-original.png') });
  expect(modelRequests).toHaveLength(1);
  expect(unauthorized).toEqual([]);
  expect(clientErrors).toEqual([]);
});

test('PDF 在缺少配置时显示入口，保存后分析当前页', async ({ page }, testInfo) => {
  const title = `PDF model ${testInfo.project.name}`;
  let configured = false;
  const generation = [];
  await page.route('**/api/model-settings', async route => {
    if (route.request().method() === 'PUT') configured = true;
    await route.fulfill({ json: { url: 'https://example.invalid/v1/chat/completions',
      name: 'fixture-model', protocol: 'chat', hasKey: false } });
  });
  await page.route('**/api/books/*/sentence-supplements', async route => {
    const request = route.request().postDataJSON();
    if (request.generate) generation.push({ configured, cfi: request.targets[0].cfi });
    const state = !request.generate ? 'idle' : configured ? 'ready' : 'unconfigured';
    await route.fulfill({ json: { state, sentences: request.targets.map(({ id }) => ({
      id, state, covered: state === 'ready', items: [],
    })) } });
  });
  await page.goto('/');
  await page.locator('#file').setInputFiles({
    name: 'analysis.pdf', mimeType: 'application/pdf', buffer: readingPdf(title),
  });
  await expect(page.locator('#import-title')).toHaveValue(title);
  await page.locator('#confirm-import').click();
  const configure = page.getByRole('button', { name: '配置 AI 解读' });
  await expect(configure).toBeVisible();
  const originalCfi = generation.find(entry => !entry.configured)?.cfi;
  expect(originalCfi).toBeTruthy();
  const prompt = page.locator('#reader-ai-setup');
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: '打开模型设置' }).click();
  await expect(prompt).toBeHidden();
  await page.locator('#save-model').click();
  await expect(page.locator('#model-settings-status')).toHaveText('已保存。');
  await expect.poll(() => generation.some(entry => entry.configured && entry.cfi === originalCfi)).toBe(true);
  await page.locator('#close-settings').click();
  await expect(configure).toBeHidden();
});

test('重复导入 PDF 会打开原有书籍', async ({ page }, testInfo) => {
  const title = `PDF dedup ${testInfo.project.name}`;
  const file = { name: 'duplicate.pdf', mimeType: 'application/pdf', buffer: readingPdf(title) };
  await page.goto('/');
  await page.locator('#file').setInputFiles(file);
  await expect(page.locator('#import-title')).toHaveValue(title);
  await page.locator('#confirm-import').click();
  await expect.poll(() => pageText(page)).toContain('The first page');
  const first = new URL(page.url()).hash;
  await page.getByRole('button', { name: '返回书架', exact: true }).click();
  await page.locator('#file').setInputFiles(file);
  await expect(page.locator('#open-existing-import')).toBeVisible();
  await page.locator('#open-existing-import').click();
  await expect.poll(() => pageText(page)).toContain('The first page');
  expect(new URL(page.url()).hash).toBe(first);
});

test('访客 PDF 保存在浏览器，刷新可续读且不会上传全文', async ({ page }, testInfo) => {
  const outputDir = await mkdtemp(join(tmpdir(), 'joyfin-pdf-guest-'));
  try {
    await buildPublic({ outputDir, allowExternalOutput: true, hostedApi: false, guestReading: false });
    const buildFile = join(outputDir, 'build.json');
    const build = JSON.parse(await readFile(buildFile, 'utf8'));
    await writeFile(buildFile, JSON.stringify({ ...build, guestReading: true }));
    const server = createHostedServer({ publicDir: outputDir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = 'http://127.0.0.1:' + server.address().port + '/';
    try {
      // Use the production visitor fetch adapter with an empty catalog, so the
      // open-source checkout can verify private imports without a book pack.
      await page.route('**/public-fetch.js', route => route.fulfill({
        contentType: 'application/javascript',
        body: `
          (() => {
            const config = { ...window.EASY2READ_PUBLIC_CONFIG, guestReading: true, bookId: 'visitor-demo' };
            window.EASY2READ_PUBLIC_CONFIG = config;
            const nativeFetch = window.fetch.bind(window);
            const adapter = import(new URL('./public-account.js', document.currentScript.src));
            window.fetch = async (input, init) =>
              (await adapter).publicGuestFetch(input, init, config, nativeFetch);
          })();
        `,
      }));
      await page.addInitScript(() => localStorage.setItem('inkfin-guest-guide-v1', JSON.stringify({ step: 0 })));
      const outbound = [];
      page.on('request', request => {
        if (!request.url().startsWith(address) || request.method() !== 'GET' ||
            request.url().endsWith('/file')) outbound.push(`${request.method()} ${request.url()}`);
      });
      const title = `Private PDF ${testInfo.project.name}`;
      await page.goto(address);
      await expect(page.locator('#file')).toHaveAttribute('accept', /application\/pdf/);
      await page.locator('#file').setInputFiles({
        name: 'private.pdf', mimeType: 'application/pdf', buffer: readingPdf(title),
      });
      await expect(page.locator('#import-title')).toHaveValue(title);
      await page.locator('#confirm-import').click();
      await expect.poll(() => pageText(page)).toContain('The first page');
      await goToPage(page, 2);
      await expect.poll(() => pageText(page)).toContain(secondPage);

      const id = new URL(page.url()).hash.replace(/^#book=/, '');
      await expect.poll(() => page.evaluate(async bookId =>
        (await (await fetch('/api/books')).json()).find(book => book.id === bookId)?.progress ?? 0,
      id)).toBeGreaterThan(0);
      await page.reload();
      await expect.poll(() => pageText(page)).toContain(secondPage);
      expect(outbound).toEqual([]);
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
});

test('打开句旁解读时 PDF 原版文字仍可见', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('fish-display-mode', 'bubble'));
  let anchor;
  await page.route('**/api/books/*/sentence-supplements', route => {
    const { targets } = route.request().postDataJSON();
    return route.fulfill({ json: { state: 'ready', sentences: targets.map(target => {
      const quote = target.text;
      const items = quote.startsWith('The first page') ? [{
        id: 'note-1', explanation: '这是一条例句解读。',
        passage: { start: 0, end: quote.length, quote },
      }] : [];
      if (items.length) anchor = target.cfi;
      return { id: target.id, state: 'ready', covered: true, items };
    }) } });
  });

  await page.goto('/');
  const title = 'PDF visible source ' + testInfo.project.name;
  await page.locator('#file').setInputFiles({
    name: 'source.pdf', mimeType: 'application/pdf', buffer: readingPdf(title),
  });
  await expect(page.locator('#import-title')).toHaveValue(title);
  await page.locator('#confirm-import').click();
  const view = page.locator('foliate-view');
  await expect.poll(() => view.evaluate(element => Boolean(
    element.renderer?.getContents()[0]?.overlayer?.element.querySelector('g'),
  ))).toBe(true);
  const clip = await view.evaluate((element, cfi) => {
    const { doc } = element.renderer.getContents()[0];
    const rect = element.resolveCFI(cfi).anchor(doc).getClientRects()[0];
    const frame = doc.defaultView.frameElement;
    const box = frame.getBoundingClientRect();
    const scale = box.width / frame.clientWidth;
    return { x: Math.ceil(box.left + rect.left * scale), y: Math.ceil(box.top + rect.top * scale),
      width: Math.floor(rect.width * scale) - 1, height: Math.floor(rect.height * scale) - 2 };
  }, anchor);
  const ink = async () => {
    const bytes = await page.screenshot({ clip, animations: 'disabled' });
    return page.evaluate(async data => {
      const png = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
      const canvas = new OffscreenCanvas(png.width, png.height);
      const context = canvas.getContext('2d');
      context.drawImage(png, 0, 0);
      const pixels = context.getImageData(0, 0, png.width, png.height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] < 135 && pixels[i + 1] < 135 && pixels[i + 2] < 135) count++;
      }
      return count;
    }, bytes.toString('base64'));
  };
  const before = await ink();
  expect(before).toBeGreaterThan(10);
  const x = clip.x + clip.width / 2;
  const y = clip.y + clip.height / 2;
  if (testInfo.project.name === 'mobile') await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(page.locator('#explanation')).toHaveText('这是一条例句解读。');
  expect(await ink()).toBeGreaterThan(before * 0.5);
});

test('重新打开 PDF 时只读缓存，缺失的句子也不会自动送出', async ({ page }, testInfo) => {
  const title = 'PDF reopen ' + testInfo.project.name;
  let reopened = false;
  let reads = 0;
  let generations = 0;
  const initialPages = new Set();
  await page.route('**/api/books/*/sentence-supplements', async route => {
    const payload = route.request().postDataJSON();
    const restoredRequest = reopened;
    if (restoredRequest) {
      if (payload.generate) generations++;
      else reads++;
    }
    const state = restoredRequest && !payload.generate ? 'idle' : 'ready';
    await route.fulfill({ json: { state, sentences: payload.targets.map(({ id }) => ({
      id, state, covered: state === 'ready', items: [],
    })) } });
    if (!restoredRequest) initialPages.add(payload.chapter);
  });
  await page.goto('/');
  await page.locator('#file').setInputFiles({
    name: 'reopen.pdf', mimeType: 'application/pdf', buffer: readingPdf(title),
  });
  await expect(page.locator('#import-title')).toHaveValue(title);
  const savedPosition = page.waitForResponse(response =>
    response.url().endsWith('/location') && response.request().method() === 'PUT' && response.ok());
  await page.locator('#confirm-import').click();
  await expect.poll(() => pageText(page)).toContain('The first page');
  await savedPosition;
  await expect.poll(() => initialPages.has('第 2 页')).toBe(true);
  reopened = true;
  await page.reload();
  await expect.poll(() => pageText(page)).toContain('The first page');
  await expect.poll(() => reads).toBeGreaterThan(0);
  await expect(page.locator('#reader-live')).toContainText('本页尚无可用的解读');
  expect(generations).toBe(0);
});
