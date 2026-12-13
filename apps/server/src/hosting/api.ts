/** @file Admits account-scoped AI requests to the durable queue and serves job state, catalog entries and cached starter speech. */
import { type FastifyInstance, type FastifyRequest } from 'fastify';
import { type Pool } from 'pg';
import { z } from 'zod';
import { proposalRequestSchema, translationRequestSchema, pictureAnalysisRequestSchema, pictureJobRequestSchema, pictureConceptSchema, speechRequestSchema, speechKey, createStarterBoards } from '@little-say/core';
import { AccountError } from '../accounts/store';
import { AccountAccess } from '../accounts/access';
import { PictureJobs, PictureJobError } from '../pictures/jobs';
import { Jobs, type JobKind, type JobView } from './jobs';
import { DatabaseCache, canReadMedia, canReviewPictures, publishStarterSpeech, type ObjectStore } from './storage';
import type { SpeechCache } from '../speech-cache';

export interface HostedServices { pool: Pool; jobs: Jobs; access: AccountAccess; objects: ObjectStore; enabled: boolean;
  /** Deliver a committed job to the queue for its kind; scheduled reconciliation covers failures. */
  dispatch?(id: string, kind: JobKind): Promise<void>;
}
const reviewSchema = z.object({ cards: z.array(z.object({ id: z.string().max(100), assetId: z.string().regex(/^[a-f0-9]{64}$/), concept: pictureConceptSchema })).min(1).max(24) });
const schemas = { proposal: proposalRequestSchema, translation: translationRequestSchema, analysis: pictureAnalysisRequestSchema, review: reviewSchema, speech: speechRequestSchema, picture: pictureJobRequestSchema };
const operations: Record<string, JobKind> = { '/api/boards/propose': 'proposal', '/api/boards/translate': 'translation', '/api/pictures/analyze': 'analysis', '/api/pictures/review': 'review', '/api/speech': 'speech', '/api/pictures/jobs': 'picture' };
const pictureState = (job: JobView) => ({ id: job.id, draftId: job.draftId ?? '', tileId: job.tileId ?? '', state: job.state === 'interrupted' ? 'error' : job.state, ...(job.result ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}) });
const starterWords = new Set(createStarterBoards(() => 'public').flatMap(board => board.tiles.map(tile => speechKey({ text: tile.speech, language: tile.language }))));

/** Validate the complete operation before storing a durable request or calling a provider. */
export function validateJobInput(kind: JobKind, input: unknown) {
  const parsed = schemas[kind].safeParse(input);
  if (!parsed.success) throw new AccountError('The AI request is invalid.', 400);
  return parsed.data;
}

/** Return the grant for a decoded media filename, or null for a non-owner. Private reads require authentication. */
export async function authorizeMedia(services: Pick<HostedServices, 'pool' | 'access'>, request: FastifyRequest, namespace: 'pictures' | 'speech', file: string): Promise<'public' | 'owner' | null> {
  if (await canReadMedia(services.pool, namespace, file)) return 'public';
  const { account } = await services.access.verify(request);
  return await canReadMedia(services.pool, namespace, file, account.id) ? 'owner' : null;
}

/** Register the app's operation URLs directly. Only cached starter words bypass authenticated admission. */
export async function hostingRoutes(app: FastifyInstance, services: HostedServices, speechCache?: SpeechCache) {
  const { pool, jobs, access, objects } = services;
  const catalog = new PictureJobs(new DatabaseCache(pool, objects, 'pictures', undefined, true));
  const limits = (max = 30) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
  app.addHook('onRequest', async (request, reply) => {
    const path = request.routeOptions.url ?? '';
    if (operations[path] || path.startsWith('/api/ai/') || path.startsWith('/api/pictures/jobs/') || path.startsWith('/api/pictures/batches/') ||
        path === '/api/pictures/assets/:file' || path === '/api/speech/:file') reply.header('Cache-Control', 'no-store');
  });
  app.get<{ Params: { id: string } }>('/api/pictures/library/:id', limits(), async (request, reply) => {
    try { return { picture: (await catalog.library(request.params.id)).picture }; }
    catch (error) { return reply.code(error instanceof PictureJobError ? error.statusCode : 502).send({ error: 'This library picture could not be downloaded.' }); }
  });
  for (const [path, kind] of Object.entries(operations)) {
    app.post(path, { ...limits(kind === 'speech' ? 120 : 30), ...(kind === 'proposal' ? { bodyLimit: 512 * 1024 } : {}) }, async (request, reply) => {
      if (kind === 'speech' && speechCache) {
        const input = speechRequestSchema.safeParse(request.body);
        if (input.success && !input.data.regenerate && starterWords.has(speechKey(input.data))) {
          const [clip] = await speechCache.lookup([input.data]);
          if (clip) {
            await publishStarterSpeech(pool, clip.id);
            return { ...clip, cacheHit: true };
          }
        }
      }
      const { account } = await access.verify(request);
      const input = validateJobInput(kind, request.body);
      if ('cards' in input && !await canReviewPictures(pool, account.id, input.cards)) throw new AccountError('Picture unavailable.', 404);
      const id = 'requestId' in input ? input.requestId : 'preparationId' in input ? input.preparationId : request.headers['x-little-say-request'];
      if (typeof id !== 'string') throw new AccountError('Provide a valid request identifier.', 400);
      const job = await jobs.submit(account.id, id, kind, input);
      if (job.state === 'queued') await services.dispatch?.(job.id, job.kind).catch(() => {});
      return reply.code(202).send(kind === 'picture' ? pictureState(job) : job);
    });
  }
  app.get('/api/ai/activity', async request => {
    const { account } = await access.verify(request);
    return jobs.activity(account.id);
  });
  for (const path of ['/api/ai/jobs', '/api/pictures/jobs', '/api/pictures/batches']) {
    for (const cancel of [false, true]) {
      app.route<{ Params: { id: string } }>({
        method: cancel ? 'POST' : 'GET', url: path + '/:id' + (cancel ? '/cancel' : ''),
        ...(cancel && path !== '/api/ai/jobs' ? limits() : {}),
        /** Poll or cancel only work owned by the authenticated account. */
        async handler(request, reply) {
          const { account } = await access.verify(request);
          const { id } = request.params;
          if (path === '/api/pictures/batches') {
            return await jobs.batch(account.id, id, cancel) ?? reply.code(404).send({ error: 'Job unavailable.' });
          }
          const job = cancel ? await jobs.cancel(account.id, id) : await jobs.get(account.id, id);
          if (!job) return reply.code(404).send({ error: 'Job unavailable.' });
          return path === '/api/pictures/jobs' ? pictureState(job) : job;
        },
      });
    }
  }
}
