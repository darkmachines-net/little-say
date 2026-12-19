/** @file Runs Chromium account tests against isolated services, leaving Firefox speech to the main browser suite. */
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  projects: base.projects?.filter(project => project.name === 'chromium'),
  outputDir: process.env.TEST_RESULTS_DIR ? base.outputDir : fileURLToPath(new URL('../artifacts/tests/accounts', import.meta.url)),
  testMatch: 'accounts.spec.ts',
  testIgnore: [],
});
