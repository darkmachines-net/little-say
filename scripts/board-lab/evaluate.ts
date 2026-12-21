/** @file Runs billable or fixture comparisons, stops on authentication failures and records interrupted pairs. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { draftFailure } from '../../apps/server/src/draft-diagnostics';
import { evaluationOptions } from './options';
import { cases, datasetVersion, type Case } from './cases';
import { speechPlan, type GenerationConfig, type RunResult } from './contracts';
import { environment } from './providers';
import { runExperiment } from './runner';
import { publish, RunStore } from './storage';
import { measure, judge, judgeProfile } from './grading';
import { comparison, type Report, type ReportRow } from './scores';

const values = evaluationOptions(process.argv.slice(2));
const repeats = values.repeat;
const filter = (values.case ?? values.filter ?? '').toLowerCase();
const selected = cases.filter(c => (!values.suite || c.suite === values.suite) && c.scenario.name.toLowerCase().includes(filter));
if (!selected.length) throw new Error('No matching cases. Choose boards, pictures, speech or complete.');
const store = new RunStore();
const runtime = await environment(values.live);
const configs = await store.configs();
function preset(name: string): GenerationConfig {
  const config = name === 'default' ? runtime.config : configs.find(c => c.name === name)?.config;
  if (!config) throw new Error('Unknown configuration. Save a named preset in Little Lab.');
  return values.fresh ? { ...config, reuse: 'fresh' } : config;
}
const candidate = preset(values.config);
const baseline = values.baseline ? preset(values.baseline) : undefined;
const report: Report = {
  version: 1,
  datasetVersion,
  id: randomUUID(),
  started: new Date().toISOString(),
  live: runtime.live,
  candidate: values.config,
  baseline: values.baseline,
  grader: values.judge ? judgeProfile : undefined,
  rows: [],
};
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());

async function attempt(item: Case, turn: number, config: GenerationConfig, previous?: RunResult) {
  const { scenario, turns } = item;
  const request = { ...scenario.request, prompt: turns[turn].prompt };
  if (previous?.draft) {
    const last = previous.spec.scenario.request;
    request.conversation = {
      history: [...(last.conversation?.history ?? []), { prompt: last.prompt, reply: previous.draft.explanation }],
      draft: previous.draft.needsClarification ? (last.conversation?.draft ?? null) : previous.draft,
    };
  }
  const run = await runExperiment(
    {
      version: 1,
      scenario: { ...scenario, request },
      stage: item.stage,
      config,
      indices: [],
      candidateSets: item.matches?.map(test => test.candidates),
    },
    runtime,
    store,
    controller.signal,
  );
  // All remaining cases and variants use the same credential. Keep this result and stop before another request.
  if (run.calls.some(call => call.status === 401)) {
    console.error('The provider rejected the development key (HTTP 401). Stopping the evaluation.');
    controller.abort();
  }
  return { run, measurement: await measure(store, run, item, turn) };
}

const needsJudge = (item: Case) => values.judge && item.suite !== 'speech' && !item.matches;
const count = selected.reduce((sum, item) => sum + item.turns.length, 0) * repeats;
const grades = selected.filter(needsJudge).reduce((sum, item) => sum + item.turns.length, 0) * repeats;
const variants = repeats * (baseline ? 2 : 1);
const matching = selected.filter(item => item.matches).length * variants;
const images = selected.reduce((sum, item) => {
  if (item.stage === 'all') return sum + 24;
  return sum + (item.stage === 'pictures' && !item.matches ? item.scenario.fixed!.tiles.length : 0);
}, 0);
const clips = selected.reduce((sum, item) => {
  if (item.stage === 'all') return sum + 168;
  if (item.stage !== 'speech') return sum;
  const draft = item.scenario.fixed!;
  return (
    sum +
    speechPlan(
      draft,
      draft.tiles.map((_, i) => i),
    ).length
  );
}, 0);
console.log(
  `Media limits · ${runtime.images ? images * variants : 0} images plus matching and validation · ${clips * variants} clips`,
);
if (matching) console.log(`Fixed picture comparisons · ${matching} matching batches · no new images`);
console.log(
  (runtime.live ? 'Billable' : 'Offline fixtures') +
    ' · ' +
    count * (baseline ? 2 : 1) +
    ' runs · up to ' +
    grades +
    ' model grades',
);
for (let repeat = 1; repeat <= repeats && !controller.signal.aborted; repeat++) {
  for (const item of selected) {
    let a: RunResult | undefined, b: RunResult | undefined;
    for (let turn = 0; turn < item.turns.length && !controller.signal.aborted; turn++) {
      const next = await attempt(item, turn, candidate, a);
      a = next.run;
      const base = baseline && !controller.signal.aborted ? await attempt(item, turn, baseline, b) : undefined;
      b = base?.run;
      const row: ReportRow = {
        suite: item.suite,
        name: item.scenario.name + (turn ? ' · turn ' + (turn + 1) : ''),
        repeat,
        candidate: next.measurement,
        baseline: base?.measurement,
      };
      if (needsJudge(item) && !next.measurement.incomplete && !base?.measurement.incomplete && !controller.signal.aborted) {
        try {
          await judge(store, runtime.key!, base ? [next, base] : [next], controller.signal);
        } catch (error) {
          row.judgeError = true;
          if (draftFailure(error).status === 401) {
            console.error('The grader rejected the development key (HTTP 401). Stopping the evaluation.');
            controller.abort();
          }
        }
      }
      if (controller.signal.aborted) row.interrupted = true;
      report.rows.push(row);
      await publish(join(store.directory, 'reports'), report.id, report);
      const failures = Object.keys(row.candidate.checks).filter(name => !row.candidate.checks[name]);
      console.log([item.suite, row.name, comparison(row), ...failures].join(' · '));
      if (!a.draft || (baseline && !b?.draft)) break;
    }
    if (controller.signal.aborted) break;
  }
}
console.log('Report ' + report.id + ' · saved under artifacts/board-lab/reports/.');
if (
  controller.signal.aborted ||
  report.rows.some(
    row =>
      comparison(row) === 'Incomplete' ||
      (runtime.live && !Object.values(row.candidate.checks).every(Boolean)),
  )
)
  process.exitCode = 1;
