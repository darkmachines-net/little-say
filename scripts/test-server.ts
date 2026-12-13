/** @file Seeds isolated browser fixtures and starts the bundled API and worker with optional V8 coverage. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testDatabase } from '../apps/server/test/postgres-fixture';
import { seedStarterSpeech } from '../apps/server/src/seed-speech';
import { FileObjects } from '../apps/server/src/hosting/storage';
import { collectServer } from './test-coverage/server';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')) throw new Error('Browser tests require the owned loopback Auth emulator.');
const fixture = await testDatabase();
const port = process.env.TEST_API_PORT || '4175';
const build = process.env.TEST_COVERAGE_DIR ? 'coverage' : 'dist';
Object.assign(process.env, {
  ...process.env, NODE_ENV: 'test', PGHOST: fixture.config.host, PGPORT: String(fixture.config.port), PGDATABASE: fixture.config.database,
  PGUSER: fixture.config.user, PGPASSWORD: String(fixture.config.password), PGOPTIONS: fixture.config.options,
  PORT: port, HOST: '127.0.0.1', WEB_ROOT: resolve('apps/mobile', build), ALLOWED_ORIGINS: 'http://127.0.0.1:' + port,
  AAC_OPENAI_KEY: '', OPENAI_API_KEY: '',
  FIREBASE_PROJECT_ID: 'demo-little-say', FIREBASE_API_KEY: 'demo-key', FIREBASE_APP_ID: 'demo-app', FIREBASE_AUTH_PROVIDERS: 'password',
  FIREBASE_AUTH_EMULATOR_URL: 'http://' + process.env.FIREBASE_AUTH_EMULATOR_HOST,
});
if (!process.env.MEDIA_DIRECTORY) throw new Error('Browser tests require an isolated media directory.');
await seedStarterSpeech(fixture.pool, new FileObjects(process.env.MEDIA_DIRECTORY));
if (process.env.TEST_COVERAGE_DIR) await collectServer(process.env.TEST_COVERAGE_DIR);
await import(pathToFileURL(resolve('apps/server', build, 'index.js')).href);
await import(pathToFileURL(resolve('apps/server', build, 'worker.js')).href);
let closing = false;
async function stop(code: number) { if (closing) return; closing = true; await fixture.close(); process.exitCode = code; }
process.once('SIGTERM', () => { void stop(0); });
process.once('SIGINT', () => { void stop(0); });
