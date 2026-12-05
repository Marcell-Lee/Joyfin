import { coverFitFor } from './shelf.js';

const databaseName = 'easy2read-shelf-covers';
const storeName = 'covers';
const databaseVersion = 4;

function openCache() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, databaseVersion);
    let settled = false;
    const timeout = setTimeout(() => {
      settled = true;
      reject(new Error('Cover cache timed out'));
    }, 2000);
    request.onupgradeneeded = event => {
      const store = request.result.objectStoreNames.contains(storeName)
        ? request.transaction.objectStore(storeName)
        : request.result.createObjectStore(storeName);
      if (event.oldVersion < databaseVersion) store.clear();
    };
    request.onsuccess = () => {
      if (settled) return request.result.close();
      settled = true;
      clearTimeout(timeout);
      resolve(request.result);
    };
    const fail = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    };
    request.onerror = () => fail(request.error);
    request.onblocked = () => fail(new Error('Cover cache unavailable'));
  });
}

async function cacheOperation(mode, operation) {
  const db = await openCache();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      let result;
      request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

async function readCache(id) {
  try { return await cacheOperation('readonly', store => store.get(id)); }
  catch { return undefined; }
}

async function writeCache(id, value) {
  try { await cacheOperation('readwrite', store => store.put(value, id)); }
  catch { /* Reading and imports continue without a cache. */ }
}

async function removeCache(id) {
  try { await cacheOperation('readwrite', store => store.delete(id)); }
  catch { /* Reading continues if the browser cache is unavailable. */ }
}

function luminance(red, green, blue) {
  return 0.299 * red + 0.587 * green + 0.114 * blue;
}

export function removeTranshuoCoverBranding(image) {
  const { data, width, height } = image;
  const ratio = width / height;
  if (height < 300 || ratio < 0.58 || ratio > 0.82 ||
      data.length < width * height * 4) return false;

  const pixel = (x, y) => (y * width + x) * 4;
  const row = value => Math.round(height * value / 360);
  const column = value => Math.round(width * value / 256);
  const paper = pixel(Math.floor(width / 2), row(300));
  const red = data[paper];
  const green = data[paper + 1];
  const blue = data[paper + 2];
  if (red < 220 || red > 250 ||
      green < 195 || green > 240 ||
      blue < 120 || blue > 205 ||
      red - green < 8 || green - blue < 25) return false;

  const sampleLeft = column(38);
  const sampleRight = column(218);
  const sampleTop = row(295);
  const sampleBottom = row(303);
  let backgroundLuminance = 0;
  let backgroundSamples = 0;
  for (let y = sampleTop; y <= sampleBottom; y++) {
    for (let x = sampleLeft; x <= sampleRight; x++) {
      const offset = pixel(x, y);
      backgroundLuminance += luminance(data[offset], data[offset + 1], data[offset + 2]);
      backgroundSamples++;
    }
  }
  if (!backgroundSamples || backgroundLuminance / backgroundSamples <= 0.68 * 255) return false;

  const searchLeft = column(77);
  const searchRight = column(172);
  const searchTop = row(304);
  const searchBottom = row(330);
  let darkPixels = 0;
  for (let y = searchTop; y <= searchBottom; y++) {
    for (let x = searchLeft; x <= searchRight; x++) {
      const offset = pixel(x, y);
      if (luminance(data[offset], data[offset + 1], data[offset + 2]) < 0.67 * 255) darkPixels++;
    }
  }
  if (darkPixels < 40) return false;

  const left = column(72);
  const right = column(180);
  const topRow = row(303);
  const bottomRow = row(331);
  const firstRow = row(304);
  const lastRow = row(330);
  for (let x = left; x <= right; x++) {
    const top = pixel(x, topRow);
    const bottom = pixel(x, bottomRow);
    for (let y = firstRow; y <= lastRow; y++) {
      const fraction = (y - topRow) / (bottomRow - topRow);
      const target = pixel(x, y);
      for (let channel = 0; channel < 4; channel++) {
        data[target + channel] = Math.round(data[top + channel] +
          (data[bottom + channel] - data[top + channel]) * fraction);
      }
    }
  }
  return true;
}

async function thumbnail(blob, { cleanBranding = false } = {}) {
  const bitmap = await createImageBitmap(blob);
  try {
    if (!bitmap.width || !bitmap.height) throw new Error('Empty cover image');
    const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (cleanBranding && canvas.height >= 300 &&
        canvas.width / canvas.height >= 0.58 && canvas.width / canvas.height <= 0.82) {
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      if (removeTranshuoCoverBranding(pixels)) {
        context.putImageData(pixels, 0, 0);
      }
    }
    const image = await new Promise((resolve, reject) =>
      canvas.toBlob(result => result ? resolve(result) : reject(new Error('Cover encoding failed')), 'image/png'));
    return { image, width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}

export function createShelfCovers({ openDocument }) {
  let generation = 0;
  let observer;
  let pending = [];
  let running = 0;
  const active = new Map();
  const activeTasks = new Map();
  const urls = new Set();

  async function capture(book, recordOrId, signal) {
    const record = typeof recordOrId === 'string' ? { id: recordOrId } : recordOrId;
    const id = record?.id;
    if (!id) return undefined;
    if (typeof book?.getCover !== 'function') return undefined;
    try {
      const cover = await book.getCover();
      if (signal?.aborted) return undefined;
      if (!cover) {
        await writeCache(id, { missing: true });
        return { missing: true };
      }
      const result = await thumbnail(cover, {
        cleanBranding: record.catalogSourceType === 'transhuo',
      });
      if (signal?.aborted) return undefined;
      await writeCache(id, result);
      return result;
    } catch {
      return undefined;
    }
  }

  async function retrieve(record, signal) {
    const cached = await readCache(record.id);
    if (cached?.missing || cached?.image instanceof Blob) return cached;
    if (signal.aborted) return undefined;
    const response = await fetch(`/api/books/${record.id}/file`, { signal });
    if (!response.ok) throw new Error('Could not read book');
    const { book } = await openDocument(await response.blob(), record);
    try {
      if (signal.aborted) return undefined;
      return await capture(book, record, signal);
    } finally {
      book.destroy();
    }
  }

  function pump() {
    while (running < 2 && pending.length) {
      pending = pending.filter(job => job.generation === generation && job.isCurrent());
      const index = pending.findIndex(job => !active.has(job.record.id));
      if (index < 0) return;
      const [job] = pending.splice(index, 1);
      running++;
      const controller = new AbortController();
      active.set(job.record.id, controller);
      const task = retrieve(job.record, controller.signal).then(async result => {
        if (!result?.image || job.generation !== generation || !job.isCurrent()) return;
        const url = URL.createObjectURL(result.image);
        urls.add(url);
        const image = document.createElement('img');
        image.className = 'book-cover-image';
        image.alt = '';
        image.src = url;
        job.button.dataset.coverFit = coverFitFor(result.width, result.height);
        try {
          await image.decode();
          if (job.generation !== generation || !job.isCurrent()) return;
          job.button.dataset.coverFit = coverFitFor(image.naturalWidth, image.naturalHeight);
          job.button.append(image);
          job.button.classList.add('has-cover');
        } finally {
          if (!image.isConnected) {
            delete job.button.dataset.coverFit;
            URL.revokeObjectURL(url);
            urls.delete(url);
          }
        }
      }).catch(() => {}).finally(() => {
        if (active.get(job.record.id) === controller) active.delete(job.record.id);
        if (activeTasks.get(job.record.id) === task) activeTasks.delete(job.record.id);
        running--;
        pump();
      });
      activeTasks.set(job.record.id, task);
    }
  }

  function dispose() {
    generation++;
    observer?.disconnect();
    observer = undefined;
    pending = [];
    for (const controller of active.values()) controller.abort();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
  }

  function mount(books, container, isCurrent = () => true) {
    dispose();
    const records = new Map(books.map(record => [record.id, record]));
    const enqueue = button => {
      const record = records.get(button.dataset.bookId);
      if (!record) return;
      pending.push({ record, button, generation, isCurrent });
      pump();
    };
    const buttons = container.querySelectorAll('.book-button[data-book-id]');
    if (typeof IntersectionObserver !== 'function') {
      for (const button of buttons) enqueue(button);
      return;
    }
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        enqueue(entry.target);
      }
    }, { rootMargin: '120px' });
    for (const button of buttons) observer.observe(button);
  }

  async function remove(id) {
    pending = pending.filter(job => job.record.id !== id);
    active.get(id)?.abort();
    await activeTasks.get(id)?.catch(() => {});
    await removeCache(id);
  }

  return { mount, dispose, capture, remove };
}
