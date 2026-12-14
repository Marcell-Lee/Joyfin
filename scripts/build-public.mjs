import { createHash } from 'node:crypto';
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectEpubPackage, isCatalogNotice, readEpubText } from '../app/formats/epub.js';
import {
  catalogCoverPath, catalogEnglishOriginal, loadCatalogEnglishOriginals, loadCatalogPlaceholderCovers,
} from '../catalog-service.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultOutput = resolve(root, 'dist/public');
const redChamberId = '848b3cabcdc3ac0691e2769c407fe3d522ee61893aa67b323ad50113e61c9947';
const firstChapterHref = 'OEBPS/Chapter3277.html';
const guideQuote = '故将真事隐去';
const guideExplanation = '开篇说，作者把亲历的真事藏进了故事里。紧接着出现的名字“甄士隐”，读起来就像“真事隐”。';
const guestInsightModel = 'deepseek-v4.1-flash';

const mimeExtensions = new Set([
  '.avif', '.css', '.epub', '.gif', '.html', '.jpeg', '.jpg', '.js',
  '.json', '.png', '.svg', '.webmanifest', '.webp', '.woff2',
  '.mjs', '.bcmap', '.ttf', '.pfb', '.wasm', '.icc',
]);

function inside(rootPath, target) {
  return target === rootPath || target.startsWith(rootPath + sep);
}

function checksum(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function json(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function validateCatalogCounts(catalog) {
  if (!Array.isArray(catalog.books)) {
    throw new Error('Catalog books are missing.');
  }
  const books = catalog.books.length;
  const covers = catalog.books.filter(book => book.coverPath).length;
  if (catalog.counts?.total !== undefined && catalog.counts.total !== books) {
    throw new Error(`Catalog total count mismatch: expected ${books}, found ${catalog.counts.total}.`);
  }
  if (catalog.counts?.covers !== undefined && catalog.counts.covers !== covers) {
    throw new Error(`Catalog cover count mismatch: expected ${covers}, found ${catalog.counts.covers}.`);
  }
}

async function copyApplication(appDir, outputDir) {
  await cp(appDir, outputDir, {
    recursive: true,
    filter(source) {
      const name = basename(source);
      return source !== resolve(appDir, 'sample.epub') &&
        !/^(?:ai-admin|feedback)\.(?:html|js|css)$/.test(name);
    },
  });
}

function catalogEpubUrl(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error(`Invalid catalog EPUB ID: ${id}`);
  return `./books/${id}.epub`;
}

function publicCatalog(source, coversOutput, popularity, guestReading) {
  const books = source.books.map(book => {
    const coverName = book.coverPath ? basename(book.coverPath) : null;
    return {
      id: book.id,
      title: book.title,
      authors: book.authors,
      aliases: book.aliases ?? [],
      category: book.category,
      dynasty: book.dynasty,
      language: book.language ?? book.languages?.[0] ?? '',
      coverAvailable: Boolean(book.coverAvailable && coverName),
      coverUrl: coverName ? `${coversOutput}/${coverName}` : null,
      availability: 'available',
      previewOnly: !guestReading,
      ...(guestReading && { publicReadable: true, fileUrl: catalogEpubUrl(book.id) }),
      popularityRank: popularity.get(book.id) ?? null,
      sourcePath: book.sourcePath,
      ...(book.sourceNote && { sourceNote: book.sourceNote }),
      ...(book.sourceUrl && { sourceUrl: book.sourceUrl }),
      ...(book.rightsNote && { rightsNote: book.rightsNote }),
      ...(book.englishOriginal && { englishOriginal: book.englishOriginal }),
    };
  });
  return {
    snapshot: source.snapshot ?? source.source ?? null,
    counts: {
      total: books.length,
      available: books.length,
      covers: books.filter(book => book.coverAvailable).length,
    },
    count: books.length,
    books,
  };
}

async function copyCatalogEpubs(index, assetsRoot, outputDir, seed) {
  for (const book of index.books) {
    const fileUrl = catalogEpubUrl(book.id);
    if (!book.assetPath) throw new Error(`Missing catalog EPUB path: ${book.id}`);
    const path = resolve(assetsRoot, book.assetPath);
    if (!inside(assetsRoot, path)) throw new Error(`Unsafe catalog EPUB path: ${book.assetPath}`);
    const epub = book.id === seed.record.id ? seed.epub : await readFile(path);
    if (checksum(epub) !== book.id) throw new Error(`Catalog EPUB checksum mismatch: ${book.id}`);
    await writeFile(resolve(outputDir, fileUrl), epub);
  }
}

async function copyCovers(index, assetsRoot, outputDir) {
  const covers = resolve(outputDir, 'covers');
  await mkdir(covers, { recursive: true });
  let copied = 0;
  for (const book of index.books) {
    if (!book.coverPath) continue;
    const source = resolve(assetsRoot, book.coverPath);
    if (!inside(assetsRoot, source)) throw new Error(`Unsafe cover path: ${book.coverPath}`);
    const info = await stat(source).catch(() => null);
    if (!info?.isFile()) throw new Error(`Missing catalog cover: ${book.coverPath}`);
    const target = resolve(covers, basename(book.coverPath));
    await cp(source, target);
    copied++;
  }
  return copied;
}

function publicHtml(source, { hostedApi = false, guestReading = false, hasCatalog = false } = {}) {
  const config = [
    '<script src="./public-config.js"></script>',
    '<script src="./public-fetch.js"></script>',
  ].join('\n  ');
  const catalogNote = hasCatalog ? '可浏览书城、' : '';
  const previewNote = hostedApi
    ? `公开试读：${catalogNote}翻开样书；登录后可使用每日在线会意。`
    : `公开试读：${catalogNote}翻开《读懂一句话》，查看预制会意。此试读不生成新会意。`;
  return source
    .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-app-mode="public-preview">')
    .replace('<meta name="easy2read-build" content="">',
      '<meta name="easy2read-build" content="public-preview">\n  ' +
      '<meta name="easy2read-mode" content="public-preview">')
    .replace(/(\b(?:href|src)=")\/(?!\/)/g, '$1./')
    .replaceAll('href="./admin/ai"', 'href="#" aria-disabled="true" data-public-unavailable="admin"')
    .replace('<body>', guestReading ? '<body>' : `<body>\n  <div class="public-preview-note" role="note">${previewNote}</div>`)
    .replace('</head>', `  ${config}\n</head>`);
}

function publicManifest(source) {
  const manifest = JSON.parse(source);
  manifest.start_url = './';
  manifest.scope = './';
  manifest.icons = (manifest.icons ?? []).map(icon => ({
    ...icon,
    src: String(icon.src ?? '').replace(/^\//, './'),
  }));
  return JSON.stringify(manifest, null, 2) + '\n';
}

function configSource(buildId, { hostedApi = false, guestBook, guestInsightsUrl, mobileInstall, harmonyOS, eInk } = {}) {
  return `window.EASY2READ_PUBLIC_CONFIG = Object.freeze({
  mode: 'public-preview',
  buildId: ${JSON.stringify(buildId)},
  hostedApi: ${Boolean(hostedApi)},
  catalogUrl: './api/catalog.json',
  booksUrl: './api/books.json',
  sampleUrl: './books/sample.epub',
  sampleNotesUrl: './sample-notes.json',
  guestInsightsUrl: ${JSON.stringify(guestInsightsUrl ?? null)},
  generationUrl: ${hostedApi ? "'/api/insights/generate'" : 'null'},
  ${eInk ? 'eInk: true, ' : ''}${harmonyOS ? 'harmonyOS: true, ' : ''}${mobileInstall ? 'mobileInstall: true, guestReading: true,' : guestBook ? `guestReading: true,
  bookId: ${JSON.stringify(guestBook.id)},
  bookUrl: ${JSON.stringify(guestBook.fileUrl)},
  legacyBookUrl: './api/legacy-book.json',
  firstChapterHref: ${JSON.stringify(firstChapterHref)},
  firstChapterIndex: ${guestBook.firstChapterIndex},
  guideQuote: ${JSON.stringify(guideQuote)},
  guideExplanation: ${JSON.stringify(guideExplanation)},` : 'dailyInsightLimit: 100,'}
});
`;
}

function readXmlAttribute(markup, key) {
  return new RegExp(`\\s${key}=(["'])(.*?)\\1`, 'us').exec(markup)?.[2];
}

function chapterText(markup) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return (/<body(?:\s[^>]*)?>([\s\S]*)<\/body\s*>/i.exec(markup)?.[1] ?? '')
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(?:p|div|blockquote|br|h[1-6]|li)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, value) => {
      if (!value.startsWith('#')) return entities[value] ?? match;
      const code = value.startsWith('#x') ? parseInt(value.slice(2), 16) : Number(value.slice(1));
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/\s+/gu, ' ').trim();
}

async function guestBookAssets(index, assetsRoot) {
  const book = index.books.find(item => item.id === redChamberId);
  if (!book?.assetPath) throw new Error('The pinned Red Chamber EPUB is required.');
  const epubPath = resolve(assetsRoot, book.assetPath);
  if (!inside(assetsRoot, epubPath)) throw new Error('Unsafe Red Chamber EPUB path.');
  const epub = await readFile(epubPath);
  if (checksum(epub) !== redChamberId) throw new Error('The pinned Red Chamber EPUB checksum has changed.');
  const info = await inspectEpubPackage(new Blob([epub]));
  try {
    const items = new Map([...info.opf.matchAll(/<item\s[^>]+>/gi)].map(([tag]) => [
      readXmlAttribute(tag, 'id'),
      readXmlAttribute(tag, 'href'),
    ]));
    const spineMarkup = /<spine(?:\s[^>]*)?>([\s\S]+?)<\/spine>/i.exec(info.opf)?.[1] ?? '';
    const base = new URL(info.rootfile, 'https://epub.invalid/');
    const spine = [...spineMarkup.matchAll(/<itemref\s[^>]+>/gi)].map(([tag]) => {
      const href = items.get(readXmlAttribute(tag, 'idref'));
      if (!href) return null;
      const url = new URL(href, base);
      return url.origin === base.origin ? decodeURIComponent(url.pathname.slice(1)) : null;
    });
    const firstChapterIndex = spine.indexOf(firstChapterHref);
    const chapters = [];
    for (const path of spine) {
      const entry = path && info.entries.get(path);
      chapters.push(entry && !isCatalogNotice(info.entries, path) && /\.x?html?$/i.test(path)
        ? chapterText(await readEpubText(info.entries, path)) : null);
    }
    if (firstChapterIndex < 0 ||
        !chapters[firstChapterIndex]?.includes('甄士隐梦幻识通灵') ||
        !chapters[firstChapterIndex]?.includes(guideQuote)) {
      throw new Error('The Red Chamber tutorial anchor is absent from the pinned first chapter.');
    }
    const fileUrl = `./books/${book.id}.epub`;
    return {
      epub,
      trustedSource: { bookId: book.id, chapters, tutorial: { quote: guideQuote, explanation: guideExplanation } },
      record: {
        id: book.id, title: book.title, author: book.authors.join('、'), guestBook: true,
        location: null, progress: 0, fileUrl, firstChapterHref, firstChapterIndex,
        catalogCover: { url: book.coverPath ? `./covers/${basename(book.coverPath)}` : null },
        format: 'epub', format_version: info.version, media_type: 'application/epub+zip', storage_ext: 'epub',
      },
    };
  } finally {
    await info.reader.close();
  }
}

async function guestInsightAssets(path, { bookId, chapters }) {
  const bundle = await json(path);
  if (bundle?.schemaVersion !== 1 || bundle.bookId !== bookId || bundle.model !== guestInsightModel ||
      !bundle.entries || typeof bundle.entries !== 'object' || Array.isArray(bundle.entries)) {
    throw new Error('Invalid public Red Chamber insights bundle header.');
  }
  const compact = text => text.normalize('NFC').replace(/\s+/gu, '');
  const sourceChapters = chapters.map(chapter => chapter && compact(chapter));
  const sourceSection = cfi => {
    const match = typeof cfi === 'string' && cfi.length <= 2048 &&
      /^epubcfi\(\/6\/(\d+)(?:\[[^\]]*\])?!.*\)$/.exec(cfi);
    return match ? Number(match[1]) / 2 - 1 : -1;
  };
  const inBook = (cfi, quote) => typeof quote === 'string' && quote.length <= 2000 &&
    Boolean(quote.trim()) && sourceChapters[sourceSection(cfi)]?.includes(compact(quote));
  const addresses = Object.keys(bundle.entries).sort();
  if (!addresses.length) throw new Error('The public Red Chamber insights bundle is empty.');
  const publicEntries = {};
  for (const cfi of addresses) {
    const entry = bundle.entries[cfi];
    const quote = entry?.quote;
    const analysis = entry?.analysis;
    const invalid = () => new Error('Invalid public Red Chamber insight at ' + cfi + '.');
    if (!inBook(cfi, quote) || analysis?.cfi !== cfi || analysis.covered !== true ||
        !['ready', 'insufficient'].includes(analysis.state) || !Array.isArray(analysis.items) ||
        (analysis.state === 'insufficient' && analysis.items.length)) throw invalid();
    const ids = new Set(analysis.items.map(item => item?.id));
    if (ids.size !== analysis.items.length || [...ids].some(id => typeof id !== 'string' || !/^note-[1-9]\d*$/.test(id))) {
      throw invalid();
    }
    const items = analysis.items.map(item => {
      const { passage, explanation, evidence = [], relatedNoteIds = [] } = item;
      const passageCfi = item.supplementPassageCfi ?? passage?.cfi;
      if (!passage || !Number.isInteger(passage.start) || !Number.isInteger(passage.end) ||
          passage.start < 0 || passage.end <= passage.start || passage.end > quote.length ||
          passage.quote !== quote.slice(passage.start, passage.end) || passage.quote.trim() !== passage.quote ||
          sourceSection(passage.cfi) !== sourceSection(cfi) || sourceSection(passageCfi) !== sourceSection(cfi) ||
          typeof explanation !== 'string' || !explanation.trim() || explanation.length > 1000 ||
          !Array.isArray(evidence) || evidence.some(value => !inBook(value?.cfi, value?.quote)) ||
          !Array.isArray(relatedNoteIds) || relatedNoteIds.some(id => !ids.has(id) || id === item.id)) throw invalid();
      return {
        id: item.id,
        passage: { anchorId: 0, cfi: passage.cfi, start: passage.start, end: passage.end, quote: passage.quote },
        explanation,
        evidence: evidence.map(({ cfi, quote }) => ({ cfi, quote })),
        relatedNoteIds,
        supplementPassageCfi: passageCfi,
        supplementKey: checksum(JSON.stringify(['guest-sentence-note', bookId, passageCfi, passage.quote])),
      };
    });
    publicEntries[cfi] = { quote, analysis: {
      cfi,
      state: analysis.state,
      covered: true,
      origin: 'auto',
      analysisId: checksum(JSON.stringify(['guest-precomputed-sentence', bookId, bundle.model, cfi, quote, items])),
      paragraphId: checksum(JSON.stringify(['hosted-paragraph', cfi])),
      items,
    } };
  }
  const data = JSON.stringify({
    schemaVersion: 1, bookId, model: bundle.model, entries: publicEntries,
  }) + '\n';
  const sha256 = checksum(data);
  const url = './books/guest-insights-' + sha256.slice(0, 12) + '.json';
  return { data, summary: { model: bundle.model, entries: addresses.length, sha256, url } };
}

async function measuredWhaleCoverage(path, bookId, insightsSha256) {
  const record = await json(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (record?.bookId !== bookId || record.insightsSha256 !== insightsSha256) return undefined;
  const { coveredPages, totalPages } = record;
  if (!Number.isSafeInteger(coveredPages) || !Number.isSafeInteger(totalPages) ||
      coveredPages < 1 || coveredPages > totalPages) throw new Error('Invalid whale reading coverage.');
  return { coveredPages, totalPages };
}

function fetchAdapterSource(guestReading) {
  if (guestReading) return `(() => {
  const config = window.EASY2READ_PUBLIC_CONFIG;
  const nativeFetch = window.fetch.bind(window);
  const adapter = import(new URL('./public-account.js', document.currentScript.src));
  window.fetch = async (input, init) => {
    const { publicGuestFetch } = await adapter;
    return publicGuestFetch(input, init, config, nativeFetch);
  };
})();\n`;
  return `(() => {
  const config = window.EASY2READ_PUBLIC_CONFIG;
  const nativeFetch = window.fetch.bind(window);
  let notesPromise;
  let booksPromise;
  let catalogPromise;
  const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
  const hash64 = value => {
    let a = 2166136261;
    let b = 2246822519;
    for (const char of String(value)) {
      const code = char.codePointAt(0);
      a = Math.imul(a ^ code, 16777619);
      b = Math.imul(b ^ (code + 17), 3266489917);
    }
    return [a, b].map(number => (number >>> 0).toString(16).padStart(8, '0')).join('').repeat(4);
  };
  const loadNotes = () => notesPromise ??= nativeFetch(config.sampleNotesUrl).then(response => response.json());
  const loadBooks = () => booksPromise ??= nativeFetch(config.booksUrl).then(response => response.json());
  const loadCatalog = () => catalogPromise ??= nativeFetch(config.catalogUrl).then(response => response.json());
  const scopeFor = (value, noteMap) => {
    const anchor = value.anchors?.[0] ?? { id: 0, cfi: value.cfi, quote: value.text || '' };
    const quote = anchor.quote || value.text || '';
    const explanation = Object.keys(noteMap).find(candidate =>
      noteMap[candidate] && (value.text === candidate || quote === candidate || quote.includes(candidate))) || '';
    if (!explanation) return null;
    const passage = { anchorId: anchor.id, start: 0, end: quote.length, quote };
    const supplementKey = hash64([value.cfi, quote, explanation].join('|'));
    return {
      cfi: value.cfi,
      paragraphId: hash64('paragraph|' + value.cfi),
      analysisId: hash64('analysis|' + [value.cfi, quote, explanation].join('|')),
      state: 'ready',
      covered: true,
      items: [{
        id: 'note-1',
        ruleId: 'preview',
        passage,
        primaryAnchorIds: [anchor.id],
        evidenceAnchorIds: [anchor.id],
        evidence: [{ cfi: anchor.cfi || value.cfi, quote }],
        types: [],
        assessment: {},
        explanation: noteMap[explanation],
        relatedNoteIds: [],
        supplementKey,
        supplementPassageCfi: value.cfi,
      }],
    };
  };
  async function staticApi(path, options) {
    if (path === '/api/health') {
      if (config.hostedApi) return null;
      return jsonResponse({ ok: true, app: '鱼悦读 · Joyfin', version: config.buildId, mode: config.mode });
    }
    if (path === '/api/books' && (!options.method || options.method === 'GET')) return jsonResponse(await loadBooks());
    if (path === '/api/catalog' && (!options.method || options.method === 'GET')) return jsonResponse(await loadCatalog());
    if (path === '/api/books/sample/file') {
      const response = await nativeFetch(config.sampleUrl);
      if (!response.ok) return response;
      return new Response(response.body, {
        status: response.status,
        headers: { 'Content-Type': 'application/epub+zip' },
      });
    }
    if (path === '/api/books/sample/annotations') return jsonResponse({ annotations: [] });
    if (path === '/api/books/sample/bookmarks') return jsonResponse({ bookmarks: [] });
    if (path === '/api/books/sample/location' || path === '/api/activity') return jsonResponse({ ok: true });
    if (path === '/api/reader-profile') {
      const profile = { languageDepth: 'daily', companionPreference: '', surveyStatus: 'skipped', version: 1, updatedAt: null };
      return path.includes('/api/reader-profile') && options.method === 'GET' ? jsonResponse(profile) : jsonResponse(profile);
    }
    if (path === '/api/model-settings' && (!options.method || options.method === 'GET')) {
      return jsonResponse({ url: '', name: '', hasKey: false, publicPreview: true });
    }
    if (path === '/api/books/sample/note-feedback/read') return jsonResponse({ vote: null, comment: '' });
    if (path === '/api/books/sample/note-feedback') return jsonResponse({ vote: null, comment: '' });
    if (/^\\/api\\/books\\/sample\\/(?:sentence-supplements|paragraph-supplements|supplements|manual-supplements)$/.test(path)) {
      const notes = await loadNotes();
      let input = {};
      try { input = JSON.parse(options.body || '{}'); } catch {}
      const targets = input.targets || input.paragraphs || input.candidates || [];
      const targetResults = targets.map(value => scopeFor(value, notes));
      if (path.endsWith('/manual-supplements')) {
        const match = targetResults[0] || null;
        return jsonResponse({
          state: match ? 'ready' : 'ready',
          selection: { ...(input.selection || {}), state: 'ready', analysisId: match?.analysisId || null, items: match?.items || [] },
        });
      }
      if (path.endsWith('/sentence-supplements')) {
        return jsonResponse({
          state: 'ready',
          sentences: targets.map((value, index) => targetResults[index] || {
            id: value.id, cfi: value.cfi, paragraphId: hash64('paragraph|' + value.cfi),
            analysisId: null, state: 'ready', items: [], origin: 'auto', traceId: null, covered: true,
          }),
        });
      }
      if (path.endsWith('/paragraph-supplements')) {
        return jsonResponse({
          state: 'ready',
          paragraphs: targets.map((value, index) => targetResults[index] || {
            cfi: value.cfi, paragraphId: hash64('paragraph|' + value.cfi),
            analysisId: null, state: 'ready', items: [], traceId: null,
          }),
        });
      }
      return jsonResponse({ state: 'ready', items: targetResults.flatMap(result => result?.items ?? []) });
    }
    if (/^\\/api\\/books\\/sample\\//.test(path) || path === '/api/import-analysis') {
      return jsonResponse({
        error: config.generationUrl ? '请登录后生成新的会意。' : '公开试读暂不生成新的会意。',
        code: 'public_preview_only',
      }, 503);
    }
    return null;
  }
  window.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request?.url || String(input), location.href);
    if (url.origin !== location.origin) return nativeFetch(input, init);
    const options = { ...init, method: request?.method || init.method || 'GET', ...(request && { body: init.body }) };
    const response = await staticApi(url.pathname, options);
    return response || nativeFetch(input, init);
  };
})();
`;
}

function publicModeCss() {
  return `
html[data-app-mode="public-preview"] #model-settings-button,
html[data-app-mode="public-preview"] [data-public-unavailable],
html[data-app-mode="public-preview"] [data-local-only],
html[data-app-mode="public-preview"] #app-model-heading,
html[data-app-mode="public-preview"] .app-model-settings { display: none !important; }
html[data-app-mode="public-preview"] .public-preview-note {
  margin: 0; padding: 9px 14px; color: var(--app-muted); background: var(--app-panel);
  border-bottom: 1px solid var(--app-line); font-size: 12px; text-align: center;
}
`;
}

async function applicationFiles(directory) {
  const files = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (mimeExtensions.has('.' + entry.name.split('.').at(-1))) files.push(path);
    }
  }
  await walk(directory);
  return files;
}

export async function buildPublic({
  projectRoot = root,
  outputDir = defaultOutput,
  catalogAssets = resolve(projectRoot, '.catalog-assets'),
  allowExternalOutput = false,
  mobileInstall = false,
  harmonyOS = false,
  eInk = false,
  hostedApi = process.env.EASY2READ_PUBLIC_HOSTED === '1',
  guestReading = process.env.EASY2READ_PUBLIC_GUEST === '1',
  guestInsightsPath = process.env.EASY2READ_PUBLIC_INSIGHTS,
  whaleCoveragePath = resolve(projectRoot, 'catalog/whale-reading-coverage.json'),
} = {}) {
  const resolvedRoot = resolve(projectRoot);
  const resolvedOutput = resolve(outputDir);
  if ((!allowExternalOutput && !inside(resolvedRoot, resolvedOutput)) || resolvedOutput === resolvedRoot) {
    throw new Error('Public output must be a dedicated directory inside the project.');
  }
  const appDir = resolve(resolvedRoot, 'app');
  const catalogFile = resolve(resolvedRoot, 'catalog/index.json');
  const popularityFile = resolve(resolvedRoot, 'catalog/popularity.json');
  const sourceIndex = await json(catalogFile);
  const popularitySource = await json(popularityFile).catch(() => ({ books: [] }));
  const popularity = new Map((Array.isArray(popularitySource.books) ? popularitySource.books : [])
    .filter(item => Number.isInteger(item?.rank) && item.rank > 0)
    .map(item => [item.id, item.rank]));
  validateCatalogCounts(sourceIndex);
  if (eInk && (!mobileInstall || harmonyOS)) throw new Error('E-Ink requires the Android install.');
  if (harmonyOS && !mobileInstall) throw new Error('HarmonyOS requires a personal-only install.');
  if (mobileInstall && (sourceIndex.books.length || hostedApi || guestReading || guestInsightsPath)) {
    throw new Error('Mobile installs require the offline sample without a catalog or hosted service.');
  }
  const placeholderCovers = await loadCatalogPlaceholderCovers(catalogFile);
  const englishOriginals = await loadCatalogEnglishOriginals(catalogFile);
  const index = {
    ...sourceIndex,
    books: sourceIndex.books.map(book => {
      const coverPath = catalogCoverPath(book, placeholderCovers);
      return { ...book, coverPath, coverAvailable: Boolean(coverPath),
        englishOriginal: catalogEnglishOriginal(book, englishOriginals) };
    }),
  };
  const expectedCoverCount = index.books.filter(book => book.coverPath).length;
  const catalogCommit = (index.snapshot ?? index.source)?.commit ?? null;
  if ((index.books.length || guestReading) && !catalogCommit) {
    throw new Error('Catalog snapshot commit is required for a non-empty catalog or guest mode.');
  }
  const assetsRoot = catalogCommit ? resolve(catalogAssets, catalogCommit) : null;
  if (assetsRoot) {
    await stat(assetsRoot).catch(() => {
      throw new Error(`Catalog asset snapshot is missing: ${assetsRoot}`);
    });
  }

  const guestAssets = guestReading ? await guestBookAssets(index, assetsRoot) : null;
  const guestInsights = guestAssets && guestInsightsPath
    ? await guestInsightAssets(guestInsightsPath, guestAssets.trustedSource) : null;
  const configOptions = { eInk, harmonyOS, mobileInstall, hostedApi, guestBook: guestAssets?.record, guestInsightsUrl: guestInsights?.summary.url };
  const catalog = publicCatalog(index, './covers', popularity, guestReading);
  if (guestInsights) {
    const book = guestAssets.record;
    const coverage = await measuredWhaleCoverage(whaleCoveragePath, book.id, guestInsights.summary.sha256);
    if (coverage) {
      book.whaleReadingCoverage = coverage;
      catalog.books.find(item => item.id === book.id).whaleReadingCoverage = coverage;
    }
  }
  await rm(resolvedOutput, { recursive: true, force: true });
  await mkdir(resolvedOutput, { recursive: true });
  await copyApplication(appDir, resolvedOutput);
  await cp(resolve(resolvedRoot, 'LICENSE'), resolve(resolvedOutput, 'LICENSE'));
  const notices = await readFile(resolve(resolvedRoot, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  await writeFile(resolve(resolvedOutput, 'THIRD_PARTY_NOTICES.md'), notices
    .replaceAll('](app/vendor/', '](vendor/')
    .replace('[package-lock.json](package-lock.json)', '源码仓库中的 `package-lock.json`'));

  const html = await readFile(resolve(appDir, 'index.html'), 'utf8');
  const sample = await readFile(resolve(appDir, 'sample.epub'));
  let publicIndexSource = publicHtml(html, { hostedApi, guestReading: guestReading || mobileInstall, hasCatalog: index.books.length > 0 })
    .replace('</head>', '  <link rel="stylesheet" href="./public-mode.css">\n</head>');
  if (eInk) {
    await cp(resolve(resolvedRoot, 'mobile/eink/compat.js'), resolve(resolvedOutput, 'eink-compat.js'));
    publicIndexSource = publicIndexSource.replace('<html ', '<html data-eink ')
      .replace('<head>', '<head>\n  <script src="./eink-compat.js"></script>')
      .replace('name="theme-color" content="#181b17"', 'name="theme-color" content="#ffffff"')
      .replace('</head>', '  <link rel="stylesheet" href="./eink.css">\n</head>');
  }
  const adapterSource = fetchAdapterSource(guestReading || mobileInstall);
  const modeCss = publicModeCss();
  const buildId = checksum(Buffer.from([
    publicIndexSource,
    ...await Promise.all((await applicationFiles(resolvedOutput)).sort()
      .map(async path => `${relative(resolvedOutput, path)}:${checksum(await readFile(path))}`)),
    JSON.stringify(catalog),
    checksum(sample),
    guestAssets && checksum(guestAssets.epub),
    guestAssets && JSON.stringify(guestAssets.trustedSource),
    guestInsights?.summary.sha256,
    configSource('', configOptions),
    adapterSource,
    modeCss,
  ].join('\n'))).slice(0, 12);
  // Keep the static page's build marker equal to /api/health so the public
  // build-refresh poller does not reload the page forever.
  const publicIndex = publicIndexSource.replace(
    '<meta name="easy2read-build" content="public-preview">',
    `<meta name="easy2read-build" content="${buildId}">`,
  );
  await writeFile(resolve(resolvedOutput, 'index.html'), publicIndex);
  await writeFile(resolve(resolvedOutput, 'public-mode.css'), modeCss);
  await writeFile(resolve(resolvedOutput, 'public-config.js'),
    configSource(buildId, configOptions));
  await writeFile(resolve(resolvedOutput, 'public-fetch.js'), adapterSource);

  const copiedCovers = await copyCovers(index, assetsRoot, resolvedOutput);
  if (copiedCovers !== expectedCoverCount || catalog.counts.covers !== expectedCoverCount) {
    throw new Error(`Expected ${expectedCoverCount} public covers, copied ${copiedCovers}.`);
  }
  await mkdir(resolve(resolvedOutput, 'api'), { recursive: true });
  await mkdir(resolve(resolvedOutput, 'books'), { recursive: true });
  await writeFile(resolve(resolvedOutput, 'api/catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  const legacyBook = {
    id: 'sample',
    title: '读懂一句话',
    author: '鱼悦读 · Joyfin',
    location: null,
    progress: 0,
    format: 'epub',
    format_version: '3.0',
    media_type: 'application/epub+zip',
    storage_ext: 'epub',
  };
  const publicBooks = [guestAssets?.record ?? legacyBook];
  if (guestAssets) {
    await copyCatalogEpubs(index, assetsRoot, resolvedOutput, guestAssets);
    await writeFile(resolve(resolvedOutput, 'books/guest-source.json'), JSON.stringify(guestAssets.trustedSource) + '\n');
    await writeFile(resolve(resolvedOutput, 'api/legacy-book.json'), JSON.stringify(legacyBook) + '\n');
  }
  if (guestInsights) await writeFile(resolve(resolvedOutput, guestInsights.summary.url), guestInsights.data);
  await writeFile(resolve(resolvedOutput, 'api/books.json'), JSON.stringify(publicBooks, null, 2) + '\n');
  await writeFile(resolve(resolvedOutput, 'books/sample.epub'), sample);
  const manifest = await readFile(resolve(appDir, 'manifest.webmanifest'), 'utf8');
  await writeFile(resolve(resolvedOutput, 'manifest.webmanifest'), publicManifest(manifest));

  const files = await applicationFiles(resolvedOutput);
  const bytes = (await Promise.all(files.map(async file => (await stat(file)).size)))
    .reduce((total, size) => total + size, 0);
  const summary = {
    schemaVersion: 1,
    mode: 'public-preview',
    hostedApi,
    ...(mobileInstall && { mobileInstall: true }),
    ...(eInk && { eInk: true }),
    ...(guestAssets && { guestReading: true, publicBookId: guestAssets.record.id }),
    ...(guestInsights && { guestInsights: guestInsights.summary }),
    buildId,
    catalogCommit,
    catalogBooks: catalog.books.length,
    covers: copiedCovers,
    sampleBooks: publicBooks.length,
    files: files.length,
    bytes,
    generatedAt: new Date().toISOString(),
  };
  await writeFile(resolve(resolvedOutput, 'build.json'), JSON.stringify(summary, null, 2) + '\n');
  return { outputDir: resolvedOutput, ...summary };
}

if (import.meta.main) {
  const result = await buildPublic();
  console.log(`公开试读构建完成：${result.outputDir}`);
  console.log(`${result.catalogBooks} 册目录，${result.covers} 个封面，${result.sampleBooks} 本样书，${Math.round(result.bytes / 1024)} KiB`);
}
