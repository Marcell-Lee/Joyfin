import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { openSync, closeSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const usage = 'npm run verify -- [--browser | --browser-only] [--headed] [--live <url>] [--public]';

export function parseVerifyArgs(args) {
  const { values } = parseArgs({
    args,
    options: {
      browser: { type: 'boolean' },
      'browser-only': { type: 'boolean' },
      headed: { type: 'boolean' },
      live: { type: 'string' },
      public: { type: 'boolean' },
    },
  });
  const browserOnly = Boolean(values['browser-only']);
  const browser = Boolean(values.browser || browserOnly);
  if (browserOnly && (values.browser || values.live !== undefined || values.public)) {
    throw new Error('--browser-only 不能与 --browser、--live 或 --public 组合。');
  }
  if (values.headed && !browser) throw new Error('--headed 需要浏览器模式。');
  let live;
  if (values.live !== undefined) {
    const url = URL.parse(values.live);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('--live 需要不含账户信息的 HTTP(S) 地址。');
    }
    live = url.origin;
  }
  return { browser, browserOnly, headed: Boolean(values.headed), live, public: Boolean(values.public) };
}

export function verifySteps(options) {
  return [
    ...(!options.browserOnly ? ['node'] : []),
    ...(options.browser ? ['browser'] : []),
    ...(options.live ? ['live'] : []),
    ...(options.public ? ['public-build', 'public-check'] : []),
  ];
}

export function summarizeStep(step, log, report) {
  log = log.replace(/\x1b\[[0-9;]*m/g, '');
  let passCount;
  if (step === 'node') {
    const passed = log.match(/^(?:ℹ|#) pass (\d+)/m)?.[1];
    const total = log.match(/^(?:ℹ|#) tests (\d+)/m)?.[1];
    if (passed !== undefined && total !== undefined) passCount = `${passed}/${total}`;
  }
  if (step === 'live') passCount = log.match(/^(\d+\/\d+) HTTP checks passed\./m)?.[1];
  if (step === 'browser' && report?.stats) {
    const { expected, unexpected, flaky, skipped } = report.stats;
    passCount = `${expected}/${expected + unexpected + flaky + skipped}`;
  }
  if (step === 'public-build') {
    const summary = log.match(/"catalogBooks":(\d+),"covers":(\d+),"sampleBooks":\d+,"files":(\d+)/);
    if (summary) passCount = `${summary[3]} 文件，${summary[1]} 册，${summary[2]} 张封面`;
  }

  const failures = log.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^(?:✖\s+(?!failing tests:)|not ok\s|FAIL\s|Smoke check failed:|\d+\)\s+\[)/.test(line))
    .map(line => line.replace(/^(FAIL\s+\S+)\s+—.*$/, '$1'))
    .map(line => line.slice(0, 280));
  if (step === 'browser' && log.includes('playwright install')) {
    failures.unshift('请先运行 npx playwright install chromium 安装匹配版本的浏览器。');
  }
  if (step === 'public-build' && log.includes('Catalog asset snapshot is missing:')) {
    failures.unshift('缺少公开构建需要的书城资源，请核对 catalog 快照和 .catalog-assets。');
  }
  return { passCount, failures: [...new Set(failures)].slice(0, 3) };
}

function stopProcess(child, signal) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    child.kill(signal);
  } else {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}

function startCommand(args, { logPath, signal, env = process.env, ipc = false }) {
  signal.throwIfAborted();
  const log = openSync(logPath, 'w', 0o600);
  let child;
  try {
    child = spawn(process.execPath, args, {
      cwd: root,
      env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', log, log, ...(ipc ? ['ipc'] : [])],
    });
  } finally {
    closeSync(log);
  }
  let forceStop;
  function stop() {
    if (forceStop) return;
    stopProcess(child, 'SIGTERM');
    forceStop = setTimeout(() => stopProcess(child, 'SIGKILL'), 2000);
    forceStop.unref();
  }
  signal.addEventListener('abort', stop, { once: true });
  const done = new Promise(resolve => {
    let spawnError;
    child.once('error', error => { spawnError = error; });
    child.once('close', (code, killedBy) => {
      signal.removeEventListener('abort', stop);
      clearTimeout(forceStop);
      if (forceStop) stopProcess(child, 'SIGKILL');
      resolve({ code, killedBy, spawnError });
    });
  });
  return { child, done, stop };
}

async function waitForServer(server, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const [{ port }] = await Promise.race([
    once(server.child, 'message', { signal: deadline }),
    server.done.then(() => { throw new Error('隔离服务提前退出，请看 browser-server.log。'); }),
  ]);
  const url = `http://127.0.0.1:${port}`;
  while (true) {
    deadline.throwIfAborted();
    const requestSignal = AbortSignal.any([deadline, AbortSignal.timeout(1000)]);
    const response = await fetch(`${url}/api/health`, { signal: requestSignal, redirect: 'error' })
      .catch(() => null);
    if (response?.ok) {
      await response.json();
      return url;
    }
    await response?.body?.cancel();
    await delay(100, undefined, { signal: deadline });
  }
}

export async function isolateBrowser(artifacts, signal, runBrowser) {
  const scratch = await mkdtemp(join(tmpdir(), 'easy2read-verify-'));
  let server;
  try {
    const project = join(scratch, 'project');
    await mkdir(project);
    // The application loads .env relative to server.mjs. Copy the app inputs only.
    for (const name of ['package.json', 'server.mjs', 'app', 'catalog',
      'ai-traces.mjs', 'catalog-service.mjs', 'reader-profile.mjs', 'paragraph-rules.mjs', 'model-provider.mjs', 'reader-failures.mjs']) {
      await cp(join(root, name), join(project, name), { recursive: true, dereference: true });
    }
    const catalog = JSON.parse(await readFile(join(project, 'catalog/index.json'), 'utf8'));
    server = startCommand(['scripts/verify-browser-server.mjs', project], {
      signal,
      logPath: join(artifacts, 'browser-server.log'),
      ipc: true,
      env: {
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        EASY2READ_DATA_DIR: join(scratch, 'data'),
        EASY2READ_LOG_DIR: join(scratch, 'logs'),
        EASY2READ_CATALOG_ASSETS: join(root, '.catalog-assets',
          (catalog.snapshot ?? catalog.source)?.commit ?? 'current'),
      },
    });
    const url = await waitForServer(server, signal);
    return await runBrowser(url, scratch);
  } finally {
    try {
      if (server) {
        server.stop();
        await server.done;
      }
      await cp(join(scratch, 'logs'), join(artifacts, 'browser-service-logs'), { recursive: true })
        .catch(error => { if (error.code !== 'ENOENT') throw error; });
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

export async function runSteps(steps, run, onSkipped) {
  for (const [index, step] of steps.entries()) {
    if (await run(step)) continue;
    for (const skipped of steps.slice(index + 1)) onSkipped(skipped);
    return false;
  }
  return true;
}

async function main() {
  let options;
  try {
    options = parseVerifyArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`参数错误：${error.message}\n${usage}`);
    return 1;
  }

  const controller = new AbortController();
  const { signal } = controller;
  let interrupt = 0;
  const onInterrupt = () => { interrupt ||= 130; controller.abort(); };
  const onTerminate = () => { interrupt ||= 143; controller.abort(); };
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);

  try {
    const evidenceRoot = join(root, 'artifacts', 'verify');
    await mkdir(evidenceRoot, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const artifacts = await mkdtemp(join(evidenceRoot, `${stamp}-`));
    console.log(`证据 ${artifacts}`);

    const npm = process.env.npm_execpath;
    const publicDir = join(artifacts, 'public');
    const commands = {
      node: npm ? [npm, 'test'] : ['--test', 'tests/*.test.mjs'],
      live: ['scripts/smoke.mjs', options.live],
      'public-build': ['--input-type=module', '-e',
        'import { buildPublic } from "./scripts/build-public.mjs"; console.log(JSON.stringify(await buildPublic({ outputDir: process.argv[1] })));',
        publicDir],
      'public-check': ['scripts/check-public.mjs', publicDir],
    };
    const ok = await runSteps(verifySteps(options), async step => {
      const logPath = join(artifacts, `${step}.log`);
      const run = (args, env) => startCommand(args, { logPath, signal, env }).done;
      try {
        const result = step === 'browser'
          ? await isolateBrowser(artifacts, signal, url => run([
            require.resolve('@playwright/test/cli'), 'test', ...(options.headed ? ['--headed'] : []),
          ], { ...process.env, EASY2READ_VERIFY_URL: url, EASY2READ_VERIFY_ARTIFACTS: artifacts }))
          : await run(commands[step]);
        const log = await readFile(logPath, 'utf8');
        const report = step === 'browser'
          ? JSON.parse(await readFile(join(artifacts, 'browser-results.json'), 'utf8').catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return 'null';
          }))
          : undefined;
        const { passCount, failures } = summarizeStep(step, log, report);
        if (step === 'browser' && result.code === 0 && !passCount) {
          throw new Error('浏览器测试未生成结果摘要，请看 browser.log。');
        }
        if (step === 'browser' && result.code === 0 &&
            (!report.stats.expected || report.stats.skipped || report.stats.flaky || report.stats.unexpected)) {
          throw new Error(`浏览器测试未全部通过（${passCount}），请看 browser.log。`);
        }
        const passed = result.code === 0 && !signal.aborted;
        if (passed) console.log(`通过 ${step}${passCount ? ` ${passCount}` : ''}`);
        else {
          console.error(`失败 ${step}${passCount ? ` ${passCount}` : ''}：${result.spawnError?.code ?? result.killedBy ?? result.code}。详情见 ${step}.log。`);
          for (const failure of failures) console.error(failure);
        }
        return passed;
      } catch (error) {
        console.error(`失败 ${step}：${signal.aborted ? '运行已中断' : error.message}`);
        return false;
      }
    }, step => console.log(`未运行 ${step}`));
    return interrupt || (ok ? 0 : 1);
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
  }
}

if (import.meta.main) process.exitCode = await main();
