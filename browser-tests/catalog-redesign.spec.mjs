import { expect, test } from '@playwright/test';

test('书城分类和搜索联动，入架阅读后保留筛选，可从空结果恢复', async ({ page }, testInfo) => {
  // Simulate an installed catalog and use the bundled sample as the downloaded file.
  const mobile = testInfo.project.name === 'mobile';
  const sample = (await (await page.request.get('/api/books')).json()).find(book => book.id === 'sample');
  const { title } = sample;
  const category = '文学';
  const books = [category, '历史与地理', '经学与哲学', '科技与医药', '兵学与政论', '宗教']
    .map((category, i) => ({
      id: i ? String(i).repeat(64) : sample.id,
      title: !i ? title : i === 1 ? '读懂历史' : '测试书目 ' + i,
      category, language: 'zh', publicReadable: true, availability: 'available',
    }));
  let added = false;
  await page.route('**/api/catalog', route => route.fulfill({ json: { online: true, books } }));
  await page.route('**/api/books', route => route.fulfill({ json: added ? [sample] : [] }));
  await page.route('**/api/catalog/sample/add', route => {
    added = true;
    return route.fulfill({ json: { book: sample } });
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(mode => localStorage.setItem('app-appearance', mode), mobile ? 'night' : 'day');
  await page.goto('/');
  await page.getByRole('button', {name:'书城', exact:true}).click();
  const strip = page.getByRole('group', { name: '书城分类' });
  const grid = page.locator('#catalog-books');
  const cards = grid.locator('.catalog-book');
  const search = page.getByRole('searchbox', { name: '搜索书城' });
  const members = page.getByRole('button', { name: '只看已入架', exact: true });
  const count = page.locator('#catalog-results');
  const quick = strip.getByRole('button', { name: category });
  await expect(cards.first()).toBeVisible();
  const initial = books.length;
  await expect(count).toHaveText(initial + ' 本');
  await expect(cards).toHaveCount(initial);
  await expect(page.locator('#catalog')).toHaveJSProperty('hidden', false);
  expect(await page.locator('#catalog').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath('discovery.png') });
  await search.fill('读懂');
  await expect(cards).toHaveCount(2);
  await quick.click();
  await expect(cards).toHaveCount(1);
  await expect(count).toHaveText('1 / ' + initial + ' 本');
  await grid.getByRole('button', { name: '加入书架：' + title }).click();
  await expect(cards.locator('.book-cover-band-status')).toHaveText('已在书架');
  await members.click();
  await expect(members).toHaveAttribute('aria-pressed', 'true');
  await cards.locator('.catalog-cover').click();
  await expect(page.locator('#reader foliate-view')).toBeVisible();
  await page.getByRole('button', { name: '返回书城' }).click();
  await expect(search).toHaveValue('读懂');
  await expect(quick).toHaveAttribute('aria-pressed', 'true');
  await expect(members).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveCount(1);
  await page.locator('#catalog-filter-toggle').click();
  const panel = page.getByRole('dialog', { name: '筛选与排序' });
  await expect(panel.locator('#catalog-category-options [aria-pressed=true]')).toContainText(category);
  await panel.getByRole('button', { name: /^宗教/ }).click();
  await page.locator('#catalog-filter-close').click();
  await expect(strip.getByRole('button', { name: '宗教' })).toBeInViewport();
  await expect(count).toHaveText('0 / ' + initial + ' 本');
  await grid.getByRole('button', { name: '清除筛选' }).click();
  await expect(search).toHaveValue('');
  await expect(members).toHaveAttribute('aria-pressed', 'false');
  await expect(cards).toHaveCount(initial);
  await expect(strip.getByRole('button', { name: '全部' })).toBeInViewport();
  expect(errors).toEqual([]);
});
