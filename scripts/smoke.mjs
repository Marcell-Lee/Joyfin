// Read-only checks against the actual running HTTP service.
import assert from 'node:assert/strict';

async function checkServer(address) {
  const base = new URL(address);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('Provide an HTTP(S) address without credentials.');
  }
  base.pathname = '/';
  base.search = '';
  base.hash = '';
  let failures = 0;

  async function request(path, type) {
    let response;
    try {
      response = await fetch(new URL(path, base), {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
    } catch (error) {
      throw new Error('Network request failed (' + (error.cause?.code || error.name) + ').');
    }
    if (!response.ok) {
      if (response.status === 404) throw new Error('HTTP 404: the running server lacks this route. Restart the updated service.');
      throw new Error('HTTP ' + response.status);
    }
    assert.ok(response.headers.get('content-type')?.includes(type), 'Unexpected content type.');
    return response;
  }

  async function requestStatus(path, status, type) {
    let response;
    try {
      response = await fetch(new URL(path, base), {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
    } catch (error) {
      throw new Error('Network request failed (' + (error.cause?.code || error.name) + ').');
    }
    assert.equal(response.status, status, 'Unexpected HTTP status.');
    if (type) assert.ok(response.headers.get('content-type')?.includes(type), 'Unexpected content type.');
    return response;
  }

  const landing = await (await request('/', 'text/html')).text();
  if (/data-app-mode="public-preview"/.test(landing)) {
    const config = await (await request('/public-config.js', 'javascript')).text();
    const guest = /\bguestReading: true\b/.test(config);
    const guestBookId = /\bbookId: "([a-f0-9]{64})"/.exec(config)?.[1];
    const bookFile = guest ? `/books/${guestBookId}.epub` : '/books/sample.epub';
    const checks = [
      ['/api/health', async () => {
        const value = await (await request('/api/health', 'application/json')).json();
        assert.equal(value.ok, true, 'Service is unhealthy.');
        assert.equal(value.app, '鱼悦读 · Joyfin', 'Missing public health brand.');
        assert.equal(value.mode, 'public-preview', 'Unexpected public service mode.');
        assert.match(value.version, /^[a-f0-9]{12}$/, 'Invalid public build version.');
        assert.equal(value.version, /<meta name="easy2read-build" content="([a-f0-9]{12})">/.exec(landing)?.[1],
          'Health version does not match the loaded page.');
      }],
      ['/', async () => {
        assert.match(landing, /<title>书架 · 鱼悦读 · Joyfin<\/title>/);
        assert.ok(landing.includes('<strong class="brand-name">鱼悦读 · Joyfin</strong>'), 'Missing public brand.');
        assert.doesNotMatch(landing, /id="(?:shelf|catalog)-layout-toggle"/, 'Cover size control should be absent.');
        assert.ok(landing.includes('./public-config.js') && landing.includes('./public-fetch.js'),
          'Missing public adapter scripts.');
        assert.doesNotMatch(landing, /href="\.\/admin\/ai"/, 'Public page exposes the AI admin.');
        if (guest) {
          assert.ok(landing.includes('id="guest-profile"') && landing.includes('id="guest-login"'),
            'Missing public visitor profile.');
          assert.doesNotMatch(landing, /class="public-preview-note"/, 'Public visitor page shows the old account notice.');
        }
      }],
      ['/reader.js', async () => {
        const script = await (await request('/reader.js', 'javascript')).text();
        assert.ok(script.includes("import './build-refresh.js'"), 'Missing automatic build refresh.');
        if (guest) {
          assert.ok(script.includes('guestReading') && script.includes('/fish-chat'),
            'Public reader lacks visitor follow-up support.');
        } else {
          assert.ok(script.includes('/manual-supplements') && script.includes('publicAccount.ensureSignedIn()'),
            'Public reader lacks authenticated online generation.');
        }
      }],
      ['/public-config.js', async () => {
        assert.match(config, /mode: 'public-preview'/);
        if (guest || /hostedApi: true/.test(config)) {
          assert.match(config, /hostedApi: true/);
          assert.match(config, /generationUrl: '\/api\/insights\/generate'/);
        } else {
          assert.match(config, /hostedApi: false/);
          assert.match(config, /generationUrl: null/);
        }
        if (guest) {
          assert.ok(guestBookId, 'Missing public book identity.');
          assert.ok(config.includes(`bookUrl: ".${bookFile}"`), 'Public book URL does not match the book identity.');
          assert.match(config, /firstChapterIndex: \d+/, 'Missing public first-chapter location.');
        }
      }],
      ['/api/catalog.json', async () => {
        const catalog = await (await request('/api/catalog.json', 'application/json')).json();
        assert.equal(catalog.books.length, catalog.counts.total, 'Catalog count mismatch.');
        if (guest) {
          assert.ok(catalog.books.length >= 2, 'The configured guest catalog is incomplete.');
          assert.equal(catalog.books.find(book => book.id === guestBookId)?.title, '红楼梦');
          assert.ok(catalog.books.every(book => /^[a-f0-9]{64}$/.test(book.id) && book.publicReadable
            && !book.previewOnly && book.fileUrl === `./books/${book.id}.epub`),
            'The guest catalog contains a book without a public EPUB.');
          const secondBook = catalog.books.find(book => book.id !== guestBookId);
          const bytes = Buffer.from(await (await request(secondBook.fileUrl, 'application/epub+zip')).arrayBuffer());
          assert.ok(bytes.length > 4 && bytes.readUInt32LE(0) === 0x04034b50, 'Invalid catalog EPUB ZIP header.');
        }
      }],
      ['/api/books.json', async () => {
        const books = await (await request('/api/books.json', 'application/json')).json();
        if (guest) {
          assert.deepEqual(books.map(book => [book.id, book.title]), [[guestBookId, '红楼梦']],
            'The guest shelf must start with Red Chamber.');
          assert.equal(books[0].location, null, 'Guest shelf contains a saved location.');
          assert.equal(books[0].progress, 0, 'Guest shelf contains saved progress.');
          assert.equal(books[0].fileUrl, `.${bookFile}`, 'Guest shelf book file is inconsistent.');
        } else {
          assert.deepEqual(books.map(book => book.id), ['sample'], 'Public build must expose only the sample.');
        }
      }],
      [bookFile, async () => {
        const bytes = Buffer.from(await (await request(bookFile, 'application/epub+zip')).arrayBuffer());
        assert.ok(bytes.length > 4 && bytes.readUInt32LE() === 0x04034b50, 'Invalid public EPUB ZIP header.');
        assert.ok(bytes.includes(Buffer.from('META-INF/container.xml')), 'Missing EPUB container.');
      }],
      ['/api/auth/session', async () => {
        const response = await requestStatus('/api/auth/session', guest ? 404 : 401, 'application/json');
        if (!guest) assert.equal((await response.json()).code, 'unauthenticated');
      }],
      ...(guest ? [
        ['/api/insight-quota', async () => { await requestStatus('/api/insight-quota', 404, 'application/json'); }],
        ['/guest-guide.js', async () => { await request('/guest-guide.js', 'javascript'); }],
        ['/guest-guide.css', async () => { await request('/guest-guide.css', 'text/css'); }],
      ] : []),
      ['/api/model-settings', async () => { await requestStatus('/api/model-settings', 404, 'application/json'); }],
      ['/admin/ai', async () => { await requestStatus('/admin/ai', 404, 'application/json'); }],
      ['/build-refresh.js', async () => {
        const script = await (await request('/build-refresh.js', 'javascript')).text();
        assert.ok(script.includes('/api/health') && script.includes('location.reload'),
          'Build refresh module is incomplete.');
      }],
      ['/manifest.webmanifest', async () => {
        const manifest = await (await request('/manifest.webmanifest', 'application/manifest+json')).json();
        assert.equal(manifest.name, '鱼悦读 · Joyfin');
        assert.equal(manifest.short_name, '鱼悦读');
      }],
    ];
    for (const [path, check] of checks) {
      try {
        await check();
        console.log('PASS ' + path);
      } catch (error) {
        failures++;
        console.error('FAIL ' + path + ' — ' + error.message);
      }
    }
    if (failures) process.exitCode = 1;
    console.log((checks.length - failures) + '/' + checks.length + ' public HTTP checks passed.');
    return;
  }

  const checks = [
    ['/api/health', async () => {
      const value = await (await request('/api/health', 'application/json')).json();
      assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'Expected a health object.');
      if ('ok' in value) assert.equal(value.ok, true, 'Service is unhealthy.');
      assert.equal(value.app, '鱼悦读 · Joyfin', 'Missing app health brand.');
      if ('version' in value) assert.ok(typeof value.version === 'string' && value.version.trim(), 'Invalid service version.');
    }],
    ['/', async () => {
      const html = await (await request('/', 'text/html')).text();
      for (const id of ['model-form', 'model-url', 'model-name', 'save-model',
        'fish-chat-menu', 'fish-display-menu', 'reader-search-input', 'toc-tab', 'notes-tab', 'toc-pane',
        'selection-tools', 'personal-note', 'book-notes',
        'reader-profile-depth-options', 'reader-profile-prompt', 'me', 'me-settings', 'me-feedback',
        'note-up', 'note-down', 'public-account',
        'app-settings', 'app-settings-button', 'shelf-import-toggle', 'shelf-import-menu',
        'shelf-import-file', 'shelf-import-article',
        'import', 'import-article', 'catalog', 'catalog-search',
        'catalog-books', 'catalog-filter-toggle', 'catalog-filter-panel',
        'nav-shelf', 'nav-catalog', 'nav-me', 'public-account-button']) {
        assert.ok(html.includes('id="' + id + '"'), 'Missing settings control: ' + id);
      }
      assert.ok(html.includes('<strong class="brand-name">鱼悦读 · Joyfin</strong>'), 'Missing 鱼悦读 brand.');
      assert.doesNotMatch(html, /id="(?:shelf|catalog)-layout-toggle"/, 'Cover size control should be absent.');
      assert.ok(html.includes('<title>书架 · 鱼悦读 · Joyfin</title>'), 'Missing bookstore-compatible page title.');
      assert.match(html, /<meta name="easy2read-build" content="[a-f0-9]+">/, 'Missing build marker.');
      assert.ok(html.includes('/reader.js'), 'Missing application script.');
      assert.ok(html.includes('/admin/ai'), 'Missing AI analysis entry.');
    }],
    ['/reader.js', async () => {
      const script = await (await request('/reader.js', 'javascript')).text();
      assert.ok(script.includes('/api/model-settings'), 'Reader script lacks the model settings API.');
      assert.ok(script.includes('/api/import-analysis'), 'Reader script lacks the import analysis API.');
      assert.ok(script.includes('/annotations'), 'Reader script lacks the personal annotation API.');
      assert.ok(script.includes("from './reader-profile.js'"), 'Reader script lacks reader preferences.');
      assert.ok(script.includes('/build-refresh.js'), 'Reader script lacks automatic build refresh.');
    }],
    ['/reader-profile.js', async () => {
      const script = await (await request('/reader-profile.js', 'javascript')).text();
      assert.ok(script.includes('createReaderProfileClient'), 'Reader profile module is incomplete.');
    }],
    ['/public-account.js', async () => {
      const script = await (await request('/public-account.js', 'javascript')).text();
      assert.ok(script.includes('publicApiRequest') && script.includes('/api/auth/session'),
        'Public account module is incomplete.');
    }],
    ['/reader-workspace.js', async () => {
      const script = await (await request('/reader-workspace.js', 'javascript')).text();
      assert.ok(script.includes('initReaderWorkspace'), 'Missing reader workspace entry.');
    }],
    ['/reader-search.js', async () => {
      const script = await (await request('/reader-search.js', 'javascript')).text();
      assert.ok(script.includes('initReaderSearch'), 'Missing book search entry.');
    }],
    ['/shelf.js', async () => {
      const script = await (await request('/shelf.js', 'javascript')).text();
      assert.ok(script.includes('renderShelfBooks'), 'Missing shelf entry.');
    }],
    ['/shelf-covers.js', async () => {
      const script = await (await request('/shelf-covers.js', 'javascript')).text();
      assert.ok(script.includes('createShelfCovers'), 'Missing shelf cover cache.');
    }],
    ['/shelf.css', async () => { await request('/shelf.css', 'text/css'); }],
    ['/catalog.js', async () => {
      const script = await (await request('/catalog.js', 'javascript')).text();
      assert.ok(script.includes('createCatalogController'), 'Missing catalog controller.');
      assert.ok(script.includes('/api/catalog'), 'Catalog lacks the bookstore API.');
    }],
    ['/catalog.css', async () => {
      const css = await (await request('/catalog.css', 'text/css')).text();
      assert.ok(css.includes('#catalog') && css.includes('.catalog-grid'), 'Bookstore styles are incomplete.');
    }],
    ['/app-settings.css', async () => { await request('/app-settings.css', 'text/css'); }],
    ['/feedback', async () => {
      const html = await (await request('/feedback', 'text/html')).text();
      for (const id of ['feedback-form', 'feedback-message', 'feedback-contact', 'feedback-submit', 'feedback-status']) {
        assert.ok(html.includes('id="' + id + '"'), 'Missing feedback control: ' + id);
      }
    }],
    ['/feedback.js', async () => {
      const script = await (await request('/feedback.js', 'javascript')).text();
      assert.ok(script.includes('/api/app-feedback'), 'Feedback page lacks the local submit API.');
    }],
    ['/feedback.css', async () => { await request('/feedback.css', 'text/css'); }],
    ['/shelf-palette.css', async () => {
      const css = await (await request('/shelf-palette.css', 'text/css')).text();
      assert.ok(css.includes('--app-canvas') && css.includes('light-dark('), 'Shelf palette is incomplete.');
    }],
    ['/manifest.webmanifest', async () => {
      const manifest = await (await request('/manifest.webmanifest', 'application/manifest+json')).json();
      assert.equal(manifest.name, '鱼悦读 · Joyfin');
      assert.equal(manifest.short_name, '鱼悦读');
      assert.ok(manifest.icons.some(icon => icon.sizes === '512x512'), 'Missing large app icon.');
    }],
    ['/assets/shelf-whale.png', async () => { await request('/assets/shelf-whale.png', 'image/png'); }],
    ['/assets/cover-ink.png', async () => { await request('/assets/cover-ink.png', 'image/png'); }],
    ['/assets/icons/icon-192.png', async () => { await request('/assets/icons/icon-192.png', 'image/png'); }],
    ['/assets/icons/favicon-whale.png', async () => { await request('/assets/icons/favicon-whale.png', 'image/png'); }],
    ['/assets/icons/whale-mark.png', async () => { await request('/assets/icons/whale-mark.png', 'image/png'); }],
    ['/assets/icons/apple-touch-icon.png', async () => { await request('/assets/icons/apple-touch-icon.png', 'image/png'); }],
    ['/reader.css', async () => {
      const css = await (await request('/reader.css', 'text/css')).text();
      assert.ok(css.includes('.reader-workspace') && css.includes('#fish-chat'), 'Missing reader workspace styles.');
    }],
    ['/personal-annotations.js', async () => {
      const script = await (await request('/personal-annotations.js', 'javascript')).text();
      assert.ok(script.includes('captureSelection') && script.includes('comparePersonalAnnotations'),
        'Personal annotation module is incomplete.');
    }],
    ['/build-refresh.js', async () => {
      const script = await (await request('/build-refresh.js', 'javascript')).text();
      assert.ok(script.includes('/api/health') && script.includes('location.reload'),
        'Build refresh module is incomplete.');
    }],
    ['/import-content.js', async () => {
      const script = await (await request('/import-content.js', 'javascript')).text();
      assert.ok(script.includes('inspectImport') && script.includes('createArticleEpub'), 'Import content module is incomplete.');
    }],
    ['/api/model-settings', async () => {
      const settings = await (await request('/api/model-settings', 'application/json')).json();
      assert.ok(settings && typeof settings === 'object', 'Expected settings object.');
      assert.equal(typeof settings.url, 'string', 'Missing endpoint field.');
      assert.equal(typeof settings.name, 'string', 'Missing model field.');
      assert.equal(typeof settings.hasKey, 'boolean', 'Missing key-presence flag.');
      assert.ok(!('apiKey' in settings) && !('api_key' in settings), 'Settings response must not expose credentials.');
    }],
    ['/api/reader-profile', async () => {
      const profile = await (await request('/api/reader-profile', 'application/json')).json();
      assert.ok(['unanswered', 'skipped', 'completed'].includes(profile.surveyStatus),
        'Invalid reader profile state.');
      assert.ok(['plain', 'daily', 'professional', 'academic'].includes(profile.languageDepth),
        'Invalid language depth.');
      assert.equal(typeof profile.version, 'number', 'Missing reader profile version.');
    }],
    ['/api/app-feedback', async () => {
      const feedback = await (await request('/api/app-feedback', 'application/json')).json();
      assert.ok(Array.isArray(feedback.items), 'Expected a feedback list.');
    }],
    ['/api/books', async () => {
      const books = await (await request('/api/books', 'application/json')).json();
      assert.ok(Array.isArray(books), 'Expected a bookshelf array.');
      assert.ok(books.some(book => book.id === 'sample'), 'Built-in sample book is missing.');
      for (const book of books) {
        assert.equal(typeof book.id, 'string', 'Invalid book identifier.');
        assert.equal(typeof book.title, 'string', 'Invalid book title.');
      }
    }],
    ['/api/catalog', async () => {
      const catalog = await (await request('/api/catalog', 'application/json')).json();
      assert.equal(catalog.error, undefined, 'The catalog could not be loaded.');
      assert.ok(Array.isArray(catalog.books), 'Expected catalog books.');
      assert.equal(catalog.count, catalog.books.length, 'Catalog count mismatch.');
      for (const book of catalog.books) {
        assert.equal(typeof book.title, 'string', 'Catalog metadata is incomplete.');
        assert.equal(book.bookPath, undefined, 'Catalog list must not expose EPUB asset paths.');
      }
    }],
    ['/api/books/sample/file', async () => {
      const bytes = Buffer.from(await (await request('/api/books/sample/file', 'application/epub+zip')).arrayBuffer());
      assert.ok(bytes.length > 4 && bytes.readUInt32LE() === 0x04034b50, 'Invalid EPUB ZIP header.');
      assert.ok(bytes.includes(Buffer.from('META-INF/container.xml')), 'Missing EPUB container.');
    }],
    ['/api/books/sample/annotations', async () => {
      const result = await (await request('/api/books/sample/annotations', 'application/json')).json();
      assert.ok(Array.isArray(result.annotations), 'Expected personal annotations array.');
    }],
    ['/api/books/sample/bookmarks', async () => {
      const result = await (await request('/api/books/sample/bookmarks', 'application/json')).json();
      assert.ok(Array.isArray(result.bookmarks), 'Expected bookmarks array.');
    }],
    ['/admin/ai', async () => {
      const html = await (await request('/admin/ai', 'text/html')).text();
      assert.ok(html.includes('/ai-admin.js'), 'Missing AI analysis script.');
      assert.ok(html.includes('/ai-admin.css'), 'Missing AI analysis styles.');
    }],
    ['/ai-admin.js', async () => {
      const script = await (await request('/ai-admin.js', 'javascript')).text();
      assert.ok(script.includes('/api/ai-traces'), 'Missing AI trace API integration.');
      assert.ok(script.includes('/json-view.js'), 'AI admin lacks structured JSON rendering.');
    }],
    ['/json-view.js', async () => {
      const script = await (await request('/json-view.js', 'javascript')).text();
      assert.ok(script.includes('createJsonTree') && script.includes('parseJsonContent'),
        'Structured JSON viewer is incomplete.');
    }],
    ['/ai-admin.css', async () => {
      const css = await (await request('/ai-admin.css', 'text/css')).text();
      assert.ok(css.trim().length, 'AI analysis styles are empty.');
    }],
    ['/api/ai-traces', async () => {
      const traces = await (await request('/api/ai-traces', 'application/json')).json();
      assert.ok(Array.isArray(traces.runs), 'Expected a list of AI runs.');
      assert.ok(Number.isInteger(traces.total), 'Expected a run count.');
    }],
    ['/api/ai-calls', async () => {
      const calls = await (await request('/api/ai-calls', 'application/json')).json();
      assert.ok(Array.isArray(calls.runs) && Number.isInteger(calls.total), 'Expected paginated model calls.');
    }],
  ];
  for (const [path, check] of checks) {
    try {
      await check();
      console.log('PASS ' + path);
    } catch (error) {
      failures++;
      console.error('FAIL ' + path + ' — ' + error.message);
    }
  }
  if (failures) process.exitCode = 1;
  console.log((checks.length - failures) + '/' + checks.length + ' HTTP checks passed.');
}

try {
  await checkServer(process.argv[2] || 'http://127.0.0.1:12437/');
} catch (error) {
  console.error('Smoke check failed: ' + error.message);
  process.exitCode = 1;
}
