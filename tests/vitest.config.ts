/** @file Selects unit tests across the workspace, using globs relative to the repository root. */

import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['packages/**/*.test.ts', 'apps/server/**/*.test.ts', 'apps/mobile/src/**/*.test.ts', 'scripts/**/*.test.ts'], exclude: ['**/*.integration.test.ts'], testTimeout: 10000 } });
