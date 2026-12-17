/** @file Reuses the shared browser configuration for account tests against isolated PostgreSQL and Auth. */
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  outputDir: process.env.TEST_RESULTS_DIR ? base.outputDir : fileURLToPath(new URL('../artifacts/tests/accounts', import.meta.url)),
  testMatch: 'accounts.spec.ts',
  testIgnore: [],
});
