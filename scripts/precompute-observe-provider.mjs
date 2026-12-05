import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { isOpenCodeGoEndpoint } from '../model-provider.mjs';

const log = process.env.EASY2READ_PRECOMPUTE_PROVIDER_LOG;
if (log) {
  const interval = Number(process.env.EASY2READ_PRECOMPUTE_PROVIDER_INTERVAL_MS ?? 3300);
  if (!Number.isSafeInteger(interval) || interval < 0) throw new Error('Invalid isolated model request interval');
  const originalFetch = globalThis.fetch;
  let nextStart = 0;
  let notBefore = 0;
  let gate = Promise.resolve();
  globalThis.fetch = async (url, options) => {
    if (!isOpenCodeGoEndpoint(url) || options?.method !== 'POST') return originalFetch(url, options);
    const scheduled = gate.then(async () => {
      for (let wait; (wait = Math.max(nextStart, notBefore) - Date.now()) > 0;) {
        await delay(wait, undefined, { signal: options.signal });
      }
      nextStart = Date.now() + interval;
    });
    gate = scheduled.catch(() => {});
    await scheduled;
    const at = new Date().toISOString();
    let status = null;
    try {
      const response = await originalFetch(url, options);
      status = response.status;
      if (status === 429) {
        const value = response.headers.get('retry-after');
        const seconds = Number(value);
        const date = Date.parse(value);
        const wait = value && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000
          : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 60_000;
        notBefore = Math.max(notBefore, Date.now() + wait + 1000);
      }
      return response;
    } finally {
      await appendFile(log, JSON.stringify({ at, status }) + '\n', { mode: 0o600 }).catch(() => {});
    }
  };
}
