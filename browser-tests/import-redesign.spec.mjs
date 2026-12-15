import {test, expect} from '@playwright/test';

test('从我的粘贴文章时可直接输入正文，空白报错后保留草稿', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.locator('#nav-me').click();
  await page.locator('#import-article').click();
  const dialog = page.locator('#article-import');
  const text = page.locator('#article-text');
  await expect(text).toBeFocused();
  await text.fill('   ');
  await page.locator('#analyze-article').click();
  await expect(page.locator('#article-import-status')).toHaveText('请粘贴文章正文。');
  await expect(text).toBeFocused();
  await text.fill('松下问童子，言师采药去。');
  await page.locator('#article-title').fill('寻隐者不遇');
  await page.locator('#article-author').fill('贾岛');
  await page.locator('#close-article-import').click();
  await page.locator('#import-article').click();
  await expect(text).toHaveValue('松下问童子，言师采药去。');
  await expect(page.locator('#article-title')).toHaveValue('寻隐者不遇');
  await expect(page.locator('#article-import-status')).toBeEmpty();
  await expect(page.locator('#analyze-article')).toBeEnabled();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('paste.png')});
});

test('选择讲解深度即显示同一句示例，保存失败后可重试并重新打开', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('app-appearance', 'day'));
  let profile = {version:1, languageDepth:'daily', surveyStatus:'unanswered', companionPreference:''};
  let attempts = 0;
  await page.route('**/api/reader-profile', route => {
    if (route.request().method() === 'PUT') {
      if (++attempts === 1) return route.fulfill({status:409, json:{error:'暂时无法保存，请重试。'}});
      profile = {...route.request().postDataJSON(), version:profile.version + 1};
    }
    return route.fulfill({json:profile});
  });
  await page.goto('/');
  await page.locator('#nav-me').click();
  await expect(page.locator('#reader-profile-status')).not.toBeEmpty();
  await page.screenshot({path:testInfo.outputPath('overview.png')});
  await page.locator('#me-reading').click();
  const preview = page.locator('.depth-example p:visible');
  for (const value of ['daily', 'plain', 'professional', 'academic']) {
    await page.locator('#reader-profile-depth-options input[value="' + value + '"]').check();
    await expect(preview).toHaveAttribute('data-depth', value);
  }
  await page.locator('#reader-profile-companion').fill('用简短的例子');
  await page.screenshot({path:testInfo.outputPath('preference.png')});
  expect(attempts).toBe(0);
  const save = page.locator('#save-reader-profile');
  await save.click();
  await expect(page.locator('#reader-profile-status')).toContainText('重试');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator('#reader-profile-status')).toContainText('已保存');
  await page.locator('#close-me').click();
  await page.reload();
  await page.locator('#nav-me').click();
  await expect(page.locator('#me-reading-summary')).toContainText('学术严谨');
  await page.locator('#me-reading').click();
  await expect(preview).toHaveAttribute('data-depth', 'academic');
  await expect(page.locator('#reader-profile-companion')).toHaveValue('用简短的例子');
  expect(await page.locator('.me-content').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
