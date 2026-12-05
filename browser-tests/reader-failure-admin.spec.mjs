import { test, expect } from '@playwright/test';

test('阅读故障后台能刷新、重试，并从链接直接打开', async ({ page }, testInfo) => {
  let attempts = 0;
  await page.route('**/api/reader-failures', route => {
    attempts += 1;
    if (attempts === 1) return route.fulfill({ json: { items: [] } });
    if (attempts === 2) return route.fulfill({ status: 503, json: { error: '模拟服务不可用' } });
    return route.fulfill({ json: { items: [{
      id: 1, at: '2026-12-04T02:05:00.000Z', bookId: 'sample',
      code: 'bookmark_update', message: '暂时无法更新书签，请重试。',
    }] } });
  });
  await page.goto('/admin/ai');
  const failures = page.getByRole('button', { name: '阅读故障' });
  const list = page.locator('#reader-failures-list');
  await failures.click();
  await expect(failures).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '阅读故障' })).toBeFocused();
  await expect(page.getByText('暂无阅读故障。')).toBeVisible();
  await page.getByRole('button', { name: '刷新记录' }).click();
  await expect(page.getByRole('alert')).toContainText('阅读故障暂时无法加载。');
  await page.getByRole('button', { name: '重试加载' }).click();
  await expect(list).toContainText('暂时无法更新书签，请重试。');
  await expect(list).toContainText('读懂一句话');
  await expect(page.getByRole('alert')).toBeHidden();
  await expect(page).toHaveURL(/\?view=reader-failures$/);
  await page.reload();
  await expect(list).toContainText('暂时无法更新书签，请重试。');
  await page.screenshot({ path: testInfo.outputPath('reader-failure-admin.png') });
  await page.getByRole('button', { name: 'LLM 调用' }).click();
  await expect(page.getByRole('heading', { name: 'LLM 调用' })).toBeVisible();
  await expect(list).toBeHidden();
});
