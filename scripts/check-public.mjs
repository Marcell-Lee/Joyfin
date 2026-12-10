import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogCoverPath, loadCatalogPlaceholderCovers } from '../catalog-service.mjs';

const defaultBuild = resolve(fileURLToPath(new URL('.', import.meta.url)), '../dist/public');
const defaultCatalog = fileURLToPath(new URL('../catalog/index.json', import.meta.url));
const mime = {
  '.css': 'text/css; charset=utf-8',
  '.epub': 'application/epub+zip',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.icc': 'application/vnd.iccprofile',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function inside(root, target) {
  return target === root || target.startsWith(root + sep);
}

function catalogCounts(catalog, placeholderCovers) {
  if (!Array.isArray(catalog.books)) {
    throw new Error('Catalog books are missing.');
  }
  return {
    books: catalog.books.length,
    covers: catalog.books.filter(book => catalogCoverPath(book, placeholderCovers)).length,
  };
}

export async function verifyPublicBuild(directory = defaultBuild) {
  const root = resolve(directory);
  const sourceCatalog = JSON.parse(await readFile(defaultCatalog, 'utf8'));
  const placeholderCovers = await loadCatalogPlaceholderCovers(defaultCatalog);
  const expectedCounts = catalogCounts(sourceCatalog, placeholderCovers);
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  const catalog = JSON.parse(await readFile(resolve(root, 'api/catalog.json'), 'utf8'));
  const books = JSON.parse(await readFile(resolve(root, 'api/books.json'), 'utf8'));
  const config = await readFile(resolve(root, 'public-config.js'), 'utf8');
  const summary = JSON.parse(await readFile(resolve(root, 'build.json'), 'utf8'));
  assert.match(html, /data-app-mode="public-preview"/);
  assert.match(html, /<meta name="easy2read-mode" content="public-preview">/);
  assert.match(html, /public-config\.js/);
  assert.match(html, /public-fetch\.js/);
  assert.match(html, /public-mode\.css/);
  assert.doesNotMatch(html, /(?:href|src)="\/(?!\/)/);
  assert.match(config, /mode: 'public-preview'/);
  assert.equal(summary.catalogCommit, (sourceCatalog.snapshot ?? sourceCatalog.source)?.commit ?? null);
  assert.equal(catalog.books.length, expectedCounts.books);
  assert.equal(catalog.counts.covers, expectedCounts.covers);
  assert.equal(books.length, 1);
  const [book] = books;
  const sampleUrl = summary.guestReading ? book.fileUrl : './books/sample.epub';
  const guestInsights = summary.guestInsights;
  const coverage = book.whaleReadingCoverage;
  if (coverage !== undefined) {
    assert.ok(guestInsights, 'Whale reading coverage requires shared insights.');
    const { coveredPages, totalPages } = coverage;
    assert.ok(Number.isSafeInteger(coveredPages) && Number.isSafeInteger(totalPages) &&
      coveredPages > 0 && coveredPages <= totalPages, 'Invalid whale reading page counts.');
  }
  for (const item of catalog.books) {
    assert.deepEqual(item.whaleReadingCoverage, item.id === book.id ? coverage : undefined);
  }
  if (guestInsights) {
    const { url, sha256, model, entries } = guestInsights;
    assert.equal(summary.guestReading, true);
    assert.match(sha256, /^[a-f0-9]{64}$/);
    assert.equal(url, `./books/guest-insights-${sha256.slice(0, 12)}.json`);
    assert.ok(config.includes(`guestInsightsUrl: ${JSON.stringify(url)}`));
    const raw = await readFile(resolve(root, url));
    assert.equal(createHash('sha256').update(raw).digest('hex'), sha256);
    const bundle = JSON.parse(raw);
    assert.equal(bundle.schemaVersion, 1);
    assert.equal(bundle.bookId, book.id);
    assert.equal(bundle.model, model);
    assert.equal(Object.keys(bundle.entries).length, entries);
  } else {
    assert.match(config, /guestInsightsUrl: null,/);
  }
  if (summary.guestReading) {
    assert.match(config, /guestReading: true/);
    assert.match(summary.publicBookId, /^[a-f0-9]{64}$/);
    assert.equal(book.id, summary.publicBookId);
    assert.equal(book.title, '红楼梦');
    assert.equal(book.firstChapterHref, 'OEBPS/Chapter3277.html');
    assert.equal(sampleUrl, `./books/${book.id}.epub`);
    const source = JSON.parse(await readFile(resolve(root, 'books/guest-source.json'), 'utf8'));
    assert.equal(source.bookId, book.id);
    assert.ok(source.chapters[book.firstChapterIndex].includes(source.tutorial.quote));
    const sourceIds = sourceCatalog.books.map(item => item.id).sort();
    assert.deepEqual(catalog.books.map(item => item.id).sort(), sourceIds);
    assert.deepEqual((await readdir(resolve(root, 'books'))).filter(name => name.endsWith('.epub')).sort(),
      [...sourceIds.map(id => `${id}.epub`), 'sample.epub'].sort());
    for (const item of catalog.books) {
      assert.match(item.id, /^[a-f0-9]{64}$/);
      assert.equal(item.publicReadable, true);
      assert.equal(item.previewOnly, false);
      assert.equal(item.fileUrl, `./books/${item.id}.epub`);
      const epub = await readFile(resolve(root, item.fileUrl));
      assert.equal(createHash('sha256').update(epub).digest('hex'), item.id,
        `Unexpected EPUB contents for ${item.title}`);
    }
    assert.equal(book.catalogCover?.url, catalog.books.find(item => item.id === book.id).coverUrl);
    assert.doesNotMatch(html, /class="public-preview-note"/);
  } else {
    assert.equal(book.id, 'sample');
    assert.deepEqual((await readdir(root, { recursive: true })).filter(name => extname(name) === '.epub'),
      [join('books', 'sample.epub')]);
    assert.ok(catalog.books.every(item => item.previewOnly && !item.fileUrl));
  }
  assert.equal(summary.catalogBooks, expectedCounts.books);
  assert.equal(summary.covers, expectedCounts.covers);
  for (const path of [
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'vendor/foliate/LICENSE', 'vendor/foliate/vendor/fflate.LICENSE',
    'vendor/foliate/vendor/zip.LICENSE', 'vendor/markdown-it/LICENSE',
  ]) {
    assert.ok((await stat(resolve(root, path))).isFile(), `Missing license file: ${path}`);
  }
  const sample = await readFile(resolve(root, sampleUrl));
  assert.ok(sample.length > 4 && sample.readUInt32LE() === 0x04034b50, 'Sample EPUB is invalid.');
  const covers = await readdir(resolve(root, 'covers'));
  const coverFiles = covers.filter(name => /\.(?:avif|gif|jpe?g|png|webp)$/i.test(name));
  assert.equal(coverFiles.length, expectedCounts.covers);
  assert.equal(catalog.books.filter(book => book.coverUrl).length, expectedCounts.covers);
  for (const book of catalog.books) {
    if (placeholderCovers.has(book.id)) {
      assert.equal(book.coverUrl, null, `Unexpected placeholder URL for ${book.id}`);
      assert.equal(book.coverAvailable, false, `Unexpected placeholder artwork for ${book.id}`);
    }
    if (book.coverUrl) {
      const info = await stat(resolve(root, book.coverUrl));
      assert.ok(info.isFile() && info.size > 0, `Missing cover file for ${book.id}`);
    }
    assert.equal(typeof book.title, 'string');
    assert.ok(book.title.trim(), `Missing title for ${book.id}`);
    assert.ok(!book.bookPath && !book.assetPath, `Catalog exposes a private asset path for ${book.id}`);
  }
  for (const forbidden of [
    'data/easy2read.sqlite',
    'easy2read.sqlite',
    'ai-admin.html',
    'ai-admin.js',
    'ai-admin.css',
    '.env',
    'data',
  ]) {
    await stat(resolve(root, forbidden)).then(() => {
      throw new Error(`Forbidden public file exists: ${forbidden}`);
    }, () => {});
  }
  assert.doesNotMatch(html, /https?:\/\/127\.0\.0\.1|https?:\/\/localhost/);
  for (const path of ['public-config.js', 'public-fetch.js', 'reader.js', 'catalog.js']) {
    const source = await readFile(resolve(root, path), 'utf8');
    assert.doesNotMatch(source, /https?:\/\/127\.0\.0\.1|https?:\/\/localhost/,
      `${path} must not depend on a local development server.`);
  }
  return {
    outputDir: root,
    files: summary.files,
    bytes: summary.bytes,
    catalogBooks: catalog.books.length,
    covers: coverFiles.length,
    sampleBytes: sample.length,
    sampleUrl,
    guestInsightsUrl: guestInsights?.url,
  };
}

export async function servePublicBuild(directory = defaultBuild, { port = 0 } = {}) {
  const root = resolve(directory);
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const path = resolve(root, requested);
      if (!inside(root, path)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const info = await stat(path);
      if (!info.isFile()) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      const bytes = await readFile(path);
      res.writeHead(200, {
        'Content-Type': mime[extname(path)] || 'application/octet-stream',
        'Content-Length': bytes.length,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(bytes);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  return {
    server,
    address: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise(resolveClose => server.close(resolveClose)),
  };
}

async function checkHttp({ outputDir, sampleUrl, guestInsightsUrl }) {
  const preview = await servePublicBuild(outputDir);
  try {
    for (const [path, type] of [
      ['/', 'text/html'],
      ['/reader.js', 'text/javascript'],
      ['/chat-history.js', 'text/javascript'],
      ['/public-config.js', 'text/javascript'],
      ['/api/catalog.json', 'application/json'],
      ['/api/books.json', 'application/json'],
      [sampleUrl, 'application/epub\\+zip'],
      ...(guestInsightsUrl ? [[guestInsightsUrl, 'application/json']] : []),
    ]) {
      const response = await fetch(new URL(path, preview.address));
      assert.equal(response.status, 200, `HTTP ${path}`);
      assert.match(response.headers.get('content-type') ?? '', new RegExp(type));
      await response.arrayBuffer();
    }
  } finally {
    await preview.close();
  }
}

if (import.meta.main) {
  const result = await verifyPublicBuild(process.argv[2]);
  await checkHttp(result);
  console.log(`公开构建校验通过：${result.catalogBooks} 册目录，${result.covers} 个封面，样书 ${result.sampleBytes} 字节。`);
  console.log(`${result.files} 个文件，${Math.round(result.bytes / 1024)} KiB，静态 HTTP 路由通过。`);
}
