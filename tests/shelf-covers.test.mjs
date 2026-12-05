import assert from 'node:assert/strict';
import test from 'node:test';
import { createShelfCovers, removeTranshuoCoverBranding } from '../app/shelf-covers.js';

test('failed image decoding never prevents importing or opening the book', async () => {
  const original = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => { throw new Error('broken image'); };
  try {
    const covers = createShelfCovers({ openDocument() {} });
    assert.equal(await covers.capture({ getCover: async () => new Blob(['bad']) }, 'book'), undefined);
    covers.dispose();
  } finally {
    globalThis.createImageBitmap = original;
  }
});

test('books without a cover remain usable when indexedDB is unavailable', async () => {
  const covers = createShelfCovers({ openDocument() {} });
  const result = await covers.capture({ getCover: async () => null }, 'book');
  assert.equal(result.missing, true);
  covers.dispose();
});

test('cached-looking cover thumbnails lose only the fixed transhuo watermark', () => {
  for (const [width, height, paper] of [
    [256, 360, [239, 221, 170]],
    [341, 480, [235, 215, 156]],
  ]) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let offset = 0; offset < data.length; offset += 4) {
      data[offset] = paper[0];
      data[offset + 1] = paper[1];
      data[offset + 2] = paper[2];
      data[offset + 3] = 255;
    }
    const row = value => Math.round(height * value / 360);
    const column = value => Math.round(width * value / 256);
    const ink = (x, y) => {
      const offset = (y * width + x) * 4;
      data[offset] = 61;
      data[offset + 1] = 59;
      data[offset + 2] = 51;
    };
    for (let y = row(45); y <= row(245); y++) ink(column(190), y);
    for (let y = row(205); y <= row(260); y++) ink(column(40), y);
    for (let y = row(310); y <= row(323); y++) {
      for (let x = column(89); x <= column(164); x++) ink(x, y);
    }

    const titleOffset = (row(150) * width + column(190)) * 4;
    const title = [...data.slice(titleOffset, titleOffset + 4)];
    assert.equal(removeTranshuoCoverBranding({ data, width, height }), true);
    assert.deepEqual([...data.slice(titleOffset, titleOffset + 4)], title);
    for (let y = row(304); y <= row(330); y++) {
      for (let x = column(72); x <= column(179); x++) {
        const offset = (y * width + x) * 4;
        assert.ok(data[offset] >= paper[0] - 1 && data[offset + 1] >= paper[1] - 1 &&
          data[offset + 2] >= paper[2] - 1);
      }
    }
  }

  const width = 256;
  const height = 360;
  const other = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < other.length; offset += 4) {
    other[offset] = 231;
    other[offset + 1] = 211;
    other[offset + 2] = 217;
    other[offset + 3] = 255;
  }
  for (let y = 310; y <= 323; y++) {
    for (let x = 89; x <= 164; x++) {
      const offset = (y * width + x) * 4;
      other[offset] = 61;
      other[offset + 1] = 59;
      other[offset + 2] = 51;
    }
  }
  assert.equal(removeTranshuoCoverBranding({ data: other, width, height }), false);
});

test('the thumbnail cache upgrade refreshes old branded covers without touching books', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../app/shelf-covers.js', import.meta.url), 'utf8');
  assert.match(source, /const databaseVersion = 4;/);
  assert.match(source, /indexedDB\.open\(databaseName, databaseVersion\)/);
  assert.match(source, /request\.onupgradeneeded = event =>/);
  assert.match(source, /if \(event\.oldVersion < databaseVersion\) store\.clear\(\);/);
  assert.match(source, /async function removeCache\(id\)[\s\S]*?store\.delete\(id\)/);
  assert.match(source, /async function remove\(id\)[\s\S]*?activeTasks\.get\(id\)[\s\S]*?await removeCache\(id\)/);
  assert.match(source, /return \{ mount, dispose, capture, remove \};/);
  assert.doesNotMatch(source, /localStorage\.clear|indexedDB\.deleteDatabase/);
});

test('only catalog books marked transhuo enter the branding cleanup path', async () => {
  const originalBitmap = globalThis.createImageBitmap;
  const originalDocument = globalThis.document;
  const width = 256;
  const height = 360;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = 239;
    data[offset + 1] = 221;
    data[offset + 2] = 170;
    data[offset + 3] = 255;
  }
  for (let y = 310; y <= 323; y++) {
    for (let x = 89; x <= 164; x++) {
      const offset = (y * width + x) * 4;
      data[offset] = 61;
      data[offset + 1] = 59;
      data[offset + 2] = 51;
    }
  }
  let reads = 0;
  let writes = 0;
  globalThis.createImageBitmap = async () => ({ width, height, close() {} });
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage() {},
          getImageData() {
            reads++;
            return { data, width, height };
          },
          putImageData() { writes++; },
        }),
        toBlob(callback) { callback(new Blob(['cover'])); },
      };
    },
  };
  try {
    const covers = createShelfCovers({ openDocument() {} });
    await covers.capture({ getCover: async () => new Blob(['source']) }, 'imported');
    assert.equal(reads, 0);
    await covers.capture({ getCover: async () => new Blob(['source']) }, {
      id: 'catalog',
      catalogSourceType: 'transhuo',
    });
    assert.equal(reads, 1);
    assert.equal(writes, 1);
    covers.dispose();
  } finally {
    globalThis.createImageBitmap = originalBitmap;
    globalThis.document = originalDocument;
  }
});

test('captured covers keep their source dimensions for portrait and landscape fitting', async () => {
  const originalBitmap = globalThis.createImageBitmap;
  const originalDocument = globalThis.document;
  globalThis.createImageBitmap = async () => ({
    width: 1200,
    height: 800,
    close() {},
  });
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob(callback) { callback(new Blob(['cover'])); },
      };
    },
  };
  try {
    const covers = createShelfCovers({ openDocument() {} });
    const result = await covers.capture({
      getCover: async () => new Blob(['source']),
    }, 'landscape');
    assert.equal(result.width, 480);
    assert.equal(result.height, 320);
    assert.ok(result.image instanceof Blob);
    covers.dispose();
  } finally {
    globalThis.createImageBitmap = originalBitmap;
    globalThis.document = originalDocument;
  }
});

test('leaving and immediately returning retains the two-request limit and restarts the same books', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = (url, { signal }) => new Promise((resolve, reject) => {
    const request = { url, resolve, reject, signal };
    requests.push(request);
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const covers = createShelfCovers({
    openDocument: async () => ({
      book: { getCover: async () => null, destroy() {} },
    }),
  });
  const buttons = ['one', 'two', 'three'].map(id => ({ dataset: { bookId: id } }));
  const container = { querySelectorAll: () => buttons };
  const records = buttons.map(button => ({ id: button.dataset.bookId }));
  try {
    covers.mount(records, container);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests.length, 2);
    covers.dispose();
    covers.mount(records, container);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests.length, 4);
    assert.deepEqual(requests.slice(2).map(request => request.url),
      ['/api/books/one/file', '/api/books/two/file']);
    requests[2].resolve({ ok: true, blob: async () => new Blob(['book']) });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests.length, 5);
    assert.equal(requests[4].url, '/api/books/three/file');
  } finally {
    covers.dispose();
    globalThis.fetch = originalFetch;
  }
});
