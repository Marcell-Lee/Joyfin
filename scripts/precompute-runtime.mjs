import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { openCodeGoModelEndpoint, openCodeGoModelName, responsesEndpoint } from '../model-provider.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const service = fileURLToPath(new URL('./verify-browser-server.mjs', import.meta.url));
const observer = new URL('./precompute-observe-provider.mjs', import.meta.url);
const allowedTables = ['books', 'book_settings', 'book_import_details', 'reader_profile', 'model_settings'];

function isWithin(directory, path) {
  const child = relative(directory, path);
  return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`);
}

function pickRow(db, table, field, value) {
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)?.sql;
  if (!schema) return null;
  return { schema, row: db.prepare(`SELECT * FROM ${table} WHERE ${field} = ?`).get(value) };
}

async function optionalEnv() {
  try { return parseEnv(await readFile(join(root, '.env'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

async function futurePath(path) {
  try { return await realpath(path); }
  catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(await futurePath(dirname(path)), basename(path));
  }
}

export async function precomputeOutputDirectory(directory, sourceDataDir, env) {
  env ??= { ...await optionalEnv(), ...process.env };
  const source = await realpath(resolve(sourceDataDir || env.EASY2READ_DATA_DIR || join(root, 'data')));
  const taskDir = await futurePath(resolve(directory));
  if (isWithin(source, taskDir) || isWithin(join(taskDir, 'runtime-data'), source)) {
    throw new Error('隔离任务目录不可使用本机书库目录。');
  }
  return { source, taskDir };
}

function sourceSnapshot(source, bookId, modelConfig, env) {
  const db = new DatabaseSync(join(source, 'easy2read.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    const tables = Object.fromEntries(allowedTables.map(table => [table,
      table === 'books' ? pickRow(db, table, 'id', bookId)
        : ['model_settings', 'reader_profile'].includes(table) ? pickRow(db, table, 'id', 1)
          : pickRow(db, table, 'book_id', bookId),
    ]));
    const book = tables.books?.row;
    if (!book || book.format !== 'epub' || book.storage_ext !== 'epub') {
      throw new Error('隔离任务需要本机书架已保存的 EPUB。');
    }
    const saved = tables.model_settings?.row;
    const model = modelConfig ?? (saved && {
      url: saved.url, name: saved.name, apiKey: saved.api_key, protocol: saved.protocol ?? null,
    }) ?? {
      url: env.EASY2READ_MODEL_URL?.trim() || openCodeGoModelEndpoint,
      name: env.EASY2READ_MODEL_NAME?.trim() || openCodeGoModelName,
      apiKey: env.EASY2READ_MODEL_KEY?.trim(), protocol: null,
    };
    const responseUrl = responsesEndpoint(openCodeGoModelEndpoint);
    if (!model.apiKey || model.name !== openCodeGoModelName ||
        !((model.protocol == null || model.protocol === 'chat') && model.url === openCodeGoModelEndpoint ||
          model.protocol === 'responses' && model.url === responseUrl)) {
      throw new Error(`本机必须配置 OpenCode Go 的 ${openCodeGoModelName} 与对应接口协议。`);
    }
    return {
      book, model: { url: model.url, name: model.name, protocol: model.protocol ?? null },
      apiKey: model.apiKey, tables,
    };
  } finally { db.close(); }
}

async function ensurePrivateFile(path) {
  try { await (await open(path, 'wx', 0o600)).close(); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || (process.platform !== 'win32' && (info.mode & 0o077))) {
    throw new Error('隔离任务文件需为当前任务拥有的私有普通文件。');
  }
}

async function verifyEpub(path, bookId) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  if (hash.digest('hex') !== bookId) throw new Error('隔离任务的 EPUB 与书架中的原文件摘要不符。');
}

function insertRow(db, table, row) {
  if (!row) return;
  const columns = Object.keys(row);
  const names = columns.map(column => `"${column.replaceAll('"', '""')}"`);
  db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
}

function configureDatabase(path, snapshot) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA secure_delete = ON; BEGIN IMMEDIATE;');
    const fresh = !db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'model_settings'").get();
    if (fresh) {
      for (const table of allowedTables) {
        const source = snapshot.tables[table];
        if (source && table !== 'model_settings') {
          db.exec(source.schema);
          insertRow(db, table, table === 'books' ? { ...source.row, location: null, progress: 0, opened: 0 } : source.row);
        }
      }
      db.exec(`CREATE TABLE model_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1), url TEXT NOT NULL, name TEXT NOT NULL, api_key TEXT NOT NULL,
        protocol TEXT CHECK (protocol IN ('chat', 'responses'))
      );`);
      insertRow(db, 'model_settings', {
        id: 1, url: snapshot.model.url, name: snapshot.model.name, api_key: snapshot.apiKey, protocol: snapshot.model.protocol,
      });
    } else {
      const row = db.prepare('SELECT url, name, protocol FROM model_settings WHERE id = 1').get();
      if (row?.url !== snapshot.model.url || row.name !== snapshot.model.name || row.protocol !== snapshot.model.protocol ||
          !db.prepare('SELECT id FROM books WHERE id = ?').get(snapshot.book.id)) {
        throw new Error('本机书籍或模型参数已变化，请使用新的任务目录。');
      }
      db.prepare('UPDATE model_settings SET api_key = ? WHERE id = 1').run(snapshot.apiKey);
    }
    db.exec('COMMIT');
  } finally { db.close(); }
}

function eraseCredential(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA secure_delete = ON; UPDATE model_settings SET api_key = '' WHERE id = 1; PRAGMA wal_checkpoint(TRUNCATE);");
  } finally { db.close(); }
}

export async function startPrecomputeRuntime({ directory, bookId, sourceDataDir, preload, providerLog,
  providerIntervalMs = 2000, signal, modelConfig } = {}) {
  if (!directory || !/^[a-f\d]{64}$/u.test(bookId)) throw new Error('请指定隔离任务目录与书籍 ID。');
  signal?.throwIfAborted();
  const env = { ...await optionalEnv(), ...process.env };
  const { source, taskDir } = await precomputeOutputDirectory(directory, sourceDataDir, env);
  await mkdir(taskDir, { recursive: true, mode: 0o700 });
  const dataDir = join(taskDir, 'runtime-data');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const dataInfo = await lstat(dataDir);
  if (!dataInfo.isDirectory() || (process.platform !== 'win32' && (dataInfo.mode & 0o077))) {
    throw new Error('隔离缓存目录须为任务的私有目录。');
  }
  const databasePath = join(dataDir, 'easy2read.sqlite');
  const lockPath = join(dataDir, 'runtime-lock.sqlite');
  await ensurePrivateFile(lockPath);
  const lease = new DatabaseSync(lockPath);
  let child;
  let childDone;
  let childReady;
  let credentialWritten = false;
  let stopped;
  async function stop() {
    return stopped ??= (async () => {
      try {
        if (child) {
          if (child.connected) child.disconnect();
          const fallback = setTimeout(() => child.kill('SIGKILL'), 2000);
          fallback.unref();
          try { await childDone; } finally { clearTimeout(fallback); }
        }
        if (credentialWritten) eraseCredential(databasePath);
      } finally { lease.close(); }
    })();
  }
  try {
    try { lease.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode === 5 || error.errcode === 6) throw new Error('隔离任务目录中的服务已在运行。');
      throw error;
    }
    await ensurePrivateFile(databasePath);
    const snapshot = sourceSnapshot(source, bookId, modelConfig, env);
    const filesPath = join(dataDir, 'books');
    await mkdir(filesPath, { recursive: true, mode: 0o700 });
    if (!(await lstat(filesPath)).isDirectory()) throw new Error('隔离任务书籍目录无效。');
    const filePath = join(filesPath, `${bookId}.epub`);
    try { await copyFile(join(source, 'books', `${bookId}.epub`), filePath, constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!(await lstat(filePath)).isFile()) throw new Error('隔离任务 EPUB 须为普通文件。');
    await verifyEpub(filePath, bookId);
    configureDatabase(databasePath, snapshot);
    credentialWritten = true;
    const logPath = join(dataDir, 'server.log');
    await ensurePrivateFile(logPath);
    const log = await open(logPath, 'a', 0o600);
    try {
      const imports = preload ? ['--import', pathToFileURL(resolve(preload)).href] : [];
      if (providerLog) imports.push('--import', observer.href);
      child = fork(service, [root], { execArgv: imports,
        stdio: ['ignore', log.fd, log.fd, 'ipc'],
        env: { ...process.env, EASY2READ_DATA_DIR: dataDir, EASY2READ_LOG_DIR: join(dataDir, 'logs'),
          EASY2READ_MODEL_URL: '', EASY2READ_MODEL_NAME: '', EASY2READ_MODEL_KEY: '',
          ...(providerLog && {
            EASY2READ_PRECOMPUTE_PROVIDER_LOG: resolve(providerLog),
            EASY2READ_PRECOMPUTE_PROVIDER_INTERVAL_MS: String(providerIntervalMs),
          }),
        },
      });
      childDone = new Promise(resolveDone => {
        child.once('exit', resolveDone);
        child.once('error', resolveDone);
      });
      const timeout = AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]);
      childReady = Promise.race([
        once(child, 'message', { signal: timeout }),
        childDone.then(() => { throw new Error('隔离分析服务未启动。'); }),
      ]);
      childReady.catch(() => {});
    } finally { await log.close(); }
    const [{ port }] = await childReady.catch(error => {
      throw new Error(`无法启动隔离分析服务，请查看 ${logPath}。`, { cause: error });
    });
    const address = `http://127.0.0.1:${port}`;
    const health = await fetch(`${address}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!health.ok) throw new Error('隔离分析服务未通过健康检查。');
    const { version: buildId } = await health.json();
    const requestSignal = signal ?? new AbortController().signal;
    const abort = () => void stop().catch(() => {});
    requestSignal.addEventListener('abort', abort, { once: true });
    requestSignal.throwIfAborted();
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const prefs = db.prepare('SELECT spoiler_free, use_background, background FROM book_settings WHERE book_id = ?').get(bookId);
      const profile = db.prepare('SELECT language_depth, companion_preference, survey_status, version FROM reader_profile WHERE id = 1').get();
      const pipeline = createHash('sha256');
      for (const path of ['server.mjs', 'paragraph-rules.mjs', 'model-provider.mjs']) {
        pipeline.update(await readFile(join(root, path)));
      }
      const fingerprint = createHash('sha256').update(JSON.stringify({
        bookId, title: snapshot.book.title, author: snapshot.book.author, model: snapshot.model,
        prefs, profile, pipeline: pipeline.digest('hex'),
      })).digest('hex');
      return { address, databasePath, dataDir, buildId, fingerprint, model: snapshot.model,
        providerLog: providerLog && resolve(providerLog),
        book: { id: bookId, title: snapshot.book.title, author: snapshot.book.author },
        spoilerFree: Boolean(prefs?.spoiler_free ?? true), stop: async () => {
          requestSignal.removeEventListener('abort', abort);
          await stop();
        } };
    } finally { db.close(); }
  } catch (error) { await stop(); throw error; }
}
