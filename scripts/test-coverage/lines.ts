/** @file Combines Istanbul line hits on Vitest's full source inventory without merging incompatible bundle statements. */
import { relative, resolve, sep } from 'node:path';

type Layer = 'unit' | 'integration' | 'chromium' | 'server';
type LineMap = Map<number, Set<Layer>>;
export type Inventory = Map<string, LineMap>;
type Counters = Record<string, {
  statementMap: Record<string, { start: { line: number } }>;
  s: Record<string, number>;
}>;

/** Normalize to the checkout without dropping platform suffixes or conflating same-named modules. */
export function sourcePath(filename: string) {
  return relative(process.cwd(), resolve(filename)).split(sep).join('/');
}

/** Count a source line when any statement starting there ran, as in Istanbul's getLineCoverage. */
export function addHits(inventory: Inventory, counters: Counters, layer: Layer) {
  for (const [filename, data] of Object.entries(counters)) {
    const path = sourcePath(filename);
    if (layer === 'unit') inventory.set(path, new Map());
    const lines = inventory.get(path);
    if (!lines) continue;
    for (const [id, { start }] of Object.entries(data.statementMap)) {
      if (layer === 'unit' && !lines.has(start.line)) lines.set(start.line, new Set());
      if (data.s[id] > 0) lines.get(start.line)?.add(layer);
    }
  }
}

/** Report overlapping layer totals, unique Playwright gains and uncovered line numbers. */
export function summarize(lines: LineMap) {
  const hits = [...lines.values()];
  const count = (layer: Layer) => hits.filter(layers => layers.has(layer)).length;
  const missing = [...lines.keys()].filter(line => !lines.get(line)!.size).sort((a, b) => a - b);
  return {
    total: lines.size, covered: lines.size - missing.length,
    unit: count('unit'), integration: count('integration'), chromium: count('chromium'), server: count('server'),
    playwrightOnly: hits.filter(layers => layers.size && !layers.has('unit') && !layers.has('integration')).length,
    missing,
  };
}
