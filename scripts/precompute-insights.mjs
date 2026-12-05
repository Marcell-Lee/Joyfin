import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openCodeGoModelName } from '../model-provider.mjs';
import { precomputeOutputDirectory, startPrecomputeRuntime } from './precompute-runtime.mjs';

const script = fileURLToPath(import.meta.url);
const root = dirname(dirname(script));
export const redChamberId = '848b3cabcdc3ac0691e2769c407fe3d522ee61893aa67b323ad50113e61c9947';
const usage = 'npm run precompute:insights -- [--pages <页数>] [--manifest <分页清单>] [--out <目录>] [--foreground]';
const strategy = 'page-sentence-coverage';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const covered = result => result?.covered === true && ['ready', 'insufficient'].includes(result.state);

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function savePrecomputeJson(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value) + '\n', { mode: 0o600 });
  await rename(temporary, path);
}

function validateManifest(manifest, pageCount) {
  const { bookId, pages } = manifest ?? {};
  if (bookId !== redChamberId || !Array.isArray(pages) || !pages.length || (pageCount && pages.length !== pageCount)) {
    throw new Error('分页清单须对应本机《红楼梦》和指定页数。');
  }
  const locations = new Set();
  const quotes = new Map();
  let writable = 0;
  for (const [index, page] of pages.entries()) {
    const request = page?.request;
    if (page?.number !== index + 1 || typeof page.location !== 'string' || locations.has(page.location) ||
        !Array.isArray(request?.targets) || typeof request.spoilerFree !== 'boolean' ||
        request.strategy?.name !== strategy || request.strategy?.version !== 1 || request.generate !== false ||
        request.traceClient !== true) {
      throw new Error('请使用本机翻页入口采集的连续分页清单。');
    }
    locations.add(page.location);
    const onPage = new Set();
    for (const target of request.targets) {
      const { cfi, quote } = target?.anchors?.[0] ?? {};
      if (typeof cfi !== 'string' || cfi !== target.cfi || onPage.has(cfi) ||
          typeof quote !== 'string' || !quote.trim() || typeof target.readOnly !== 'boolean' ||
          (quotes.has(cfi) && quotes.get(cfi) !== quote)) throw new Error(`第 ${page.number} 页包含冲突的原文定位。`);
      quotes.set(cfi, quote);
      onPage.add(cfi);
      if (!target.readOnly) writable++;
    }
  }
  if (!writable) throw new Error('分页清单中没有归属该页的正文句。');
  return manifest;
}

async function readApi(response) {
  if (!response.ok) throw new Error(`本机分析服务返回 HTTP ${response.status}。`);
  return response.json();
}

function pageRequester(runtime, bookId, fetchImpl) {
  return async (request, generate) => readApi(await fetchImpl(`${runtime.address}/api/books/${bookId}/sentence-supplements`, {
    method: 'POST',
    headers: { origin: runtime.address, 'content-type': 'application/json', 'x-easy2read-build': runtime.buildId },
    body: JSON.stringify({ ...request, generate, refresh: false, background: false, traceClient: false }),
  }));
}

export async function generateThroughReader({ manifest, runtime, directory, fetchImpl = fetch, sleep = delay, log = console.log }) {
  const { bookId, pages, viewport } = validateManifest(manifest);
  const inputPath = join(directory, 'input.json');
  const fingerprint = digest([manifest, runtime.buildId, runtime.fingerprint]);
  const input = await readJson(inputPath);
  if (input && input.fingerprint !== fingerprint) throw new Error('分页清单或本机分析版本已变化，请使用另一任务目录。');
  if (!input) await savePrecomputeJson(inputPath, { fingerprint });
  const inspect = pageRequester(runtime, bookId, fetchImpl);
  const pageLog = join(directory, 'pages.jsonl');
  const owned = new Set(pages.flatMap(page => page.request.targets.filter(target => !target.readOnly).map(target => target.cfi)));
  const record = async (page, value) => appendFile(pageLog, JSON.stringify({ page: page.number, ...value }) + '\n', { mode: 0o600 });
  const pageFailures = [];
  let generationRequests = 0;
  let cachedPages = 0;
  for (const page of pages) {
    const { request } = page;
    if (!request.targets.length) {
      await record(page, { state: 'no-targets' });
      continue;
    }
    const own = new Set(request.targets.filter(target => !target.readOnly).map(target => target.cfi));
    const hasAll = results => results.filter(result => own.has(result.cfi) && covered(result)).length === own.size;
    const cached = await inspect(request, false);
    if (hasAll(cached.sentences)) {
      cachedPages++;
      continue;
    }
    let finished = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      generationRequests++;
      try {
        const result = await inspect(request, true);
        finished = hasAll(result.sentences);
        await record(page, { attempt, state: result.state, finished });
      } catch (error) {
        await record(page, { attempt, state: 'request-failed', error: error.message });
      }
      if (finished) break;
      if (attempt < 3) await sleep(1000 * attempt);
    }
    if (!finished) pageFailures.push(page.number);
    log(`第 ${page.number}/${pages.length} 页${finished ? '完成' : '有待重试'}。`);
  }

  const entries = {};
  const visibleTargets = new Set();
  let completePages = 0;
  const missingPages = [];
  for (const page of pages) {
    const { request } = page;
    if (!request.targets.length) { completePages++; continue; }
    const results = new Map((await inspect(request, false)).sentences.map(analysis => [analysis.cfi, analysis]));
    let complete = true;
    for (const target of request.targets) {
      visibleTargets.add(target.cfi);
      const analysis = results.get(target.cfi);
      if (!covered(analysis)) {
        if (!target.readOnly) complete = false;
        continue;
      }
      const { cfi, state, items } = analysis;
      entries[cfi] = { quote: target.anchors[0].quote, analysis: { cfi, state, covered: true,
        items: items.map(({ id, passage, explanation, evidence, relatedNoteIds, supplementPassageCfi }) => ({
          id, passage, explanation, evidence, relatedNoteIds, supplementPassageCfi,
        })),
      } };
    }
    if (complete) completePages++;
    else missingPages.push(page.number);
  }
  const stats = providerSummary(await readFile(runtime.providerLog, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  }));
  if (runtime.databasePath) {
    const db = new DatabaseSync(runtime.databasePath, { readOnly: true });
    try {
      stats.traceCalls = db.prepare("SELECT count(*) AS count FROM ai_trace_spans WHERE name = '模型调用'").get().count;
    } finally { db.close(); }
    if (stats.traceCalls !== stats.requests) log('模型请求日志与正式分析跟踪的次数不一致。');
  }
  const summary = { bookId, model: runtime.model.name, strategy, viewport, pages: pages.length, completePages,
    pageFailures, missingPages, cachedPages, generationRequests, visibleTargets: visibleTargets.size, ownedTargets: owned.size,
    targets: Object.keys(entries).length,
    unownedReadOnlyTargets: [...visibleTargets].filter(cfi => !owned.has(cfi) && !entries[cfi]).length,
    notes: Object.values(entries).reduce((sum, entry) => sum + entry.analysis.items.length, 0), provider: stats };
  await savePrecomputeJson(join(directory, 'report.json'), summary);
  if (missingPages.length) throw new Error(`仍有未覆盖页，可续跑。页码 ${missingPages.join('、')}`);
  await savePrecomputeJson(join(directory, 'public-insights.json'), { schemaVersion: 1, bookId, model: runtime.model.name, entries });
  return summary;
}

function providerSummary(log) {
  const records = log.split('\n').filter(Boolean).map(line => JSON.parse(line));
  const statuses = {};
  for (const { status } of records) statuses[status ?? 'network'] = (statuses[status ?? 'network'] ?? 0) + 1;
  return { requests: records.length, statuses };
}

async function runWorker({ directory, manifestPath, pageCount }) {
  const lock = new DatabaseSync(join(directory, 'worker.sqlite'));
  const statusPath = join(directory, 'status.json');
  let runtime;
  try {
    try { lock.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode === 5 || error.errcode === 6) throw new Error('这个输出目录已有任务在运行。');
      throw error;
    }
    const status = { job: directory, pid: process.pid, state: 'running', startedAt: new Date().toISOString() };
    try {
      const savedPath = join(directory, 'pages.json');
      const saved = await readJson(savedPath);
      let manifest = manifestPath ? await readJson(manifestPath) : saved;
      if (manifestPath && !manifest) throw new Error('找不到分页清单。');
      if (manifest) validateManifest(manifest, pageCount);
      if (saved && digest(saved) !== digest(manifest)) throw new Error('续跑的分页清单已变化，请使用另一任务目录。');
      runtime = await startPrecomputeRuntime({ directory, bookId: redChamberId,
        providerLog: join(directory, 'requests.jsonl'), providerIntervalMs: 3300 });
      if (runtime.model.name !== openCodeGoModelName) throw new Error(`预生成需要本机模型 ${openCodeGoModelName}。`);
      await savePrecomputeJson(statusPath, status);
      if (process.connected) {
        process.send({ ...status, log: join(directory, 'run.log') });
        process.disconnect();
      }
      if (!manifest) {
        const { captureRedChamberPages } = await import('./red-chamber-pages.mjs');
        manifest = await captureRedChamberPages({ pageCount, address: runtime.address });
      }
      if (!saved) await savePrecomputeJson(savedPath, validateManifest(manifest, pageCount));
      const summary = await generateThroughReader({ manifest, runtime, directory });
      await runtime.stop();
      runtime = undefined;
      await savePrecomputeJson(statusPath, { ...status, state: 'completed', finishedAt: new Date().toISOString(), summary });
      console.log(JSON.stringify(summary));
    } catch (error) {
      await savePrecomputeJson(statusPath, { ...status, state: 'failed', finishedAt: new Date().toISOString(), error: error.message });
      throw error;
    } finally { await runtime?.stop(); }
  } finally { lock.close(); }
}

async function launch(options) {
  const log = openSync(join(options.directory, 'run.log'), 'a', 0o600);
  let child;
  try {
    child = spawn(process.execPath, [script, '--worker', JSON.stringify(options)], {
      cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log, 'ipc'],
    });
  } finally { closeSync(log); }
  const started = await new Promise((resolveStart, reject) => {
    child.once('message', result => result.error ? reject(new Error(result.error)) : resolveStart(result));
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`后台任务启动失败（${code}），日志 ${join(options.directory, 'run.log')}`)));
  });
  child.unref();
  console.log(JSON.stringify(started));
}

async function main(args) {
  if (args[0] === '--worker' && process.send) return runWorker(JSON.parse(args[1]));
  const { values } = parseArgs({ args, options: {
    pages: { type: 'string' }, manifest: { type: 'string' }, out: { type: 'string' },
    foreground: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return console.log(usage);
  const manifestPath = values.manifest && resolve(values.manifest);
  const pageCount = values.pages === undefined ? (manifestPath ? null : 100) : Number(values.pages);
  if (pageCount !== null && (!Number.isSafeInteger(pageCount) || pageCount < 1)) throw new Error('页数必须是正整数。');
  const suffix = manifestPath ? `manifest-${digest(manifestPath).slice(0, 12)}` : `red-chamber-${pageCount}`;
  const requested = values.out ? resolve(values.out) : join(root, 'artifacts', 'precomputed-insights', 'page-sentence-coverage', suffix);
  const { taskDir: directory } = await precomputeOutputDirectory(requested);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const options = { directory, manifestPath, pageCount };
  if (values.foreground) await runWorker(options);
  else await launch(options);
}

if (import.meta.main) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    if (process.connected) {
      process.send({ error: error.message });
      process.disconnect();
    }
    console.error(error.message);
    process.exitCode = 1;
  }
}
