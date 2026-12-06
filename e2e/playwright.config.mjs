import { defineConfig } from '@playwright/test';

// Browser tests for the web UI. They run against small harness pages in
// harness/ (real components, no Go server, no login), served by serve.mjs.
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${process.env.PORT || 4173}`,
    viewport: { width: 1400, height: 500 },
    serviceWorkers: 'block',
  },
  globalSetup: './globalSetup.mjs',
});
