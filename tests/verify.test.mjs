import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolateBrowser, parseVerifyArgs, summarizeStep, verifySteps } from '../scripts/verify.mjs';

test('verify options select steps in dependency order', () => {
  assert.deepEqual(verifySteps(parseVerifyArgs([])), ['node']);
  assert.deepEqual(verifySteps(parseVerifyArgs(['--browser-only', '--headed'])), ['browser']);
  assert.equal(parseVerifyArgs(['--browser', '--headed']).headed, true);
  const combined = parseVerifyArgs(['--public', '--live', 'https://example.test/path?query=1', '--browser']);
  assert.equal(combined.live, 'https://example.test');
  assert.deepEqual(verifySteps(combined), ['node', 'browser', 'live', 'public-build', 'public-check']);
});

test('verify rejects missing and incompatible arguments', () => {
  for (const args of [
    ['--headed'], ['--unknown'], ['--live'], ['--live', 'file:///tmp'],
    ['--live', 'https://user:password@example.test'], ['--browser-only', '--browser'],
    ['--browser-only', '--live', 'https://example.test'], ['--browser-only', '--public'],
  ]) assert.throws(() => parseVerifyArgs(args));
});

test('verify summarizes counts and caps failure details', () => {
  assert.deepEqual(summarizeStep('node', '✖ broken test (1ms)\nℹ tests 9\nℹ pass 8'), {
    passCount: '8/9', failures: ['✖ broken test (1ms)'],
  });
  assert.equal(summarizeStep('node', '# tests 9\n# pass 8').passCount, '8/9');
  assert.deepEqual(summarizeStep('live', 'FAIL /a — private details\nFAIL /b\nFAIL /c\nFAIL /d\n36/40 HTTP checks passed.'), {
    passCount: '36/40', failures: ['FAIL /a', 'FAIL /b', 'FAIL /c'],
  });
  assert.equal(summarizeStep('browser', '', {
    stats: { expected: 5, unexpected: 1, skipped: 0, flaky: 0 },
  }).passCount, '5/6');
  assert.match(summarizeStep('public-build', 'Error: Catalog asset snapshot is missing: /local/path').failures[0],
    /缺少公开构建需要的书城资源/);
});

test('a failing Node command stops every later step and keeps its log', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'verify-failure-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const fakeNpm = join(fixture, 'npm.mjs');
  await writeFile(fakeNpm, 'console.log("not ok 1 simulated failure\\n# tests 1\\n# pass 0"); process.exitCode = 2;');
  const child = spawn(process.execPath, ['scripts/verify.mjs', '--browser', '--live', 'http://127.0.0.1:1', '--public'], {
    env: { ...process.env, npm_execpath: fakeNpm },
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const [exitCode] = await once(child, 'close');
  const evidence = /^证据 (.+)$/m.exec(output)?.[1];
  if (evidence) t.after(() => rm(evidence, { recursive: true, force: true }));
  assert.equal(exitCode, 1, output);
  assert.match(output, /失败 node 0\/1/);
  for (const step of ['browser', 'live', 'public-build', 'public-check']) {
    assert.ok(output.includes(`未运行 ${step}`));
  }
  assert.match(await readFile(join(evidence, 'node.log'), 'utf8'), /simulated failure/);
  await assert.rejects(access(join(evidence, 'browser-server.log')), { code: 'ENOENT' });
});

test('interruption closes the isolated service, removes scratch data and retains evidence', async t => {
  const artifacts = await mkdtemp(join(tmpdir(), 'verify-artifacts-'));
  t.after(() => rm(artifacts, { recursive: true, force: true }));
  const controller = new AbortController();
  let address;
  let scratch;
  await assert.rejects(isolateBrowser(artifacts, controller.signal, async (url, directory) => {
    address = url;
    scratch = directory;
    await access(join(directory, 'data', 'easy2read.sqlite'));
    controller.abort();
    controller.signal.throwIfAborted();
  }), { name: 'AbortError' });
  await assert.rejects(access(scratch), { code: 'ENOENT' });
  await assert.rejects(fetch(address, { signal: AbortSignal.timeout(1000) }));
  await access(join(artifacts, 'browser-server.log'));
});
