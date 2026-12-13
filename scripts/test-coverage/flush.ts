/** @file Requests a final server coverage snapshot before Playwright tears down its web server. */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

/** Wait for atomic publication because Windows process termination can bypass Node exit hooks. */
export default async function flush() {
  const directory = process.env.TEST_COVERAGE_DIR!;
  await writeFile(join(directory, 'flush'), '');
  for (let i = 0; i < 100; i++) {
    if (existsSync(join(directory, 'server.json'))) return;
    await setTimeout(100);
  }
  throw new Error('Timed out collecting API and worker coverage.');
}
