import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMobile } from '../scripts/build-mobile.mjs';
import { servePublicBuild } from '../scripts/check-public.mjs';

for (const harmonyOS of [false, true]) test((harmonyOS ? '鸿蒙' : 'Capacitor') +
  '安装版离线样书、个人密钥、会意追问、导入和移除密钥', async ({ page }, testInfo) => {
  const folder = await mkdtemp(join(tmpdir(), 'joyfin-install-'));
  const errors = [];
  const requests = [];
  let server;
  try {
    await buildMobile({ harmonyOS, outputDir: join(folder, 'mobile'), allowExternalOutput: true });
    server = await servePublicBuild(join(folder, 'mobile'));
    page.on('pageerror', error => errors.push(error.message));
    const customUrl = 'https://model.example/v1/chat/completions';
    const reply = options => {
      requests.push(options);
      if (options.headers.Authorization !== (options.url === customUrl ? 'Bearer fake-other' : 'Bearer fake-personal')) return { status: 401, data: {} };
      const automatic = options.data.messages.at(-1).content.includes('JSON 对象');
      const content = automatic ? '{"notes":[{"index":0,"explanation":"导入的会意"}]}' : '来自个人模型的答复。';
      return { status: 200, data: { choices: [{ message: { content } }] } };
    };
    await page.route(/^https?:/, async route => {
      const request = route.request();
      const url = request.url();
      if (url.startsWith(server.address)) return route.continue();
      if (harmonyOS && [customUrl, 'https://api.deepseek.com/chat/completions'].includes(url) && request.method() === 'POST') {
        const response = reply({ url, headers: { Authorization: request.headers().authorization }, data: request.postDataJSON() });
        return route.fulfill({ status: response.status, json: response.data,
          headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      errors.push(new URL(url).origin);
      return route.abort();
    });
    if (!harmonyOS) {
      await page.exposeFunction('mockNativeHttp', reply);
      await page.addInitScript(() => {
        window.Capacitor = { Plugins: { CapacitorHttp: { request: window.mockNativeHttp } } };
      });
    }
    const openSettings = async () => {
      await page.locator('#nav-me').click();
      await expect(page.locator('#guest-login')).toBeHidden();
      await page.locator('#me-settings').click();
      await page.locator('#me-guest-ai').click();
    };
    const save = async () => {
      await page.locator('#guest-model-save').click();
      await expect(page.locator('#guest-model-status')).toHaveText('设置已保存。');
      await page.locator('#close-me').click();
    };
    const key = page.locator('#guest-model-key');
    const automatic = page.locator('#guest-model-automatic');
    const view = page.locator('foliate-view');
    const marked = () => view.evaluate(element => element.renderer?.getContents()
      .some(({ overlayer }) => Boolean(overlayer?.element.querySelector('svg g'))));
    await page.goto(server.address);
    await expect(page.locator('#nav-catalog')).toBeVisible();
    await page.locator('#books').getByRole('button', { name: /^读懂一句话/ }).click();
    await expect.poll(marked).toBe(true);
    const point = await view.evaluate(element => {
      const doc = element.renderer.getContents()[0].doc;
      const p = [...doc.querySelectorAll('p')].find(node => node.textContent.includes('市场扩大了'));
      const range = doc.createRange();
      range.selectNodeContents(p);
      const rect = range.getClientRects()[0];
      const frame = doc.defaultView.frameElement.getBoundingClientRect();
      return { x: frame.left + rect.left + 10, y: frame.top + rect.top + rect.height / 2 };
    });
    if (testInfo.project.name === 'mobile') await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
    await expect(page.locator('#fish-messages')).toContainText('买东西的人多了');
    await page.locator('#fish-input').fill('再讲一下？');
    await page.locator('#fish-send').click();
    await expect(key).toBeVisible();
    await expect(page.locator('#guest-model-source')).toBeHidden();
    await expect(page.locator('#guest-model-save')).toBeDisabled();
    await expect(automatic).not.toBeChecked();
    expect(requests).toHaveLength(0);
    const url = page.locator('#guest-model-url');
    const model = page.locator('#guest-model-name');
    await expect(url).toHaveValue('https://api.deepseek.com/chat/completions');
    await expect(model).toHaveValue('deepseek-flash');
    await model.fill('deepseek-v4-pro');
    await key.fill('fake-invalid');
    await page.locator('#guest-model-test').click();
    await expect(page.locator('#guest-model-status')).toContainText('未接受');
    await key.fill('fake-personal');
    await page.locator('#guest-model-test').click();
    await expect(page.locator('#guest-model-status')).toContainText('连接成功');
    await save();
    await expect(page.locator('#fish-input')).toHaveValue('再讲一下？');
    await page.locator('#fish-send').click();
    await expect(page.locator('#fish-messages')).toContainText('来自个人模型的答复');
    expect(requests).toHaveLength(3);
    await page.goto(server.address);
    await openSettings();
    await expect(key).toHaveAttribute('placeholder', '已保存，留空沿用');
    await expect(model).toHaveValue('deepseek-v4-pro');
    expect(requests.every(req => req.data.model === 'deepseek-v4-pro')).toBe(true);
    await url.fill(customUrl);
    await model.fill('custom-chat');
    await expect(page.locator('#guest-model-test')).toBeDisabled();
    await key.fill('fake-other');
    await page.locator('#guest-model-test').click();
    await expect(page.locator('#guest-model-status')).toContainText('连接成功');
    await page.locator('#close-me').click();
    await openSettings();
    await expect(url).toHaveValue('https://api.deepseek.com/chat/completions');
    await url.fill(customUrl);
    await model.fill('custom-chat');
    await key.fill('fake-other');
    await automatic.check();
    await save();
    await page.locator('#shelf-import-toggle').click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#shelf-import-file').click();
    await (await chooser).setFiles({ name: '个人书库.txt', mimeType: 'text/plain',
      buffer: Buffer.from('第一句是一个值得深入解释的概念。\n\n第二句话是我的批注。') });
    await expect(page.locator('#import-title')).toHaveValue('个人书库');
    await page.locator('#confirm-import').click();
    await expect.poll(marked).toBe(true);
    expect(requests.length).toBeGreaterThan(4);
    for (const options of requests.slice(3)) {
      expect(options.url).toBe(customUrl);
      expect(options.data.model).toBe('custom-chat');
      expect(options.data.thinking).toBeUndefined();
      if (!harmonyOS) expect(options.disableRedirects).toBe(true);
    }
    await page.reload();
    await expect.poll(marked).toBe(true);
    await page.goto(server.address);
    await openSettings();
    await expect(url).toHaveValue(customUrl);
    await expect(model).toHaveValue('custom-chat');
    await expect(key).toHaveValue('');
    await model.fill('another-model');
    await automatic.uncheck();
    await save();
    await page.locator('#books').getByRole('button', { name: /^个人书库/ }).click();
    await expect.poll(marked).toBe(false);
    await page.goto(server.address);
    await openSettings();
    await page.locator('#guest-model-clear').click();
    await save();
    await page.reload();
    await openSettings();
    await expect(key).toHaveAttribute('placeholder', '粘贴你的 API Key');
    await expect(automatic).not.toBeChecked();
    await expect(page.locator('#guest-model-test')).toBeDisabled();
    expect(errors).toEqual([]);
  } finally {
    await server?.close();
    await rm(folder, { recursive: true, force: true });
  }
});

for (const [name, harmonyOS, eInk] of [['鸿蒙', true, false], ['Capacitor', false, false], ['墨水屏', false, true]]) test(name +
  '书城重试，下载后离线重开', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'joyfin-store-'));
  const outputDir = join(dir, 'mobile');
  let server;
  try {
    await buildMobile({ harmonyOS, eInk, outputDir, allowExternalOutput: true });
    server = await servePublicBuild(outputDir);
    const epub = await readFile('app/sample.epub');
    const id = createHash('sha256').update(epub).digest('hex');
    const books = [{ id, title: '在线书籍', authors: ['作者'], publicReadable: true, fileUrl: './books/' + id + '.epub' }];
    let lists = 0;
    let downloads = 0;
    const respond = url => {
      if (url.endsWith('/api/catalog.json')) return { status: ++lists === 1 ? 503 : 200, data: { books } };
      expect(url).toBe('https://joyfin.jiale888.online/books/' + id + '.epub');
      return { status: ++downloads === 1 ? 503 : 200, data: epub.toString('base64') };
    };
    if (harmonyOS) {
      await page.route('https://joyfin.jiale888.online/**', route => {
        const { status, data } = respond(route.request().url());
        return route.fulfill({ status, headers: { 'Access-Control-Allow-Origin': '*' },
          ...(typeof data === 'string' ? { body: epub } : { json: data }) });
      });
    } else {
      await page.exposeFunction('catalogRequest', options => respond(options.url));
      await page.addInitScript(() => {
        window.Capacitor = { Plugins: { CapacitorHttp: { request: window.catalogRequest } } };
      });
    }
    await page.goto(server.address);
    await expect(page.locator('#books button').first()).toBeVisible();
    expect(lists).toBe(0);
    await page.locator('#nav-catalog').click();
    await page.locator('#catalog-retry').click();
    await page.locator('#catalog-search').fill('在线');
    await expect(page.locator('.catalog-cover')).toHaveCount(1);
    expect(downloads).toBe(0);
    await page.locator('.catalog-cover-band-add').click();
    await page.getByRole('button', { name: /重试下载/ }).click();
    await expect(page.locator('.catalog-book[data-member=true]')).toHaveCount(1);
    await page.locator('#nav-shelf').click();
    await page.reload();
    await page.getByRole('button', { name: /^在线书籍/ }).first().click();
    await expect(page.locator('foliate-view')).toBeAttached();
    expect([lists, downloads]).toEqual([2, 2]);
  } finally {
    await server?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('墨水屏平板上设置按键、个人模型、正文加粗和翻页', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'joyfin-ink-'));
  const outputDir = join(dir, 'ink');
  let server;
  try {
    await buildMobile({ eInk: true, outputDir, allowExternalOutput: true });
    server = await servePublicBuild(outputDir);
    await page.setViewportSize({ width: 824, height: 1100 });
    await page.addInitScript(() => {
      delete String.prototype.toWellFormed;
      delete Crypto.prototype.randomUUID;
      delete Object.groupBy;
      delete URL.parse;
      window.Capacitor = { Plugins: { CapacitorHttp: { request: async () => ({
        status: 200, data: { choices: [{ message: { content: 'OK' } }] },
      }) } } };
    });
    await page.goto(server.address);
    const turn = direction => page.evaluate(value => window.joyfinVolumePage(value), direction);
    await page.click('#nav-me');
    await page.click('#me-settings');
    await expect(page.locator('#eink-volume')).toBeChecked();
    await page.uncheck('#eink-volume');
    await page.reload();
    await page.click('#nav-me');
    await page.click('#me-settings');
    await expect(page.locator('#eink-volume')).not.toBeChecked();
    await page.check('#eink-volume');
    await page.click('#me-guest-ai');
    await page.fill('#guest-model-key', 'fake-test');
    await page.click('#guest-model-test');
    await expect(page.locator('#guest-model-status')).toContainText('连接成功');
    await page.click('#guest-model-save');
    await expect(page.locator('#guest-model-status')).toContainText('已保存');
    await page.click('#close-me');
    await page.click('#shelf-import-toggle');
    const chooser = page.waitForEvent('filechooser');
    await page.click('#shelf-import-file');
    await (await chooser).setFiles({ name: '翻页.txt', mimeType: 'text/plain',
      buffer: Buffer.from('沿着溪水向前走，便能看到河边的老屋。\n\n'.repeat(150)) });
    await page.click('#confirm-import');
    await expect(page.locator('#progress')).toContainText('%');
    await page.click('#reader-appearance');
    expect(await turn('next')).toBe(false);
    await page.check('#eink-bold');
    await page.click('#reader-appearance');
    await expect.poll(() => page.locator('foliate-view').evaluate(view => {
      const doc = view.renderer.getContents()[0].doc;
      return doc.defaultView.getComputedStyle(doc.querySelector('p')).fontWeight;
    })).toBe('700');
    const progress = page.locator('#progress');
    const start = await progress.textContent();
    expect(await turn('next')).toBe(true);
    await expect(progress).not.toHaveText(start);
    expect(await turn('prev')).toBe(true);
    await expect(progress).toHaveText(start);
  } finally {
    await server?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('切换左右和上下翻页，触屏只响应选定方向，重开后保留', async ({ page, browserName }, info) => {
  test.skip(browserName !== 'chromium');
  const folder = await mkdtemp(join(tmpdir(), 'joyfin-turn-'));
  const outputDir = join(folder, 'mobile');
  let server;
  try {
    await buildMobile({ outputDir, allowExternalOutput: true });
    server = await servePublicBuild(outputDir);
    await page.goto(server.address);
    await page.click('#shelf-import-toggle');
    const chooser = page.waitForEvent('filechooser');
    await page.click('#shelf-import-file');
    await (await chooser).setFiles({ name: '翻页测试.txt', mimeType: 'text/plain',
      buffer: Buffer.from('一叶小舟穿过两岸的树影，停在桥下。\n\n'.repeat(200)) });
    await page.click('#confirm-import');
    const progress = page.locator('#progress');
    await expect(progress).toContainText('%');
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (dx, dy) => {
      const point = (x,y) => [{ x, y }];
      for (const [type, touchPoints] of [['touchStart', point(280,420)],
        ['touchMove', point(280+dx,420+dy)], ['touchEnd', []]]) {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      }
    };
    const control = mode => page.locator('[data-turn-mode="' + mode + '"]');
    const scrolled = () => page.locator('foliate-view').evaluate(view => view.renderer.scrolled);
    for (const mode of ['horizontal', 'vertical']) {
      await page.click('#reader-appearance');
      await control(mode).click();
      await expect(control(mode)).toHaveAttribute('aria-pressed', 'true');
      await page.click('#reader-appearance');
      await expect.poll(scrolled).toBe(false);
      await page.waitForTimeout(350);
      const start = await progress.textContent();
      const vertical = mode === 'vertical';
      await swipe(vertical ? -135 : 0, vertical ? 0 : -135);
      await page.waitForTimeout(250);
      await expect(progress).toHaveText(start);
      await swipe(vertical ? 0 : -135, vertical ? -135 : 0);
      await expect(progress).not.toHaveText(start);
    }
    await page.reload();
    await page.click('#reader-appearance');
    await expect(control('vertical')).toHaveAttribute('aria-pressed', 'true');
    await control('auto').click();
    if (info.project.name === 'mobile') await expect.poll(scrolled).toBe(true);
  } finally {
    await server?.close();
    await rm(folder, { recursive: true, force: true });
  }
});
