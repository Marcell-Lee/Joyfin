import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('AI admin only exposes the LLM call list and always loads the call tree', async () => {
  const [html, script, css] = await Promise.all([
    read('../app/ai-admin.html'),
    read('../app/ai-admin.js'),
    read('../app/ai-admin.css'),
  ]);

  assert.match(html, /<h1 id="runs-title"[^>]*>LLM 调用<\/h1>/);
  assert.match(html, /aria-label="模型调用分页"/);
  assert.match(html, /<select name="strategy">\s*<option value="">全部策略<\/option>/);
  assert.match(html, /<option value="page-sentence-coverage">当前页句级<\/option>/);
  assert.doesNotMatch(html, /list-mode|cache-filter|片段与后台任务/);
  for (const status of ['insufficient', 'idle', 'unconfigured']) {
    assert.doesNotMatch(html, new RegExp(`<option value="${status}">`));
  }

  assert.match(script, /query\.set\('tree', '1'\)/);
  assert.match(script, /get\('\/api\/ai-calls\?' \+ query\)/);
  assert.match(script, /traceUrl\(id, spanId\)/);
  assert.doesNotMatch(script, /listMode|list-mode|cache-filter|片段与后台任务/);

  assert.doesNotMatch(css, /\.list-mode/);
});

test('AI admin exposes a local user feedback view', async () => {
  const [html, script] = await Promise.all([
    read('../app/ai-admin.html'),
    read('../app/ai-admin.js'),
  ]);
  assert.match(html, /id="tab-feedback"[^>]*>用户反馈<\/button>/);
  assert.match(html, /<section id="feedback-view"[\s\S]*?<h1 id="feedback-title"/);
  assert.match(html, /id="feedback-list"/);
  assert.match(script, /fetch\('\/api\/app-feedback'/);
  assert.match(script, /function setAdminView\(name, focus = true\)/);
  assert.match(script, /function showCallsView\(\)[\s\S]*?\$\('feedback-view'\)\.hidden = true/);
  assert.match(script, /async function navigate\([^)]*\) \{\s*if \(adminView !== 'calls'\) showCallsView\(\)/);
  assert.match(script, /item\.contact/);
});

test('AI admin exposes a separate reader failure view with a stable link', async () => {
  const [html, script] = await Promise.all([read('../app/ai-admin.html'), read('../app/ai-admin.js')]);
  assert.match(html, /id="tab-reader-failures"[^>]*>阅读故障<\/button>/);
  assert.match(html, /id="reader-failures-view" aria-labelledby="reader-failures-title" hidden/);
  assert.match(html, /id="reader-failures-status"[^>]*role="status"/);
  assert.match(script, /fetch\('\/api\/reader-failures'/);
  assert.match(script, /query.get\('view'\) === 'reader-failures'/);
});

test('AI admin keeps the visible call list current after completed batches', async () => {
  const script = await read('../app/ai-admin.js');
  const scheduleSource = script.slice(
    script.indexOf('function schedulePoll()'),
    script.indexOf('async function navigate('),
  );
  const scheduled = [];
  const context = {
    document: { hidden: false },
    adminView: 'calls',
    runId: null,
    run: null,
    list: { runs: [{ status: 'ready' }] },
    pollTimer: null,
    clearTimeout() {},
    setTimeout(callback, delay) { scheduled.push({ callback, delay }); return scheduled.length; },
    awaitingClientReport: () => false,
    loadList() {},
    loadDetail() {},
  };

  runInNewContext(scheduleSource, context);
  context.schedulePoll();
  assert.equal(scheduled.at(-1).delay, 5000);
  assert.equal(scheduled.at(-1).callback, context.loadList);

  context.list.runs = [{ status: 'running' }];
  context.schedulePoll();
  assert.equal(scheduled.at(-1).delay, 2000);
  assert.equal(scheduled.at(-1).callback, context.loadList);

  context.runId = 'completed';
  context.run = { status: 'ready' };
  context.schedulePoll();
  assert.equal(scheduled.length, 2);
  assert.match(script, /visibilitychange[\s\S]*document\.hidden[\s\S]*else void loadList\(\)/);
});
