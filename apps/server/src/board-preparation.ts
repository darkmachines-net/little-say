/** @file Publishes validated words and resolves picture batches while checking conflicts with retained and newly selected art. */

import { createHash } from 'node:crypto';
import { cacheStore, type CacheStore } from './hosting/storage';
import { pictureBatchSchema, proposalSchema, validateGeneratedBoard, defaultPicturePolicy, type BoardProposal, type GeneratedBoard, type PictureBatch, type PictureConcept, type ProposalRequest, type ResolvedPicture } from '@little-say/core';
import { type AiProvider } from './provider';
import { draftFailure, draftRequestId, type DraftFailure } from './draft-diagnostics';
import { PictureJobs } from './pictures/jobs';
import { searchPictures } from './pictures/catalog';
import { GenericContent } from './generic-content';
import { ambiguousEmoji, genericConcept, canonicalPictureConcept } from './generic-concepts';
import { PictureScheduler } from './picture-scheduler';
import { type SpeechCache } from './speech-cache';

/** Optional diagnostics for isolated callers. Production never attaches a content observer. */
export interface PictureResolution {
  indices: ReadonlySet<number>;
  /** Previously resolved, unselected pictures participate in duplicate checks without starting work. */
  retained?: ReadonlyMap<number, ResolvedPicture>;
  /** Report the source chosen by the resolver for a tile. */
  source(index: number, kind: 'bundled' | 'cached' | 'retained' | 'library' | 'generated' | 'emoji'): void;
  /** Capture the actual concept and validation decision, including rejected pixels. */
  generated(index: number, concept: PictureConcept, bytes: Buffer, accepted: boolean): Promise<void>;
}

type Record = { fingerprint: string; isolated?: boolean; batch: PictureBatch; envelope?: BoardProposal };
type PendingTile = { index: number; concept: PictureConcept; mode: 'auto' | 'library' | 'generated'; instruction: string; regenerate: boolean };
export type PreparationMetric = { operation: string; milliseconds?: number; count?: number; cacheHit?: boolean; requestId?: string; stage?: string; failure?: DraftFailure };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Owns board preparation independently of manual picture jobs. */
export class BoardPreparation {
  private records = new Map<string, Record>();
  private pending = new Map<string, Promise<BoardProposal>>();
  private active = new Map<string, AbortController>();
  private writes = new Map<string, Promise<void>>();
  private ready: Promise<void>;
  private scheduler: PictureScheduler;
  private closed = false;
  private storage: CacheStore;
  private finishing = new Map<string, Promise<void>>();
  /**
   * Open private request records separately from the generic index. Records omit raw prompts/history
   * but retain draft responses. Runtime storage is namespaced to the job owner and removed on account
   * deletion. The shared job repository owns interruption; isolated file fixtures reconcile on restart.
   */
  constructor(directory: string | CacheStore, private provider: AiProvider, private pictures: PictureJobs, readonly content: GenericContent, private speech?: SpeechCache, concurrency = 6, private metric?: (event: PreparationMetric) => void) {
    this.storage = cacheStore(directory); this.scheduler = new PictureScheduler(concurrency); this.ready = this.storage.shared ? Promise.resolve() : this.restore();
  }
  private async restore(id?: string) {
    if (id !== undefined && (!uuid.test(id) || this.records.has(id))) return;
    const names = id !== undefined ? [`batch-${id}.json`]
      : (await this.storage.list()).filter(name => /^batch-[0-9a-f-]+\.json$/.test(name));
    if (!names.length) return;
    for (const [name, data] of await this.storage.readRecords(names)) {
      try {
        const value = JSON.parse(data.toString()) as Record;
        value.batch = pictureBatchSchema.parse(value.batch);
        if (name !== `batch-${value.batch.id}.json` || typeof value.fingerprint !== 'string') continue;
        if (value.envelope) value.envelope = proposalSchema.parse(value.envelope);
        if (!this.storage.shared && value.batch.state === 'working') { value.batch.state = 'error'; for (const tile of value.batch.tiles) if (tile.state !== 'ready') tile.state = 'fallback'; }
        if (!this.records.has(value.batch.id)) this.records.set(value.batch.id, value);
      } catch { /* Invalid records cannot cause a new provider request. */ }
    }
  }
  private persist(record: Record) {
    const id = record.batch.id;
    const data = JSON.stringify(record);
    const previous = this.writes.get(id) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(async () => {
      await this.storage.write(`batch-${id}.json`, data);
    });
    this.writes.set(id, work);
    void work.finally(() => { if (this.writes.get(id) === work) this.writes.delete(id); }).catch(() => {});
    return work;
  }
  /**
   * Start once for a durable job ID; the ID permits cancellation before the response arrives.
   * Trusted pictures resolve immediately without visual review. Pending work returns in one aggregate
   * batch. Retrying the same request ID returns its recorded batch without starting new work.
   * onDraft publishes a detached word preview with a persisted, pollable batch before picture lookup.
   */
  async propose(request: ProposalRequest, onDraft?: (draft: BoardProposal) => Promise<void>): Promise<BoardProposal> {
    await this.ready;
    if (!request.preparationId || this.closed) throw new Error('Preparation unavailable.');
    const id = request.preparationId;
    if (this.storage.shared) {
      await this.restore(id);
      // Shutdown can arrive during the lookup, before this request has its own abort controller.
      if (this.closed) throw new Error('Preparation unavailable.');
    }
    const running = this.pending.get(id);
    if (running) { await running; return this.propose(request); }
    const previous = this.records.get(id);
    if (previous) {
      if (previous.isolated || previous.fingerprint !== hash(request) || !previous.envelope || previous.batch.state === 'cancelled') throw new Error('Preparation request is already used or cancelled.');
      return structuredClone({ ...previous.envelope, preparation: previous.batch });
    }
    const work = this.start(request, onDraft);
    this.pending.set(id, work);
    try { return await work; } finally { this.pending.delete(id); }
  }
  /**
   * Resolve a fixed draft with a new, isolated request ID. Skip unrelated cards while retaining
   * their neighboring concepts. Never admit a partial resolution to the reusable board index.
   */
  async resolveDraft(request: ProposalRequest, draft: GeneratedBoard, options: PictureResolution, signal: AbortSignal) {
    await this.ready;
    signal.throwIfAborted();
    const id = request.preparationId;
    if (this.closed || !id || !uuid.test(id) || this.records.has(id)) throw new Error('A new preparation ID is required.');
    const proposal = validateGeneratedBoard(draft, request.board);
    if (proposal.needsClarification || proposal.tiles.some(tile => !tile.pictureConcept)) throw new Error('A complete prepared draft is required.');
    const controller = new AbortController();
    this.active.set(id, controller);
    const abort = () => { controller.abort(); };
    signal.addEventListener('abort', abort, { once: true });
    const envelope = { boardId: request.board?.id ?? null, baseRevision: request.board?.revision ?? null, proposal, pictures: [] };
    const record: Record = { fingerprint: hash({ request, draft }), isolated: true, envelope, batch: { id, state: 'working',
      tiles: proposal.tiles.map((_, index) => ({
        index, state: 'ready', result: options.indices.has(index) ? undefined : options.retained?.get(index),
      })) } };
    this.records.set(id, record);
    try {
      await this.resolvePictures(request, record, envelope, controller, 0, undefined, options);
      await this.finishing.get(id);
      if (signal.aborted) record.batch.state = 'cancelled';
      return structuredClone(record.batch);
    } finally {
      signal.removeEventListener('abort', abort);
      this.active.delete(id);
    }
  }

  private async start(request: ProposalRequest, onDraft?: (draft: BoardProposal) => Promise<void>): Promise<BoardProposal> {
    const id = request.preparationId!;
    const controller = new AbortController(); this.active.set(id, controller);
    const record: Record = { fingerprint: hash(request), batch: { id, state: 'working', tiles: [] } };
    this.records.set(id, record);
    const started = Date.now(); let stage = 'persist';
    try {
      await this.persist(record);
      controller.signal.throwIfAborted();
      const start = Date.now();
      stage = 'lookup';
      const template = await this.content.exact(request);
      controller.signal.throwIfAborted();
      const related = template ? [] : await this.content.related(request);
      controller.signal.throwIfAborted();
      stage = 'draft';
      const generated = template?.board ?? await this.provider.prepare(request, related, controller.signal);
      stage = 'validate';
      const proposal = validateGeneratedBoard(generated, request.board);
      controller.signal.throwIfAborted();
      const draftMs = Date.now() - start;
      this.metric?.({ operation: 'draft', milliseconds: draftMs, cacheHit: Boolean(template), requestId: draftRequestId(id) });
      const envelope: BoardProposal = { boardId: request.board?.id ?? null, baseRevision: request.board?.revision ?? null, proposal, pictures: [] };
      record.envelope = envelope;
      if (proposal.needsClarification) { record.batch.state = 'complete'; await this.persist(record); this.active.delete(id); return { ...envelope, preparation: structuredClone(record.batch) }; }
      if (proposal.tiles.some(tile => !tile.pictureConcept)) throw new Error('Missing picture concepts.');
      stage = 'speech';
      envelope.speech = await this.speech?.lookup(proposal.tiles.flatMap(tile => [{ text: tile.speech, language: tile.language }, ...(tile.translations ?? []).map(value => ({ text: value.speech, language: value.language }))])).catch(() => []);
      controller.signal.throwIfAborted();
      record.batch.tiles = proposal.tiles.map((tile, index) => ({ index, state: (tile.existingId && !tile.replacePicture) || (tile.pictureOptions?.mode ?? proposal.picturePolicy?.mode) === 'emoji' ? 'ready' : 'finding' }));
      if (onDraft) {
        stage = 'publish';
        await this.persist(record);
        await onDraft(structuredClone({ ...envelope, preparation: record.batch }));
        controller.signal.throwIfAborted();
      }
      stage = 'pictures';
      return await this.resolvePictures(request, record, envelope, controller, draftMs, template, undefined, () => { stage = 'persist'; });
    } catch (error) {
      this.metric?.({ operation: 'preparation-failed', milliseconds: Date.now() - started, requestId: draftRequestId(id), stage, failure: draftFailure(error, controller.signal.aborted) });
      if (record.batch.state !== 'cancelled') record.batch.state = 'error';
      await this.persist(record).catch(() => {}); this.active.delete(id); throw error;
    }
  }
  private async resolvePictures(request: ProposalRequest, record: Record, envelope: BoardProposal, controller: AbortController,
    draftMs: number, template: Awaited<ReturnType<GenericContent['exact']>>, options?: PictureResolution, onPersist?: () => void) {
    const { proposal } = envelope;
    const { id } = record.batch;
    const pending: PendingTile[] = [];
    const resolveStart = Date.now();
    await this.content.loadPictures(proposal);
    controller.signal.throwIfAborted();
    await Promise.all(proposal.tiles.map(async (tile, index) => {
      if (options && !options.indices.has(index)) return;
      const concept = tile.pictureConcept!;
      const mode = tile.pictureOptions?.mode ?? proposal.picturePolicy?.mode ?? defaultPicturePolicy.mode;
      const regenerate = Boolean(tile.replacePicture && mode === 'generated');
      const state = record.batch.tiles[index];
      if (tile.existingId && !tile.replacePicture) { options?.source(index, 'retained'); state.state = 'ready'; return; }
      if (mode === 'emoji') { options?.source(index, 'emoji'); state.state = 'ready'; return; }
      const instruction = tile.pictureOptions?.instruction ?? '';
      const known = genericConcept(concept, instruction);
      const cached = known && !regenerate && (template?.pictures.find(value => value.index === index)?.picture ?? await this.content.picture(known));
      if (cached && cached.kind !== 'unresolved' && (mode !== 'library' || cached.kind === 'library') && (mode !== 'generated' || cached.kind === 'generated') && await this.pictures.read(cached.assetId)) {
        options?.source(index, 'cached'); state.result = cached; state.state = 'ready'; this.metric?.({ operation: 'picture-cache-hit', count: 1 }); return;
      }
      if (known?.source && mode !== 'generated') {
        // Bundled assets never wait on an external catalog download in the proposal path.
        const seeded = await this.pictures.seed(known.source);
        if (seeded) { options?.source(index, 'bundled'); state.result = seeded; state.state = 'ready'; await this.content.rememberPicture(known, seeded); this.metric?.({ operation: 'seed-hit', count: 1 }); return; }
      }
      if (known && mode !== 'library' && !regenerate) {
        const seeded = await this.pictures.generatedSeed(known.id);
        if (seeded) { options?.source(index, 'bundled'); state.result = seeded; state.state = 'ready'; await this.content.rememberPicture(known, seeded); this.metric?.({ operation: 'seed-hit', count: 1 }); return; }
      }
      const emojiAccurate = concept.emojiAccurate && !instruction && !ambiguousEmoji(tile, proposal.tiles);
      if (mode === 'auto' && emojiAccurate) { options?.source(index, 'emoji'); state.state = 'ready'; return; }
      const requiredConcept = instruction ? { ...concept, features: [...concept.features, `Picture requirement: ${instruction}`] } : concept;
      state.state = 'queued'; pending.push({ index, concept: requiredConcept, mode, instruction, regenerate });
    }));
    controller.signal.throwIfAborted();
    this.rejectDuplicates(record, proposal, options?.indices);
    for (const state of record.batch.tiles.filter(tile => tile.state === 'fallback')) {
      const tile = proposal.tiles[state.index];
      const mode = tile.pictureOptions?.mode ?? proposal.picturePolicy?.mode ?? 'auto';
      if (mode !== 'emoji' && (!tile.existingId || tile.replacePicture)) {
        state.state = 'queued'; pending.push({ index: state.index, concept: tile.pictureConcept!, mode, instruction: tile.pictureOptions?.instruction ?? '', regenerate: Boolean(tile.replacePicture && mode === 'generated') });
      }
    }
    record.batch.tiles.sort((a, b) => a.index - b.index);
    envelope.pictures = record.batch.tiles.flatMap(tile => tile.result && tile.result.kind !== 'unresolved' ? [{ index: tile.index, illustration: tile.result, concept: proposal.tiles[tile.index].pictureConcept }] : []);
    envelope.timing = { draftMs, resolveMs: Date.now() - resolveStart, templateHit: Boolean(template) };
    if (!pending.length) record.batch.state = 'complete';
    onPersist?.();
    await this.persist(record);
    const response = structuredClone({ ...envelope, preparation: record.batch });
    if (pending.length) {
      const work = this.finish(record, request, pending, controller, options).finally(() => { this.active.delete(id); this.finishing.delete(id); });
      this.finishing.set(id, work);
    }
    else { this.active.delete(id); if (!options) await this.remember(record, request); }
    return response;
  }

  /** Reject board-specific conflicts without invalidating an otherwise reusable canonical asset. */
  private rejectDuplicates(record: Record, proposal: GeneratedBoard, selected?: ReadonlySet<number>) {
    const rejected = new Set<number>();
    const meaning = (index: number) => {
      const tile = proposal.tiles[index]; const concept = tile.pictureConcept!;
      return genericConcept(concept, tile.pictureOptions?.instruction)?.id ?? hash({ description: concept.description.toLowerCase(), features: [...concept.features].sort(), instruction: tile.pictureOptions?.instruction ?? '' });
    };
    for (const tile of record.batch.tiles) {
      if (selected && !selected.has(tile.index)) continue;
      const picture = tile.result;
      if (!picture || picture.kind === 'unresolved') continue;
      if (record.batch.tiles.some(other => other.index !== tile.index && other.result && other.result.kind !== 'unresolved' && other.result.assetId === picture.assetId && meaning(other.index) !== meaning(tile.index))) rejected.add(tile.index);
    }
    for (const tile of record.batch.tiles) if (rejected.has(tile.index)) { tile.state = 'fallback'; tile.result = undefined; }
  }
  private async remember(record: Record, request: ProposalRequest) {
    if (record.envelope && record.batch.state === 'complete' && record.batch.tiles.every(tile => tile.state === 'ready')) await this.content.remember(request, record.envelope.proposal).catch(() => {});
  }
  /**
   * Batch uncertain library checks, then queue genuine generation gaps and validate each new image once.
   * Canonical work coalesces by meaning; explicit regeneration uses a private key. Cache and
   * catalog lookups never wait behind the paid-generation scheduler, and failures do not trigger retries.
   */
  private async finish(record: Record, request: ProposalRequest, pending: PendingTile[], controller: AbortController, options?: PictureResolution) {
    const signal = controller.signal;
    const provider = this.pictures.provider;
    const neighbors = record.envelope!.proposal.tiles.map(tile => tile.pictureConcept!.description);
    try {
      if (!provider) throw new Error('Picture provider unavailable.');
      const finding = pending.filter(tile => tile.mode !== 'generated');
      for (const tile of finding) record.batch.tiles.find(value => value.index === tile.index)!.state = 'finding';
      await this.persist(record);
      const sources = await Promise.all(finding.map(async tile => {
        const entries = [...new Map(tile.concept.searchTerms.flatMap(term => searchPictures(term, 3)).map(entry => [entry.id, entry])).values()].slice(0, 3);
        const loaded = await Promise.allSettled(entries.map(entry => this.pictures.library(entry.id)));
        return { tile, loaded: loaded.flatMap(value => value.status === 'fulfilled' ? [value.value] : []) };
      }));
      signal.throwIfAborted();
      const candidates = sources.filter(source => source.loaded.length).map(source => ({ id: String(source.tile.index), concept: source.tile.concept, candidates: source.loaded.map(value => ({ id: value.entry.id, name: value.entry.name, bytes: value.bytes })) }));
      const selected = provider.selectBatch ? await provider.selectBatch(candidates, neighbors, signal) : await Promise.all(candidates.map(async card => ({ id: card.id, candidate: await provider.select(card.concept, card.candidates, neighbors, signal) })));
      signal.throwIfAborted();
      for (const source of sources) {
        const choice = selected.find(value => value.id === String(source.tile.index))?.candidate;
        const picture = source.loaded.find(value => value.entry.id === choice)?.picture;
        if (picture) {
          const state = record.batch.tiles.find(value => value.index === source.tile.index)!;
          options?.source(source.tile.index, 'library');
          state.result = picture; state.state = 'ready';
          const known = genericConcept(source.tile.concept, source.tile.instruction);
          if (known) await this.content.rememberPicture(known, picture);
        }
      }
      await this.persist(record);
      await Promise.all(pending.map(async tile => {
        const state = record.batch.tiles.find(value => value.index === tile.index)!;
        if (state.state === 'ready') return;
        if (tile.mode === 'library' || !this.pictures.generationEnabled) { state.state = 'fallback'; return; }
        try {
          const known = genericConcept(tile.concept, tile.instruction);
          const concept = known ? canonicalPictureConcept(known) : tile.concept;
          const key = known && !tile.regenerate ? `generic:${known.id}` : `${record.batch.id}:${tile.index}`;
          state.result = await this.scheduler.subscribe(key, record.batch.id, signal, async sharedSignal => {
            sharedSignal.throwIfAborted();
            this.metric?.({ operation: 'generate', count: 1 });
            const bytes = await provider.generate(concept, sharedSignal);
            sharedSignal.throwIfAborted();
            const candidate = { id: 'generated', name: concept.description, bytes };
            const valid = provider.validate ? await provider.validate(concept, candidate, known ? [] : neighbors, sharedSignal) : await provider.select(concept, [candidate], known ? [] : neighbors, sharedSignal) === 'generated';
            sharedSignal.throwIfAborted();
            await options?.generated(tile.index, concept, bytes, valid);
            if (!valid) throw new Error('Picture did not match.');
            const picture: ResolvedPicture = { kind: 'generated', assetId: await this.pictures.store(bytes), description: concept.description, style: 'color', model: provider.model };
            sharedSignal.throwIfAborted();
            if (known) await this.content.rememberPicture(known, picture);
            return picture;
          }, () => { if (!signal.aborted) { state.state = 'generating'; void this.persist(record).catch(() => {}); } });
          signal.throwIfAborted(); options?.source(tile.index, 'generated'); state.state = 'ready';
        } catch { if (!signal.aborted) state.state = 'fallback'; }
        if (!signal.aborted) await this.persist(record);
      }));
      signal.throwIfAborted();
      this.rejectDuplicates(record, record.envelope!.proposal, options?.indices);
      record.batch.state = 'complete'; await this.persist(record); if (!options) await this.remember(record, request);
    } catch {
      if (!signal.aborted) { record.batch.state = 'error'; for (const tile of record.batch.tiles) if (tile.state !== 'ready') tile.state = 'fallback'; await this.persist(record).catch(() => {}); }
    }
  }
  /** Read aggregate status without starting new work or exposing another board's context. */
  async status(id: string): Promise<PictureBatch | null> {
    await this.ready;
    if (this.storage.shared) await this.restore(id);
    return uuid.test(id) ? structuredClone(this.records.get(id)?.batch ?? null) : null;
  }
  /** Keep a durable worker request alive until all preparation work has settled; abort cancels its draft. */
  async drain(id: string, signal: AbortSignal): Promise<void> {
    const cancel = () => { void this.cancel(id); };
    signal.addEventListener('abort', cancel, { once: true });
    try { if (signal.aborted) await this.cancel(id); await this.finishing.get(id); signal.throwIfAborted(); }
    finally { signal.removeEventListener('abort', cancel); }
  }
  /** Cancel by known request ID, including requests whose proposal has not returned yet. */
  async cancel(id: string): Promise<PictureBatch | null> {
    await this.ready; if (!uuid.test(id)) return null;
    if (this.storage.shared) await this.restore(id);
    let record = this.records.get(id);
    if (!record) { record = { fingerprint: '', batch: { id, state: 'cancelled', tiles: [] } }; this.records.set(id, record); }
    if (record.batch.state === 'working') { record.batch.state = 'cancelled'; this.active.get(id)?.abort(); }
    await this.persist(record); return structuredClone(record.batch);
  }
  /** Stop all new and in-flight preparation, preserving restart-safe interrupted records. */
  close(): void { this.closed = true; for (const controller of this.active.values()) controller.abort(); this.scheduler.close(); }
}
