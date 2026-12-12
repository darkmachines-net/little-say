/** @file Batches IndexedDB speech reads and account-switch media pruning; focused schema imports keep public previews free of editor catalogs and IndexedDB side effects. */

import { openDB } from 'idb';
import { migrateLibrary, syncAssetSchema } from '@little-say/core/schema';
import { speechAssetIdSchema } from '@little-say/core/speech';
import { type SpeechAsset, type Library, type SyncAsset } from '@little-say/core';
import { downloadAudio } from './audioDownload';
import { downloadPicture } from './pictureDownload';
import { pictureAssetIdSchema } from '@little-say/core/pictures';
let database: ReturnType<typeof openDB> | undefined;
function getDatabase() {
  return database ??= openDB('little-say', 3, { upgrade(db, oldVersion) {
    if (oldVersion < 1) { db.createObjectStore('state'); db.createObjectStore('photos'); }
    if (oldVersion < 2) db.createObjectStore('speech');
    if (oldVersion < 3) db.createObjectStore('pictures');
  } });
}
const urls = new Map<string, string>();
/** Read and validate the browser library, returning null on first use and rejecting invalid saved data. */
export async function loadLibrary(): Promise<Library | null> {
  const value = await (await getDatabase()).get('state', 'library');
  return value ? migrateLibrary(value) : null;
}
/** Validate and replace the library, resolving only when the IndexedDB transaction completes. */
export async function saveLibrary(value: Library): Promise<void> {
  const db = await getDatabase();
  const tx = db.transaction('state', 'readwrite');
  await tx.store.put(migrateLibrary(value), 'library');
  await tx.done;
}
/** Fetch a selected image URI and store its blob under the local photo ID. */
export async function saveAsset(id: string, uri: string): Promise<void> {
  const blob = await (await fetch(uri)).blob();
  await (await getDatabase()).put('photos', blob, id);
}
/** Return a reusable blob URL for a stored photo, or null when no photo exists for the ID. */
export async function assetUri(id: string): Promise<string | null> {
  if (urls.has(id)) return urls.get(id)!;
  const blob = await (await getDatabase()).get('photos', id) as Blob | undefined;
  if (!blob) return null;
  const uri = URL.createObjectURL(blob); urls.set(id, uri); return uri;
}

const pictureUrls = new Map<string, string>();
/** Download a verified PNG before saving its local board reference; existing assets are reused. */
export async function savePictureAsset(id: string, url: string, signal?: AbortSignal): Promise<void> {
  pictureAssetIdSchema.parse(id);
  const db = await getDatabase(); if (await db.get('pictures', id)) return;
  const bytes = await downloadPicture(id, url, signal);
  await db.put('pictures', new Blob([bytes], { type: 'image/png' }), id);
}
/** Resolve a locally stored illustration to a reusable blob URL for offline rendering. */
export async function pictureUri(id: string): Promise<string | null> {
  pictureAssetIdSchema.parse(id);
  if (pictureUrls.has(id)) return pictureUrls.get(id)!;
  const blob = await (await getDatabase()).get('pictures', id) as Blob | undefined; if (!blob) return null;
  const uri = URL.createObjectURL(blob); pictureUrls.set(id, uri); return uri;
}
async function pruneImages(store: 'photos' | 'pictures', keep: Set<string>, cache: Map<string, string>) {
  const tx = (await getDatabase()).transaction(store, 'readwrite');
  const removed: string[] = [];
  await Promise.all([tx.done, (async () => {
    let cursor = await tx.store.openKeyCursor();
    while (cursor) {
      if (!keep.has(String(cursor.key))) {
        await tx.store.delete(cursor.key);
        removed.push(String(cursor.key));
      }
      cursor = await cursor.continue();
    }
  })()]);
  for (const key of removed) {
    const url = cache.get(key);
    if (url) URL.revokeObjectURL(url);
    cache.delete(key);
  }
}
/** Prune unreferenced PNG blobs and revoke their URLs only after commit. */
export async function prunePictures(keep: Set<string>): Promise<void> {
  await pruneImages('pictures', keep, pictureUrls);
}
/** Delete unreferenced photo blobs and revoke their URLs only after commit. */
export async function pruneAssets(keep: Set<string>): Promise<void> {
  await pruneImages('photos', keep, urls);
}
const audioUrls = new Map<string, string>();
function audioAsset(id: string, blob: Blob): SpeechAsset {
  let uri = audioUrls.get(id);
  if (!uri) { uri = URL.createObjectURL(blob); audioUrls.set(id, uri); }
  return { id, uri };
}
/** Delete unreferenced speech blobs and revoke unused object URLs. */
export async function pruneSpeech(keep: Set<string>): Promise<void> {
  const tx = (await getDatabase()).transaction('speech', 'readwrite');
  const keptIds = new Set<string>();
  await Promise.all([tx.done, (async () => {
    if (!keep.size) { await tx.store.clear(); return; }
    let cursor = await tx.store.openCursor();
    while (cursor) {
      if (keep.has(String(cursor.key))) {
        if (cursor.value?.id) keptIds.add(cursor.value.id);
      } else await cursor.delete();
      cursor = await cursor.continue();
    }
  })()]);
  for (const [id, uri] of audioUrls) if (!keptIds.has(id)) { URL.revokeObjectURL(uri); audioUrls.delete(id); }
}
/** Restore the full playback index in one cursor pass or fetch only requested keys in bounded groups. */
export async function loadSpeechAssets(keys?: ReadonlySet<string>): Promise<Record<string, SpeechAsset>> {
  const assets: Record<string, SpeechAsset> = {};
  if (keys?.size === 0) return assets;
  const db = await getDatabase();
  const add = (key: string, record?: { id: string; blob: Blob }) => {
    if (record && speechAssetIdSchema.safeParse(record.id).success && record.blob instanceof Blob) assets[key] = audioAsset(record.id, record.blob);
  };
  if (keys) {
    const names = [...keys];
    for (let i = 0; i < names.length; i += 128) {
      const tx = db.transaction('speech', 'readonly');
      await Promise.all([tx.done, ...names.slice(i, i + 128).map(async key => add(key, await tx.store.get(key)))]);
    }
  } else {
    const tx = db.transaction('speech', 'readonly');
    await Promise.all([tx.done, (async () => {
      let cursor = await tx.store.openCursor();
      while (cursor) {
        add(String(cursor.key), cursor.value);
        cursor = await cursor.continue();
      }
    })()]);
  }
  return assets;
}
/** Validate and download a speech clip, persist its blob, and return a reusable playable object URL. */
export async function saveSpeechAsset(key: string, id: string, url: string): Promise<SpeechAsset> {
  speechAssetIdSchema.parse(id);
  const bytes = await downloadAudio(url);
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'audio/wav' });
  await (await getDatabase()).put('speech', { id, blob }, key);
  return audioAsset(id, blob);
}

/** Read IndexedDB blobs directly for backup; object URLs and browser paths never leave this device. */
export async function readSyncAsset(asset: Pick<SyncAsset, 'kind' | 'id' | 'key'>): Promise<Uint8Array | null> {
  syncAssetSchema.parse({ ...asset, hash: '0'.repeat(64) });
  const db = await getDatabase();
  const value = await db.get(asset.kind === 'photo' ? 'photos' : asset.kind === 'picture' ? 'pictures' : 'speech', asset.key ?? asset.id);
  const blob = asset.kind === 'speech' ? value?.id === asset.id ? value.blob : null : value;
  return blob instanceof Blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/** Store restored image/audio blobs and refresh object URLs before boards become visible. */
export async function writeSyncAsset(asset: SyncAsset, bytes: Uint8Array): Promise<void> {
  syncAssetSchema.parse(asset);
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: asset.kind === 'photo' ? 'image/jpeg' : asset.kind === 'picture' ? 'image/png' : 'audio/wav' });
  await (await getDatabase()).put(asset.kind === 'photo' ? 'photos' : asset.kind === 'picture' ? 'pictures' : 'speech', asset.kind === 'speech' ? { id: asset.id, blob } : blob, asset.key ?? asset.id);
  const cache = asset.kind === 'photo' ? urls : asset.kind === 'picture' ? pictureUrls : audioUrls;
  const uri = cache.get(asset.id); if (uri) URL.revokeObjectURL(uri); cache.delete(asset.id);
}
