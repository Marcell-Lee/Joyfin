import { expect, test } from '@playwright/test';

test('从导入到续读，模型不可用时保留自选类型、进度和搜索', async ({ page }, testInfo) => {
  const title = '山中书简 ' + testInfo.project.name;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('#shelf-import-toggle').click();
  await page.locator('#shelf-import-article').click();
  await page.locator('#article-text').fill('沿着山路向上走，经过一片松林。树梢传来阵阵鸟鸣。\n'.repeat(200));
  await page.locator('#article-title').fill(title);
  await page.locator('#article-author').fill('林深');
  await page.locator('#analyze-article').click();
  await expect(page.locator('#import-review-status')).toContainText('尚未配置模型');
  await expect(page.locator('#import-background')).toBeHidden();
  await page.locator('#import-type').selectOption('science');
  await expect(page.locator('#import-spoiler')).not.toBeChecked();
  await page.screenshot({path:testInfo.outputPath('review.png')});
  await page.locator('#confirm-import').click();
  await expect(page.locator('#reader foliate-view')).toBeVisible();
  const id = new URL(page.url()).hash.slice('#book='.length);
  const settings = await (await page.request.get('/api/books/' + id + '/settings')).json();
  expect(settings.type).toBe('science');
  expect(settings.spoilerFree).toBe(false);
  const book = async () => (await (await page.request.get('/api/books')).json()).find(b => b.id === id);
  await expect.poll(async () => (await book())?.location).toBeTruthy();
  if (testInfo.project.name === 'mobile') {
    const touch = await page.context().newCDPSession(page);
    const box = await page.locator('foliate-view').boundingBox();
    for (const step of [0.78, 0.68, 0.55, 0.42, 0.30, 0.18, 0]) {
      // Pace the vertical gesture like a drag rather than an instantaneous fling.
      await page.waitForTimeout(65);
      await touch.send('Input.dispatchTouchEvent', {
        type: step === 0.78 ? 'touchStart' : step ? 'touchMove' : 'touchEnd',
        touchPoints: step ? [{ x: box.x + box.width / 2, y: box.y + step * box.height }] : [],
      });
    }
    await touch.detach();
  } else {
    await page.locator('#next').click();
  }
  await expect.poll(async () => (await book())?.progress).toBeGreaterThan(0);
  await page.locator('#reader-home').click();
  await expect(page.locator('#lead-title')).toHaveText(title);
  await expect(page.locator('#lead-read')).toHaveText('继续阅读');
  const search = page.getByRole('searchbox', {name:'搜索书架'});
  await search.fill(title);
  await page.locator('#shelf-views [data-view=unread]').click();
  await expect(page.locator('#books .book-button')).toHaveCount(0);
  await page.getByRole('button',{name:'查看全部藏书'}).click();
  await expect(search).toHaveValue('');
  await search.fill('林深');
  await page.locator('#shelf-views [data-view=reading]').click();
  await expect(page.locator('#books').getByRole('button',{name:new RegExp('^'+title)})).toBeVisible();
  // Verify the pseudo-elements point at actual, decodable bundled images.
  const artwork = async (locator, pseudo) => locator.evaluate(async (node, pseudo) => {
    const style = getComputedStyle(node, pseudo);
    const image = new Image();
    image.src = style.backgroundImage.match(/^url\("(.+)"\)$/)?.[1] || '';
    await image.decode();
    return new URL(image.src).pathname;
  }, pseudo);
  expect(await artwork(page.locator('#reading-lead'), '::before')).toBe('/assets/shelf-whale.png');
  expect(await artwork(page.locator('#books .book-cover-default').first(), '::after')).toBe('/assets/cover-ink.png');
  await page.locator('#library-theme').click();
  await expect(page.locator('body')).toHaveAttribute('data-app-scheme','light');
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-app-scheme','light');
  await expect(page.locator('#lead-title')).toHaveText(title);
  await page.screenshot({path:testInfo.outputPath('library.png')});
  await page.locator('#lead-read').click();
  await expect(page.locator('foliate-view')).toBeVisible();
  await expect(page).toHaveURL(new RegExp('#book=' + id + '$'));
  await expect.poll(() => page.locator('foliate-view').evaluate(view => view.lastLocation?.fraction)).toBeGreaterThan(0);
  await expect.poll(async () => (await book()).progress).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('从我的更正标题，重析失败后保留输入，直接进入阅读', async ({page}, testInfo) => {
  let calls = 0;
  const title = '修订书名 ' + testInfo.project.name;
  await page.route('**/api/import-analysis', route => {
    calls++;
    return calls === 1 ? route.fulfill({json:{
      title:'原题', author:'作者', type:'narrative', spoilerFree:true, background:'原书背景', reason:'测试',
    }}) : route.fulfill({status:502, json:{error:'分析失败'}});
  });
  await page.goto('/');
  await page.locator('#nav-me').click();
  await page.locator('#import-article').click();
  await page.locator('#article-text').fill('窗外正下着小雨。' + testInfo.project.name);
  await page.locator('#article-title').fill('原题');
  await page.locator('#analyze-article').click();
  await expect(page.locator('#import-background')).toBeVisible();
  await page.locator('#import-title').fill(title);
  await page.locator('#import-type').selectOption('reference');
  await page.locator('#confirm-import').click();
  await expect(page.locator('#import-background')).toBeHidden();
  await expect(page.locator('#import-background-text')).toBeEmpty();
  await expect(page.locator('#import-title')).toHaveValue(title);
  await expect(page.locator('#import-type')).toHaveValue('reference');
  await expect(page.locator('#import-spoiler')).not.toBeChecked();
  await page.locator('#confirm-import').click();
  await expect(page.locator('foliate-view')).toBeVisible();
  await expect(page.locator('#me')).toBeHidden();
  await expect(page.locator('#book-title')).toHaveText(title);
  await expect(page.locator('#reader-home')).toBeEnabled();
  expect(calls).toBe(2);
});
