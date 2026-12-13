/** @file Resolves claimed picture jobs, verifies stored artwork and shares catalog downloads across callers. */

import { createHash } from 'node:crypto';
import { cacheStore, type CacheStore } from '../hosting/storage';
import { pictureAssetIdSchema, resolvedPictureSchema, type PictureJobRequest, type CatalogEntry, type ResolvedPicture } from '@little-say/core';
import { searchPictures, catalogPicture, downloadCatalogPicture, normalizePicture } from './catalog';
import { type PictureProvider, type PictureCandidate } from './provider';
import seeds from './data/picture-seeds.json';
import generatedSeeds from './data/generated-picture-seeds.json';

const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** Release one cancelled subscriber without aborting catalog loads shared by other jobs. */
function waitForShared<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    const clean = () => signal.removeEventListener('abort', cancel);
    signal.addEventListener('abort', cancel, { once: true });
    work.then(value => { clean(); resolve(value); }, error => { clean(); reject(error); });
    if (signal.aborted) { clean(); cancel(); }
  });
}

export class PictureJobError extends Error {
  /** Preserve a safe message and HTTP status without exposing provider response bodies. */
  constructor(message: string, readonly statusCode: number) { super(message); }
}

export class PictureJobs {
  private sourceLoads = new Map<string, Promise<{ entry: CatalogEntry; bytes: Buffer; picture: ResolvedPicture }>>();
  private storage: CacheStore;
  /** Open the asset cache. The durable worker owns scheduling, request identity and cancellation. */
  constructor(directory: string | CacheStore, readonly provider?: PictureProvider, readonly generationEnabled = false) {
    this.storage = cacheStore(directory);
  }

  /** Return a valid immutable PNG, or null for a missing/corrupt/invalid asset ID. */
  async read(id: string): Promise<Buffer | null> {
    if (!pictureAssetIdSchema.safeParse(id).success) return null;
    try { const bytes = await this.storage.read(`${id}.png`); return hash(bytes) === id && bytes.length <= 8 * 1024 * 1024 ? bytes : null; }
    catch (error) { if (missing(error)) return null; throw error; }
  }
  private async put(bytes: Buffer) { const id = hash(bytes); await this.storage.write(`${id}.png`, bytes); return id; }

  /** Persist normalized, validated image bytes; the caller owns semantic approval before publication. */
  async store(bytes: Buffer): Promise<string> { return this.put(await normalizePicture(bytes)); }

  /** Resolve a shipped, digest-verified library asset without any network access. */
  async seed(id: string): Promise<ResolvedPicture | null> {
    const seed = (seeds as Record<string, { png: string; digest: string }>)[id];
    const entry = catalogPicture(id);
    if (!seed || !entry) return null;
    const bytes = Buffer.from(seed.png, 'base64');
    if (hash(bytes) !== seed.digest) return null;
    return { kind: 'library', assetId: await this.put(bytes), style: entry.style, provenance: entry.provenance };
  }

  /** Load a reviewed color illustration with original provenance and a verified PNG digest. */
  async generatedSeed(meaning: string): Promise<ResolvedPicture | null> {
    const seed = (generatedSeeds as Record<string, { version: number; png: string; picture: unknown }>)[meaning];
    if (!seed || seed.version !== 1) return null;
    const parsed = resolvedPictureSchema.safeParse(seed.picture);
    if (!parsed.success || parsed.data.kind !== 'generated' || parsed.data.description !== meaning) return null;
    const bytes = Buffer.from(seed.png, 'base64');
    if (hash(bytes) !== parsed.data.assetId) return null;
    await this.put(bytes); return parsed.data;
  }

  /** Download/cache a catalog-owned source without invoking AI, suitable for manual picture selection. */
  async library(id: string): Promise<{ entry: CatalogEntry; bytes: Buffer; picture: ResolvedPicture }> {
    const existing = this.sourceLoads.get(id); if (existing) return existing;
    const task = this.loadSource(id).finally(() => this.sourceLoads.delete(id));
    this.sourceLoads.set(id, task); return task;
  }
  private async loadSource(id: string) {
    const entry = catalogPicture(id); if (!entry) throw new PictureJobError('Unknown library picture.', 404);
    const name = `source-${hash(JSON.stringify(entry.provenance))}.json`;
    try {
      const picture = resolvedPictureSchema.parse(JSON.parse((await this.storage.read(name)).toString()));
      const bytes = picture.kind !== 'unresolved' ? await this.read(picture.assetId) : null;
      if (bytes) return { entry, bytes, picture };
    } catch (error) { if (!missing(error) && !(error instanceof SyntaxError) && (error as Error).name !== 'ZodError') throw error; }
    const seed = (seeds as Record<string, { png: string; digest: string }>)[id];
    const bundled = seed && Buffer.from(seed.png, 'base64');
    const bytes = bundled && hash(bundled) === seed.digest ? bundled : await downloadCatalogPicture(entry);
    const picture: ResolvedPicture = { kind: 'library', assetId: await this.put(bytes), style: entry.style, provenance: entry.provenance };
    await this.storage.write(name, JSON.stringify(picture)); return { entry, bytes, picture };
  }

  /** Resolve a single claimed operation, checking cancellation before provider calls and cache writes. */
  async resolve(input: PictureJobRequest, signal: AbortSignal): Promise<ResolvedPicture> {
    signal.throwIfAborted();
    const unresolved = (reason: string): ResolvedPicture => ({ kind: 'unresolved', reason });
    if (!this.provider) return unresolved('Automatic matching needs AI. Search the library or choose an emoji or photo.');
    const key = hash(JSON.stringify({ concept: input.concept, style: 'color', mode: input.mode, neighbors: input.neighbors, model: this.provider.model, version: 1 }));
    if (!input.regenerate) {
      try {
        const result = resolvedPictureSchema.parse(JSON.parse((await this.storage.read(`match-${key}.json`)).toString()));
        if (result.kind !== 'unresolved' && (result.kind !== 'generated' || input.allowGeneration) && await this.read(result.assetId)) return result;
      } catch (error) { if (!missing(error) && !(error instanceof SyntaxError) && (error as Error).name !== 'ZodError') throw error; }
    }
    if (input.mode !== 'generated' && !input.regenerate) {
      signal.throwIfAborted();
      const entries = [...new Map(input.concept.searchTerms.flatMap(term => searchPictures(term, 4)).map(entry => [entry.id, entry])).values()].slice(0, 6);
      const loaded = await waitForShared(Promise.allSettled(entries.map(entry => this.library(entry.id))), signal);
      signal.throwIfAborted();
      const sources = loaded.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      const selected = await this.provider.select(input.concept, sources.map(source => ({ id: source.entry.id, name: source.entry.name, bytes: source.bytes })), input.neighbors, signal);
      signal.throwIfAborted();
      const picture = sources.find(source => source.entry.id === selected)?.picture;
      if (picture) { await this.storage.write(`match-${key}.json`, JSON.stringify(picture)); return picture; }
    }
    signal.throwIfAborted();
    if (input.mode === 'library' || !input.allowGeneration || !this.generationEnabled) return unresolved('No clear library match. Choose another picture or enable AI pictures.');
    signal.throwIfAborted();
    const bytes = await normalizePicture(await this.provider.generate(input.concept, signal));
    signal.throwIfAborted();
    const chosen = await this.provider.select(input.concept, [{ id: 'generated', name: input.concept.description, bytes }], input.neighbors, signal);
    signal.throwIfAborted();
    if (!chosen) return unresolved('The generated picture did not clearly represent this card. Try a more specific description.');
    const picture: ResolvedPicture = { kind: 'generated', assetId: await this.put(bytes), description: input.concept.description, style: 'color', model: this.provider.model };
    await this.storage.write(`match-${key}.json`, JSON.stringify(picture)); return picture;
  }

  /** Inspect stored image pixels as a board, including deterministic duplicate detection for distinct meanings. */
  async review(cards: { id: string; assetId: string; concept: PictureJobRequest['concept'] }[]): Promise<string[]> {
    if (!this.provider) throw new PictureJobError('Picture review needs AI configured on the server.', 503);
    const candidates: (PictureCandidate & { concept: PictureJobRequest['concept'] })[] = [];
    const rejected = new Set<string>();
    for (const card of cards) {
      const bytes = await this.read(card.assetId);
      if (!bytes) { rejected.add(card.id); continue; }
      if (cards.some(other => other.id !== card.id && other.assetId === card.assetId && other.concept.description.toLowerCase() !== card.concept.description.toLowerCase())) rejected.add(card.id);
      candidates.push({ id: card.id, name: card.concept.description, concept: card.concept, bytes });
    }
    for (const id of await this.provider.review(candidates)) rejected.add(id);
    return [...rejected];
  }
}
