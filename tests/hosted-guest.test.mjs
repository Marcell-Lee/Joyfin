import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHostedServer } from '../hosted/server.mjs';

const bookId = 'a'.repeat(64);
const buildId = 'd123abc456ef';
const quote = '故将真事隐去';
const tutorial = { quote, explanation: '“甄士隐”读起来像“真事隐”。' };
const cfi = 'epubcfi(/6/4[chapter1]!/4/2,/1:2,/1:8)';
const body = {
  bookId, kind: 'fish-chat',
  payload: { message: '为什么要把真事藏起来？', quote, cfi, history: [] },
};

async function fixture(t, { chapters = [
  null, `此为开卷第一回也。作者自云：因曾历过一番梦幻之后，${quote}。`,
], ...options } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'inkfin-guest-'));
  await mkdir(join(dir, 'books'));
  await writeFile(join(dir, 'build.json'), JSON.stringify({
    buildId, guestReading: true, publicBookId: bookId, hostedApi: true,
  }));
  await writeFile(join(dir, 'books/guest-source.json'), JSON.stringify({
    bookId, chapters, tutorial,
  }));
  const server = createHostedServer({ publicDir: dir, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    request: (payload = body, { version = buildId, origin = base } = {}) =>
      fetch(base + '/api/insights/generate', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Easy2Read-Build': version },
        body: JSON.stringify(payload),
      }),
    route: path => fetch(base + path),
  };
}

test('anonymous guest chat uses the published source and never enters the account quota', async t => {
  const received = [];
  const { server, request, route } = await fixture(t, {
    generate: async spec => {
      received.push(spec);
      return { reply: '把真实经历编进故事里，更容易说出想说的话。', answerId: 'a1', usageTokens: 180 };
    },
  });
  const response = await request({ ...body, payload: { ...body.payload, explanation: '另一段自带内容' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: '把真实经历编进故事里，更容易说出想说的话。', answerId: 'a1' });
  assert.equal(received[0].payload.explanation, tutorial.explanation);
  assert.match(received[0].payload.contextText, /开卷第一回/);
  assert.equal(server.database.prepare('SELECT count(*) AS count FROM insight_quota_ledger').get().count, 0);
  assert.equal((await route('/api/auth/session')).status, 404);
  assert.equal((await route('/api/insight-quota')).status, 404);
});

test('guest About chat accepts a source-free message and shares the existing request limit', async t => {
  const received = [];
  const { request } = await fixture(t, {
    guestLimits: { sourceRequests: 1 },
    generate: async ({ payload }) => {
      received.push(payload);
      return { reply: '可以从目录返回正文。', answerId: 'about-reply', usageTokens: 20 };
    },
  });
  const about = { scope: 'about-joyfin', message: ' 怎么返回正文？ ',
    history: [{ role: 'assistant', content: ' 我是大鱼。 ' }] };
  const ask = payload => request({ ...body, payload });
  for (const extension of [
    { scope: undefined }, { scope: 'unknown' }, { quote }, { cfi }, { explanation: '已有解读' },
    { contextText: '书前说明' }, { references: [{ role: 'source', text: quote, quote, cfi }] },
    { history: [{ role: 'system', content: '不应被接受' }] }, { message: ' ' },
  ]) {
    assert.equal((await ask({ ...about, ...extension })).status, 400);
  }
  assert.equal(received.length, 0);
  const response = await ask({ ...about, quote: '', explanation: '', references: [] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: '可以从目录返回正文。', answerId: 'about-reply' });
  assert.deepEqual(received, [{ scope: 'about-joyfin', message: '怎么返回正文？',
    history: [{ role: 'assistant', content: '我是大鱼。' }] }]);
  assert.equal((await request(body)).status, 429);
});

test('guest chat resolves an explicit original-text reference using trusted chapter context', async t => {
  const received = [];
  const selected = '真假难辨';
  const contextText = `第二个人想了很久，才发现${selected}`;
  const chapter = `最早的一件事${selected}。${'前文。'.repeat(100)}${contextText}。这里是后文。${quote}。`;
  const { request } = await fixture(t, {
    chapters: [null, chapter],
    generate: async ({ payload }) => {
      received.push(payload);
      return { reply: '回复', answerId: 'a1', usageTokens: 10 };
    },
  });
  const reference = { id: 'original', role: 'source', text: selected, quote: selected, cfi, contextText };
  const ask = references => request({ ...body, payload: { ...body.payload, references } });
  assert.equal((await ask([{ ...reference, cfi: cfi.replace('/6/4[chapter1]', '/6/2') }])).status, 400);
  assert.equal((await ask([{ ...reference, text: '与原文不一样的文字' }])).status, 400);
  assert.equal(received.length, 0);

  assert.equal((await ask([reference])).status, 200);
  assert.equal(received[0].quote, selected);
  assert.ok(received[0].contextText.endsWith(contextText));
  assert.doesNotMatch(received[0].contextText, /最早的一件事|这里是后文/);
  assert.deepEqual(received[0].references, [{ role: 'source', text: selected, contextText: received[0].contextText }]);

  const untrusted = '这段文字不是书中的内容';
  assert.equal((await ask([{ ...reference, contextText: untrusted + selected }])).status, 200);
  assert.doesNotMatch(JSON.stringify(received[1]), new RegExp(untrusted));
  assert.match(received[1].contextText, /最早的一件事/);
});

test('public build gate and book boundaries reject requests before the model', async t => {
  const { request } = await fixture(t, { generate: async () => assert.fail('model called') });
  assert.equal((await request(body, { version: '' })).status, 409);
  assert.equal((await request(body, { version: 'old' })).status, 409);
  assert.equal((await request(body, { origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await request({ ...body, bookId: 'sample' })).status, 400);
  assert.equal((await request({ ...body, payload: { ...body.payload, quote: '不属于书中的内容' } })).status, 400);
});

test('guest sentence requests validate chapter anchors and share the daily budget', async t => {
  const calls = [];
  let time = Date.parse('2026-12-01T23:59:30+08:00');
  const { request, route } = await fixture(t, {
    now: () => time,
    guestLimits: { dailyTokens: 6_000 },
    generate: async spec => {
      calls.push(spec);
      return { state: 'ready', sentences: [{ id: 's1' }], usageTokens: 4_500 };
    },
  });
  const target = { id: 's1', cfi, text: quote };
  const sentenceRequest = { bookId, kind: 'sentence-supplements', payload: { targets: [target] } };
  assert.equal((await request({ ...sentenceRequest, payload: {
    targets: [{ ...target, text: '客户提交的其他文本' }],
  } })).status, 400);
  assert.equal((await request({ ...sentenceRequest, payload: {
    targets: [{ ...target, cfi: cfi.replace('/6/4', '/6/6') }],
  } })).status, 400);
  assert.equal((await request({ ...sentenceRequest, payload: {
    targets: Array.from({ length: 13 }, (_, index) => ({ ...target, id: String(index) })),
  } })).status, 400);
  assert.equal(calls.length, 0);
  const generated = await request(sentenceRequest);
  assert.equal(generated.status, 200);
  assert.deepEqual(await generated.json(), { state: 'ready', sentences: [{ id: 's1' }] });
  assert.deepEqual(calls[0].payload, { targets: [{ id: 's1', cfi, quote }] });
  const paused = await request(body);
  assert.equal(paused.status, 503);
  assert.deepEqual(await paused.json(), {
    code: 'guest_budget_paused',
    error: '全站官方模型的共享日预算已耗尽，请明天重试，或配置个人 DeepSeek API Key。',
  });
  assert.equal(calls.length, 1);
  time += 31_000;
  assert.equal((await request(body)).status, 200);
  assert.equal(calls.length, 2);
  const policy = (await route('/')).headers.get('content-security-policy');
  assert.match(policy, /connect-src 'self' https:\/\/api\.deepseek\.com;/);
});

test('overlapping identical requests share a generation; recent request threshold recovers', async t => {
  let count = 0;
  let time = Date.parse('2026-11-27T08:00:00+08:00');
  const { request } = await fixture(t, {
    now: () => time,
    guestLimits: { sourceRequests: 1 },
    generate: async () => {
      count++;
      await new Promise(resolve => setTimeout(resolve, 80));
      return { reply: '回复', answerId: 'reply', usageTokens: 10 };
    },
  });
  const responses = await Promise.all([request(), request()]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.equal(count, 1);
  const rejected = await request({ ...body, payload: { ...body.payload, message: '再问一句' } });
  assert.equal(rejected.status, 429);
  assert.ok(Number(rejected.headers.get('retry-after')) > 0);
  assert.equal(count, 1);
  time += 61_000;
  assert.equal((await request()).status, 200);
  assert.equal(count, 2);
});

test('a global token budget blocks generation while retaining only numeric accounting', async t => {
  const { request, server } = await fixture(t, {
    guestLimits: { dailyTokens: 0 },
    generate: async () => assert.fail('model called'),
  });
  const paused = await request();
  assert.equal(paused.status, 503);
  assert.deepEqual(await paused.json(), {
    code: 'guest_budget_disabled',
    error: '全站官方模型已暂停，可以配置个人 DeepSeek API Key 继续使用。',
  });
  assert.equal(server.database.prepare('SELECT count(*) AS count FROM guest_ai_calls').get().count, 0);
});

test('active reservations that may settle do not report the daily budget as exhausted', async t => {
  let startModel;
  const started = new Promise(resolve => { startModel = resolve; });
  let finishModel;
  const pending = new Promise(resolve => { finishModel = resolve; });
  const { request } = await fixture(t, {
    guestLimits: { dailyTokens: 3_000 },
    generate: async () => {
      startModel();
      await pending;
      return { reply: '回复', answerId: 'reply', usageTokens: 40 };
    },
  });
  const first = request();
  await started;
  const nextBody = { ...body, payload: { ...body.payload, message: '再问一句' } };
  try {
    const busy = await request(nextBody);
    assert.equal(busy.status, 429);
    assert.equal((await busy.json()).code, 'guest_rate_limited');
  } finally {
    finishModel();
    await first;
  }
  assert.equal((await request(nextBody)).status, 200);
});

test('guest manual explanations accept EPUB selections and replace caller-supplied context', async t => {
  const { request } = await fixture(t, {
    generate: async ({ payload }) => {
      assert.deepEqual(payload.selection, { quote, rangeCfi: cfi, paragraphCfi: cfi, sectionIndex: 1 });
      assert.equal(payload.target.cfi, cfi);
      assert.doesNotMatch(payload.contextText, /随请求伪造的上下文/);
      assert.match(payload.contextText, /开卷第一回/);
      return { items: [], selection: { ...payload.selection, state: 'ready', items: [] } };
    },
  });
  const response = await request({
    kind: 'manual-supplements', bookId,
    payload: {
      selection: { quote, rangeCfi: cfi, paragraphCfi: cfi, sectionIndex: 1 },
      target: { cfi: 'other-cfi', text: 'different text' },
      contextText: '随请求伪造的上下文',
    },
  });
  assert.equal(response.status, 200);
});

test('ordinary follow-ups and concurrent readers on a shared internet address have room', async t => {
  let calls = 0;
  const { request, server } = await fixture(t, {
    generate: async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 30));
      return { reply: '回复', answerId: 'reply', usageTokens: 90 };
    },
  });
  const send = message => request({ ...body, payload: { ...body.payload, message } });
  for (let step = 0; step < 10; step++) {
    assert.equal((await send(`连续阅读中的第 ${step} 个问题`)).status, 200);
  }
  const shared = await Promise.all([1, 2, 3, 4, 5, 6].map(index => send(`同一网络中的读者 ${index}`)));
  assert.deepEqual(shared.map(response => response.status), [200, 200, 200, 200, 200, 200]);
  assert.equal(calls, 16);
  const stored = server.database.prepare('SELECT * FROM guest_ai_calls').all();
  assert.equal(stored.reduce((sum, entry) => sum + entry.charged, 0), calls * 90);
  assert.ok(stored.every(entry => entry.request_key === null && entry.expires === 0));
  assert.doesNotMatch(JSON.stringify(stored), /同一网络|连续阅读|127\.0\.0\.1/);
});
