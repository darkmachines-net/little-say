/** @file Checks cross-run line attribution, indexed Expo maps, relative server paths and untouched platform siblings. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { convert } from 'ast-v8-to-istanbul';
import { parseAst } from 'vite';
import { expect, it } from 'vitest';
import { bundleMap } from './bundles';
import { addHits, summarize, type Inventory } from './lines';

function counters(file: string, ...hits: [number, number][]) {
  return { [file]: {
    statementMap: Object.fromEntries(hits.map(([line], i) => [i, { start: { line } }])),
    s: Object.fromEntries(hits.map(([, count], i) => [i, count])),
  } };
}

it('unions overlapping statements and suites once without adding generated lines to the denominator', () => {
  const inventory: Inventory = new Map();
  const file = 'apps/server/src/app.ts';
  addHits(inventory, counters(resolve(file), [2, 1], [2, 0], [3, 0], [5, 0], [7, 0]), 'unit');
  addHits(inventory, counters(file, [2, 1], [3, 1]), 'integration');
  addHits(inventory, counters(file, [3, 2], [5, 1], [6, 1]), 'server');
  addHits(inventory, counters('node_modules/other.ts', [1, 1]), 'chromium');
  expect([...inventory.keys()]).toEqual([file]);
  expect(summarize(inventory.get(file)!)).toEqual({
    total: 4, covered: 3, unit: 1, integration: 2, server: 2, chromium: 0, playwrightOnly: 1, missing: [7],
  });
});

it('maps V8 offsets in an Expo section to the web module alone, leaving its native counterpart at zero', async () => {
  const inventory: Inventory = new Map();
  const native = 'apps/mobile/src/Picker.tsx', web = 'apps/mobile/src/Picker.web.tsx';
  addHits(inventory, { ...counters(native, [1, 0]), ...counters(web, [1, 0], [2, 0]) }, 'unit');
  const filename = resolve('apps/mobile/coverage/index.js');
  const code = '// prelude\nshow();\nhide();';
  const map = { version: 3, sources: ['/' + web], names: [], sourcesContent: ['show();\nhide();'], mappings: 'AAAA;AACA' };
  const sourceMap = bundleMap(filename, JSON.stringify({ version: 3, sections: [{ offset: { line: 1, column: 0 }, map }] }), true);
  const coverage = { url: pathToFileURL(filename).href, functions: [{ functionName: '', isBlockCoverage: true, ranges: [
    { startOffset: 0, endOffset: code.length, count: 1 }, { startOffset: code.indexOf('hide'), endOffset: code.length, count: 0 },
  ] }] };
  addHits(inventory, await convert({ code, sourceMap, coverage, ast: parseAst(code) }), 'chromium');
  expect(summarize(inventory.get(web)!)).toMatchObject({ chromium: 1, missing: [2] });
  expect(summarize(inventory.get(native)!)).toMatchObject({ covered: 0, missing: [1] });
});

it('resolves shared core modules relative to a tsup chunk', () => {
  const map = { version: 3, sources: ['../../../packages/core/src/schema.ts'], names: [], mappings: 'AAAA' };
  expect(bundleMap(resolve('apps/server/coverage/chunk.js'), JSON.stringify(map), false).sources)
    .toEqual([resolve('packages/core/src/schema.ts')]);
});
