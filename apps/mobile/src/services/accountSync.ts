/** @file Exchanges owner-scoped snapshots and reuses verified asset hashes within each sync to preserve local edits and offline playback. */

import * as Crypto from 'expo-crypto';
import { boardAssetKeys, mergeAssets, mergeBoards, syncSnapshotSchema, type Board, type Library, type SyncAsset, type SyncSnapshot } from '@little-say/core';
import * as storage from '../data/storage';
import { apiFetch } from './api';
import { type AccountSession } from './accountSession';
import { accountAuthHeaders } from './firebaseAccount';

/** Call only the session's original server; browsers send their HttpOnly cookie and native sends its token. */
export async function accountRequest(session: AccountSession, path: string, body?: unknown, signal?: AbortSignal) {
  return apiFetch(session.server, `/api/account${path}`, {
    credentials: 'include', method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Little-Say-Account': session.account.id, ...await accountAuthHeaders(session, body !== undefined), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, signal, true);
}
/** Compute the shared SHA-256 asset identity on both native and web. */
async function assetHash(bytes: Uint8Array) {
  const hash = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
function encode(bytes: Uint8Array) {
  let text = ''; for (let offset = 0; offset < bytes.length; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(text);
}
function decode(value: string) { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }
async function localAssets(boards: Board[]) {
  const required = boardAssetKeys(boards);
  const candidates: Pick<SyncAsset, 'kind' | 'id' | 'key'>[] = [...required.images].map(key => {
    const [kind, id] = key.split(':'); return { kind: kind as 'photo' | 'picture', id };
  });
  const audio = await storage.loadSpeechAssets(required.speech);
  for (const key of required.speech) if (audio[key]) candidates.push({ kind: 'speech', id: audio[key].id, key });
  const assets: SyncAsset[] = [];
  for (const asset of candidates) {
    const bytes = await storage.readSyncAsset(asset);
    if (bytes) assets.push({ ...asset, hash: await assetHash(bytes) });
  }
  return assets;
}

/** Report whether a local library belongs to a different account or server. */
export function ownedByOtherAccount(library: Library, accountId: string, server: string) {
  const owner = library.sync ?? library.pendingOwner;
  return Boolean(owner && (owner.accountId !== accountId || owner.server !== server));
}
/** Prune unreferenced media. Propagate storage failures so sign-in can retry before showing private data. */
export async function pruneLocalMedia(boards: Board[]) {
  const required = boardAssetKeys(boards);
  const photos = new Set<string>();
  const pictures = new Set<string>();
  for (const key of required.images) {
    const [kind, id] = key.split(':');
    if (kind === 'photo') photos.add(id);
    else if (kind === 'picture') pictures.add(id);
  }
  await Promise.all([
    storage.pruneAssets(photos),
    storage.prunePictures(pictures),
    storage.pruneSpeech(required.speech),
  ]);
}
function assetIdentity(asset: SyncAsset) {
  return JSON.stringify([asset.kind, asset.id, asset.key]);
}

/**
 * Restore and upload verified files before committing the complete backup. Record restored speech
 * keys as writes succeed so retries can refresh those clips even after a revision conflict.
 */
export async function syncAccount(library: Library, session: AccountSession, signal: AbortSignal, restoredSpeech?: Set<string>): Promise<SyncSnapshot> {
  const remote = syncSnapshotSchema.parse(await accountRequest(session, '/backup', undefined, signal));
  // Never merge or upload local boards/media owned by another account on a shared device.
  const foreign = ownedByOtherAccount(library, session.account.id, session.server);
  const localBoards = foreign ? [] : library.boards;
  const baseline = !foreign && library.sync ? library.sync.snapshot : { revision: 0, boards: [], assets: [] };
  const local = foreign ? [] : await localAssets(localBoards);
  // Stable conflict IDs make retry after a lost commit response idempotent.
  const conflictIds = new Map(await Promise.all(localBoards.map(async board => [board.id, `conflict_${await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify(board))}`] as const)));
  const boards = mergeBoards(baseline.boards, localBoards, remote.boards, board => conflictIds.get(board.id)!);
  const assets = mergeAssets(boards, baseline.assets, local, remote.assets);
  const available = new Set(remote.assets.map(asset => asset.hash));
  const verified = new Map(local.map(asset => [assetIdentity(asset), asset.hash]));
  for (const asset of assets) {
    if (signal.aborted) throw new Error('Sync cancelled. Your local boards are unchanged.');
    // Do not retain a whole library of bytes. Re-read and verify the actual payload for uploads.
    const matches = verified.get(assetIdentity(asset)) === asset.hash;
    if (matches && available.has(asset.hash)) continue;
    const bytes = foreign ? null : await storage.readSyncAsset(asset);
    if (bytes && await assetHash(bytes) === asset.hash) {
      if (!available.has(asset.hash)) {
        if (bytes.length > 10 * 1024 * 1024) throw new Error('A picture or audio file exceeds the 10 MB backup limit.');
        await accountRequest(session, `/assets/${asset.hash}`, { data: encode(bytes) }, signal); available.add(asset.hash);
      }
      // A native file may exist while its pronunciation index still points at a different take.
      if (asset.kind === 'speech' && !matches) {
        await storage.writeSyncAsset(asset, bytes);
        restoredSpeech?.add(asset.key!);
      }
    } else {
      const response = await accountRequest(session, `/assets/${asset.hash}`, undefined, signal);
      if (typeof response.data !== 'string' || response.data.length > 14 * 1024 * 1024) throw new Error('A backup file could not be read.');
      const restored = decode(response.data);
      if (await assetHash(restored) !== asset.hash) throw new Error('A backup file failed verification. Please try syncing again.');
      await storage.writeSyncAsset(asset, restored);
      if (asset.kind === 'speech') restoredSpeech?.add(asset.key!);
    }
  }
  const next = syncSnapshotSchema.parse({ revision: remote.revision, boards, assets });
  // A read-only pull does not consume a revision or contend with other devices.
  return JSON.stringify({ ...next, revision: 0 }) === JSON.stringify({ ...remote, revision: 0 }) ? remote : syncSnapshotSchema.parse(await accountRequest(session, '/backup', next, signal));
}
