import assert from 'node:assert/strict';
import test from 'node:test';
import { createHostedModelGenerator } from '../hosted/model-generator.mjs';

test('hosted manual generation returns a locatable saved item from model JSON', async () => {
  let request;
  const generate = createHostedModelGenerator({
    url: 'https://model.invalid/v1/chat/completions',
    name: 'fake-model',
    apiKey: 'server-only-key',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return Response.json({ choices: [{ message: { content: '{"explanation":"这里指经营中的实际收益。"}' } }] });
    },
  });
  const selection = {
    rangeCfi: 'epubcfi(/6/2!/4/2/1:0,/1:1)',
    quote: '利润',
    sectionIndex: 0,
    chapterLabel: '第一章',
    paragraphCfi: 'epubcfi(/6/2!/4/2/1:0,/1:1)',
  };
  const result = await generate({
    kind: 'manual-supplements',
    payload: {
      selection,
      target: { cfi: selection.rangeCfi, text: '利润' },
      contextText: '店铺收入扣除成本。',
    },
  });
  assert.equal(result.items[0].passage.quote, '利润');
  assert.equal(result.items[0].passage.cfi, selection.rangeCfi);
  assert.equal(result.items[0].explanation, '这里指经营中的实际收益。');
  assert.equal(result.selection.state, 'ready');
  assert.equal(result.selection.items.length, 1);
  assert.match(result.selection.analysisId, /^[a-f0-9]{64}$/);
  assert.match(result.selection.items[0].supplementKey, /^[a-f0-9]{64}$/);
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, 'fake-model');
  assert.equal(request.options.headers.Authorization, 'Bearer server-only-key');
  assert.match(body.messages[0].content, /阅读助手/);
});

test('hosted generator fails closed when credentials or model output are missing', async () => {
  const unavailable = createHostedModelGenerator({ url: '', name: '', apiKey: '' });
  await assert.rejects(unavailable({ kind: 'manual-supplements', payload: {} }), { status: 503 });
  const invalid = createHostedModelGenerator({
    url: 'https://model.invalid', name: 'fake', apiKey: 'key',
    fetchImpl: async () => Response.json({ choices: [{ message: { content: '' } }] }),
  });
  await assert.rejects(invalid({
    kind: 'manual-supplements',
    payload: {
      selection: {
        quote: '词',
        rangeCfi: 'epubcfi(/6/2)',
        paragraphCfi: 'epubcfi(/6/2)',
        sectionIndex: 0,
      },
      target: { cfi: 'epubcfi(/6/2)' },
    },
  }), { status: 502 });
});

test('hosted OpenCode generation sends the required session and client headers', async () => {
  let request;
  const generate = createHostedModelGenerator({
    url: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    name: 'deepseek-v4.1-flash',
    apiKey: 'oc_sk_hosted_key',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return Response.json({ choices: [{ message: { content: '{"explanation":"这里表示实际收益。"}' } }] });
    },
  });
  const selection = {
    rangeCfi: 'epubcfi(/6/2!/4/2/1:0,/1:2)',
    quote: '利润',
    sectionIndex: 0,
    paragraphCfi: 'epubcfi(/6/2!/4/2/1:0)',
  };
  await generate({
    kind: 'manual-supplements',
    userId: 'user-a',
    generationKey: 'generation-a',
    payload: { selection, target: { cfi: selection.rangeCfi, text: '利润' } },
  });
  assert.equal(request.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
  assert.equal(request.options.headers.Authorization, 'Bearer oc_sk_hosted_key');
  assert.equal(request.options.headers['User-Agent'], 'Inkfin/0.1');
  assert.match(request.options.headers['x-opencode-session'], /^ses_[a-f0-9]{32}$/);
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, 'deepseek-v4.1-flash');
  assert.equal(body.reasoning_effort, undefined);
});

test('OpenCode Go guests reserve the capped output for the answer and reject truncated replies', async () => {
  const cfi = 'epubcfi(/6/4!/4/2,/1:0,/1:6)';
  const quote = '故将真事隐去';
  const cases = [
    {
      kind: 'sentence-supplements',
      payload: { targets: [{ id: 'first', cfi, quote }] },
      content: '{"notes":[{"index":0,"explanation":"把真实经历写进虚构故事。"}]}',
    },
    {
      kind: 'manual-supplements',
      payload: { selection: { quote, rangeCfi: cfi, paragraphCfi: cfi, sectionIndex: 1 } },
      content: '{"explanation":"把真实经历写进虚构故事。"}',
    },
    {
      kind: 'fish-chat',
      payload: { quote, message: '为什么要隐去？', history: [], references: [] },
      content: '作者将往事写进了小说。',
    },
  ];
  for (const { kind, payload, content } of cases) {
    let body;
    let finishReason = 'stop';
    const generate = createHostedModelGenerator({
      url: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
      name: 'deepseek-v4.1-flash',
      apiKey: 'server-only-key',
      fetchImpl: async (_url, options) => {
        body = JSON.parse(options.body);
        // With reasoning enabled the provider can exhaust the output budget before answering.
        const choice = body.reasoning_effort === 'none'
          ? { finish_reason: finishReason, message: { content } }
          : { finish_reason: 'length', message: { content: '', reasoning_content: '分析过程' } };
        return Response.json({ choices: [choice] });
      },
    });
    const request = { kind, payload, guest: true };
    await generate(request);
    assert.equal(body.max_tokens, 512);
    assert.equal(body.reasoning_effort, 'none');
    assert.equal(body.thinking, undefined);
    assert.equal(body.safety_check, undefined);
    assert.deepEqual(body.response_format, kind === 'fish-chat' ? undefined : { type: 'json_object' });
    finishReason = 'length';
    await assert.rejects(generate(request), { status: 502, message: '在线模型没有返回完整内容。' });
  }
});

test('guest follow-up sends scoped conversation, caps model output and reports measured usage', async () => {
  let request;
  const generate = createHostedModelGenerator({
    url: 'https://model.invalid/v1/chat/completions',
    name: 'test-model',
    apiKey: 'server-only-key',
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body);
      return Response.json({
        choices: [{ message: { content: '作者将往事写进了小说。' } }],
        usage: { total_tokens: 198 },
      });
    },
  });
  const answer = await generate({
    kind: 'fish-chat', guest: true, bookId: 'book', generationKey: 'conversation',
    payload: {
      message: '为什么要隐去？', quote: '故将真事隐去', contextText: '因曾历过一番梦幻',
      explanation: '引出“甄士隐”', history: [{ role: 'assistant', content: '小说开篇。' }], references: [],
    },
  });
  assert.equal(answer.reply, '作者将往事写进了小说。');
  assert.equal(answer.usageTokens, 198);
  assert.match(answer.answerId, /^[a-f0-9]{64}$/);
  assert.equal(request.max_tokens, 512);
  assert.equal(request.reasoning_effort, undefined);
  assert.match(request.messages[0].content, /阅读伙伴「大鱼」/);
  assert.doesNotMatch(request.messages[0].content, /server-only-key/);
  assert.match(request.messages[1].content, /故将真事隐去/);
  assert.deepEqual(request.messages.slice(-2), [
    { role: 'assistant', content: '小说开篇。' }, { role: 'user', content: '为什么要隐去？' },
  ]);
});

test('guest About chat sends only product guidance, history and the new message to the model', async () => {
  let request;
  const generate = createHostedModelGenerator({
    url: 'https://model.invalid/v1/chat/completions', name: 'test-model', apiKey: 'server-only-key',
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body);
      return Response.json({ choices: [{ message: { content: '从目录选择要读的一回。' } }] });
    },
  });
  await generate({ kind: 'fish-chat', guest: true, payload: {
    scope: 'about-joyfin', message: '怎么返回正文？', contextText: '不可加入的书前内容',
    history: [{ role: 'assistant', content: '我是大鱼。' }],
  } });
  assert.match(request.messages[0].content, /鱼悦读.*大鱼/);
  assert.deepEqual(request.messages.slice(1), [
    { role: 'assistant', content: '我是大鱼。' }, { role: 'user', content: '怎么返回正文？' },
  ]);
  assert.equal(request.max_tokens, 512);
});

test('official DeepSeek guest requests use safety checks and read manually structured responses', async () => {
  let request;
  let refusal;
  const generate = createHostedModelGenerator({
    url: 'https://api.deepseek.com/chat/completions',
    name: 'deepseek-flash',
    apiKey: 'server-only-key',
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body);
      if (refusal === 'input') return Response.json({ error: { message: 'Content Exists Risk' } }, { status: 400 });
      return Response.json({
        choices: [refusal === 'output'
          ? { finish_reason: 'content_filter', message: { content: '' } }
          : { finish_reason: 'stop', message: { content: '说明如下。\n```json\n{"explanation":"作者把亲历的事藏在小说里。"}\n```' } }],
      });
    },
  });
  const cfi = 'epubcfi(/6/4!/4/2,/1:0,/1:6)';
  const selection = { rangeCfi: cfi, paragraphCfi: cfi, quote: '故将真事隐去', sectionIndex: 1 };
  const spec = { kind: 'manual-supplements', guest: true, payload: { selection } };
  const answer = await generate(spec);
  assert.deepEqual(request.safety_check, { level: 'high' });
  assert.deepEqual(request.thinking, { type: 'disabled' });
  assert.equal(request.reasoning_effort, undefined);
  assert.equal(request.max_tokens, 512);
  assert.equal(request.response_format, undefined);
  assert.equal(answer.selection.items[0].explanation, '作者把亲历的事藏在小说里。');
  refusal = 'output';
  await assert.rejects(generate(spec), { status: 422, code: 'guest_model_refusal' });
  refusal = 'input';
  await assert.rejects(generate(spec), { status: 422, code: 'guest_model_refusal' });
});

test('guest sentence generation maps provider note indexes back to original anchors', async () => {
  let request;
  const generate = createHostedModelGenerator({
    url: 'https://api.deepseek.com/chat/completions',
    name: 'deepseek-flash',
    apiKey: 'server-only-key',
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body);
      return Response.json({
        choices: [{ message: { content: '{"notes":[{"index":0,"explanation":"把真实经历藏在虚构情节里。"}]}' } }],
        usage: { total_tokens: 133 },
      });
    },
  });
  const cfi = 'epubcfi(/6/4!/4/2,/1:0,/1:6)';
  const quote = '故将真事隐去';
  const target = { id: 'first', cfi, quote };
  const second = { id: 'second', cfi: 'epubcfi(/6/4!/4/4,/1:0,/1:4)', quote: '此为开卷' };
  const result = await generate({
    kind: 'sentence-supplements', guest: true, bookId: 'book', generationKey: 'page',
    payload: { targets: [target, second] },
  });
  assert.equal(request.max_tokens, 512);
  assert.match(request.messages[1].content, /故将真事隐去/);
  assert.equal(result.usageTokens, 133);
  assert.equal(result.state, 'ready');
  assert.equal(result.sentences[0].id, 'first');
  assert.deepEqual(result.sentences[0].items[0].passage, { anchorId: 0, start: 0, end: 6, quote, cfi });
  assert.equal(result.sentences[0].covered, true);
  assert.equal(result.sentences[1].id, 'second');
  assert.equal(result.sentences[1].state, 'insufficient');
  assert.equal(result.sentences[1].covered, true);
  assert.deepEqual(result.sentences[1].items, []);
});
