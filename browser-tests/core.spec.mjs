import { test as base, expect } from '@playwright/test';

const test = base.extend({
  page: async ({ context, page, baseURL }, use) => {
    const errors = [];
    const origin = new URL(baseURL).origin;
    await context.route(/^https?:\/\//, route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      errors.push(`阻止了非隔离服务请求：${url.origin}`);
      return route.abort();
    });
    page.on('pageerror', error => errors.push(error.stack || error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });

    await use(page);
    expect(errors, '浏览器脚本、控制台和网络隔离').toEqual([]);
  },
});

const sampleBook = page => page.locator('#books').getByRole('button', { name: /^读懂一句话/ });

test('句旁会意渲染 Markdown，点赞静默保存并可重试', async ({ page }, testInfo) => {
  await page.addInitScript(appearance => {
    localStorage.setItem('fish-display-mode', 'bubble');
    localStorage.setItem('app-appearance', appearance);
  }, testInfo.project.name === 'mobile' ? 'night' : 'day');
  let cfi;
  let vote = null;
  let writes = 0;
  const explanation = [
    '### 市场扩大',
    '',
    '单个企业的**利润**未必增加，也要看 *成本*。',
    '',
    '> 比较前后的变化。',
    '',
    '- [x] 观察客流',
    '- 对照 ~~原假设~~',
    '',
    '| 指标 | 含义 |',
    '| --- | --- |',
    '| 客流 | 顾客数量 |',
    '',
    '[资料](https://example.com/reading) · `利润`',
    '',
    '```text',
    `客流 ${'0123456789'.repeat(12)}`,
    '```',
    '',
    '<button id="note-injected">原始 HTML</button>',
  ].join('\n');
  await page.route('**/api/books/sample/supplements', route => {
    const { candidates } = route.request().postDataJSON();
    const candidate = candidates.find(({ quote }) => quote.startsWith('市场扩大了'));
    cfi = candidate?.cfi;
    return route.fulfill({ json: { state: 'ready', items: candidate ? [{
      id: 'note-1', cfi, quote: candidate.quote, analysisId: 'b'.repeat(64),
      supplementKey: 'a'.repeat(64), text: explanation,
      explanations: [{ text: explanation }, { text: '另一种理解看**店铺数量**。' }],
    }] : [] } });
  });
  await page.route('**/api/books/sample/note-feedback/read', route =>
    route.fulfill({ json: { vote, comment: '' } }));
  await page.route('**/api/books/sample/note-feedback', route => {
    if (++writes === 1) return route.fulfill({ body: 'invalid JSON' });
    vote = route.request().postDataJSON().vote;
    return route.fulfill({ json: { vote, comment: '' } });
  });

  await openShelf(page);
  await sampleBook(page).click();
  const view = page.locator('foliate-view');
  await expect.poll(() => view.evaluate(element => element.renderer?.getContents().some(
    ({ overlayer }) => Boolean(overlayer?.element.querySelector('svg g')),
  ))).toBe(true);
  const point = await view.evaluate((element, anchor) => {
    const target = element.resolveCFI(anchor);
    const { doc } = element.renderer.getContents().find(({ index }) => index === target.index);
    const rect = target.anchor(doc).getClientRects()[0];
    const frame = doc.defaultView.frameElement.getBoundingClientRect();
    return { x: frame.left + rect.left + rect.width / 2, y: frame.top + rect.top + rect.height / 2 };
  }, cfi);
  const open = () => testInfo.project.name === 'mobile'
    ? page.touchscreen.tap(point.x, point.y)
    : page.mouse.click(point.x, point.y);
  await open();
  const note = page.locator('#note');
  const like = note.getByRole('button', { name: '有帮助' });
  const status = note.locator('#note-feedback-status');
  const content = note.locator('#explanation');
  await expect(content.getByRole('heading', { name: '市场扩大' })).toBeVisible();
  await expect(content.locator('strong')).toHaveText('利润');
  await expect(content.locator('em')).toHaveText('成本');
  await expect(content.locator('blockquote')).toHaveText('比较前后的变化。');
  await expect(content.getByRole('checkbox', { name: '已完成' })).toBeChecked();
  await expect(content.locator('s')).toHaveText('原假设');
  await expect(content.getByRole('cell', { name: '顾客数量' })).toHaveCount(1);
  await expect(content.getByRole('link', { name: '资料' })).toHaveAttribute('rel', /noopener/);
  await expect(content.locator('p code')).toHaveText('利润');
  expect(await content.locator('pre').evaluate(block => block.scrollWidth > block.clientWidth)).toBe(true);
  await expect(content.locator('#note-injected')).toHaveCount(0);
  await expect(content).toContainText('<button id="note-injected">原始 HTML</button>');
  await expect(note.locator('#additional-explanations strong')).toHaveText('店铺数量');
  await checkLayout(note.locator('#note-body'));
  await screenshot(page, testInfo, 'insight-markdown');
  await expect(like).toBeEnabled();
  await like.click();
  await expect(status).toHaveText('保存失败，请重试。');
  await expect(like).toHaveAttribute('aria-pressed', 'false');
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toBeHidden();
  await expect(status).toBeEmpty();
  await expect(note.locator('#supplement-actions')).toBeHidden();
  await screenshot(page, testInfo, 'insight-liked');

  await note.locator('#close-note').click();
  await expect(note).toBeHidden();
  await open();
  await expect(content.locator('strong')).toHaveText('利润');
  await expect(like).toBeEnabled();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'false');
  await expect(status).toBeHidden();
  expect(writes).toBe(3);
});

test('夜晚批注摘录可读，保存后只显示写下的内容', async ({ page }, testInfo) => {
  await openShelf(page);
  await sampleBook(page).click();
  await page.locator('#reader-appearance').click();
  await page.locator('#reader-light-mode').selectOption('night');
  await expect(page.locator('body')).toHaveAttribute('data-app-scheme', 'dark');
  await page.locator('#reader-appearance').click();

  const quote = '市场扩大了';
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
  await page.getByRole('button', { name: '写批注' }).click();
  const excerpt = page.locator('#personal-note-quote');
  await expect(excerpt).toHaveText(quote);
  const ratio = await excerpt.evaluate(element => {
    const context = document.createElement('canvas').getContext('2d');
    const luminance = color => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue] = Array.from(context.getImageData(0, 0, 1, 1).data, value => value / 255);
      const linear = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
    };
    const { color, backgroundColor } = getComputedStyle(element);
    return (luminance(color) + 0.05) / (luminance(backgroundColor) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
  const note = `测试批注 ${testInfo.project.name}`;
  await page.locator('#personal-note-body').fill(note);
  await page.locator('#save-personal-note').click();
  await expect(page.locator('#personal-note-body-text')).toBeVisible();
  await expect(page.locator('#personal-note-body-text')).toHaveText(note);
  await expect(page.locator('#personal-note-status')).toBeEmpty();
  await screenshot(page, testInfo, 'dark-note-excerpt');
  await page.locator('#close-personal-note').click();
  await page.reload();
  await page.locator('#toc-toggle').click();
  await page.locator('#notes-tab').click();
  const savedNote = page.locator('#book-notes-list').getByRole('button', { name: new RegExp(note) });
  await expect(savedNote).toContainText(quote);
});

test('书签失败只在后台出现，再次保存可以成功', async ({ page }, testInfo) => {
  let attempts = 0;
  await page.route('**/api/books/sample/bookmarks', route => {
    if (route.request().method() !== 'PUT' || ++attempts !== 1) return route.continue();
    return route.fulfill({ status: 200, body: 'invalid JSON' });
  });
  await openShelf(page);
  await sampleBook(page).click();
  const bookmark = page.locator('#reader-tools').getByRole('button', { name: '书签' });
  await expect(bookmark).toBeEnabled();
  const logged = page.waitForResponse(response => response.url().endsWith('/api/reader-failures') && response.ok());
  await bookmark.click();
  await logged;
  await expect(page.locator('#reader-alert, #reader-menu')).toHaveCount(0);
  await expect(page.locator('#reader-live')).not.toContainText('暂时无法更新书签');
  await bookmark.click();
  await expect(bookmark).toHaveAttribute('aria-pressed', 'true');
  expect(attempts).toBe(2);
  await page.goto('/admin/ai?view=reader-failures');
  await expect(page.getByRole('heading', { name: '阅读故障' })).toBeVisible();
  await expect(page.getByText(/暂时无法更新书签/).first()).toBeVisible();
  await screenshot(page, testInfo, 'failure-in-admin');
});

test('伴读回复渲染 Markdown，刷新后恢复原有格式', async ({ page }, testInfo) => {
  const requests = [];
  const question = '为什么这里用 **咖啡店** 举例？';
  const reply = [
    '## 咖啡店的变化',
    '',
    '**市场扩大**，却不一定意味着 *每家店* 更赚钱。',
    '',
    '> 买东西的人多了。',
    '',
    '1. 观察店铺数量',
    '2. 检查 ~~单看客流~~ 的假设',
    '',
    '- [x] 比较客流',
    '- [ ] 核对成本',
    '',
    '| 指标 | 含义 |',
    '| --- | --- |',
    '| 客流 | 顾客数量 |',
    '',
    '---',
    '',
    '用 `利润` 比较，参见 [补充资料](https://example.com/reading)。',
    '',
    '```text',
    `客流 ${'0123456789'.repeat(16)}`,
    '```',
    '',
    '<button id="chat-injected">原始 HTML</button>',
    '',
    '[不安全链接](javascript:alert%281%29)',
    '',
    '![示意图](https://example.com/diagram.png)',
  ].join('\n');
  await page.route('**/api/books/sample/fish-chat', async route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { reply, answerId: 'a'.repeat(64) } });
  });
  await openShelf(page);
  await sampleBook(page).click();
  const chat = page.getByRole('complementary', { name: '伴读聊天', exact: true });
  const ensureChat = async () => {
    await expect(page.locator('foliate-view')).toBeVisible();
    if (!await chat.isVisible()) await page.locator('#fish-open').click();
    await expect(chat).toBeVisible();
  };
  await ensureChat();
  await expect(chat.locator('.fish-chat-head > .whale-mark')).toBeVisible();
  await expect(chat.locator('.fish-chat-head')).toHaveText('');
  await expect(chat.getByRole('button', { name: '伴读显示设置' })).toBeVisible();
  const assistant = chat.locator('.fish-message[aria-label="大鱼"]');
  const expectMarkdown = async () => {
    await expect(assistant.getByRole('heading', { name: '咖啡店的变化' })).toHaveCount(1);
    await expect(assistant.locator('strong')).toHaveText('市场扩大');
    await expect(assistant.locator('em')).toHaveText('每家店');
    await expect(assistant.locator('blockquote')).toHaveText('买东西的人多了。');
    await expect(assistant.locator('ol > li')).toHaveCount(2);
    await expect(assistant.locator('s')).toHaveText('单看客流');
    await expect(assistant.locator('ul > li')).toHaveCount(2);
    await expect(assistant.getByRole('checkbox', { name: '已完成' })).toBeChecked();
    await expect(assistant.getByRole('checkbox', { name: '未完成' })).toBeDisabled();
    await expect(assistant.getByRole('table').getByRole('cell', { name: '顾客数量' })).toHaveCount(1);
    await expect(assistant.locator('hr')).toHaveCount(1);
    await expect(assistant.locator('p code')).toHaveText('利润');
    await expect(assistant.locator('pre code')).toContainText('客流 0123456789');
    const link = assistant.getByRole('link', { name: '补充资料' });
    await expect(link).toHaveAttribute('href', 'https://example.com/reading');
    await expect(link).toHaveAttribute('rel', /noopener/);
    await expect(assistant.getByRole('link', { name: '不安全链接' })).toHaveCount(0);
    await expect(assistant.locator('#chat-injected')).toHaveCount(0);
    await expect(assistant).toContainText('<button id="chat-injected">原始 HTML</button>');
    await expect(assistant.getByRole('link', { name: '示意图' })).toHaveAttribute('href', 'https://example.com/diagram.png');
    await expect(assistant.locator('img')).toHaveCount(0);
    await checkLayout(chat);
  };
  await page.locator('#fish-input').fill(question);
  await page.locator('#fish-send').click();
  await expectMarkdown();
  await page.locator('#fish-input').fill('下一轮草稿');
  await expect(page.locator('#fish-send')).toBeEnabled();
  await page.reload();
  await ensureChat();
  await expect(chat.getByText(question, { exact: true })).toHaveCount(1);
  await expect(chat.locator('.fish-user strong')).toHaveCount(0);
  await expectMarkdown();
  expect(requests.map(({ message }) => message)).toEqual([question]);
  await screenshot(page, testInfo, 'sample-chat-history');
});

async function checkLayout(container) {
  await expect(container).toBeVisible();
  await expect.poll(() => container.evaluate(element => {
    const viewport = document.documentElement.clientWidth;
    const { left, right } = element.getBoundingClientRect();
    return {
      pageOverflow: Math.max(0, document.documentElement.scrollWidth - viewport),
      containerOverflow: Math.max(0, element.scrollWidth - element.clientWidth),
      leftClipped: Math.max(0, Math.round(-left)),
      rightClipped: Math.max(0, Math.round(right - viewport)),
    };
  }), '页面或当前界面容器有横向溢出').toEqual({
    pageOverflow: 0,
    containerOverflow: 0,
    leftClipped: 0,
    rightClipped: 0,
  });
}

async function screenshot(page, testInfo, name) {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' });
}

async function openShelf(page) {
  await page.goto('/');
  await expect(sampleBook(page)).toBeEnabled();
  await expect(page.getByRole('button', { name: '书架', exact: true })).toHaveAttribute('aria-current', 'page');
}

async function openAppearance(page) {
  await page.getByRole('button', { name: '我的', exact: true }).click();
  await page.locator('#me-settings').click();
  return page.locator('#app-appearance');
}

test('从书架切换到书城和我的，再返回书架', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('easy2read-shelf-layout', 'compact'));
  await openShelf(page);
  const brand = page.getByRole('button', { name: '返回鱼悦读书架' });
  await expect(brand.getByText('鱼悦读 · Joyfin', { exact: true })).toBeVisible();
  await expect(brand.locator('.brand-mark, .whale-mark, img, svg')).toHaveCount(0);
  const shelf = page.getByRole('button', { name: '书架', exact: true });
  const catalog = page.getByRole('button', { name: '书城', exact: true });
  const profile = page.getByRole('button', { name: '我的', exact: true });
  await checkLayout(page.locator('#shelf'));
  await expect(page.locator('#shelf').getByLabel('封面大小')).toHaveCount(0);
  await expect(page.locator('#books .shelf-book > :not(.book-cover)')).toHaveCount(0);
  await expect(sampleBook(page)).toHaveAccessibleName(/尚未阅读|已读完|\d+%/);
  await screenshot(page, testInfo, 'shelf');

  await catalog.click();
  await expect(catalog).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: '书城', exact: true })).toBeVisible();
  await expect(page.locator('#catalog')).toHaveAttribute('data-phase', 'ready');
  await expect(page.locator('#catalog-books .catalog-empty')).toBeVisible();
  await expect(page.locator('#catalog-books .catalog-book')).toHaveCount(0);
  await expect(page.locator('#catalog-retry')).toBeHidden();
  await expect(page.locator('#catalog').getByLabel('封面大小')).toHaveCount(0);
  await checkLayout(page.locator('#catalog'));
  await screenshot(page, testInfo, 'catalog');

  await profile.click();
  const dialog = page.getByRole('dialog', { name: '我的', exact: true });
  await expect(profile).toHaveAttribute('aria-current', 'page');
  await expect(dialog.getByRole('heading', { name: '按你的方式读书' })).toBeVisible();
  await expect(dialog.locator('#me-settings')).toBeEnabled();
  await checkLayout(dialog);
  await checkLayout(dialog.locator('.me-content'));
  await screenshot(page, testInfo, 'profile');

  await dialog.getByRole('button', { name: '关闭我的' }).click();
  await expect(dialog).toBeHidden();
  await expect(catalog).toHaveAttribute('aria-current', 'page');
  await shelf.click();
  await expect(shelf).toHaveAttribute('aria-current', 'page');
  await expect(sampleBook(page)).toBeEnabled();
  await expect(page.locator('#catalog')).toBeHidden();
  await checkLayout(page.locator('#shelf'));
  await screenshot(page, testInfo, 'shelf-return');
});

test('书城从腰封加入书架，等待失败后可以重试', async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === 'mobile';
  if (mobile) await page.setViewportSize({ width: 320, height: 700 });
  const title = '桥边的风';
  const intro = '一段沿河散步的英文故事';
  const id = 'a'.repeat(64);
  const coverUrl = '/assets/icons/icon-512.png';
  const englishOriginal = { title, description: intro };
  const book = { id, title, author: 'Joyfin 测试', catalogCover: { url: coverUrl }, englishOriginal };
  let added = false;
  await page.route('**/api/catalog', route => route.fulfill({
    json: { books: [{
      id, title, authors: [book.author], language: 'en', englishOriginal,
      coverAvailable: true, coverUrl, availability: 'available',
    }] },
  }));
  await page.route('**/api/books', async route => {
    if (!added || route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const shelf = await response.json();
    return route.fulfill({ response, json: [...shelf, book] });
  });
  let releaseFailure;
  let releaseSuccess;
  const respondOnRequest = new Promise(resolve => { releaseFailure = resolve; });
  const respondOnRetry = new Promise(resolve => { releaseSuccess = resolve; });
  let addAttempts = 0;
  await page.route(`**/api/catalog/${id}/add`, async route => {
    if (++addAttempts === 1) {
      await respondOnRequest;
      return route.fulfill({ json: { error: '模拟未加入' } });
    }
    await respondOnRetry;
    added = true;
    return route.fulfill({ json: { book } });
  });

  await openShelf(page);
  await page.getByRole('button', { name: '书城', exact: true }).click();
  const search = page.getByRole('searchbox', { name: '搜索书城' });
  await search.fill(title);
  const catalog = page.locator('#catalog-books');
  const add = catalog.getByRole('button', { name: `加入书架：${title}` });
  const card = catalog.locator('.catalog-book').filter({ hasText: title });
  const cover = card.locator('.catalog-cover');
  const band = card.locator('.book-cover-band');
  const bandGeometry = async () => {
    // Rendering a new action state also creates a new cover image.
    await expect(cover).toHaveAttribute('data-cover-state', 'image');
    return band.evaluate(element => ({
      top: element.offsetTop,
      height: element.getBoundingClientRect().height,
    }));
  };
  await expect(cover).toHaveAttribute('data-cover-state', 'image');
  await expect(band).toContainText('英文原著');
  await expect(band).toContainText(intro);
  await checkLayout(cover);
  const initialBand = await bandGeometry();
  await add.focus();
  try {
    await add.press('Enter');
    await expect(catalog.getByRole('button', { name: `加入中…：${title}` })).toBeDisabled();
    expect(await bandGeometry()).toEqual(initialBand);
  } finally {
    releaseFailure();
  }
  await expect(page.locator('#catalog-status')).toContainText('加入书架失败');
  await expect(add).toBeEnabled();
  await expect(add).toBeFocused();
  expect(await bandGeometry()).toEqual(initialBand);
  try {
    await add.press('Enter');
    await expect(catalog.getByRole('button', { name: `加入中…：${title}` })).toBeDisabled();
    await search.focus();
  } finally {
    releaseSuccess();
  }
  await expect(card.locator('.book-cover-band-status')).toHaveText('已在书架');
  expect(await bandGeometry()).toEqual(initialBand);
  await expect(search).toBeFocused();
  expect(addAttempts).toBe(2);
  await page.getByRole('button', { name: '书架', exact: true }).click();
  const saved = page.locator('#books').getByRole('button', { name: new RegExp(`^${title}，`) });
  await expect(saved.locator('.book-cover-translation')).toBeVisible();
  await expect(saved.locator('.book-cover-intro')).toContainText(intro);
  await screenshot(page, testInfo, 'english-cover-band-shelf');
});

test('应用和书内共用白天和夜晚，切换后图标同步且刷新保留', async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openShelf(page);
  const appearance = await openAppearance(page);
  const dark = appearance.getByRole('radio', { name: '夜晚' });
  const day = appearance.getByRole('radio', { name: '白天' });
  const dialog = page.getByRole('dialog', { name: '我的', exact: true });
  const body = page.locator('body');
  const reader = page.locator('#reader');
  const toggle = reader.getByRole('button', { name: '阅读外观', exact: true });
  const mode = reader.getByLabel('明暗模式');
  await expect(dark).toBeChecked();
  await expect(body).toHaveAttribute('data-app-scheme', 'dark');
  await expect(appearance.getByRole('radio')).toHaveCount(2);
  const settingsMoon = appearance.locator('use[href="#appearance-moon"]');
  await expect.poll(() => settingsMoon.evaluate(icon => icon.getBBox().width)).toBeGreaterThan(0);

  await appearance.getByText('白天', { exact: true }).click();
  await expect(day).toBeChecked();
  await expect(body).toHaveAttribute('data-app-scheme', 'light');
  await checkLayout(dialog);
  await dialog.getByRole('button', { name: '关闭我的' }).click();
  await sampleBook(page).click();
  await expect(reader).toHaveAttribute('data-appearance-scheme', 'day');
  await toggle.click();
  await expect(mode).toHaveValue('day');
  await expect(reader.locator('.reader-light-sun')).toBeVisible();
  await expect(reader.locator('.reader-light-moon')).toBeHidden();
  await mode.selectOption({ label: '夜晚' });
  await expect(body).toHaveAttribute('data-app-scheme', 'dark');
  await expect(reader).toHaveAttribute('data-appearance-scheme', 'night');
  await expect(reader.locator('.reader-light-sun')).toBeHidden();
  await expect(reader.locator('.reader-light-moon')).toBeVisible();
  await screenshot(page, testInfo, 'reader-night-appearance');
  await toggle.click();
  if (testInfo.project.name === 'desktop') {
    const backgroundChannels = () => toggle.evaluate(button => {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      context.fillStyle = getComputedStyle(button).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    });
    await toggle.hover();
    const hover = await backgroundChannels();
    expect(hover[3]).toBe(255);
    expect(Math.max(...hover.slice(0, 3))).toBeLessThan(100);
    await page.mouse.down();
    const pressed = await backgroundChannels();
    expect(Math.max(...pressed.slice(0, 3))).toBeLessThan(100);
    expect(pressed).not.toEqual(hover);
    await screenshot(page, testInfo, 'reader-night-button-pressed');
    await page.mouse.up();
    await page.keyboard.press('Tab');
    await toggle.focus();
    await expect(toggle).toHaveCSS('outline-color', 'rgb(145, 182, 161)');
  }
  await screenshot(page, testInfo, 'reader-synced-night');
  await reader.getByRole('button', { name: '返回书架' }).click();
  await page.reload();
  await expect(sampleBook(page)).toBeEnabled();
  await openAppearance(page);
  await expect(dark).toBeChecked();
  await screenshot(page, testInfo, 'app-synced-night');
});

test('打开内置样书，查看正文和目录后返回书架', async ({ page }, testInfo) => {
  await openShelf(page);
  await sampleBook(page).click();
  const reader = page.locator('#reader');
  const contentsButton = reader.getByRole('button', { name: '目录', exact: true });
  await expect(page).toHaveURL(/#book=sample$/);
  await expect(reader.locator('#book-title')).toHaveText('读懂一句话');
  await expect(contentsButton).toBeEnabled();
  // Foliate exposes a DOM Range for the currently visible section of the EPUB.
  await expect.poll(() => reader.locator('#viewport foliate-view').evaluate(
    view => view.lastLocation?.range?.toString() ?? '',
  )).toContain('一条街上的咖啡店越来越热闹');
  await checkLayout(reader);
  await expect(reader).toHaveAttribute('data-appearance-scheme', 'night');
  await screenshot(page, testInfo, 'sample-night');
  const appearanceButton = reader.getByRole('button', { name: '阅读外观', exact: true });
  await appearanceButton.click();
  await reader.getByLabel('明暗模式').selectOption('day');
  await expect(reader).toHaveAttribute('data-appearance-scheme', 'day');
  await expect(page.locator('body')).toHaveAttribute('data-app-scheme', 'light');
  await appearanceButton.click();
  await screenshot(page, testInfo, 'sample-day');
  await page.reload();
  await expect(reader).toHaveAttribute('data-appearance-scheme', 'day');

  await contentsButton.click();
  await expect(contentsButton).toHaveAttribute('aria-expanded', 'true');
  const contents = reader.locator('#toc');
  await expect(contents.getByRole('tab', { name: '目录', exact: true })).toBeVisible();
  await expect(contents.locator('#toc-list a, #toc-list button').first()).toBeVisible();
  await checkLayout(contents);
  await screenshot(page, testInfo, 'sample-contents');

  await contentsButton.click();
  await expect(contents).toBeHidden();
  await reader.getByRole('button', { name: '返回书架' }).click();
  await expect(reader).toBeHidden();
  await expect(page).not.toHaveURL(/#book=/);
  await expect(page.getByRole('button', { name: '书架', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(sampleBook(page)).toBeEnabled();
  await checkLayout(page.locator('#shelf'));
  await screenshot(page, testInfo, 'sample-return');
});

test('反馈页在本机提交，可省略联系方式', async ({ page }, testInfo) => {
  await page.goto('/feedback');
  await expect(page.getByRole('heading', { name: '反馈与建议' })).toBeVisible();
  await expect(page.locator('a[href^="mailto:"], [data-copy-contact]')).toHaveCount(0);

  const submit = page.getByRole('button', { name: '提交反馈' });
  const status = page.locator('#feedback-status');
  const message = page.getByRole('textbox', { name: '反馈内容' });
  await submit.click();
  await expect(status).toHaveText('请先填写反馈内容。');
  await expect(message).toBeFocused();

  await message.fill('这是一条来自隔离浏览器的测试反馈。');
  const response = page.waitForResponse(response =>
    response.url().endsWith('/api/app-feedback') && response.request().method() === 'POST',
  );
  await submit.click();
  expect((await response).ok()).toBe(true);
  await expect(status).toHaveText('谢谢你的反馈。');
  await expect(message).toHaveValue('');
  await expect(submit).toBeEnabled();
  await checkLayout(page.locator('main'));
  await screenshot(page, testInfo, 'feedback-saved');
});
