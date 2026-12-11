import { expect, test } from '@playwright/test';
import { packStoredEntries } from '../app/import-content.js';

async function wordFixture() {
  const entries = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`,
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Word 导入测试</w:t></w:r></w:p>
        <w:p><w:r><w:t>这段正文会进入阅读器。</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Word 表格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:body></w:document>`,
  };
  return Buffer.from(await packStoredEntries(Object.entries(entries), 'application/zip').arrayBuffer());
}

const files = [
  {
    ext: 'txt', mimeType: 'text/plain', selector: 'p', expected: '第一段纯文本。',
    data: () => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('第一段纯文本。\r\n\r\n第二段。', 'utf16le')]),
  },
  {
    ext: 'md', mimeType: 'text/markdown', selector: 'h1', expected: 'Markdown 标题',
    data: () => Buffer.from('# Markdown 标题\n\n- **列表项**\n\n![外部图](https://example.invalid/image.png)\n\n<script>throw 1</script>'),
  },
  {
    ext: 'docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    selector: 'td', expected: 'Word 表格', data: wordFixture,
  },
];

for (const { ext, mimeType, selector, expected, data } of files) {
  test(`导入 ${ext} 后可阅读并重新打开`, async ({ page, baseURL }, testInfo) => {
    const title = `${ext} 导入 ${testInfo.project.name}`;
    const origin = new URL(baseURL).origin;
    const external = [];
    const errors = [];
    await page.context().route(/^https?:\/\//, route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    await page.route('**/api/import-analysis', route => {
      errors.push('Unexpected model analysis before import confirmation');
      return route.abort();
    });
    page.on('pageerror', err => errors.push(err.message));
    await page.goto('/');
    await page.locator('#file').setInputFiles({ name: `${title}.${ext}`, mimeType, buffer: await data() });
    await expect(page.locator('#import-title')).toHaveValue(title);
    await page.locator('#confirm-import').click();
    const view = page.locator('foliate-view');
    const hasContent = () => view.evaluate((element, { selector, expected }) =>
      element.renderer?.getContents()?.some(({ doc }) =>
        [...doc.querySelectorAll(selector)].some(node => node.textContent.includes(expected))),
    { selector, expected });
    await expect.poll(hasContent).toBe(true);
    await page.reload();
    await expect.poll(hasContent).toBe(true);
    if (ext === 'md') {
      await expect.poll(() => view.evaluate(element => element.renderer.getContents().filter(({doc}) =>
        doc.querySelector('img, script')).length)).toBe(0);
    }
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });
}
