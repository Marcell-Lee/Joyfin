import { defineConfig } from '@playwright/test';

// Exercise the WebKit IndexedDB path separately from the main Chromium suite.
export default defineConfig({
  testDir: './browser-tests',
  testMatch: 'mobile-install.spec.mjs',
  outputDir: 'artifacts/webkit',
  timeout: 45_000,
  expect: { timeout: 8_000 },
  projects: [{
    name: 'mobile',
    use: {
      browserName: 'webkit', viewport: { width: 390, height: 844 },
      isMobile: true, hasTouch: true, screenshot: 'only-on-failure',
    },
  }],
});
