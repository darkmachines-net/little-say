/** @file Verifies explicit board and card source changes, fallback, protected artwork and staged downloads. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { starterLibrary } from '../../../../tests/fixtures/library';
import { defaultPicturePolicy, type Board } from '@little-say/core';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), save: vi.fn() }));
vi.mock('./api', () => ({ apiFetch: mocks.fetch, backendUrl: () => 'https://private.example' }));
vi.mock('../data/storage', () => ({ savePictureAsset: mocks.save }));
vi.mock('expo-crypto', () => ({ randomUUID: () => globalThis.crypto.randomUUID() }));
import { prepareBoardPictures } from './pictures';

let board: Board;
beforeEach(() => {
  board = { ...starterLibrary().boards[0], picturePolicy: defaultPicturePolicy, tiles: starterLibrary().boards[0].tiles.slice(0, 2) };
  mocks.save.mockReset(); mocks.save.mockResolvedValue(undefined);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (path.endsWith('/analyze')) return { tiles: input.tiles.map((tile: any) => ({ id: tile.id, emoji: tile.emoji || '🐄', concept: { description: tile.label, searchTerms: [tile.label], features: [], emojiAccurate: false } })) };
    if (path.endsWith('/review')) return { rejected: [] };
    if (path.endsWith('/jobs')) return { id: input.requestId, draftId: input.draftId, tileId: input.tileId, state: 'complete', result: { kind: 'generated', assetId: 'a'.repeat(64), style: 'color', description: input.concept.description, model: 'test' } };
    throw new Error('Unexpected request');
  });
});
describe('staged client pictures', () => {
  for (const mode of ['library', 'emoji'] as const) it(`respects the ${mode} policy until the board switches to generated pictures`, async () => {
    board.picturePolicy = { ...defaultPicturePolicy, mode };
    const inherited = await prepareBoardPictures(board, { restyle: true, regenerate: true });
    const jobs = mocks.fetch.mock.calls.filter(call => call[0].endsWith('/jobs'));
    if (mode === 'emoji') expect(jobs).toHaveLength(0);
    else { expect(jobs).toHaveLength(2); expect(jobs.every(call => !JSON.parse(call[1].body).allowGeneration)).toBe(true); }
    expect(inherited.board.tiles.every(tile => tile.illustration.kind === 'emoji')).toBe(true);
    mocks.fetch.mockClear();
    board.picturePolicy = { ...defaultPicturePolicy, mode: 'generated' };
    const explicit = await prepareBoardPictures(board, { restyle: true, regenerate: true });
    expect(explicit.board.tiles.every(tile => tile.illustration.kind === 'generated')).toBe(true);
    expect(mocks.fetch.mock.calls.filter(call => call[0].endsWith('/jobs')).every(call => JSON.parse(call[1].body).allowGeneration)).toBe(true);
  });

  it('keeps accurate emoji without creating picture jobs', async () => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (...args: any[]) => {
      const result = await original(...args);
      if (args[0].endsWith('/analyze')) result.tiles.forEach((tile: any) => { tile.concept.emojiAccurate = true; });
      return result;
    });
    const result = await prepareBoardPictures(board);
    expect(result.board.tiles.map(tile => tile.illustration)).toEqual(board.tiles.map(tile => tile.illustration));
    expect(mocks.fetch.mock.calls.map(call => call[0])).toEqual(['/api/pictures/analyze']);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('fills only the emoji gap and keeps good emoji and saved library artwork intact', async () => {
    board = { ...starterLibrary().boards[0], picturePolicy: defaultPicturePolicy, tiles: starterLibrary().boards[0].tiles.slice(0, 3) };
    board.tiles[1].illustration = { kind: 'library', assetId: 'c'.repeat(64), style: 'color', provenance: { library: 'mulberry', sourceId: 'sheep', sourceUrl: 'https://mulberrysymbols.org/', author: 'Steve Lee', license: 'CC-BY-SA-4.0', modified: '' } };
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (...args: any[]) => {
      const result = await original(...args);
      if (args[0].endsWith('/analyze')) result.tiles[0].concept.emojiAccurate = true;
      return result;
    });
    const result = await prepareBoardPictures(board);
    expect(result.board.tiles.map(tile => tile.illustration.kind)).toEqual(['emoji', 'library', 'generated']);
    expect(result.board.tiles.slice(0, 2).map(tile => tile.illustration)).toEqual(board.tiles.slice(0, 2).map(tile => tile.illustration));
    expect(mocks.fetch.mock.calls.filter(call => call[0].endsWith('/jobs')).map(call => JSON.parse(call[1].body).tileId)).toEqual([board.tiles[2].id]);
  });
  it('does not accept a generated result when image generation was not permitted', async () => {
    for (const tile of board.tiles) tile.pictureOptions = { mode: 'library', instruction: '', locked: false };
    const result = await prepareBoardPictures(board);
    expect(result.board.tiles.every(tile => tile.illustration.kind === 'emoji')).toBe(true);
    expect(result.issues).toHaveLength(1); expect(result.issues[0]).toContain('closest emoji for 2 cards'); expect(mocks.save).not.toHaveBeenCalled();
    expect(board.tiles.every(tile => tile.illustration.kind === 'emoji')).toBe(true);
  });
  it('preserves a saved picture after a failed replacement download', async () => {
    board.tiles[0].illustration = { kind: 'generated', assetId: 'b'.repeat(64), style: 'color', description: 'cow', model: 'test' };
    mocks.save.mockRejectedValue(new Error('Storage full'));
    const result = await prepareBoardPictures(board, { restyle: true });
    expect(result.board.tiles[0].illustration).toEqual(board.tiles[0].illustration);
    expect(result.issues.join(' ')).toContain('Existing pictures were kept');
  });
  it('does not send photos or protected picture assets in matching requests', async () => {
    board.tiles[0].illustration = { kind: 'photo', assetId: 'private-path', zoom: 1, x: 0, y: 0 };
    board.tiles[0].pictureOptions = { locked: true, instruction: '' };
    const result = await prepareBoardPictures(board);
    expect(result.board.tiles[0].illustration).toEqual(board.tiles[0].illustration);
    expect(JSON.stringify(mocks.fetch.mock.calls)).not.toContain('private-path');
    expect(mocks.fetch.mock.calls.filter(call => call[0].endsWith('/jobs'))).toHaveLength(1);
  });
  it('rejects a picture response belonging to another draft before downloading it', async () => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (...args: any[]) => { const result = await original(...args); return args[0].endsWith('/jobs') ? { ...result, draftId: 'stale-draft' } : result; });
    const result = await prepareBoardPictures(board);
    expect(result.issues.join(' ')).toContain('closest emoji'); expect(mocks.save).not.toHaveBeenCalled();
  });
  it('restores a photo when its explicitly requested replacement fails the final visual review', async () => {
    const photo = { kind: 'photo' as const, assetId: 'private-photo', zoom: 1, x: 0, y: 0 };
    board.tiles[0].illustration = photo;
    board.tiles[0].pictureOptions = { locked: true, instruction: '' };
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (...args: any[]) => args[0].endsWith('/review') ? { rejected: [board.tiles[0].id] } : original(...args));
    const result = await prepareBoardPictures(board, { targetIds: new Set([board.tiles[0].id]), replaceProtected: true, restyle: true });
    expect(result.board.tiles[0].illustration).toEqual(photo);
    expect(result.issues.join(' ')).toContain('Existing pictures were kept');
    expect(JSON.stringify(mocks.fetch.mock.calls)).not.toContain('private-photo');
  });
  it('requests color illustrations for every restyled card', async () => {
    const result = await prepareBoardPictures(board, { restyle: true });
    expect(result.board.tiles.every(tile => tile.illustration.kind === 'generated' && tile.illustration.style === 'color')).toBe(true);
    const requests = mocks.fetch.mock.calls.filter(call => call[0].endsWith('/jobs')).map(call => JSON.parse(call[1].body));
    expect(requests).toHaveLength(2);
  });
  it('uses Automatic to fill gaps for boards with no explicit policy', async () => {
    delete board.picturePolicy;
    const result = await prepareBoardPictures(board);
    expect(result.board.tiles.every(tile => tile.illustration.kind === 'generated')).toBe(true);
    expect(mocks.fetch.mock.calls.filter(call => call[0].endsWith('/jobs')).every(call => JSON.parse(call[1].body).allowGeneration)).toBe(true);
  });
  it('keeps library-only requests generation-free and uses analyzed emoji for missing matches', async () => {
    board.picturePolicy = { ...defaultPicturePolicy, mode: 'library' };
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (...args: any[]) => {
      const result = await original(...args);
      if (args[0].endsWith('/analyze')) result.tiles.forEach((tile: any) => { tile.emoji = '🐑'; });
      return args[0].endsWith('/jobs') ? { ...result, result: { kind: 'unresolved', reason: 'No match. Enable AI pictures.' } } : result;
    });
    const result = await prepareBoardPictures(board);
    expect(result.board.tiles.map(tile => tile.illustration)).toEqual([{ kind: 'emoji', emoji: '🐑' }, { kind: 'emoji', emoji: '🐑' }]);
    expect(result.issues).toHaveLength(1); expect(result.issues[0]).not.toContain('Enable');
    expect(mocks.fetch.mock.calls.filter(call => call[0].endsWith('/jobs')).every(call => !JSON.parse(call[1].body).allowGeneration)).toBe(true);
  });
  it('stages verified pictures without changing the source board while downloads finish', async () => {
    let release!: () => void;
    mocks.save.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const progress = vi.fn();
    const work = prepareBoardPictures(board, { progress });
    await vi.waitFor(() => expect(progress).toHaveBeenCalledWith(expect.stringContaining('1 of 2 ready')));
    expect(board.tiles.every(tile => tile.illustration.kind === 'emoji')).toBe(true);
    release(); const result = await work;
    expect(result.board.tiles.map(tile => tile.illustration.kind)).toEqual(['generated', 'generated']);
    expect(board.tiles.every(tile => tile.illustration.kind === 'emoji')).toBe(true);
  });
  it('keeps a usable board when analysis or the final image review fails', async () => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockRejectedValueOnce(new Error('Offline'));
    const offline = await prepareBoardPictures(board);
    expect(offline.board.tiles.map(tile => tile.illustration)).toEqual(board.tiles.map(tile => tile.illustration));
    mocks.fetch.mockImplementation(async (...args: any[]) => args[0].endsWith('/review') ? { rejected: board.tiles.map(tile => tile.id) } : original(...args));
    const rejected = await prepareBoardPictures(board);
    expect(rejected.board.tiles.every(tile => tile.illustration.kind === 'emoji')).toBe(true); expect(rejected.issues).toHaveLength(1);
  });
});
