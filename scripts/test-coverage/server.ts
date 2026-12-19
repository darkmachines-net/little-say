/** @file Collects precise V8 counters for the bundled API and worker inside Playwright's server process. */
import { watchFile, unwatchFile } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Start before importing the server bundles and flush on request before Playwright kills the process. */
export async function collectServer(directory: string) {
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const request = join(directory, 'flush');
  const prefix = pathToFileURL(resolve('apps/server/coverage') + sep).href;
  watchFile(request, { interval: 100 }, async stat => {
    if (!stat.isFile()) return;
    unwatchFile(request);
    const { result } = await session.post('Profiler.takePreciseCoverage');
    session.disconnect();
    const bundles = result.filter(script => script.url.startsWith(prefix) && script.url.endsWith('.js'));
    await writeFile(join(directory, 'server.tmp'), JSON.stringify(bundles));
    await rename(join(directory, 'server.tmp'), join(directory, 'server.json'));
  });
}
