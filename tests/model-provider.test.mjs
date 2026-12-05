import assert from 'node:assert/strict';
import test from 'node:test';
import {
  modelHeaders,
  openCodeSessionId,
  responsesEndpoint,
} from '../model-provider.mjs';

test('OpenCode responses, session IDs and client headers are isolated per conversation', () => {
  const chat = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
  assert.equal(
    responsesEndpoint(chat),
    'https://opencode.ai/inference/go/openai/v1/responses',
  );
  const first = modelHeaders({ url: chat, apiKey: 'key', sessionKey: 'book-a:run-1' });
  const second = modelHeaders({ url: chat, apiKey: 'key', sessionKey: 'book-b:run-2' });
  assert.equal(first.Authorization, 'Bearer key');
  assert.equal(first['User-Agent'], 'Inkfin/0.1');
  assert.match(first['x-opencode-session'], /^ses_[a-f0-9]{32}$/);
  assert.notEqual(first['x-opencode-session'], second['x-opencode-session']);
  assert.equal(first['x-opencode-session'], openCodeSessionId('book-a:run-1'));
});

test('non-OpenCode providers do not receive OpenCode session headers', () => {
  const headers = modelHeaders({
    url: 'https://example.com/v1/chat/completions',
    apiKey: 'key',
    sessionKey: 'run',
  });
  assert.equal(headers['x-opencode-session'], undefined);
  assert.equal(responsesEndpoint('https://example.com/v1/chat/completions'), null);
});
