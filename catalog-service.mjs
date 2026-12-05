import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';

const catalogIdPattern = /^[a-f0-9]{64}$/;
const coverMime = {
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

export function catalogPlaceholderCoverFile(catalogFile) {
  return resolve(dirname(catalogFile), 'placeholder-covers.json');
}

export async function loadCatalogPlaceholderCovers(catalogFile) {
  let contents;
  try {
    contents = await readFile(catalogPlaceholderCoverFile(catalogFile), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return new Set();
    throw error;
  }
  const ids = JSON.parse(contents);
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !catalogIdPattern.test(id))) {
    throw new Error('Invalid catalog placeholder cover list.');
  }
  return new Set(ids);
}

export function catalogCoverPath(book, placeholderCovers) {
  return book.coverAvailable && !placeholderCovers.has(book.id) ? (book.coverPath || null) : null;
}

export function catalogEnglishOriginalsFile(catalogFile) {
  return resolve(dirname(catalogFile), 'english-originals.json');
}

export async function loadCatalogEnglishOriginals(catalogFile) {
  let contents;
  try {
    contents = await readFile(catalogEnglishOriginalsFile(catalogFile), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }
  const descriptions = JSON.parse(contents);
  if (!descriptions || typeof descriptions !== 'object' || Array.isArray(descriptions) ||
      Object.entries(descriptions).some(([sourceId, description]) =>
        !/^gutenberg:\d+$/.test(sourceId) || typeof description !== 'string' || !description.trim() ||
        description.length > 32 || /[\r\n]/.test(description))) {
    throw new Error('Invalid English original descriptions.');
  }
  return new Map(Object.entries(descriptions));
}

export function catalogEnglishOriginal(book, descriptions) {
  if (!/^en(?:-|$)/i.test(book.language ?? book.languages?.[0] ?? '')) return undefined;
  const description = descriptions.get(book.sourceId);
  return description ? { title: book.title.trim(), description: description.trim() } : undefined;
}

function safeAssetPath(root, value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('\\')) return null;
  const path = resolve(root, value);
  return path === root || path.startsWith(root + sep) ? path : null;
}

function publicMetadata(book) {
  return {
    id: book.id,
    title: book.title,
    authors: book.authors,
    aliases: book.aliases ?? [],
    category: book.category,
    dynasty: book.dynasty,
    language: book.language ?? book.languages?.[0] ?? '',
    coverAvailable: Boolean(book.coverAvailable && book.coverPath),
    coverUrl: book.coverAvailable && book.coverPath ? `/api/catalog/${book.id}/cover` : null,
    availability: book.availability ?? 'available',
    popularityRank: Number.isInteger(book.popularityRank) ? book.popularityRank : null,
    sourcePath: book.sourcePath,
    ...(book.availabilityReason && { availabilityReason: book.availabilityReason }),
    ...(book.issues?.length && { issues: book.issues }),
    ...(book.sourceNote && { sourceNote: book.sourceNote }),
    ...(book.englishOriginal && { englishOriginal: book.englishOriginal }),
  };
}

async function loadPopularity(catalogFile) {
  try {
    const source = JSON.parse(await readFile(resolve(dirname(catalogFile), 'popularity.json'), 'utf8'));
    const ranks = new Map();
    for (const item of Array.isArray(source.books) ? source.books : []) {
      if (!catalogIdPattern.test(item?.id) || !Number.isInteger(item.rank) || item.rank < 1) continue;
      ranks.set(item.id, item.rank);
    }
    return ranks;
  } catch {
    return new Map();
  }
}

export class CatalogService {
  constructor({ catalogFile, assetsRoot }) {
    this.catalogFile = catalogFile;
    this.assetsRoot = assetsRoot;
    this.books = new Map();
    this.snapshot = null;
    this.counts = { total: 0, available: 0, cover: 0 };
    this.loadError = null;
  }

  async load() {
    try {
      const source = JSON.parse(await readFile(this.catalogFile, 'utf8'));
      const popularity = await loadPopularity(this.catalogFile);
      const placeholderCovers = await loadCatalogPlaceholderCovers(this.catalogFile);
      const englishOriginals = await loadCatalogEnglishOriginals(this.catalogFile);
      const books = Array.isArray(source.books) ? source.books : [];
      const next = new Map();
      for (const book of books) {
        if (!book || !catalogIdPattern.test(book.id) || next.has(book.id) ||
            typeof book.title !== 'string' || !book.title.trim() ||
            !Array.isArray(book.authors) ||
            typeof (book.bookPath ?? book.assetPath) !== 'string' ||
            (book.coverPath !== null && book.coverPath !== undefined &&
              typeof book.coverPath !== 'string')) continue;
        const coverPath = catalogCoverPath(book, placeholderCovers);
        next.set(book.id, {
          ...book,
          coverPath,
          englishOriginal: catalogEnglishOriginal(book, englishOriginals),
          coverAvailable: Boolean(coverPath),
          bookPath: book.bookPath ?? book.assetPath,
          title: book.title.trim(),
          authors: book.authors.filter(author => typeof author === 'string' && author.trim()),
          aliases: Array.isArray(book.aliases) ? book.aliases.filter(alias => typeof alias === 'string') : [],
          category: typeof book.category === 'string' && book.category ? book.category : '其他',
          dynasty: typeof book.dynasty === 'string' ? book.dynasty : '',
          popularityRank: popularity.get(book.id) ?? null,
          availability: ['available', 'unavailable', 'review'].includes(book.availability)
            ? book.availability : 'review',
        });
      }
      await Promise.all([...next.values()].map(async book => {
        const path = safeAssetPath(this.assetsRoot, book.bookPath);
        try {
          const info = path && await stat(path);
          book.resourceAvailable = Boolean(info?.isFile() && info.size === book.size);
        } catch {
          book.resourceAvailable = false;
        }
        if (!book.resourceAvailable && book.availability === 'available') {
          book.availability = 'unavailable';
          book.availabilityReason = 'resource_missing_or_changed';
        }
      }));
      this.books = next;
      this.snapshot = source.snapshot ?? source.source ?? null;
      this.counts = {
        total: source.counts?.total ?? next.size,
        available: [...next.values()].filter(book => book.availability === 'available').length,
        cover: [...next.values()].filter(book => book.coverAvailable).length,
      };
      this.loadError = null;
      return this;
    } catch (error) {
      this.books = new Map();
      this.snapshot = null;
      this.counts = { total: 0, available: 0, cover: 0 };
      this.loadError = error.code === 'ENOENT' ? 'catalog_missing' : 'catalog_invalid';
      return this;
    }
  }

  list() {
    return {
      snapshot: this.snapshot,
      counts: this.counts,
      count: this.books.size,
      books: [...this.books.values()].map(publicMetadata),
      ...(this.loadError && { error: this.loadError }),
    };
  }

  get(id) {
    return catalogIdPattern.test(id) ? this.books.get(id) ?? null : null;
  }

  async asset(id, kind = 'book') {
    const book = this.get(id);
    if (!book) return null;
    const relative = kind === 'cover' ? book.coverPath : book.bookPath;
    if (!relative) return null;
    const path = safeAssetPath(this.assetsRoot, relative);
    if (!path) return null;
    try {
      const info = await stat(path);
      if (!info.isFile()) return null;
      return {
        path,
        size: info.size,
        mediaType: kind === 'cover' ? (book.coverMime || coverMime[extname(path).toLowerCase()]) : 'application/epub+zip',
      };
    } catch {
      return null;
    }
  }

  async readBook(id) {
    if (!catalogIdPattern.test(id)) return null;
    const book = this.get(id);
    const asset = await this.asset(id);
    if (!book || !asset) return null;
    const bytes = await readFile(asset.path);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== id || bytes.length !== book.size ||
        (book.sha256 && sha256 !== book.sha256)) {
      return { book, error: 'catalog_asset_mismatch' };
    }
    return { book, asset: { ...asset, bytes } };
  }
}

export async function loadCatalogService({
  catalogFile,
  assetsRoot,
} = {}) {
  return new CatalogService({ catalogFile, assetsRoot }).load();
}
