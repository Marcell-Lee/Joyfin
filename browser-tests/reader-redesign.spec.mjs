import { test, expect } from '@playwright/test';

test('会意追问携带原句与解释，保留草稿、显示偏好并可恢复失败的发送', async ({ page, baseURL }, testInfo) => {
  const errors = [];
  const requests = [];
  const original = '市场扩大了，却未必提高企业的利润。';
  const explanation = '顾客多了，也可能有更多**商家**来分。';
  const draft = '如果商家数量没变呢？';
  let cfi;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(baseURL).origin) return route.continue();
    errors.push('页面意外请求外部资源');
    return route.abort();
  });
  await page.route('**/api/books/sample/supplements', route => {
    const { candidates } = route.request().postDataJSON();
    const target = candidates.find(entry => entry.quote === original);
    if (target) cfi = target.cfi;
    return route.fulfill({ json: { state: 'ready', items: target
      ? [{ id: 'sample-followup', cfi, quote: original, text: explanation }] : [] } });
  });
  await page.route('**/api/books/sample/fish-chat', route => {
    requests.push(route.request().postDataJSON());
    return requests.length === 1
      ? route.fulfill({ status: 503, json: { error: '回复中断，请重试。' } })
      : route.fulfill({ json: { reply: '还可以看看**成本**。', answerId: 'b'.repeat(64) } });
  });
  await page.route('**/api/books/sample/note-feedback/read', route =>
    route.fulfill({ json: { vote: null, comment: '' } }));
  if (testInfo.project.name === 'desktop') {
    await page.addInitScript(() => localStorage.setItem('app-appearance', 'day'));
  }
  await page.goto('/');
  await page.locator('#books').getByRole('button', { name: /^读懂一句话/ }).click();
  const chat = page.locator('#fish-chat');
  const input = page.locator('#fish-input');
  const view = page.locator('foliate-view');
  await expect(view).toBeVisible();
  if (!await chat.isVisible()) await page.locator('#fish-open').click();
  await input.fill(draft);
  await page.locator('#fish-chat-menu').click();
  await page.locator('[data-fish-display=bubble]').click();
  await expect(chat).toBeHidden();
  const point = async (requireMark = true) => view.evaluate((el, { anchor, requireMark }) => {
    if (!anchor) return null;
    const target = el.resolveCFI(anchor);
    const content = el.renderer.getContents().find(({ index }) => index === target.index);
    if (!content || (requireMark && !content.overlayer?.element.querySelector('svg g'))) return null;
    const rect = target.anchor(content.doc).getClientRects()[0];
    const frame = content.doc.defaultView.frameElement.getBoundingClientRect();
    return { x: frame.left + rect.left + rect.width / 2, y: frame.top + rect.top + rect.height / 2 };
  }, { anchor: cfi, requireMark });
  async function openNote() {
    await expect.poll(point).not.toBeNull();
    const {x, y} = await point();
    if (testInfo.project.name === 'mobile') await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await expect(page.locator('#explanation strong')).toHaveText('商家');
    await expect(page.locator('#note')).toBeVisible();
  }
  await openNote();
  await expect(page.locator('#note')).toHaveAttribute('data-side',
    testInfo.project.name === 'desktop' ? 'right' : /above|below/);
  await page.screenshot({ path: testInfo.outputPath('insight.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '追问', exact: true }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
  await expect(page.locator('#fish-references')).toContainText(original);
  await expect(page.locator('#note')).toBeHidden();
  await expect(page.locator('#fish-send')).toBeEnabled();
  await expect.poll(async () => {
    const position = await point(false);
    const box = await view.boundingBox();
    return !!position && position.y >= box.y && position.y < box.y + box.height;
  }).toBe(true);
  await expect(input).toBeFocused();
  expect(requests).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('followup.png'), animations: 'disabled' });
  await page.locator('#fish-send').click();
  await expect(chat.locator('.fish-sent-references strong')).toHaveText('商家');
  await chat.getByRole('button', { name: '重试', exact: true }).click();
  await expect(chat.locator('strong').filter({hasText:'成本'})).toBeVisible();
  expect(requests).toHaveLength(2);
  for (const payload of requests) {
    expect(payload.message).toBe(draft);
    expect(payload.references).toMatchObject([{ role: 'assistant', quote: original, text: explanation, cfi }]);
  }
  await page.getByRole('button', { name: '收起伴读', exact: true }).click();
  await expect(chat).toBeHidden();
  await openNote();
  await page.locator('#close-note').click();
  await expect(page.locator('#note')).toBeHidden();
  expect(errors).toEqual([]);
});
