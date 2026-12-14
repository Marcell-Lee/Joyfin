import assert from 'node:assert/strict';
import test from 'node:test';
import { generateGuestModel } from '../app/guest-model.js';

test('personal DeepSeek chat includes the selected original and context as reference material', async () => {
  let messages;
  const reference = {
    id: 'original', role: 'source', text: '真假难辨', quote: '真假难辨',
    cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:4)', contextText: '他想了很久，才发现真假难辨。',
  };
  const payload = {
    message: '为什么这样说？', references: [reference], quote: '不相干的原文',
    history: [{ role: 'user', content: '前一个问题' }, { role: 'assistant', content: '前一个回答' }],
  };
  const result = await generateGuestModel('fish-chat', payload, { key: 'fake-key' }, {
    fetchImpl: async (_url, request) => {
      ({ messages } = JSON.parse(request.body));
      return Response.json({ choices: [{ message: { content: '这里是在交代前因。' }, finish_reason: 'stop' }] });
    },
  });
  assert.equal(result.reply, '这里是在交代前因。');
  assert.deepEqual(JSON.parse(messages[1].content), { references: [{
    role: 'source', text: reference.text, quote: reference.quote, contextText: reference.contextText,
  }] });
  assert.deepEqual(messages.slice(2), [...payload.history, { role: 'user', content: payload.message }]);
});

test('hosted model ignores installed-only endpoint and model overrides', async () => {
  const request = { key: 'fake', url: 'https://example.org/chat/completions', name: 'custom' };
  await generateGuestModel('fish-chat', { message: '测试' }, request, {
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.deepseek.com/chat/completions');
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'deepseek-flash');
      assert.deepEqual(body.thinking, { type: 'disabled' });
      return Response.json({ choices: [{ message: { content: '可以' } }] });
    },
  });
});
