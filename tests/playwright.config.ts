/**
 * @file Runs browser scenarios against an isolated local server with AI credentials disabled and
 * optional coverage and failure artifacts under artifacts/tests. Firefox also checks desktop audio.
 */

import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = `http://127.0.0.1:${process.env.TEST_API_PORT || '4175'}`;
export default defineConfig({
  outputDir: resolve(root, process.env.TEST_RESULTS_DIR || 'artifacts/tests/web'),
  testDir: './web', fullyParallel: false, workers: 1, timeout: 45000,
  testIgnore: 'accounts.spec.ts',
  globalTeardown: process.env.TEST_COVERAGE_DIR ? resolve(root, 'scripts/test-coverage/flush.ts') : undefined,
  expect: { timeout: 7000 },
  use: { baseURL: origin, viewport: { width: 1180, height: 900 }, screenshot: 'only-on-failure', trace: 'retain-on-failure', serviceWorkers: 'allow' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', testMatch: 'speech.spec.ts', use: { browserName: 'firefox' } },
  ],
  webServer: { command: 'node --import tsx scripts/test-server.ts', cwd: root, url: origin + '/api/ready', timeout: 30000, reuseExistingServer: false },
});
