/** @file Runs isolated database and Auth tests serially and measures both server and shared core execution. */
import { defineConfig } from 'vitest/config';
import unit from './vitest.config.ts';

export default defineConfig({
  test: {
    include: ['apps/server/test/**/*.integration.test.ts'],
    testTimeout: 20000,
    hookTimeout: 20000,
    fileParallelism: false,
    coverage: {
      ...unit.test?.coverage,
      include: ['apps/server/src/**/*.ts', 'packages/core/src/**/*.ts'],
      reportsDirectory: 'artifacts/coverage/integration',
    },
  },
});
