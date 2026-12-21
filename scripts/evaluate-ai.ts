/** @file Runs the original billable conversations and reports named board checks, resolved models and timings. */

import { boardCases as fixtures, boardChecks } from './board-lab/board-cases';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { loadDevelopmentEnv, withDevelopmentApiKey } from './dev-config';
import { generationSettings } from '../apps/server/src/generation-settings';
import { openAIProvider } from '../apps/server/src/provider';
import { validateGeneratedBoard, type ProposalRequest } from '@little-say/core';
const env = await withDevelopmentApiKey(await loadDevelopmentEnv(fileURLToPath(new URL('../', import.meta.url))));
const provider = openAIProvider(env, event => console.log(JSON.stringify({ service: 'boards', ...event })));
if (!provider) { console.error('Set AAC_OPENAI_KEY or OPENAI_API_KEY to run the live evaluation. This script makes billable API requests.'); process.exit(1); }
const propose = (request: ProposalRequest) => provider.prepare(request, []);
let failures = 0;
const durations: number[] = [];
const filterIndex = process.argv.indexOf('--filter');
const filter = filterIndex >= 0 ? process.argv[filterIndex + 1]?.toLowerCase() : undefined;
const selectedFixtures = filter ? fixtures.filter(fixture => fixture.name.toLowerCase().includes(filter)) : fixtures;
if (!selectedFixtures.length) throw new Error('No evaluation fixtures matched the filter.');
for (const fixture of selectedFixtures) {
  const start = performance.now();
  try {
    let result = validateGeneratedBoard(await propose(fixture.request), fixture.request.board);
    const ms = Math.round(performance.now() - start); durations.push(ms);
    const checks = boardChecks(fixture, result);
    const passed = Object.values(checks).every(Boolean); if (!passed) failures++;
    console.log(JSON.stringify({ fixture: fixture.name, passed, checks, durationMs: ms, tiles: result.tiles.length }));
    if (!passed) console.log(JSON.stringify({ fixture: fixture.name, proposal: result }));
    const history: { prompt: string; reply: string }[] = [];
    let previousPrompt = fixture.request.prompt;
    let draft = result.needsClarification ? null : result;
    for (const followup of fixture.followups ?? []) {
      history.push({ prompt: previousPrompt, reply: result.explanation });
      const turnStart = performance.now();
      result = validateGeneratedBoard(await propose({ ...fixture.request, prompt: followup.prompt, conversation: { history, draft } }), fixture.request.board);
      const turnChecks = boardChecks(followup, result);
      const turnPassed = Object.values(turnChecks).every(Boolean); if (!turnPassed) failures++;
      console.log(JSON.stringify({ fixture: fixture.name, turn: history.length + 1, passed: turnPassed, checks: turnChecks, durationMs: Math.round(performance.now() - turnStart), tiles: result.tiles.length }));
      if (!turnPassed) console.log(JSON.stringify({ fixture: fixture.name, proposal: result }));
      if (!result.needsClarification) draft = result;
      previousPrompt = followup.prompt;
    }
  } catch (e) { failures++; console.error(JSON.stringify({ fixture: fixture.name, passed: false, error: 'Provider request or output validation failed', type: (e as Error).name, validation: e instanceof ZodError ? e.issues.map(issue => ({ path: issue.path, message: issue.message })) : undefined, status: (e as { status?: number }).status, code: (e as { code?: string }).code })); }
}
durations.sort((a, b) => a - b);
const { draft, refine } = generationSettings(env);
console.log(JSON.stringify({ ...draft, refinementModel: refine.model, refinementEffort: refine.effort, fixtures: selectedFixtures.length, failures, medianMs: durations[Math.floor(durations.length / 2)] ?? null }));
process.exitCode = failures ? 1 : 0;
