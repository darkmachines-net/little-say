/** @file Runs Little Lab offline in Chromium and keeps per-test data and screenshots in ignored artifacts. */
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'lab.spec.ts',
  workers: 1,
  timeout: 45000,
  outputDir: '../../artifacts/tests/lab',
  use: { viewport: { width: 1440, height: 970 }, screenshot: 'only-on-failure' },
});
