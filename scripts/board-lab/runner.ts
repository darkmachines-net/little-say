/** @file Runs isolated stages and picture comparisons and tracks which media bypassed the normal source policy. */
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { validateGeneratedBoard, speechKey, type GeneratedBoard, type ResolvedPicture } from '@little-say/core';
import { BoardPreparation } from '../../apps/server/src/board-preparation';
import { GenericContent } from '../../apps/server/src/generic-content';
import { genericConcepts } from '../../apps/server/src/generic-concepts';
import { draftFailure } from '../../apps/server/src/draft-diagnostics';
import { SpeechCache } from '../../apps/server/src/speech-cache';
import { SpeechSynthesisError } from '../../apps/server/src/synthesis';
import manifest from '../../apps/server/seeds/speech/manifest.json';
import { instructions, pictureInputs, speechInputs, speechPlan, specSchema, type RunResult, type RunSpec } from './contracts';
import { providers, type Runtime } from './providers';
import { RunStore } from './storage';

type Progress = (message: string) => void;
type Context = {
  runtime: Runtime;
  result: RunResult;
  store: RunStore;
  signal: AbortSignal;
  path: string;
  clients: ReturnType<typeof providers>;
  progress: Progress;
};
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

async function inherit(ctx: Context, draft: GeneratedBoard, indices: number[]) {
  const { spec, mode } = ctx.result;
  if (!spec.source || spec.stage === 'tiles') return;
  const old = await ctx.store.load(spec.source);
  if (!old.draft || old.mode !== mode || old.spec.candidateSets) return;
  const copy = async (name: string) => {
    const data = await ctx.store.media(old.id, name);
    await writeFile(join(ctx.path, 'media', name), data);
  };
  const fresh = spec.config.reuse === 'fresh';
  if (speechInputs(spec.config) === speechInputs(old.spec.config)) {
    const keys = new Set(
      speechPlan(
        draft,
        draft.tiles.map((_, i) => i),
      ).map(speechKey),
    );
    if (fresh && (spec.stage === 'all' || spec.stage === 'speech')) {
      for (const input of speechPlan(draft, indices, spec.language)) keys.delete(speechKey(input));
    }
    for (const clip of old.clips) {
      if (!keys.has(speechKey(clip))) continue;
      await copy(clip.id + '.wav');
      ctx.result.clips.push({ ...clip, source: 'cached' });
    }
  }
  for (const item of old.pictures) {
    const index = item.index;
    if (!draft.tiles[index] || pictureInputs(old.spec.config, old.draft, index) !== pictureInputs(spec.config, draft, index))
      continue;
    // Older snapshots only identify forced images on the run itself. Carry the flag through speech
    // and partial picture runs so a subsequent normal resolution still evaluates the board policy.
    const forced = item.forced ?? (
      (old.spec.stage === 'fresh' || (old.spec.stage !== 'speech' && old.spec.config.reuse === 'fresh')) &&
      (!old.spec.indices.length || old.spec.indices.includes(index))
    );
    // Never require a readable copy of the very asset the caller is trying to replace.
    if (
      spec.stage !== 'speech' &&
      indices.includes(index) &&
      (fresh || spec.stage === 'fresh' || forced || item.source === 'fallback')
    ) continue;
    if (item.picture && item.picture.kind !== 'unresolved') await copy(item.picture.assetId + '.png');
    if (item.rejected) await copy(item.rejected + '.png');
    ctx.result.pictures.push({ ...item, forced, source: item.source === 'fallback' ? 'fallback' : 'cached' });
  }
}

// Exercise the actual matcher without a catalog search, image generation or an answer-bearing filename.
async function matchPictures(ctx: Context, draft: GeneratedBoard, panels: string[][]) {
  const {
    result,
    clients: { jobs },
    signal,
  } = ctx;
  const assets = new Map<string, { picture: Exclude<ResolvedPicture, { kind: 'unresolved' }>; bytes: Buffer }>();
  for (const id of new Set(panels.flat())) {
    signal.throwIfAborted();
    const item = genericConcepts.find(c => c.id === id)!;
    const picture = item.source ? await jobs.seed(item.source) : await jobs.generatedSeed(item.id);
    if (!picture || picture.kind === 'unresolved') throw new Error('Missing reviewed artwork.');
    const bytes = await jobs.read(picture.assetId);
    if (!bytes) throw new Error('Missing reviewed image bytes.');
    assets.set(id, { picture, bytes });
  }
  const cards = panels.map((ids, index) => {
    const candidates = ids.map(id => ({ id, name: 'Candidate', bytes: assets.get(id)!.bytes }));
    result.pictures.push({ index, source: 'unmatched', candidateAssets: ids.map(id => assets.get(id)!.picture.assetId) });
    const tile = draft.tiles[index];
    const concept = tile.pictureConcept!;
    const instruction = tile.pictureOptions?.instruction;
    return {
      id: String(index),
      concept: instruction ? { ...concept, features: [...concept.features, 'Picture requirement: ' + instruction] } : concept,
      candidates,
    };
  });
  signal.throwIfAborted();
  const decisions = await jobs.provider!.selectBatch!(
    cards,
    cards.map(card => card.concept.description),
    signal,
  );
  for (const { id, candidate } of decisions) {
    if (candidate === null) continue;
    const row = result.pictures[Number(id)];
    row.source = 'bundled';
    row.picture = assets.get(candidate)!.picture;
  }
}

async function resolve(ctx: Context, draft: GeneratedBoard, indices: number[]) {
  const { result, clients, path, signal } = ctx;
  const { config, stage, scenario } = result.spec;
  if (result.spec.candidateSets) return matchPictures(ctx, draft, result.spec.candidateSets);
  const fresh = stage === 'fresh' || config.reuse === 'fresh';
  const selected = new Set(indices.filter(i => !result.pictures.some(row => row.index === i)));
  if (!selected.size) return;
  const input = structuredClone(draft);
  const retained = new Map(result.pictures.flatMap(row => row.picture ? [[row.index, row.picture] as const] : []));
  for (const index of selected) {
    result.pictures.push({ index, source: 'fallback', forced: fresh });
    if (fresh) {
      const tile = input.tiles[index];
      tile.replacePicture = true;
      tile.pictureOptions = { instruction: '', ...tile.pictureOptions, locked: true, mode: 'generated' };
    }
  }
  const item = (index: number) => result.pictures.find(row => row.index === index)!;
  const service = new BoardPreparation(
    join(path, 'batches'),
    clients.boards,
    clients.jobs,
    new GenericContent(join(path, 'generic')),
    undefined,
    2,
  );
  try {
    const batch = await service.resolveDraft(
      { ...scenario.request, preparationId: result.id },
      input,
      {
        indices: selected,
        retained,
        source(index, source) {
          item(index).source = source;
          ctx.progress('Picture ' + (index + 1) + ' · ' + source);
        },
        async generated(index, concept, bytes, accepted) {
          item(index).prompt = clients.prompts.pictureGenerationPrompt(concept);
          item(index).validation = accepted ? 'accepted' : 'rejected';
          if (!accepted) item(index).rejected = await clients.jobs.store(bytes);
        },
      },
      signal,
    );
    for (const row of batch.tiles) {
      if (!selected.has(row.index)) continue;
      if (row.state !== 'ready') {
        item(row.index).source = 'fallback';
        if (!signal.aborted)
          result.errors.push(
            'Picture ' + (row.index + 1) + ' · ' + (item(row.index).validation === 'rejected' ? 'rejected' : 'no approved match'),
          );
      } else item(row.index).picture = row.result;
    }
    result.pictures.sort((a, b) => a.index - b.index);
  } finally {
    service.close();
  }
}

async function speak(ctx: Context, draft: GeneratedBoard, indices: number[]) {
  const { result, clients, path, signal } = ctx;
  const { config, language } = result.spec;
  const queue = speechPlan(draft, indices, language);
  const seeds =
    config.reuse === 'normal' &&
    JSON.stringify(clients.profile) === JSON.stringify(manifest.profile) &&
    digest(JSON.stringify(config.prompts.speech)) === manifest.instructionsDigest;
  const cache = new SpeechCache(join(path, 'media'), clients.profile, async input => {
    const seed = seeds && manifest.clips.find(clip => speechKey(clip) === speechKey(input));
    if (seed) {
      const bytes = await readFile(join(import.meta.dirname, '../../apps/server/seeds/speech/audio', seed.id + '.wav'));
      if (digest(bytes) !== seed.id || bytes.length !== seed.bytes) throw new Error('Invalid speech seed.');
      return bytes;
    }
    signal.throwIfAborted();
    const start = Date.now();
    const call: RunResult['calls'][number] = {
      model: clients.profile.model,
      operation: 'speech',
      outcome: 'failure',
      milliseconds: 0,
    };
    try {
      const audio = await clients.synthesize(input, tokens => Object.assign(call, tokens));
      signal.throwIfAborted();
      call.outcome = 'success';
      return audio;
    } finally {
      call.milliseconds = Date.now() - start;
      if (ctx.runtime.live) result.calls.push(call);
    }
  });
  let done = 0;
  const total = queue.length;
  async function worker() {
    while (!signal.aborted && queue.length) {
      const input = queue.shift()!;
      const key = speechKey(input);
      const old = result.clips.find(c => speechKey(c) === key);
      if (old && config.reuse === 'normal') continue;
      result.clips = result.clips.filter(c => speechKey(c) !== key);
      try {
        const { id } = await cache.get(input, true);
        const bytes = await cache.read(id);
        if (!bytes) throw new Error('Missing WAV.');
        const bundled = seeds && manifest.clips.some(clip => clip.id === id);
        result.clips.push({
          ...input,
          id,
          prompt: clients.prompts.speechInstructions(input.language),
          seconds: (bytes.length - 44) / 48000,
          source: bundled ? 'bundled' : ctx.runtime.live ? 'generated' : 'fixture',
          verified: bundled || ctx.runtime.live,
        });
      } catch (error) {
        if (!signal.aborted)
          result.errors.push(
            'Speech ' +
              input.language +
              ' · ' +
              input.text +
              ' · ' +
              (error instanceof SpeechSynthesisError ? error.category : draftFailure(error).category),
          );
      }
      ctx.progress('Speech · ' + ++done + ' of ' + total);
    }
  }
  await Promise.all([worker(), worker()]);
}

/** Validate and detach inputs before paid work. Each invocation owns its clients, progress and durable outputs. */
export async function runExperiment(
  raw: RunSpec,
  runtime: Runtime,
  store: RunStore,
  signal = new AbortController().signal,
  progress: Progress = () => {},
): Promise<RunResult> {
  const spec = specSchema.parse(raw);
  const start = Date.now();
  const result: RunResult = {
    version: 1,
    id: randomUUID(),
    revision: runtime.revision,
    spec,
    mode: runtime.live ? 'live' : 'fixture',
    started: new Date(start).toISOString(),
    state: 'complete',
    milliseconds: 0,
    pictures: [],
    clips: [],
    calls: [],
    errors: [],
    instructions: instructions(spec.config, spec.scenario.request),
  };
  const path = store.path(result.id);
  await mkdir(join(path, 'media'), { recursive: true });
  const clients = providers(runtime, result, path, signal);
  const ctx = { runtime, result, store, signal, path, clients, progress };
  const { scenario, stage } = spec;
  let operation = 'Draft';
  try {
    signal.throwIfAborted();
    const request = scenario.request;
    const draftOnly = stage === 'tiles' || stage === 'all';
    progress(draftOnly ? 'Choosing tiles and translations…' : 'Loading fixed draft…');
    const generated = draftOnly ? await clients.boards.prepare(request, [], signal) : scenario.fixed!;
    const draft = validateGeneratedBoard(generated, request.board);
    if (draft.tiles.some(tile => !tile.pictureConcept)) throw new Error('Incomplete draft.');
    result.draft = draft;
    signal.throwIfAborted();
    if (!draft.needsClarification && stage !== 'tiles') {
      const indices = !draftOnly && spec.indices.length ? [...new Set(spec.indices)] : draft.tiles.map((_, i) => i);
      operation = 'Source snapshot';
      await inherit(ctx, draft, indices);
      signal.throwIfAborted();
      if (stage !== 'speech') {
        progress('Resolving pictures…');
        try {
          await resolve(ctx, draft, indices);
        } catch (error) {
          if (!signal.aborted) result.errors.push('Pictures · ' + draftFailure(error).category);
        }
      }
      signal.throwIfAborted();
      if (stage === 'speech' || stage === 'all') {
        operation = 'Speech';
        progress('Preparing speech…');
        await speak(ctx, draft, indices);
      }
    }
  } catch (error) {
    if (!signal.aborted) result.errors.push(operation + ' · ' + draftFailure(error).category);
  }
  result.milliseconds = Date.now() - start;
  result.state = signal.aborted ? 'cancelled' : result.errors.length ? (result.draft ? 'partial' : 'failed') : 'complete';
  await store.save(result);
  return result;
}
