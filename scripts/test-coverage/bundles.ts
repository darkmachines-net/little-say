/** @file Remaps Playwright's V8 ranges through Expo section maps and tsup maps to original source statements. */
import { readFileSync, readdirSync } from 'node:fs';
import type { Profiler } from 'node:inspector';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { mergeScriptCovs } from '@bcoe/v8-coverage';
import { AnyMap, encodedMap } from '@jridgewell/trace-mapping';
import { convert } from 'ast-v8-to-istanbul';
import { parseAstAsync } from 'vite';
import { addHits, sourcePath, type Inventory } from './lines';

/** Resolve Metro's project-root paths separately from esbuild's bundle-relative paths. */
export function bundleMap(filename: string, json: string, metro: boolean) {
  const map = encodedMap(AnyMap(JSON.parse(json)));
  return {
    ...map,
    sources: map.sources.map(source => metro
      ? resolve((source ?? '').replace(/^\//, ''))
      : resolve(dirname(filename), source ?? '')),
  };
}

function readSamples(root: string) {
  const batches = new Map<string, Profiler.ScriptCoverage[]>();
  const runs: string[][] = [];
  for (const run of readdirSync(root)) {
    const dir = join(root, run);
    runs.push(JSON.parse(readFileSync(join(dir, 'passed.json'), 'utf8')));
    const files = readdirSync(dir).filter(name => name.endsWith('.json.gz'));
    if (!files.length) throw new Error(`No Chromium samples in ${run}`);
    let expoScripts = 0;
    for (const name of ['server.json', ...files]) {
      const data = readFileSync(join(dir, name));
      const server = name === 'server.json';
      const scripts: Profiler.ScriptCoverage[] = JSON.parse((server ? data : gunzipSync(data)).toString());
      if (server && !['index.js', 'worker.js'].every(file => scripts.some(s => s.url.endsWith('/' + file)))) {
        throw new Error(`Missing API or worker coverage in ${run}`);
      }
      if (!server) expoScripts += scripts.length;
      for (const script of scripts) {
        const filename = server
          ? resolve('apps/server/coverage', basename(fileURLToPath(script.url)))
          : resolve('apps/mobile/coverage/_expo/static/js/web', basename(new URL(script.url).pathname));
        script.url = pathToFileURL(filename).href;
        // Bound memory across repeated visits and reloads before parsing each bundle just once.
        const batch = batches.get(filename) ?? [];
        batch.push(script);
        batches.set(filename, batch.length >= 10 ? [mergeScriptCovs(batch)] : batch);
      }
    }
    if (!expoScripts) throw new Error(`No Expo scripts recorded in ${run}`);
  }
  return { runs, batches };
}

/** Reject out-of-date builds before attributing browser or server execution to the checked-out code. */
export async function addBrowserRuns(inventory: Inventory, root: string) {
  const { runs, batches } = readSamples(root);
  for (const [filename, batch] of batches) {
    const metro = filename.startsWith(resolve('apps/mobile/coverage'));
    const sourceMap = bundleMap(filename, readFileSync(filename + '.map', 'utf8'), metro);
    let authored = false;
    for (const [i, source] of sourceMap.sources.entries()) {
      if (!inventory.has(sourcePath(source))) continue;
      authored = true;
      const mapped = sourceMap.sourcesContent?.[i]?.replaceAll('\r\n', '\n');
      if (mapped !== readFileSync(source, 'utf8').replaceAll('\r\n', '\n')) {
        throw new Error(`Source map differs from ${source}. Rebuild and rerun coverage.`);
      }
    }
    if (!authored) continue;
    const code = readFileSync(filename, 'utf8');
    const coverage = mergeScriptCovs(batch);
    if (coverage.functions[0].ranges[0].endOffset !== code.length) throw new Error(`Stale coverage for ${filename}`);
    const counters = await convert({ code, coverage, sourceMap, ast: parseAstAsync(code) });
    addHits(inventory, counters, metro ? 'chromium' : 'server');
  }
  return runs;
}
