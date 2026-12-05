import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { generateThroughReader, redChamberId } from '../scripts/precompute-insights.mjs';
import { startPrecomputeRuntime } from '../scripts/precompute-runtime.mjs';
import { openCodeGoModelEndpoint, openCodeGoModelName } from '../model-provider.mjs';

const strategy = { name: 'page-sentence-coverage', version: 1 };

function target(slot, readOnly = false) {
  const cfi = `epubcfi(/6/8!/4/${slot},/1:0,/1:4)`;
  return { id: cfi, cfi, text: '良宵苦短', anchors: [{ cfi, quote: '良宵苦短', note: '书中原注。' }],
    paragraphCfi: cfi, preceding: [{ cfi: 'epubcfi(/6/8!/4/2)', quote: '上文。', note: '前文原注。' }], readOnly };
}

function page(number, targets) {
  return { number, location: `page-${number}`, request: { targets, generate: false, refresh: false,
    chapter: '第一回', spoilerFree: true, traceClient: true, strategy } };
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'joyfin-native-precompute-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runtime = { address: 'http://127.0.0.1:12345', buildId: 'test-build', fingerprint: 'test-settings',
    providerLog: join(directory, 'requests.jsonl'), model: { name: 'deepseek-v4.1-flash' } };
  const first = target(4);
  const second = target(6);
  const readOnly = target(2, true);
  const manifest = { bookId: redChamberId, viewport: { width: 1440, height: 1000 },
    pages: [page(1, [readOnly, first]), page(2, [{ ...first, readOnly: true }, second]), page(3, [])] };
  const sent = [];
  const cached = new Set();
  let failingCfi = null;
  const fetchImpl = async (url, options) => {
    assert.equal(url, `${runtime.address}/api/books/${redChamberId}/sentence-supplements`);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.origin, runtime.address);
    assert.equal(options.headers['x-easy2read-build'], runtime.buildId);
    const request = JSON.parse(options.body);
    assert.equal(request.spoilerFree, true);
    assert.deepEqual(request.strategy, strategy);
    assert.equal(request.background, false);
    assert.equal(request.traceClient, false);
    assert.equal(request.refresh, false);
    sent.push(request);
    if (request.generate) {
      for (const target of request.targets) {
        if (!target.readOnly && target.cfi !== failingCfi) cached.add(target.cfi);
      }
    }
    return Response.json({ state: request.generate ? 'ready' : 'idle', sentences: request.targets.map(({ cfi }) => ({
      cfi, id: cfi, covered: cached.has(cfi), state: cached.has(cfi) ? 'ready' : 'idle',
      items: cached.has(cfi) ? [{ id: 'note-1', passage: { cfi, start: 0, end: 2, quote: '良宵' },
        explanation: '指适宜相聚的夜晚。', evidence: [{ cfi, quote: '良宵苦短' }], assessment: { private: true } }] : [],
    })) });
  };
  const run = () => generateThroughReader({ manifest, runtime, directory, fetchImpl, sleep: async () => {}, log: () => {} });
  return { directory, runtime, manifest, first, second, sent, run, setFailure: cfi => { failingCfi = cfi; } };
}

test('precompute sends each exact reader page to its official endpoint and resumes from its cache', async t => {
  const { directory, runtime, manifest, sent, run } = await fixture(t);
  await writeFile(runtime.providerLog, '{"status":200}\n{"status":429}\n');
  const report = await run();
  assert.deepEqual(sent.filter(request => request.generate).map(request => request.targets),
    manifest.pages.slice(0, 2).map(page => page.request.targets));
  assert.deepEqual({ pages: report.completePages, targets: report.targets, visible: report.visibleTargets,
    absent: report.unownedReadOnlyTargets, requests: report.provider.requests },
  { pages: 3, targets: 2, visible: 3, absent: 1, requests: 2 });
  const bundle = JSON.parse(await readFile(join(directory, 'public-insights.json'), 'utf8'));
  assert.equal(bundle.model, 'deepseek-v4.1-flash');
  assert.equal(Object.values(bundle.entries)[0].analysis.items[0].explanation, '指适宜相聚的夜晚。');
  assert.doesNotMatch(JSON.stringify(bundle), /assessment|private/);
  assert.equal((await run()).generationRequests, 0);
  assert.equal(sent.filter(request => request.generate).length, 2);
  manifest.pages[1].location = 'different-page';
  await assert.rejects(run(), /分析版本已变化/);
});

test('an incomplete official cache keeps resumable work without exporting an incomplete candidate', async t => {
  const { directory, second, run, setFailure } = await fixture(t);
  setFailure(second.cfi);
  await assert.rejects(run(), /页码 2/);
  await assert.rejects(readFile(join(directory, 'public-insights.json')), { code: 'ENOENT' });
  const report = JSON.parse(await readFile(join(directory, 'report.json'), 'utf8'));
  assert.deepEqual(report.missingPages, [2]);
  assert.equal(report.generationRequests, 4);
  setFailure(null);
  const resumed = await run();
  assert.equal(resumed.generationRequests, 1);
  assert.equal(resumed.cachedPages, 1);
  assert.equal(resumed.completePages, 3);
});

test('a previous source-synthesized manifest cannot enter the official scheduler', async t => {
  const { manifest, sent, run } = await fixture(t);
  delete manifest.pages[0].request.strategy;
  await assert.rejects(run(), /本机翻页入口/);
  assert.equal(sent.length, 0);
});

test('the launcher rejects an output within the live data directory before creating files', async t => {
  const { directory } = await fixture(t);
  const script = fileURLToPath(new URL('../scripts/precompute-insights.mjs', import.meta.url));
  const output = join(directory, 'forbidden', 'job');
  await assert.rejects(promisify(execFile)(process.execPath, [script, '--pages', '2', '--out', output], {
    env: { ...process.env, EASY2READ_DATA_DIR: directory },
  }), /隔离任务目录不可使用本机书库目录/);
  await assert.rejects(readFile(join(output, 'run.log')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(output, 'worker.sqlite')), { code: 'ENOENT' });
});

test('the isolated official service returns the provider ledger path and clears its key on stop', async t => {
  const { directory } = await fixture(t);
  const source = join(directory, 'source');
  await mkdir(join(source, 'books'), { recursive: true });
  const epub = await readFile(new URL('../app/sample.epub', import.meta.url));
  const bookId = createHash('sha256').update(epub).digest('hex');
  await writeFile(join(source, 'books', bookId + '.epub'), epub);
  const sourceDb = new DatabaseSync(join(source, 'easy2read.sqlite'));
  try {
    sourceDb.exec(`CREATE TABLE books (
      id TEXT PRIMARY KEY, title TEXT, author TEXT, location TEXT, progress REAL, opened INTEGER,
      format TEXT, format_version TEXT, media_type TEXT, storage_ext TEXT
    );
    CREATE TABLE model_settings (id INTEGER PRIMARY KEY, url TEXT, name TEXT, api_key TEXT, protocol TEXT);`);
    sourceDb.prepare('INSERT INTO books VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(bookId, '隔离样书', '', 'saved-position', 0.5, 1, 'epub', '3.0', 'application/epub+zip', 'epub');
    sourceDb.prepare('INSERT INTO model_settings VALUES (1, ?, ?, ?, NULL)')
      .run(openCodeGoModelEndpoint, openCodeGoModelName, 'fake-isolated-key');
  } finally { sourceDb.close(); }
  const job = join(directory, 'actual-service');
  const providerLog = join(job, 'requests.jsonl');
  const runtime = await startPrecomputeRuntime({ directory: job, sourceDataDir: source, bookId, providerLog });
  try {
    assert.equal(runtime.providerLog, providerLog);
    const model = await (await fetch(runtime.address + '/api/model-settings')).json();
    assert.equal(model.name, openCodeGoModelName);
    assert.equal(model.hasKey, true);
  } finally { await runtime.stop(); }
  const cachedDb = new DatabaseSync(runtime.databasePath, { readOnly: true });
  try {
    assert.equal(cachedDb.prepare('SELECT api_key FROM model_settings').get().api_key, '');
  } finally { cachedDb.close(); }
  await assert.rejects(readFile(providerLog), { code: 'ENOENT' });
});
