/** @file Checks runner inventories and writes combined line coverage by application area and source file. */
import { globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { addBrowserRuns } from './bundles';
import { addHits, sourcePath, summarize, type Inventory } from './lines';

const root = 'artifacts/coverage';
const unit = root + '/unit/coverage-final.json';
const integration = root + '/integration/coverage-final.json';
const inventory: Inventory = new Map();
const started = statSync(unit).mtimeMs;
if (statSync(integration).mtimeMs < started) throw new Error('Run test:services -- --coverage after test:coverage.');
addHits(inventory, JSON.parse(readFileSync(unit, 'utf8')), 'unit');
const services = JSON.parse(readFileSync(integration, 'utf8'));
const servicePaths = new Set(Object.keys(services).map(sourcePath));
const sources = globSync('{packages/core,apps/server,apps/mobile}/src/**/*.{ts,tsx}')
  .filter(path => !path.endsWith('.test.ts') && !path.endsWith('.d.ts')).map(sourcePath);
for (const source of sources) {
  if (!inventory.has(source) || statSync(source).mtimeMs > started) throw new Error(`Missing or stale unit coverage for ${source}`);
  if (!source.startsWith('apps/mobile/') && !servicePaths.has(source)) throw new Error(`Missing integration coverage for ${source}`);
}
if (sources.length !== inventory.size) throw new Error('Unexpected files in unit coverage.');
addHits(inventory, services, 'integration');
const runs = await addBrowserRuns(inventory, root + '/unit/.playwright');
const rows = [...inventory].map(([path, lines]) => ({ path, ...summarize(lines) }))
  .sort((a, b) => b.missing.length - a.missing.length || a.path.localeCompare(b.path));
function totals(files: typeof rows) {
  const sum = (key: Exclude<keyof typeof rows[number], 'path' | 'missing'>) => files.reduce((n, row) => n + row[key], 0);
  return {
    total: sum('total'), covered: sum('covered'), unit: sum('unit'), integration: sum('integration'),
    chromium: sum('chromium'), server: sum('server'), playwrightOnly: sum('playwrightOnly'),
  };
}
const total = totals(rows);
const areas = {
  'App UI and website': totals(rows.filter(row => /^apps\/mobile\/src\/(?!data\/|services\/)/.test(row.path))),
  'Client data and services': totals(rows.filter(row => /^apps\/mobile\/src\/(data|services)\//.test(row.path))),
  Server: totals(rows.filter(row => row.path.startsWith('apps/server/'))),
  'Shared core': totals(rows.filter(row => row.path.startsWith('packages/core/'))),
};
if (!total.chromium || !total.integration || !rows.find(row => row.path === 'apps/server/src/worker.ts')?.server) {
  throw new Error('Missing mapped Chromium, integration or worker coverage.');
}

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function percent(row: { covered: number; total: number }) {
  return row.total ? (100 * row.covered / row.total).toFixed(2) + '%' : '–';
}
const title = `Combined line coverage ${percent(total)} (${total.covered}/${total.total})`;
const commands = runs.map(args => {
  const script = args.includes('--web') ? 'test:web' : 'test:accounts:web';
  return `npm run ${script} -- ${args.filter(arg => !['--web', '--browser'].includes(arg)).join(' ')}`;
});
const html = `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>
body{font:15px system-ui;margin:2rem;color:#1b2835}summary{cursor:pointer;padding:.5rem;border-top:1px solid #d7dce0}
pre{overflow:auto;line-height:1.5}span{display:block;min-width:max-content}b{display:inline-block;width:12em}
.hit{background:#e4f6ed}.miss{background:#ffe7e4}small{float:right}
table{border-collapse:collapse;margin:1.5rem 0}th,td{padding:.5rem 1rem;text-align:right;border-bottom:1px solid #ddd}
th:first-child{text-align:left}
</style>
<h1>${title}</h1>
<p>Unit ${total.unit} · Integration ${total.integration} · Chromium ${total.chromium} · API and worker during Playwright ${total.server}.
Playwright added ${total.playwrightOnly} distinct lines.</p>
<table><tr><th>Area</th><th>Unit + integration</th><th>Playwright added</th><th>Combined</th><th>Missed</th></tr>
${Object.entries(areas).map(([name, area]) => `<tr><th>${name}</th><td>${area.covered - area.playwrightOnly}</td>
<td>+${area.playwrightOnly}</td><td>${area.covered}/${area.total} (${percent(area)})</td><td>${area.total - area.covered}</td></tr>`).join('')}</table>
<details open><summary>Included browser commands</summary><pre>${escape(commands.join('\n'))}</pre></details>
<p>Sorted by missed lines. Expand a file to see every contributing suite. Blank rows are outside the executable line inventory.</p>
${rows.map(row => {
  const lines = inventory.get(row.path)!;
  const source = readFileSync(row.path, 'utf8').split(/\r?\n/).map((text, i) => {
    const layers = lines.get(i + 1);
    const label = layers ? [...layers].join(' ') || 'missed' : '';
    return `<span class="${layers ? layers.size ? 'hit' : 'miss' : ''}">${String(i + 1).padStart(5)}  ${label.padEnd(34)} ${escape(text)}</span>`;
  }).join('');
  return `<details><summary><small>${row.missing.length} missed · +${row.playwrightOnly} from Playwright</small><b>${percent(row)} (${row.covered}/${row.total})</b>${escape(row.path)}</summary><pre>${source}</pre></details>`;
}).join('\n')}`;

const output = root + '/combined';
mkdirSync(output, { recursive: true });
writeFileSync(output + '/index.html', html);
writeFileSync(output + '/coverage-summary.json', JSON.stringify({ total, areas, commands, files: rows }, null, 2));
console.log(title, `with ${total.playwrightOnly} additional lines from Playwright. See ${output}/index.html`);
