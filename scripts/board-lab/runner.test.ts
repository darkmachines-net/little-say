/** @file Tests production prompt parity, saved vocabulary experiments, media generation, offline replay, grading and CLI safeguards. */
import sharp from 'sharp';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { proposalRequestSchema } from '@little-say/core';
import { compilePrompts, productPrompts } from '../../apps/server/src/prompts';
import { openAIProvider } from '../../apps/server/src/provider';
import { configSchema, defaults, instructions, resultSchema, specSchema, type RunSpec } from './contracts';
import { evaluationOptions, playgroundLive } from './options';
import { environment } from './providers';
import { runExperiment } from './runner';
import { animalEmoji, fixtureDraft, scenarios, vehicleEmoji } from './scenarios';
import { RunStore } from './storage';
import { cases } from './cases';
import { judge, measure } from './grading';
import { comparison, summarize } from './scores';
import { boardInput, editSettings, stageError, stageRequest } from './ui/workspace';

let store: RunStore;
const spec = (): RunSpec => ({ version: 1, stage: 'all', scenario: structuredClone(scenarios[0]), config: defaults(), indices: [] });
beforeEach(async () => {
  store = new RunStore(await mkdtemp(join(tmpdir(), 'little-lab-')));
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected network');
    }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(store.directory, { recursive: true, force: true });
});

it('defaults the playground to live while allowing explicit offline tests without credentials', async () => {
  expect(playgroundLive([])).toBe(true);
  expect(playgroundLive(['--live'])).toBe(true);
  expect(playgroundLive(['--offline'])).toBe(false);
  expect(() => playgroundLive(['--live', '--offline'])).toThrow(/Usage/);
  expect(() => playgroundLive(['--offine'])).toThrow(/--offine/);
  expect(await environment(false)).toMatchObject({ live: false, key: undefined });
  expect(fetch).not.toHaveBeenCalled();
});

it('defaults batch evaluation to live generation and keeps model grading opt-in', () => {
  const options = evaluationOptions([]);
  expect(options.live).toBe(true);
  expect(options.judge).toBeFalsy();
  expect(evaluationOptions(['--live']).live).toBe(true);
  expect(evaluationOptions(['--judge', '--suite', 'boards'])).toMatchObject({ live: true, judge: true, suite: 'boards' });
  expect(evaluationOptions(['--offline', '--repeat', '2'])).toMatchObject({ live: false, repeat: 2 });
  expect(() => evaluationOptions(['--live', '--offline'])).toThrow(/--offline/);
  expect(() => evaluationOptions(['--offline', '--judge'])).toThrow(/--offline/);
  for (const key of ['case', 'filter', 'suite', 'config', 'baseline']) {
    expect(() => evaluationOptions(['--' + key, ''])).toThrow(/cannot be empty/);
    expect(() => evaluationOptions(['--' + key, '  '])).toThrow(/cannot be empty/);
  }
  expect(() => evaluationOptions(['--filter', 'Cow', '--case', 'Duck'])).toThrow(/either/);
  expect(() => evaluationOptions(['--offine'])).toThrow();
});

it('isolates unfinished prompts from independent stages and keeps the original draft context', async () => {
  const source = await runExperiment({ ...spec(), stage: 'tiles' }, await environment(false), store);
  const board = boardInput(source.spec.scenario, source);
  board.scenario.request = { ...board.scenario.request, prompt: '' };
  board.index = 2;
  const editing = defaults();
  editing.prompts.speech.instructions = 'Missing language token';
  editing.prompts.pictures.generation = 'Try {{look}} with {{concept}}';
  const settings = editSettings(editing, source.spec.config);
  expect(stageError('speech', settings.errors)).toContain('Speech');
  expect(stageError('all', settings.errors)).toContain('Speech');
  expect(stageError('fresh', settings.errors)).toBeUndefined();
  const request = stageRequest(board, 'fresh', settings.ready);
  expect(request.data?.indices).toEqual([2]);
  expect(request.data?.scenario.request.prompt).toBe(source.spec.scenario.request.prompt);
  expect(request.data?.config.prompts.pictures.generation).toBe(editing.prompts.pictures.generation);
  expect(request.data?.config.prompts.speech).toEqual(source.spec.config.prompts.speech);
  expect(settings.editing.prompts.speech.instructions).toBe('Missing language token');
  expect(stageRequest(board, 'tiles', settings.ready).success).toBe(false);
});

it('rejects invalid template fields, unsafe config and incompatible snapshot versions before any work', async () => {
  const input = spec();
  input.config.prompts.speech.instructions = 'Say {{wrong}}';
  expect(configSchema.safeParse(input.config).success).toBe(false);
  expect(configSchema.safeParse({ ...defaults(), apiKey: 'never' }).success).toBe(false);
  expect(resultSchema.safeParse({ version: 99 }).success).toBe(false);
  expect(specSchema.safeParse({ ...spec(), stage: 'speech' }).success).toBe(false);
  await expect(runExperiment(input, await environment(false), store)).rejects.toThrow(/speech.instructions/);
  expect(await store.history()).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it('defaults to compact Luna and preserves old full-format configurations and historical prompt snapshots', async () => {
  const current = defaults();
  for (const model of [current.draft, current.refine, current.match, current.validation]) {
    expect(model).toEqual({ model: 'gpt-6-luna', effort: 'low' });
  }
  expect(current.draftFormat).toBe('compact');
  const saved = await runExperiment({ ...spec(), stage: 'tiles' }, await environment(false), store);
  const legacy = JSON.parse(JSON.stringify(saved));
  delete legacy.spec.config.draftFormat;
  delete legacy.spec.config.prompts.preparation.compact;
  legacy.spec.config.prompts.pictures.line = 'Retired line-art instructions';
  legacy.instructions.draft = 'Historical instructions';
  const reopened = resultSchema.parse(legacy);
  expect(reopened.spec.config.draftFormat).toBe('full');
  expect(reopened.spec.config.prompts.pictures).toEqual(current.prompts.pictures);
  expect(reopened.instructions.draft).toBe('Historical instructions');
  expect(instructions(reopened.spec.config, reopened.spec.scenario.request).draft).toContain(current.prompts.board.instructions);
  current.prompts.preparation.compact = 'Use the requested subjects.';
  expect(instructions(configSchema.parse(current), saved.spec.scenario.request).draft).toBe('Use the requested subjects.');
  current.prompts.preparation.compact = 'Unknown field {{missing}}';
  expect(() => configSchema.parse(current)).toThrow(/preparation.compact/);
  expect(fetch).not.toHaveBeenCalled();
});

it('records the active full prompt on follow-ups and on explicit full-format comparisons', async () => {
  const first = spec();
  const runtime = await environment(false);
  const draft = await runExperiment({ ...first, stage: 'tiles' }, runtime, store);
  const full = await runExperiment({ ...first, stage: 'tiles', config: { ...first.config, draftFormat: 'full' } }, runtime, store);
  const next = spec();
  next.scenario.request.conversation = { history: [{ prompt: first.scenario.request.prompt, reply: draft.draft!.explanation }], draft: draft.draft! };
  const refined = await runExperiment({ ...next, stage: 'tiles' }, runtime, store);
  expect(draft.instructions.draft).toContain('voice=null');
  expect(full.instructions.draft).toContain('conversation.draft');
  expect(refined.instructions.draft).toBe(full.instructions.draft);
  expect(refined.spec.config.draftFormat).toBe('compact');
  expect(fetch).not.toHaveBeenCalled();
});

it('matches the default combined request and keeps concurrent prompt overrides literal and separate', async () => {
  const input = spec();
  const override = spec();
  override.config.prompts.preparation.compact = 'Different $& {{concepts}}\n';
  override.config.prompts.speech.instructions = 'Only {{language}} $&';
  const snapshot = compilePrompts(override.config.prompts);
  override.config.prompts.preparation.compact = 'edited later {{concepts}}';
  expect(snapshot.speechInstructions('fr-FR')).toBe('Only fr-FR $&');
  expect(productPrompts.speechInstructions('fr-FR')).not.toBe(snapshot.speechInstructions('fr-FR'));
  const request = proposalRequestSchema.parse(input.scenario.request);
  const replies = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json({
      object: 'response',
      id: 'resp_fixture',
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                title: '',
                explanation: 'Clarify?',
                needsClarification: true,
                tiles: [],
                playLanguages: [],
                picturePolicy: request.picturePolicy,
              }),
            },
          ],
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', replies);
  const env = { OPENAI_API_KEY: 'test' };
  await Promise.all([
    openAIProvider(env)!.prepare(request, []),
    openAIProvider(env, undefined, snapshot)!.prepare(request, []),
    runExperiment({ ...input, stage: 'tiles' }, { ...(await environment(false)), live: true, key: 'test' }, store),
  ]);
  const bodies = replies.mock.calls.map(c => JSON.parse(c[1]!.body as string));
  expect(bodies).toHaveLength(3);
  expect(bodies.filter(b => b.input[0].content === instructions(input.config, request).draft)).toHaveLength(2);
  expect(bodies.find(b => b.input[0].content.startsWith('Different')).input[0].content).toContain('Different $& cow, sheep');
  expect(bodies[0]).toEqual(bodies[2]);
  const compare = { ...input, config: { ...input.config, draftFormat: 'full' as const }, stage: 'tiles' as const };
  const full = await runExperiment(compare, { ...(await environment(false)), live: true, key: 'test' }, store);
  const last = JSON.parse(replies.mock.calls.at(-1)![1]!.body as string);
  expect(full.state).toBe('complete');
  expect(last.input[0].content).toBe(full.instructions.draft);
  expect(JSON.parse(last.input[1].content)).not.toHaveProperty('defaultsUnlessOverridden');
  expect(last.text.format.schema.properties.tiles.items.required).toContain('existingId');
});

it('keeps the original picture evaluation icons aligned with the fixed boards', () => {
  for (const [name, icons] of [['Farm animals', animalEmoji], ['Construction vehicles', vehicleEmoji]] as const) {
    const board = fixtureDraft(scenarios.find(scenario => scenario.name === name)!);
    expect(board.tiles.map(t => t.emoji)).toEqual(icons);
  }
});

it('keeps selected fresh artwork, unchanged clips and an independent replayable history', async () => {
  const runtime = await environment(false);
  const source = await runExperiment(spec(), runtime, store);
  expect(source.pictures.every(p => p.source === 'bundled')).toBe(true);
  expect(source.clips.length).toBe(6);
  const input: RunSpec = {
    ...spec(),
    source: source.id,
    stage: 'fresh',
    indices: [0],
    scenario: { ...scenarios[0], fixed: source.draft },
  };
  const candidate = await runExperiment(input, runtime, store);
  expect(candidate.pictures[0]).toMatchObject({ source: 'generated', validation: 'accepted' });
  expect(candidate.pictures.slice(1).every(p => p.source === 'cached')).toBe(true);
  expect(candidate.clips.every(c => c.source === 'cached')).toBe(true);
  expect((await store.load(source.id)).pictures[0].source).toBe('bundled');
  await expect(store.save(source)).rejects.toThrow();
  await store.delete(source.id);
  await expect(store.media(candidate.id, candidate.clips[0].id + '.wav')).resolves.toBeInstanceOf(Buffer);
  const next = await runExperiment(
    { ...input, source: candidate.id, stage: 'speech', config: { ...input.config, speech: { model: 'new', voice: 'new' } } },
    runtime,
    store,
  );
  expect(next.clips).toHaveLength(1);
  expect(next.clips[0].source).toBe('fixture');
  expect(next.pictures[0].picture).toEqual(candidate.pictures[0].picture);
  expect(fetch).not.toHaveBeenCalled();
});

it('honors cancellation and does not buy a replacement after a failed image', async () => {
  const runtime = await environment(false);
  const controller = new AbortController();
  const cancelled = await runExperiment(spec(), runtime, store, controller.signal, () => controller.abort());
  expect(cancelled.state).toBe('cancelled');
  const input = spec();
  input.scenario.fixed = fixtureDraft(input.scenario);
  const partial = await runExperiment({ ...input, stage: 'fresh', indices: [2] }, { ...runtime, images: false }, store);
  expect(partial.state).toBe('partial');
  expect(partial.pictures[0].source).toBe('fallback');
  expect(partial.draft?.tiles).toHaveLength(6);
  expect(fetch).not.toHaveBeenCalled();
});

it('retains a forced picture during speech and reapplies the normal policy only to selected tiles', async () => {
  const runtime = await environment(false);
  const input = spec();
  const fixed = fixtureDraft(input.scenario);
  fixed.picturePolicy = { mode: 'emoji' };
  input.scenario.fixed = fixed;
  const forced = await runExperiment({ ...input, stage: 'fresh', indices: [0, 1] }, runtime, store);
  expect(forced.pictures.every(p => p.forced && p.picture?.kind === 'generated')).toBe(true);
  const speech = await runExperiment({ ...input, stage: 'speech', source: forced.id, indices: [0] }, runtime, store);
  expect(speech.pictures[0]).toMatchObject({ forced: true, source: 'cached', picture: forced.pictures[0].picture });
  const resolved = await runExperiment({ ...input, stage: 'pictures', source: speech.id, indices: [0] }, runtime, store);
  expect(resolved.pictures[0]).toMatchObject({ source: 'emoji', forced: false });
  expect(resolved.pictures[0].picture).toBeUndefined();
  expect(resolved.pictures[1]).toMatchObject({ source: 'cached', forced: true, picture: forced.pictures[1].picture });
  expect(resolved.clips[0].id).toBe(speech.clips[0].id);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps a reopened matching panel limited to matching even when a different tile is focused', async () => {
  const runtime = await environment(false);
  const scenario = structuredClone(scenarios[0]);
  scenario.fixed = fixtureDraft(scenario);
  const candidateSets = scenario.fixed.tiles.map(() => ['cow', 'sheep']);
  const run = await runExperiment({ ...spec(), stage: 'pictures', scenario, candidateSets }, runtime, store);
  const board = boardInput(scenario, run);
  board.selection = [2];
  const request = stageRequest(board, 'pictures', defaults()).data!;
  expect(request).toMatchObject({ stage: 'pictures', candidateSets, indices: [] });
  expect(request.source).toBeUndefined();
  const replay = await runExperiment(request, runtime, store);
  expect(replay.pictures.every(p => p.chosen === 'cow')).toBe(true);
  expect(stageRequest(board, 'speech', defaults()).data?.candidateSets).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it('skips old media reads when refreshing both stages', async () => {
  const runtime = await environment(false);
  const source = await runExperiment(spec(), runtime, store);
  const reads = vi.spyOn(store, 'media').mockRejectedValue(new Error('Missing source asset.'));
  const config = defaults();
  config.reuse = 'fresh';
  const refreshed = await runExperiment({ ...spec(), config, source: source.id }, runtime, store);
  expect(reads).not.toHaveBeenCalled();
  expect(refreshed.state).toBe('complete');
  expect(refreshed.clips).toHaveLength(6);
  expect(refreshed.pictures.every(p => p.forced && p.source === 'generated')).toBe(true);
  reads.mockRestore();
});

it('rejects duplicate art on a partial rerun without changing or re-buying the unselected picture', async () => {
  const runtime = { ...await environment(false), live: true, key: 'synthetic' };
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: 'orange' } }).png().toBuffer();
  const transport = vi.fn(async (url: string) => {
    if (url.endsWith('/images/generations')) return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    const text = JSON.stringify({ selections: [{ id: '1', candidate: '1-1' }] });
    return Response.json({
      object: 'response', status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    });
  });
  vi.stubGlobal('fetch', transport);
  const input = spec();
  input.stage = 'fresh';
  input.scenario.fixed = fixtureDraft(input.scenario);
  const first = await runExperiment({ ...input, indices: [0] }, runtime, store);
  expect(first.state).toBe('complete');
  const second = await runExperiment({ ...input, indices: [1], source: first.id }, runtime, store);
  expect(second.state).toBe('partial');
  expect(second.pictures[0]).toMatchObject({ index: 0, source: 'cached', picture: first.pictures[0].picture });
  expect(second.pictures[1]).toMatchObject({ index: 1, source: 'fallback' });
  expect(second.pictures[1].picture).toBeUndefined();
  expect(transport).toHaveBeenCalledTimes(4);
});

it.each(['Farm animals', 'Ambiguous concepts'])('grades the exact reviewed artwork and cost for %s independently', async name => {
  const item = cases.find(c => c.suite === 'pictures' && c.scenario.name === name)!;
  const run = await runExperiment({ ...spec(), scenario: item.scenario, stage: item.stage }, await environment(false), store);
  const initial = await measure(store, run, item, 0);
  expect(initial.checks).toMatchObject({ 'Correct library senses': true, 'No paid picture work': true });
  const [first, second] = run.pictures;
  [first.picture, second.picture] = [second.picture, first.picture];
  const swapped = await measure(store, run, item, 0);
  expect(swapped.checks).toMatchObject({ 'Correct library senses': false, 'No conflicting artwork': true });
  first.source = 'generated';
  expect((await measure(store, run, item, 0)).checks['No paid picture work']).toBe(false);
  run.spec.config.reuse = 'fresh';
  expect((await measure(store, run, item, 0)).checks).not.toHaveProperty('Correct library senses');
});

it('scores fixed visual decisions including abstentions in one anonymized batch without generating anything', async () => {
  const item = cases.find(c => c.matches)!;
  const matches = item.matches!;
  const candidateSets = matches.map(test => test.candidates);
  const input = { ...spec(), scenario: item.scenario, stage: item.stage, candidateSets };
  expect(specSchema.safeParse({ ...input, candidateSets: [['unreviewed']] }).success).toBe(false);
  expect(specSchema.safeParse({ ...input, stage: 'all' }).success).toBe(false);
  const selections = matches.map(({ candidates, expected }, i) => ({
    id: String(i + 1),
    candidate: expected === null ? null : i + 1 + '-' + (candidates.indexOf(expected) + 1),
  }));
  const mock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string);
    const content = body.input[1].content;
    const names = content
      .filter((p: { type: string }) => p.type === 'input_text')
      .map((p: { text: string }) => JSON.parse(p.text))
      .filter((p: { name?: string }) => p.name);
    expect(names.map((p: { name: string }) => p.name)).toEqual(candidateSets.flat().map(() => 'Candidate'));
    expect(content.filter((p: { type: string }) => p.type === 'input_image')).toHaveLength(names.length);
    return Response.json({
      object: 'response',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ selections }) }] }],
    });
  });
  vi.stubGlobal('fetch', mock);
  const live = { ...(await environment(false)), live: true, key: 'fixture' };
  const result = await runExperiment(input, live, store);
  expect(mock).toHaveBeenCalledOnce();
  expect(result.calls).toMatchObject([{ operation: 'selectBatch', outcome: 'success' }]);
  const saved = await store.load(result.id);
  expect(saved.state).toBe('complete');
  expect(saved.pictures.map(p => p.chosen)).toEqual(matches.map(m => m.expected));
  expect(saved.pictures[0].source).toBe('unmatched');
  await expect(store.media(saved.id, saved.pictures[0].candidateAssets![0] + '.png')).resolves.toBeInstanceOf(Buffer);
  const baseline = await measure(store, saved, item, 0);
  expect(Object.values(baseline.checks).every(Boolean)).toBe(true);
  const glass = saved.pictures[matches.findIndex(m => m.meaning === 'a glass of milk')];
  glass.chosen = 'milk';
  expect((await measure(store, saved, item, 0)).checks['Match · a glass of milk']).toBe(false);
});

it('detects damaged media, separates ungraded results and compares identical snapshots', async () => {
  const item = cases.find(c => c.suite === 'speech')!;
  const run = await runExperiment({ ...spec(), scenario: item.scenario, stage: item.stage }, await environment(false), store);
  const baseline = await measure(store, run, item, 0);
  const pair = { suite: item.suite, name: 'sample', repeat: 1, candidate: baseline, baseline };
  expect(comparison(pair)).toBe('Tie');
  expect(comparison({ ...pair, baseline: undefined, interrupted: true })).toBe('Incomplete');
  expect(comparison({ ...pair, candidate: { ...baseline, checks: { ...baseline.checks, extra: true } } })).toBe('Incomplete');
  expect(baseline.checks['Valid WAVs']).toBe(true);
  await writeFile(join(store.path(run.id), 'media', run.clips[0].id + '.wav'), 'broken');
  const candidate = await measure(store, run, item, 0);
  expect(comparison({ suite: 'speech', name: 'sample', repeat: 1, candidate, baseline })).toBe('Regressed');
  expect(summarize([baseline, candidate], []).pass).toBe('50%');
  expect(candidate.model).toBeUndefined();
});

it('uses the product language and emoji equivalence rules for scoring', async () => {
  const item = cases.find(c => c.suite === 'pictures' && c.scenario.name === 'Farm animals')!;
  const run = await runExperiment({ ...spec(), scenario: item.scenario, stage: item.stage }, await environment(false), store);
  const draft = run.draft!;
  draft.playLanguages = ['en-us'];
  draft.tiles[0].languageMode = 'board';
  draft.tiles[0].language = 'en-US';
  draft.tiles[0].emoji = '☀';
  draft.tiles[1].emoji = '☀️';
  run.pictures = run.pictures.map(({ index }) => ({ index, source: 'emoji' }));
  expect((await measure(store, run, item, 0)).checks).toMatchObject({
    'Language coverage': true,
    'No conflicting artwork': false,
  });
});

it.each(['tiles', 'pictures'] as const)('unshuffles anonymous %s grades and scores only generated replies', async stage => {
  const input = spec();
  if (stage === 'pictures') input.scenario.fixed = fixtureDraft(input.scenario);
  input.config.draft.model = 'hidden-model';
  const runtime = await environment(false);
  const entries = await Promise.all(
    [0, 1].map(async i => {
      const run = await runExperiment({ ...input, stage }, runtime, store);
      run.draft!.title = 'Board ' + i;
      return { run, measurement: await measure(store, run, cases[0], 0) };
    }),
  );
  let valid = true;
  const mock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string);
    expect(init!.body).not.toContain('hidden-model');
    expect(init!.body).not.toContain(entries[0].run.id);
    const grades = body.input[1].content
      .filter((c: { text?: string }) => c.text && JSON.parse(c.text).board)
      .map((c: { text: string }) => {
        const { position, board, gradeReply } = JSON.parse(c.text);
        expect(gradeReply).toBe(stage === 'tiles');
        const fit = board.title === 'Board 0' ? 5 : 1;
        const visuals = (stage === 'pictures') === valid ? 4 : null;
        return { position, fit, vocabulary: 4, parentReply: gradeReply ? 6 - fit : null, visuals, reason: 'Example' };
      });
    return Response.json({
      object: 'response',
      id: 'resp_fixture',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ grades }) }] }],
    });
  });
  vi.stubGlobal('fetch', mock);
  await judge(store, 'test', entries, new AbortController().signal);
  expect(entries.map(e => e.measurement.model?.fit)).toEqual([5, 1]);
  expect(entries.map(e => e.measurement.model?.['Parent reply'])).toEqual(stage === 'tiles' ? [1, 5] : [undefined, undefined]);
  expect(entries[0].measurement.model?.visuals).toBe(stage === 'pictures' ? 4 : undefined);
  valid = false;
  await expect(judge(store, 'test', entries, new AbortController().signal)).rejects.toThrow(/Incomplete grading/);
});

it('makes authentication failures available to the batch runner without storing credentials or response bodies', async () => {
  const mock = vi.fn(async () => Response.json({ error: { message: 'private error' } }, { status: 401 }));
  vi.stubGlobal('fetch', mock);
  const live = { ...await environment(false), live: true, key: 'secret-key' };
  const run = await runExperiment({ ...spec(), stage: 'tiles' }, live, store);
  expect(mock).toHaveBeenCalledOnce();
  expect(run.state).toBe('failed');
  const saved = await store.load(run.id);
  expect(saved.calls).toMatchObject([{ operation: 'draft', status: 401, outcome: 'failure' }]);
  expect(JSON.stringify(saved)).not.toMatch(/private error|secret-key/);
});

it('retains a rejected image separately, counts failed calls once and never leaks provider errors', async () => {
  const input = spec();
  input.stage = 'fresh';
  input.indices = [0];
  input.scenario.fixed = fixtureDraft(input.scenario);
  input.config.image.model = 'trial-image';
  input.config.prompts.pictures.color = 'A bold new illustration brief';
  input.config.validation = { model: 'trial-matcher', effort: 'medium' };
  const png = await sharp({ create: { width:64, height:64, channels:4, background:'orange' } }).png().toBuffer();
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json:png.toString('base64') }] }))
    .mockResolvedValueOnce(Response.json({ object:'response', status:'completed', output:[{type:'message',role:'assistant',content:[
      {type:'output_text',text:JSON.stringify({selections:[{id:'1',candidate:null}]})},
    ]}] }))
    .mockResolvedValueOnce(Response.json({ error: { message:'private body' } },{status:503}));
  vi.stubGlobal('fetch',fetch);
  const live = { ...await environment(false), live:true, key:'secret-key' };
  const run = await runExperiment(input,live,store);
  expect(JSON.parse(fetch.mock.calls[0][1].body).prompt).toContain(input.config.prompts.pictures.color);
  expect(run.pictures[0]).toMatchObject({ source:'fallback',validation:'rejected',rejected:expect.any(String) });
  await expect(store.media(run.id,run.pictures[0].rejected+'.png')).resolves.toBeInstanceOf(Buffer);
  const validation = JSON.parse(fetch.mock.calls[1][1].body);
  expect(validation).toMatchObject({model:'trial-matcher',reasoning:{effort:'medium'}});
  expect(JSON.parse(validation.input[1].content[2].text)).toMatchObject({ card: '1', candidate: '1-1' });
  expect(run.calls.map(c => c.model)).toEqual(['trial-image','trial-matcher']);
  const failed = await runExperiment(input,live,store);
  expect(failed.calls).toMatchObject([{ operation:'generate',outcome:'failure' }]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(await store.load(failed.id))).not.toMatch(/private body|secret-key/);
});
