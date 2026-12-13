/** @file Runs only Chromium account contracts, leaving Firefox speech scenarios to the main browser suite. */
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  projects: base.projects?.filter(project => project.name === 'chromium'),
  testMatch: 'accounts.spec.ts',
  testIgnore: [],
});
