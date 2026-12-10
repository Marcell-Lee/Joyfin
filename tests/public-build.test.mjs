import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildPublic } from '../scripts/build-public.mjs';
import { servePublicBuild, verifyPublicBuild } from '../scripts/check-public.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

async function buildForTest(t, options = {}) {
  await mkdir(join(root, 'dist'), { recursive: true });
  const parent = await mkdtemp(join(root, 'dist', '.test-public-'));
  const outputDir = join(parent, 'public');
  t.after(() => rm(parent, { recursive: true, force: true }));
  const built = await buildPublic({ projectRoot: root, outputDir, guestInsightsPath: null, ...options });
  return { built, outputDir };
}

test('public build is portable, complete and contains no personal data', { timeout: 30_000 }, async t => {
  const { built, outputDir } = await buildForTest(t, { hostedApi: false });
  assert.equal(built.catalogCommit, null);
  assert.equal(built.catalogBooks, 0);
  assert.equal(built.covers, 0);
  assert.equal(built.sampleBooks, 1);

  const verified = await verifyPublicBuild(outputDir);
  assert.equal(verified.catalogBooks, 0);
  assert.equal(verified.covers, 0);
  assert.ok(verified.sampleBytes > 1_000);

  const html = await readFile(join(outputDir, 'index.html'), 'utf8');
  assert.match(html, /data-app-mode="public-preview"/);
  assert.match(html, /<meta name="easy2read-mode" content="public-preview">/);
  assert.match(html, /src="\.\/reader\.js"/);
  assert.match(html, /public-config\.js/);
  assert.match(html, /public-fetch\.js/);
  assert.match(html, /<title>书架 · 鱼悦读 · Joyfin<\/title>/);
  assert.match(html, /<strong class="brand-name">鱼悦读 · Joyfin<\/strong>/);
  assert.match(html, /id="shelf-import-toggle"/);
  assert.match(html, /id="shelf-import-menu"/);
  assert.doesNotMatch(html, /id="(?:shelf|catalog)-layout-toggle"/);
  assert.doesNotMatch(html, /id="import-menu-toggle"|id="import-menu"/);
  const me = html.match(/<dialog id="me"[\s\S]*?<\/dialog>/)?.[0] ?? '';
  assert.match(me, /id="import"[^>]*>导入文档/);
  assert.match(me, /id="import-article"[^>]*>粘贴文章/);
  assert.match(html, /公开试读：翻开《读懂一句话》，查看预制会意/);
  assert.doesNotMatch(html, /https?:\/\/127\.0\.0\.1|https?:\/\/localhost/);

  const config = await readFile(join(outputDir, 'public-config.js'), 'utf8');
  assert.match(config, /mode: 'public-preview'/);
  assert.match(config, /catalogUrl: '\.\/api\/catalog\.json'/);
  assert.match(config, /booksUrl: '\.\/api\/books\.json'/);
  assert.match(config, /hostedApi: false/);
  assert.match(config, /generationUrl: null/);
  const configBuild = /buildId: "([a-f0-9]{12})"/.exec(config)?.[1];
  assert.ok(configBuild, 'Missing public build id.');
  assert.match(html, new RegExp(`<meta name="easy2read-build" content="${configBuild}">`));

  const catalog = JSON.parse(await readFile(join(outputDir, 'api/catalog.json'), 'utf8'));
  const books = JSON.parse(await readFile(join(outputDir, 'api/books.json'), 'utf8'));
  assert.deepEqual(books.map(({ id, author }) => ({ id, author })), [
    { id: 'sample', author: '鱼悦读 · Joyfin' },
  ]);
  assert.deepEqual(catalog.books, []);
  assert.deepEqual(await readFile(join(outputDir, 'books/sample.epub')), await readFile(join(root, 'app/sample.epub')));
  assert.deepEqual(await readFile(join(outputDir, 'LICENSE')), await readFile(join(root, 'LICENSE')));
  assert.deepEqual(await readFile(join(outputDir, 'vendor/pdfjs/LICENSE')),
    await readFile(join(root, 'app/vendor/pdfjs/LICENSE')));
  const preview = await servePublicBuild(outputDir);
  t.after(() => preview.close());
  for (const module of ['pdf.mjs', 'pdf.worker.mjs', 'wasm/openjpeg_nowasm_fallback.js']) {
    const response = await fetch(new URL(`/vendor/pdfjs/${module}`, preview.address));
    assert.equal(response.status, 200, module);
    assert.match(response.headers.get('Content-Type'), /javascript/);
    await response.arrayBuffer();
  }


  for (const path of [
    'data', 'data/easy2read.sqlite', 'easy2read.sqlite', '.env',
    'ai-admin.html', 'ai-admin.js', 'ai-admin.css',
    'feedback.html', 'feedback.js', 'feedback.css',
  ]) {
    await assert.rejects(stat(join(outputDir, path)), { code: 'ENOENT' });
  }
  const modeCss = await readFile(join(outputDir, 'public-mode.css'), 'utf8');
  assert.match(modeCss, /\[data-local-only\]/);
});

test('the legacy hosted public build enables accounts and serves content over HTTP', { timeout: 30_000 }, async t => {
  const { outputDir } = await buildForTest(t, { hostedApi: true, guestReading: false });
  const config = await readFile(join(outputDir, 'public-config.js'), 'utf8');
  assert.match(config, /hostedApi: true/);
  assert.match(config, /generationUrl: '\/api\/insights\/generate'/);
  const adapter = await readFile(join(outputDir, 'public-fetch.js'), 'utf8');
  let healthRequests = 0;
  const sandbox = {
    window: {
      fetch: async path => {
        healthRequests++;
        assert.equal(path, '/api/health');
        return Response.json({ ok: true, app: '鱼悦读 · Joyfin', version: 'newbuild0001' });
      },
    },
    location: new URL('https://joyfin.example/'),
    Request,
    Response,
    URL,
  };
  runInNewContext(config, sandbox);
  runInNewContext(adapter, sandbox);
  assert.equal((await (await sandbox.window.fetch('/api/health')).json()).version, 'newbuild0001');
  assert.equal(healthRequests, 1);
  const preview = await servePublicBuild(outputDir);
  try {
    for (const [path, type] of [
      ['/', 'text/html'],
      ['/reader.js', 'text/javascript'],
      ['/public-config.js', 'text/javascript'],
      ['/api/catalog.json', 'application/json'],
      ['/api/books.json', 'application/json'],
      ['/books/sample.epub', 'application/epub\\+zip'],
    ]) {
      const response = await fetch(new URL(path, preview.address));
      assert.equal(response.status, 200, `HTTP ${path}`);
      assert.match(response.headers.get('content-type') ?? '', new RegExp(type));
      await response.arrayBuffer();
    }
    const catalog = await (await fetch(new URL('/api/catalog.json', preview.address))).json();
    assert.deepEqual(catalog.books, []);
  } finally {
    await preview.close();
  }
});

test('the standalone adapter opens the sample and returns its offline explanations', async t => {
  const { outputDir } = await buildForTest(t, { hostedApi: false, guestReading: false });
  const preview = await servePublicBuild(outputDir);
  t.after(() => preview.close());

  const location = new URL(preview.address);
  const sandbox = {
    window: { fetch: (input, init) => fetch(new URL(input, location), init) },
    location,
    Request,
    Response,
    URL,
  };
  for (const path of ['public-config.js', 'public-fetch.js']) {
    runInNewContext(await readFile(join(outputDir, path), 'utf8'), sandbox);
  }
  const request = sandbox.window.fetch;
  const books = await (await request('/api/books')).json();
  assert.deepEqual(books.map(({ id, title }) => ({ id, title })), [
    { id: 'sample', title: '读懂一句话' },
  ]);
  const sample = await request('/api/books/sample/file');
  assert.equal(sample.headers.get('Content-Type'), 'application/epub+zip');
  assert.deepEqual(Buffer.from(await sample.arrayBuffer()), await readFile(join(root, 'app/sample.epub')));

  const quote = '市场扩大了，却未必提高企业的利润。';
  const notes = JSON.parse(await readFile(join(outputDir, 'sample-notes.json'), 'utf8'));
  const response = await request('/api/books/sample/supplements', {
    method: 'POST',
    body: JSON.stringify({ candidates: [
      { cfi: 'epubcfi(/6/2)', text: quote },
      { cfi: 'epubcfi(/6/4)', text: '这里没有预制会意。' },
    ] }),
  });
  const result = await response.json();
  assert.deepEqual(result.items.map(item => item.explanation), [notes[quote]]);
});

test('the unbundled guest catalog must be supplied explicitly before an existing build is replaced', async t => {
  const { outputDir, built } = await buildForTest(t, { hostedApi: false, guestReading: false });
  await assert.rejects(buildPublic({ outputDir, guestReading: true }), /Catalog snapshot commit is required/);
  const summary = JSON.parse(await readFile(join(outputDir, 'build.json'), 'utf8'));
  assert.equal(summary.buildId, built.buildId);
});
