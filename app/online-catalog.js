// The public catalog is read-only. Never forward reader sessions, model keys or arbitrary URLs.
const origin = 'https://joyfin.jiale888.online';
const manifest = '/api/catalog.json';
const validId = /^[a-f0-9]{64}$/;
const coverPath = /^\/covers\/([a-f0-9]{64})\.(jpg|jpeg|png|webp)$/;
const MiB = 1024 * 1024;

function harmony() {
  return globalThis.EASY2READ_PUBLIC_CONFIG?.harmonyOS && globalThis.location?.origin === 'https://joyfin.invalid';
}

function resource(path) {
  // The HarmonyOS WebView serves these GETs through its local resource interceptor.
  return harmony() ? 'https://joyfin.invalid/online' + path : origin + path;
}

async function request(path, limit) {
  const timeout = path === manifest ? 30000 : 60000;
  const url = resource(path);
  const config = globalThis.EASY2READ_PUBLIC_CONFIG;
  if (config?.mobileInstall && !config.harmonyOS) {
    const { status, data } = await globalThis.Capacitor.Plugins.CapacitorHttp.request({
      method: 'GET', url, disableRedirects: true, connectTimeout: 15000, readTimeout: timeout,
      responseType: path === manifest ? 'json' : 'arraybuffer',
    });
    if (status !== 200) throw new Error('下载失败');
    if (path === manifest) {
      const json = typeof data === 'string' ? data : JSON.stringify(data);
      if (json.length > limit) throw new Error('目录过大');
      return new TextEncoder().encode(json);
    }
    if (typeof data !== 'string') throw new Error('文件异常');
    const encoded = data.replace(/\s/g, '');
    if (encoded.length > 4 * Math.ceil(limit / 3)) throw new Error('文件过大');
    const binary = atob(encoded);
    if (binary.length > limit) throw new Error('文件过大');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    cache: 'no-store', signal: AbortSignal.timeout(timeout),
  });
  if (response.status !== 200 || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('无法下载');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error('文件过大');
    }
    chunks.push(value);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function strings(list) {
  return Array.isArray(list) ? list.filter(value => typeof value === 'string') : [];
}

function catalogEntry(row) {
  if (!row || typeof row.id !== 'string' || !validId.test(row.id) ||
      row.publicReadable !== true || row.fileUrl !== './books/' + row.id + '.epub' ||
      typeof row.title !== 'string' || !row.title.trim() || row.availability === 'unavailable') return;
  const cover = typeof row.coverUrl === 'string' && row.coverUrl.startsWith('./') ? row.coverUrl.slice(1) : '';
  const coverUrl = coverPath.exec(cover)?.[1] === row.id ? resource(cover) : null;
  const authors = strings(row.authors);
  return {
    id: row.id, title: row.title.trim(), authors, author: authors.join('、'), aliases: strings(row.aliases),
    category: typeof row.category === 'string' ? row.category : '',
    language: typeof row.language === 'string' ? row.language : '',
    dynasty: typeof row.dynasty === 'string' ? row.dynasty : '',
    popularityRank: Number.isSafeInteger(row.popularityRank) ? row.popularityRank : null,
    englishOriginal: row.englishOriginal,
    publicReadable: true, availability: 'available', previewOnly: false, coverUrl,
    coverAvailable: Boolean(coverUrl), fileUrl: resource(row.fileUrl.slice(1)),
  };
}

export async function loadOnlineCatalog() {
  try {
    const index = JSON.parse(new TextDecoder().decode(await request(manifest, 5 * MiB)));
    const unique = new Map();
    if (!Array.isArray(index.books)) throw new Error('目录格式错误');
    for (const row of index.books) {
      const book = catalogEntry(row);
      if (book) unique.set(book.id, book);
    }
    if (index.books.length && !unique.size) throw new Error('目录格式错误');
    const books = [...unique.values()];
    return { online: true, count: books.length, books };
  } catch (cause) {
    throw new Error('暂时连不上书城，请检查网络后重试。已加入书架的书可以离线阅读。', { cause });
  }
}

export async function downloadCatalogBook(book) {
  const path = '/books/' + book.id + '.epub';
  if (!validId.test(book.id) || book.fileUrl !== resource(path)) throw new Error('书籍地址无效。');
  const bytes = await request(path, 40 * MiB).catch(cause => {
    throw new Error('书籍下载失败，请检查网络后重试。', { cause });
  });
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const digest = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
  if (digest !== book.id || bytes[0] !== 80 || bytes[1] !== 75) throw new Error('书籍校验失败，请刷新书城后重试。');
  return bytes;
}

export async function downloadCatalogCover(book) {
  const path = new URL(book.coverUrl).pathname;
  if (!book.id || coverPath.exec(path)?.[1] !== book.id || book.coverUrl !== resource(path)) {
    throw new Error('封面地址无效。');
  }
  return request(path, 5 * MiB);
}
