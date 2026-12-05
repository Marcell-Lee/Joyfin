import { defineConfig } from '@playwright/test';
import { join } from 'node:path';

const baseURL = process.env.EASY2READ_VERIFY_URL;
const artifacts = process.env.EASY2READ_VERIFY_ARTIFACTS;

if (!baseURL || !artifacts) {
  throw new Error('请用 npm run verify -- --browser-only 启动隔离浏览器回归。');
}

export default defineConfig({
  testDir: './browser-tests',
  outputDir: join(artifacts, 'browser'),
  reporter: [['line'], ['json', { outputFile: join(artifacts, 'browser-results.json') }]],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL,
    browserName: 'chromium',
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } },
    {
      name: 'mobile',
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
  ],
});
