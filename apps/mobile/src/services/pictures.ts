/** @file Stages manual picture work against the current board and verifies downloaded color artwork. */

import * as Crypto from 'expo-crypto';
import { z } from 'zod';
import { defaultPicturePolicy, pictureAnalysisSchema, pictureJobSchema, pictureTargets, resolvedPictureSchema, catalogEntrySchema, searchEmoji, type Board, type PictureBatch, type PicturePolicy, type Tile } from '@little-say/core';
import { apiFetch, backendUrl } from './api';
import { savePictureAsset } from '../data/storage';

const json = (body: unknown, signal?: AbortSignal): RequestInit => ({ signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export type PictureTileState = PictureBatch['tiles'][number]['state'] | 'loading';
interface PictureWorkOptions {
  signal?: AbortSignal;
  targetIds?: Set<string>;
  restyle?: boolean;
  regenerate?: boolean;
  forceIds?: Set<string>;
  replaceProtected?: boolean;
  /** Report overall progress while staging changes for explicit approval. */
  progress?: (message: string) => void;
}

/** Download a resolved picture before its reference is eligible for a board save. */
async function storeResolvedPicture(picture: Tile['illustration'], signal?: AbortSignal): Promise<void> {
  if (picture.kind === 'library' || picture.kind === 'generated') await savePictureAsset(picture.assetId, `${backendUrl()}/api/pictures/assets/${picture.assetId}.png`, signal);
}

/** Search the licensed symbol catalog for the supplied words. */
export async function searchLibraryPictures(query: string, signal?: AbortSignal) {
  return z.object({ entries: z.array(catalogEntrySchema) }).parse(await apiFetch(`/api/pictures/search?style=color&q=${encodeURIComponent(query)}`, { signal })).entries;
}

/** Download and verify the selected library asset from the configured service before returning it. */
export async function chooseLibraryPicture(id: string, signal?: AbortSignal) {
  const result = z.object({ picture: resolvedPictureSchema }).parse(await apiFetch(`/api/pictures/library/${encodeURIComponent(id)}`, { signal }));
  await storeResolvedPicture(result.picture, signal); return result.picture;
}

function pause(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(new Error('Picture work stopped.')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', cancel); resolve(); }, 1000);
    if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
  });
}

/** After the caller records AI consent, prepare a detached draft using card overrides, board policy or Automatic. Failures preserve saved images. */
export async function prepareBoardPictures(board: Board, options: PictureWorkOptions = {}): Promise<{ board: Board; issues: string[] }> {
  const policy: PicturePolicy = board.picturePolicy ?? defaultPicturePolicy;
  const result: Board = { ...board, picturePolicy: policy, tiles: board.tiles.map(tile => ({ ...tile })) };
  const issues: string[] = [];
  const fallbackIds = new Set<string>();
  const keptIds = new Set<string>();
  const bestEmoji = (tile: Tile, suggested?: string): Tile['illustration'] => ({ kind: 'emoji', emoji: suggested || (tile.illustration.kind === 'emoji' ? tile.illustration.emoji : searchEmoji(tile.label)[0]?.emoji ?? '💬') });
  const retain = (tile: Tile, suggested?: string) => {
    const existing = tile.illustration.kind !== 'emoji' && tile.illustration.kind !== 'unresolved';
    (existing ? keptIds : fallbackIds).add(tile.id);
    result.tiles = result.tiles.map(value => value.id === tile.id ? { ...value, illustration: existing ? tile.illustration : bestEmoji(tile, suggested) } : value);
  };
  const finish = () => {
    const summary = fallbackIds.size ? `Using the closest emoji for ${fallbackIds.size} ${fallbackIds.size === 1 ? 'card' : 'cards'} where clearer pictures were unavailable. You can save this board and change pictures later.` : '';
    const kept = keptIds.size ? 'Existing pictures were kept where replacements were unavailable.' : '';
    return { board: result, issues: [summary, kept, ...new Set(issues)].filter(Boolean) };
  };
  const eligible = board.tiles.filter(tile => (!options.targetIds || options.targetIds.has(tile.id)) && ((!tile.pictureOptions?.locked && tile.illustration.kind !== 'photo') || (options.replaceProtected && options.targetIds?.has(tile.id))));
  if (!eligible.length) return { board: result, issues };
  options.progress?.('Choosing pictures for your cards…');
  let analysis: z.infer<typeof pictureAnalysisSchema>;
  try {
    analysis = pictureAnalysisSchema.parse(await apiFetch('/api/pictures/analyze', json({ tiles: board.tiles.map(tile => ({ id: tile.id, label: tile.label, language: tile.language, emoji: tile.illustration.kind === 'emoji' ? tile.illustration.emoji : '', instruction: tile.pictureOptions?.instruction ?? '' })) }, options.signal)));
    if (analysis.tiles.length !== board.tiles.length || new Set(analysis.tiles.map(tile => tile.id)).size !== board.tiles.length || analysis.tiles.some(tile => !board.tiles.some(input => input.id === tile.id))) throw new Error('Incomplete picture meanings.');
  } catch (error) {
    if (options.signal?.aborted) throw error;
    for (const tile of eligible) retain(tile);
    return finish();
  }
  const concepts = new Map(analysis.tiles.map(tile => [tile.id, tile.concept]));
  const emoji = new Map(analysis.tiles.map(tile => [tile.id, tile.emoji]));
  const targets = pictureTargets(board.tiles.map(tile => ({ id: tile.id, emoji: tile.illustration.kind === 'emoji' ? tile.illustration.emoji : '', concept: concepts.get(tile.id)!, locked: !eligible.some(value => value.id === tile.id), mode: tile.pictureOptions?.mode })), policy);
  // A restyle or explicit regenerate resolves the complete eligible illustration set.
  if (options.restyle || options.regenerate) for (const tile of eligible) if ((tile.pictureOptions?.mode ?? policy.mode) !== 'emoji') targets.add(tile.id);
  for (const id of options.forceIds ?? []) if (eligible.some(tile => tile.id === id && (tile.pictureOptions?.mode ?? policy.mode) !== 'emoji')) targets.add(id);
  const forceIds = new Set(options.forceIds);
  const existing = eligible.flatMap(tile => tile.illustration.kind === 'library' || tile.illustration.kind === 'generated' ? [{ id: tile.id, assetId: tile.illustration.assetId, concept: concepts.get(tile.id)! }] : []);
  if (existing.length && !options.restyle && !options.regenerate) {
    try {
      const review = z.object({ rejected: z.array(z.string()) }).parse(await apiFetch('/api/pictures/review', json({ cards: existing }, options.signal)));
      for (const id of review.rejected) if (existing.some(card => card.id === id)) { targets.add(id); forceIds.add(id); }
    } catch (error) { if (options.signal?.aborted) throw error; issues.push('Existing pictures could not be checked. They have been kept.'); }
  }
  for (const tile of result.tiles) tile.pictureConcept = concepts.get(tile.id);
  for (const tile of result.tiles) if (eligible.some(value => value.id === tile.id) && (tile.pictureOptions?.mode ?? policy.mode) === 'emoji') {
    tile.illustration = { kind: 'emoji', emoji: emoji.get(tile.id)! };
  }
  const todo = eligible.filter(tile => (tile.pictureOptions?.mode ?? policy.mode) !== 'emoji' && targets.has(tile.id) && (options.restyle || options.regenerate || forceIds.has(tile.id) || tile.illustration.kind === 'emoji' || tile.illustration.kind === 'unresolved'));
  const progress = (done: number) => options.progress?.(`Improving ${todo.length} ${todo.length === 1 ? 'card picture' : 'card pictures'} · ${done} of ${todo.length} ready`);
  if (todo.length) progress(0);
  const draftId = Crypto.randomUUID(); let cursor = 0; let done = 0;
  const changed = new Set<string>();
  const worker = async () => {
    while (cursor < todo.length && !options.signal?.aborted) {
      const tile = todo[cursor++]; const id = Crypto.randomUUID();
      const cancel = () => { void apiFetch(`/api/pictures/jobs/${id}/cancel`, json({})).catch(() => {}); };
      options.signal?.addEventListener('abort', cancel, { once: true });
      try {
        const mode = tile.pictureOptions?.mode ?? policy.mode;
        let job = pictureJobSchema.parse(await apiFetch('/api/pictures/jobs', json({ requestId: id, draftId, tileId: tile.id, concept: concepts.get(tile.id), style: 'color', mode: mode === 'emoji' ? 'auto' : mode, allowGeneration: mode !== 'library', regenerate: Boolean(options.regenerate), neighbors: board.tiles.filter(other => other.id !== tile.id).map(other => concepts.get(other.id)!.description) }, options.signal)));
        while (job.state === 'queued' || job.state === 'working') { await pause(options.signal); job = pictureJobSchema.parse(await apiFetch(`/api/pictures/jobs/${id}`, { signal: options.signal })); }
        if (job.id !== id || job.draftId !== draftId || job.tileId !== tile.id) throw new Error('This picture belongs to an older draft.');
        if (job.state !== 'complete' || !job.result) throw new Error(job.error || 'Picture work stopped.');
        const picture = job.result;
        if (picture.kind === 'unresolved') throw new Error(picture.reason);
        if (picture.kind === 'generated' && mode === 'library') throw new Error('This picture does not match your source permission.');
        await storeResolvedPicture(picture, options.signal);
        result.tiles = result.tiles.map(value => value.id === tile.id ? { ...value, illustration: picture } : value); changed.add(tile.id);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        retain(tile, emoji.get(tile.id));
      } finally { options.signal?.removeEventListener('abort', cancel); done++; progress(done); }
    }
  };
  await Promise.all([worker(), worker()]);
  if (options.signal?.aborted) throw new Error('Picture work stopped.');
  if (changed.size) {
    options.progress?.('Checking that the new pictures match your words…');
    const cards = result.tiles.flatMap(tile => (tile.illustration.kind === 'library' || tile.illustration.kind === 'generated') ? [{ id: tile.id, assetId: tile.illustration.assetId, concept: concepts.get(tile.id)! }] : []);
    try {
      const review = z.object({ rejected: z.array(z.string()) }).parse(await apiFetch('/api/pictures/review', json({ cards }, options.signal)));
      if (review.rejected.some(id => !cards.some(card => card.id === id))) throw new Error('Invalid picture review.');
      for (const id of review.rejected) {
        const original = board.tiles.find(tile => tile.id === id)!;
        if (changed.has(id)) retain(original, emoji.get(id));
      }
    } catch (error) { if (options.signal?.aborted) throw error; issues.push('The final picture review was unavailable. Check each picture before saving.'); }
  }
  return finish();
}
