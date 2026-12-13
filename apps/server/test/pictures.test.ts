/** @file Verifies scoped picture selection, cancellation, image validation, catalog safety and provider deadlines. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import { PictureJobs } from '../src/pictures/jobs';
import { openAIPictureProvider, type PictureProvider } from '../src/pictures/provider';
import { searchPictures, normalizePicture } from '../src/pictures/catalog';
import { type PictureJobRequest } from '@little-say/core';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))); });
const input = (): PictureJobRequest => ({ requestId: randomUUID(), draftId: 'revision-1', tileId: 'mixer', concept: { description: 'concrete mixer truck', features: ['truck-mounted mixing drum'], searchTerms: ['concrete mixer truck'], emojiAccurate: false }, mode: 'generated', allowGeneration: true, regenerate: false, neighbors: ['dump truck'] });
async function service(overrides: Partial<PictureProvider> = {}, enabled = true) {
  const directory = await mkdtemp(join(tmpdir(), 'little-say-pictures-')); directories.push(directory);
  const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#ff7700' } }).png().toBuffer();
  const provider: PictureProvider = { model: 'test-model', analyze: vi.fn(), select: vi.fn(async () => 'generated'), generate: vi.fn(async () => png), review: vi.fn(async () => []), ...overrides };
  const jobs = new PictureJobs(directory, provider, enabled);
  return { jobs, provider, directory, png };
}
const signal = () => new AbortController().signal;

describe('picture resolution', () => {
  it('uses a suitable library match without generating an illustration', async () => {
    const { jobs, provider, png } = await service({ select: vi.fn(async (_concept, candidates) => candidates[0]?.id ?? null) });
    const entry = searchPictures('cow')[0];
    const picture = { kind: 'library' as const, assetId: createHash('sha256').update(png).digest('hex'), style: entry.style, provenance: entry.provenance };
    vi.spyOn(jobs, 'library').mockResolvedValue({ entry, picture, bytes: png });
    const request = { ...input(), mode: 'auto' as const, concept: { ...input().concept, description: 'cow', searchTerms: ['cow'] } };
    expect(await jobs.resolve(request, signal())).toEqual(picture);
    expect(provider.generate).not.toHaveBeenCalled();
  });
  it('persists immutable assets and reuses a verified match', async () => {
    const { jobs, provider } = await service();
    const picture = await jobs.resolve(input(), signal());
    expect(picture.kind).toBe('generated');
    if (picture.kind === 'generated') expect(createHash('sha256').update((await jobs.read(picture.assetId))!).digest('hex')).toBe(picture.assetId);
    expect(await jobs.resolve(input(), signal())).toEqual(picture);
    expect(provider.generate).toHaveBeenCalledOnce();
  });
  it('never generates without both client permission and server capability', async () => {
    for (const [enabled, allowGeneration] of [[false, true], [true, false]]) {
      const { jobs, provider } = await service({}, enabled);
      expect((await jobs.resolve({ ...input(), allowGeneration }, signal())).kind).toBe('unresolved');
      expect(provider.generate).not.toHaveBeenCalled();
    }
  });
  it('rejects inaccurate generated images without automatically buying a second attempt', async () => {
    const { jobs, provider } = await service({ select: vi.fn(async () => null) }); const request = input();
    expect((await jobs.resolve(request, signal())).kind).toBe('unresolved');
    expect(provider.generate).toHaveBeenCalledOnce();
  });
});
describe('trusted catalog', () => {
  it('retains attribution while refusing executable SVG content', async () => {
    expect(searchPictures('dumper truck')[0]).toMatchObject({ name: 'dumper truck', style: 'color', provenance: { library: 'mulberry', license: 'CC-BY-SA-4.0' } });
    await expect(normalizePicture(Buffer.from('<svg><image href="http://127.0.0.1/private"/></svg>'), true)).rejects.toThrow('resources');
    await expect(normalizePicture(Buffer.from('invalid'))).rejects.toThrow();
  });
});

describe('picture provider deadlines', () => {
  for (const operation of ['analyze', 'review'] as const) it(`ends slow ${operation} within the provider deadline and allows a retry`, async () => {
    let started!: () => void;
    const fetching = new Promise<void>(resolve => { started = resolve; });
    const concept = input().concept;
    const output = operation === 'analyze' ? { tiles: [{ id: 'card', emoji: '🚚', concept }] } : { rejected: [] };
    let calls = 0;
    let aborted = false;
    vi.stubGlobal('fetch', vi.fn((_url, init: RequestInit) => {
      calls++;
      if (calls === 1) return new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); });
        started();
      });
      return Promise.resolve(new Response(JSON.stringify({ id: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(output), annotations: [] }] }] }), { headers: { 'Content-Type': 'application/json' } }));
    }));
    const provider = openAIPictureProvider({ OPENAI_API_KEY: 'test-key' })!;
    const { jobs, png } = await service(provider);
    vi.spyOn(jobs, 'read').mockResolvedValue(png);
    const run = () => operation === 'analyze'
      ? provider.analyze({ tiles: [{ id: 'card', label: 'truck', language: 'en-US', emoji: '🚚', instruction: '' }] })
      : jobs.review([{ id: 'card', assetId: 'a'.repeat(64), concept }]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const first = expect(run()).rejects.toThrow();
      await fetching;
      await vi.advanceTimersByTimeAsync(59000);
      expect(aborted).toBe(true);
      await first;
      expect(calls).toBe(1);
      expect(await run()).toEqual(operation === 'analyze' ? output : []);
      expect(calls).toBe(2);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});

describe('selection cancellation', () => {
  for (const mode of ['auto', 'generated'] as const) it(`aborts real SDK ${mode} selections and accepts a fresh request`, async () => {
    const entry = searchPictures('cow')[0];
    const aborts: boolean[] = [];
    const release: (() => void)[] = [];
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn((_url, init: RequestInit) => {
      const index = calls++;
      if (index < 2) return new Promise((_resolve, reject) => {
        aborts[index] = false;
        const stop = () => reject(new DOMException('Aborted', 'AbortError'));
        release.push(stop);
        init.signal!.addEventListener('abort', () => { aborts[index] = true; stop(); });
      });
      const first = JSON.parse(JSON.parse(init.body as string).input[1].content[1].text);
      expect(first.id).toBe('1-1');
      return Promise.resolve(new Response(JSON.stringify({ id: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify({ id: first.id }), annotations: [] }] }] }), { headers: { 'Content-Type': 'application/json' } }));
    }));
    const real = openAIPictureProvider({ OPENAI_API_KEY: 'test-key' })!;
    const { jobs, provider, png } = await service({ select: real.select });
    const picture = { kind: 'library' as const, assetId: createHash('sha256').update(png).digest('hex'), style: entry.style, provenance: entry.provenance };
    vi.spyOn(jobs, 'library').mockResolvedValue({ entry, picture, bytes: png });
    const requests = [0, 1, 2].map(() => ({ ...input(), mode, concept: { ...input().concept, description: 'cow', searchTerms: ['cow'] } }));
    try {
      const controllers = [new AbortController(), new AbortController()];
      const work = Promise.allSettled(controllers.map((controller, i) => jobs.resolve(requests[i], controller.signal)));
      await vi.waitFor(() => expect(calls).toBe(2));
      controllers.forEach(controller => controller.abort());
      expect((await work).map(result => result.status)).toEqual(['rejected', 'rejected']);
      expect(aborts).toEqual([true, true]);
      expect((await jobs.resolve(requests[2], signal())).kind).toBe(mode === 'auto' ? 'library' : 'generated');
      expect(calls).toBe(3);
      expect(provider.generate).toHaveBeenCalledTimes(mode === 'auto' ? 0 : 3);
    } finally { release.forEach(stop => stop()); vi.unstubAllGlobals(); }
  });
  it('does not cache a late selection from cancelled generated work', async () => {
    let release!: (id: string) => void;
    const pending = new Promise<string>(resolve => { release = resolve; });
    const select = vi.fn().mockImplementationOnce(() => pending).mockResolvedValue('generated');
    const { jobs } = await service({ select });
    const controller = new AbortController();
    const first = jobs.resolve(input(), controller.signal);
    await vi.waitFor(() => expect(select).toHaveBeenCalledTimes(1));
    controller.abort();
    release('generated');
    await expect(first).rejects.toThrow();
    expect((await jobs.resolve(input(), signal())).kind).toBe('generated');
    expect(select).toHaveBeenCalledTimes(2);
  });
});

describe('shared catalog download cancellation', () => {
  for (const outcome of ['resolve', 'reject'] as const) it(`releases stopped subscribers while shared sources ${outcome}`, async () => {
    const releases: (() => void)[] = []; const signals: AbortSignal[] = [];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="orange"/></svg>';
    vi.stubGlobal('fetch', vi.fn((_url, init: RequestInit) => new Promise<Response>((resolve, reject) => { signals.push(init.signal!); releases.push(() => outcome === 'reject' ? reject(new Error('Source unavailable')) : resolve(new Response(svg, { headers: { 'Content-Type': 'image/svg+xml' } }))); })));
    const { jobs, provider } = await service({ select: vi.fn(async (_concept, candidates) => candidates[0]?.id ?? null) });
    const requests = [0, 1, 2].map(() => ({ ...input(), mode: 'auto' as const, concept: { ...input().concept, description: 'tractor', searchTerms: ['tractor'] } }));
    const controllers = [new AbortController(), new AbortController()];
    await expect(jobs.resolve(requests[0], AbortSignal.abort())).rejects.toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const cancelled = Promise.allSettled(controllers.map((controller, i) => jobs.resolve(requests[i], controller.signal)));
    const survivor = jobs.resolve(requests[2], signal());
    try {
      const sources = searchPictures('tractor', 4).length;
      await vi.waitFor(() => expect(releases).toHaveLength(sources));
      controllers.forEach(controller => controller.abort());
      expect((await cancelled).map(result => result.status)).toEqual(['rejected', 'rejected']);
      expect(signals.every(signal => !signal.aborted)).toBe(true);
      releases.forEach(release => release());
      expect((await survivor).kind).toBe(outcome === 'resolve' ? 'library' : 'generated');
      expect(releases).toHaveLength(sources);
      expect(provider.generate).toHaveBeenCalledTimes(outcome === 'resolve' ? 0 : 1);
    } finally {
      releases.forEach(release => release());
      await Promise.allSettled([cancelled, survivor]);
      vi.unstubAllGlobals();
    }
  });
});
