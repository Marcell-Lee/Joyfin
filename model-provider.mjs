import { createHash } from 'node:crypto';

export const openCodeGoInferenceRoot = 'https://opencode.ai/inference/go';
export const openCodeGoModelEndpoint = `${openCodeGoInferenceRoot}/openai/v1/chat/completions`;
export const openCodeGoModelName = 'deepseek-v4.1-flash';

export function isDeepSeekEndpoint(value) {
  return URL.parse(value)?.hostname === 'api.deepseek.com';
}

export function isOpenCodeGoEndpoint(value) {
  const endpoint = URL.parse(value);
  return endpoint?.hostname === 'opencode.ai' && endpoint.pathname.startsWith('/inference/go/');
}

export function responsesEndpoint(value) {
  if (isDeepSeekEndpoint(value)) {
    const endpoint = new URL(value);
    endpoint.pathname = '/responses';
    endpoint.search = '';
    endpoint.hash = '';
    return endpoint.href;
  }
  if (!isOpenCodeGoEndpoint(value)) return null;
  const endpoint = new URL(value);
  endpoint.pathname = '/inference/go/openai/v1/responses';
  endpoint.search = '';
  endpoint.hash = '';
  return endpoint.href;
}

export function sameModelCredentialEndpoint(previous, next) {
  if (previous.href === next.href) return true;
  if (previous.origin !== next.origin || previous.search || next.search ||
      previous.username || previous.password || previous.hash || next.username || next.password || next.hash) return false;
  const paths = {
    'https://api.deepseek.com': ['/chat/completions', '/responses'],
    'https://opencode.ai': ['/inference/go/openai/v1/chat/completions', '/inference/go/openai/v1/responses'],
  }[next.origin];
  return Boolean(paths?.includes(previous.pathname) && paths.includes(next.pathname));
}

export function openCodeSessionId(key) {
  const digest = createHash('sha256').update(`inkfin:${key}`).digest('hex').slice(0, 32);
  return `ses_${digest}`;
}

export function modelHeaders({ url, apiKey = '', sessionKey = 'connection' }) {
  return {
    'Content-Type': 'application/json',
    'User-Agent': 'Inkfin/0.1',
    ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
    ...(isOpenCodeGoEndpoint(url) && { 'x-opencode-session': openCodeSessionId(sessionKey) }),
  };
}
