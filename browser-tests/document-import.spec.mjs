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

async function odtFixture(title) {
  const entries = [
    ['mimetype', 'application/vnd.oasis.opendocument.text'],
    ['content.xml', `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <office:body><office:text>
        <text:h text:outline-level="2">章节与小节</text:h>
        <office:annotation><text:p>这条批注不导入</text:p></office:annotation>
        <text:p>测试<text:span>正文</text:span>与&lt;script&gt;转义。</text:p>
      </office:text></office:body>
    </office:document-content>`],
    ['meta.xml', `<meta xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>${title}</dc:title><dc:creator>测试作者</dc:creator></meta>`],
  ];
  return Buffer.from(await packStoredEntries(entries, 'application/zip').arrayBuffer());
}

const files = [
  {
    ext: 'odt', mimeType: 'application/vnd.oasis.opendocument.text',
    selector: 'p', expected: '测试正文与<script>转义。', data: odtFixture,
  },
  {
    ext: 'html', mimeType: 'text/html', selector: 'p', expected: '阅读网页与<标签>。',
    data: title => Buffer.from(`<!DOCTYPE html><title>${title}</title><meta name="author" content="测试作者">
      <body><nav>站内导航</nav><main><p onclick="throw 1">阅读<b>网页</b>与&lt;标签&gt;。</p>
      <img src="https://example.invalid/picture"><script>throw 1</script>
      <iframe src="https://example.invalid/iframe"></iframe><p hidden>不可见的段落</p></main></body>`),
  },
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
    const hasMetadata = ext === 'odt' || ext === 'html';
    const filename = hasMetadata ? '测试文档' : title;
    await page.locator('#file').setInputFiles({ name: `${filename}.${ext}`, mimeType, buffer: await data(title) });
    await expect(page.locator('#import-title')).toHaveValue(title);
    if (hasMetadata) await expect(page.locator('#import-author')).toHaveValue('测试作者');
    await page.locator('#confirm-import').click();
    const view = page.locator('foliate-view');
    const hasContent = () => view.evaluate((element, { selector, expected }) =>
      element.renderer?.getContents()?.some(({ doc }) =>
        [...doc.querySelectorAll(selector)].some(node => node.textContent.includes(expected))),
    { selector, expected });
    await expect.poll(hasContent).toBe(true);
    await page.reload();
    await expect.poll(hasContent).toBe(true);
    if (ext === 'md' || hasMetadata) {
      await expect.poll(() => view.evaluate(element => element.renderer.getContents().filter(({doc}) =>
        doc.querySelector('img, script, iframe, [onclick]') ||
        /这条批注不导入|不可见的段落|站内导航/.test(doc.body.textContent)).length)).toBe(0);
    }
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });
}
