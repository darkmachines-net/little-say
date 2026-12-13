/** @file Initializes the local library, retains board and creation media and serializes writes and retries. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { type Library, newLibrary, migrateDeviceSettings } from '@little-say/core';
import * as storage from './storage';

/**
 * Create a missing library with a single write and preserve load failures. Serialize optimistic edits and
 * save-before-display commits in one queue; expose retry and flushing of the queued tail.
 */
export function useLibrary() {
  const [library, setLibrary] = useState<Library | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const latest = useRef<Library | null>(null);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const sequence = useRef(0);
  const load = useCallback(async () => {
    setLoadError('');
    try {
      let value = await storage.loadLibrary();
      if (!value) { value = newLibrary(Intl.DateTimeFormat().resolvedOptions().locale); await storage.saveLibrary(value); }
      const migrated = migrateDeviceSettings(value);
      if (migrated !== value) { await storage.saveLibrary(migrated); value = migrated; }
      // Prune only during initial load, before transient drafts and undo history exist.
      const boards = [...value.boards];
      const draft = value.creationDraft;
      if (draft) boards.push(draft.board);
      if (draft?.suggestion) boards.push(draft.suggestion.base, draft.suggestion.board);
      const ids = new Set(boards.flatMap(b => b.tiles.flatMap(t => t.illustration.kind === 'photo' ? [t.illustration.assetId] : [])));
      await storage.pruneAssets(ids).catch(() => {});
      await storage.prunePictures(new Set(boards.flatMap(b => b.tiles.map(t => t.illustration)).flatMap(illustration => illustration.kind === 'library' || illustration.kind === 'generated' ? [illustration.assetId] : []))).catch(() => {});
      latest.current = value; setLibrary(value);
    } catch { setLoadError('Your saved boards could not be opened. They have not been reset. Check available device storage and try again.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const enqueue = useCallback((write: () => Promise<void>, failureMessage: string): Promise<void> => {
    setSaving(true);
    const currentSequence = ++sequence.current;
    // A failed write must not block retries. Only the newest queued write owns the visible status.
    const next = writes.current.catch(() => {}).then(write);
    writes.current = next;
    const settled = (message: string) => {
      if (currentSequence !== sequence.current) return;
      setError(message);
      setSaving(false);
    };
    void next.then(() => settled(''), () => settled(failureMessage));
    return next;
  }, []);
  const change = useCallback((update: (current: Library) => Library): Promise<void> => {
    if (!latest.current) return Promise.reject(new Error('The library is still opening.'));
    const value = update(latest.current);
    latest.current = value;
    setLibrary(value);
    return enqueue(() => storage.saveLibrary(value), 'Changes are on screen but could not be saved. Free some device storage, then retry before closing the app.');
  }, [enqueue]);
  const retry = useCallback(() => change(current => current), [change]);
  // Evaluate the updater in queue order and publish only after a successful write.
  const commit = useCallback((update: (current: Library) => Library): Promise<void> => {
    return enqueue(async () => {
      if (!latest.current) throw new Error('The library is still opening.');
      const value = update(latest.current);
      await storage.saveLibrary(value);
      latest.current = value; setLibrary(value);
    }, 'Changes could not be saved. Check available device storage and try again.');
  }, [enqueue]);
  // Sync uses the optimistic serialized path: a foreground edit during the disk write stays newer
  // than the downloaded snapshot, and the cloud acknowledgement is saved alongside its merge.
  const mergeSync = change;
  return { library, current: latest, change, commit, mergeSync, saving, error, loadError, reload: load, retry, flush: () => writes.current };
}
