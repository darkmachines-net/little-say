/** @file Runs only the isolated local playground in Chromium, without account or Docker services. */
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'lab.spec.ts',
  workers: 1,
  timeout: 45000,
  outputDir: '../../test-results/lab',
  use: { viewport: { width: 1440, height: 970 }, screenshot: 'only-on-failure' },
});
