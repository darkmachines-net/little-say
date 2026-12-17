/** @file Selects server integration tests from the repository root for a disposable PostgreSQL database. */
import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['apps/server/test/**/*.integration.test.ts'], testTimeout: 20000, hookTimeout: 20000, fileParallelism: false } });
