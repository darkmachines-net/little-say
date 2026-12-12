/** @file Checks transaction counts, scoped lookups and commit-dependent URL cleanup in browser storage. */
import { afterEach, expect, it, vi } from 'vitest';
import { loadSpeechAssets, pruneSpeech } from './storage.web';

const transaction = vi.hoisted(() => vi.fn());
vi.mock('idb', () => ({ openDB: async () => ({ transaction }) }));
vi.mock('./audioDownload', () => ({}));
vi.mock('./pictureDownload', () => ({}));
afterEach(() => { vi.restoreAllMocks(); transaction.mockReset(); });

it('restores speech in one transaction and defers URL revocation until pruning commits', async () => {
  const id = 'a'.repeat(64);
  const records = [{ id, blob: new Blob(['clip']) }, { id: 'invalid', blob: new Blob() }];
  const cursor = (index: number): object | null => index < records.length
    ? { key: String(index), value: records[index], continue: async () => cursor(index + 1) } : null;
  transaction.mockReturnValue({ store: { openCursor: async () => cursor(0) }, done: Promise.resolve() });
  const result = await loadSpeechAssets();
  expect(Object.keys(result)).toEqual(['0']);
  expect(transaction).toHaveBeenCalledExactlyOnceWith('speech', 'readonly');
  let commit!: () => void;
  const clear = vi.fn();
  transaction.mockReturnValue({ store: { clear }, done: new Promise<void>(resolve => { commit = resolve; }) });
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const pending = pruneSpeech(new Set());
  await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
  expect(revoke).not.toHaveBeenCalled();
  commit();
  await pending;
  expect(revoke).toHaveBeenCalledWith(result['0'].uri);
});

it('looks up only requested keys and skips empty groups', async () => {
  const get = vi.fn();
  transaction.mockReturnValue({ store: { get }, done: Promise.resolve() });
  await loadSpeechAssets(new Set());
  expect(transaction).not.toHaveBeenCalled();
  await loadSpeechAssets(new Set(['first', 'second']));
  expect(transaction).toHaveBeenCalledOnce();
  expect(get.mock.calls).toEqual([['first'], ['second']]);
});
