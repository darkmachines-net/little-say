/** @file Verifies picture batches and policies, independent media downloads, fallbacks and cancellation. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type BoardProposal, defaultPicturePolicy, speechKey } from '@little-say/core';
import { starterLibrary } from '../../../../tests/fixtures/library';
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), save: vi.fn(), speech: vi.fn() }));
vi.mock('./api', () => ({ apiFetch: mocks.fetch, backendUrl: () => 'https://app.example' }));
vi.mock('../data/storage', () => ({ savePictureAsset: mocks.save, saveSpeechAsset: mocks.speech }));
import { prepareServerPictures } from './preparedPictures';

const id = '10000000-0000-4000-8000-000000000001';
const picture = { kind: 'generated' as const, assetId: 'a'.repeat(64), style: 'color' as const, description: 'cow', model: 'test' };
const envelope = (): BoardProposal => ({ boardId: null, baseRevision: null, proposal: { title: 'Animals', explanation: 'Here are animals.', needsClarification: false, picturePolicy: defaultPicturePolicy, tiles: [{ existingId: null, label: 'Cow', speech: 'Cow', language: 'en-US', color: 'sage', emoji: '🐄', pictureConcept: { description: 'cow', features: [], searchTerms: ['cow'], emojiAccurate: true } }] }, preparation: { id, state: 'complete', tiles: [{ index: 0, state: 'ready', result: picture }] } });
beforeEach(() => { vi.clearAllMocks(); mocks.save.mockResolvedValue(undefined); mocks.fetch.mockResolvedValue({}); });
afterEach(() => vi.useRealTimers());

it('publishes usable words immediately and only installs assets after their bytes are verified locally', async () => {
  let release!: () => void; mocks.save.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  const preview = vi.fn(), progress = vi.fn(), tileProgress = vi.fn();
  const work = prepareServerPictures(undefined, envelope(), { preview, progress, tileProgress });
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
  expect(preview).toHaveBeenCalledOnce();
  expect(preview.mock.calls[0][0].tiles[0]).toMatchObject({ label: 'Cow', illustration: { kind: 'emoji' } });
  expect(progress).toHaveBeenLastCalledWith('Loading pictures · 0 of 1 ready');
  expect(tileProgress).toHaveBeenLastCalledWith('draft-1', 'loading');
  release(); const result = await work;
  expect(result.proposal.pictures![0].illustration).toEqual(picture);
  expect(progress).toHaveBeenLastCalledWith('Pictures prepared · 1 of 1 ready');
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('loads pictures and cached speech from the configured service without waiting on audio', async () => {
  const input = envelope();
  const clip = { id: 'b'.repeat(64), text: 'Cow', language: 'en-US' };
  input.speech = [clip];
  const speechReady = vi.fn();
  let finish!: () => void;
  mocks.speech.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const result = await prepareServerPictures(undefined, input, { speechReady });
  expect(mocks.save).toHaveBeenCalledWith(picture.assetId, `https://app.example/api/pictures/assets/${picture.assetId}.png`, undefined);
  expect(mocks.speech).toHaveBeenCalledWith(speechKey(clip), clip.id, `https://app.example/api/speech/${clip.id}.wav`);
  expect(result.proposal.pictures![0].illustration).toEqual(picture);
  expect(speechReady).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(speechReady).toHaveBeenCalledOnce());
});

it('fills each downloaded picture without waiting for a slower card and keeps tile identities stable', async () => {
  const input = envelope();
  input.proposal.tiles.push({ ...input.proposal.tiles[0], label: 'Sheep' });
  const sheep = { ...picture, assetId: 'b'.repeat(64) };
  input.preparation!.tiles.push({ index: 1, state: 'ready', result: sheep });
  const releases = new Map<string, () => void>();
  mocks.save.mockImplementation((id: string) => new Promise<void>(resolve => { releases.set(id, resolve); }));
  const preview = vi.fn(), progress = vi.fn();
  const work = prepareServerPictures(undefined, input, { preview, progress });
  await vi.waitFor(() => expect(releases.size).toBe(2));
  const ids = preview.mock.calls[0][0].tiles.map((tile: { id: string }) => tile.id);
  releases.get(sheep.assetId)!();
  await vi.waitFor(() => expect(progress).toHaveBeenLastCalledWith('Loading pictures · 1 of 2 ready'));
  expect(preview.mock.lastCall![0].tiles.map((tile: { illustration: { kind: string } }) => tile.illustration.kind)).toEqual(['emoji', 'generated']);
  expect(preview.mock.lastCall![0].tiles.map((tile: { id: string }) => tile.id)).toEqual(ids);
  releases.get(picture.assetId)!(); await work;
});

it('keeps the initial words and ignores a late download after cancellation', async () => {
  let release!: () => void;
  mocks.save.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  const controller = new AbortController(), preview = vi.fn();
  const work = prepareServerPictures(undefined, envelope(), { signal: controller.signal, preview });
  const assertion = expect(work).rejects.toThrow('stopped');
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
  controller.abort(); release(); await assertion;
  expect(preview).toHaveBeenCalledOnce();
  expect(preview.mock.calls[0][0].tiles[0].illustration.kind).toBe('emoji');
});

it('reports failed downloads as kept fallbacks rather than ready pictures', async () => {
  mocks.save.mockRejectedValue(new Error('Offline'));
  const progress = vi.fn();
  const result = await prepareServerPictures(undefined, envelope(), { progress });
  expect(progress).toHaveBeenLastCalledWith('Pictures prepared · 0 of 1 ready · 1 kept');
  expect(result.proposal.pictures![0].illustration.kind).toBe('emoji');
  expect(result.issues).toHaveLength(1);
});

it('keeps the last visible preview stable and cancels its batch when saved during generation', async () => {
  const input = envelope(); input.preparation = { id, state: 'working', tiles: [{ index: 0, state: 'generating' }] };
  const controller = new AbortController(); const previews: unknown[] = [];
  const work = prepareServerPictures(undefined, input, { signal: controller.signal, preview: value => { previews.push(value); controller.abort(); } });
  await expect(work).rejects.toThrow('stopped');
  expect(previews).toHaveLength(1); expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.fetch.mock.calls.some(call => call[0] === `/api/pictures/batches/${id}/cancel`)).toBe(true);
});

it.each(['library', 'emoji'] as const)('keeps the emoji when a generated picture violates the %s policy', async mode => {
  const input = envelope(); input.proposal.picturePolicy = { mode };
  const result = await prepareServerPictures(undefined, input, {});
  expect(mocks.save).not.toHaveBeenCalled(); expect(result.proposal.pictures![0].illustration.kind).toBe('emoji'); expect(result.issues).toHaveLength(1);
});

it.each([
  { reason: 'missing', indices: [0] },
  { reason: 'duplicate', indices: [0, 0] },
  { reason: 'out-of-range', indices: [0, 2] },
])('rejects $reason tile indices before saving any picture', async ({ indices }) => {
  const input = envelope();
  input.proposal.tiles.push({ ...input.proposal.tiles[0], label: 'Sheep' });
  input.preparation!.tiles = indices.map(index => ({ index, state: 'ready', result: picture }));
  await expect(prepareServerPictures(undefined, input, {})).rejects.toThrow('Invalid picture batch');
  expect(mocks.save).not.toHaveBeenCalled();
});

it('rejects a poll for another draft before displaying or saving its pictures', async () => {
  vi.useFakeTimers();
  const input = envelope(), preview = vi.fn();
  mocks.fetch.mockResolvedValueOnce({ ...input.preparation, id: '10000000-0000-4000-8000-000000000002' });
  input.preparation = { id, state: 'working', tiles: [{ index: 0, state: 'generating' }] };
  const work = prepareServerPictures(undefined, input, { preview });
  const rejected = expect(work).rejects.toThrow('another draft');
  await vi.runAllTimersAsync();
  await rejected;
  expect(mocks.save).not.toHaveBeenCalled();
  expect(preview.mock.lastCall![0].tiles[0].illustration.kind).toBe('emoji');
  expect(mocks.fetch.mock.lastCall![0]).toBe(`/api/pictures/batches/${id}/cancel`);
});

it('keeps the visible photo when a requested replacement fails', async () => {
  const source = starterLibrary().boards[0];
  source.tiles[0].illustration = { kind: 'photo', assetId: 'private-photo', zoom: 1, x: 0, y: 0 };
  const input = envelope(); input.boardId = source.id; input.baseRevision = source.revision;
  input.proposal.tiles[0].existingId = source.tiles[0].id; input.proposal.tiles[0].replacePicture = true;
  input.preparation!.tiles[0] = { index: 0, state: 'fallback' };
  const result = await prepareServerPictures(source, input, {});
  expect(result.proposal.pictures![0].illustration).toEqual(source.tiles[0].illustration);
  expect(result.issues).toHaveLength(1);
});

it('retains a saved picture when a refinement only changes the words', async () => {
  const source = starterLibrary().boards[0];
  source.tiles[0].illustration = picture;
  const input = envelope();
  input.boardId = source.id; input.baseRevision = source.revision;
  input.proposal.tiles[0].existingId = source.tiles[0].id;
  input.proposal.tiles[0].label = 'A cow';
  input.preparation!.tiles[0] = { index: 0, state: 'ready' };
  const result = await prepareServerPictures(source, input, {});
  expect(result.proposal.pictures![0].illustration).toEqual(picture);
  expect(mocks.save).not.toHaveBeenCalled();
});
