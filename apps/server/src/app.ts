/**
 * @file Configures Fastify request guards and decoded media authorization and structured admission feedback, then mounts AI, account, media, and web routes.
 */

import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { proposalRequestSchema, validateGeneratedBoard, speechRequestSchema, translationRequestSchema, validateTranslations, pictureAnalysisRequestSchema, pictureJobRequestSchema, pictureConceptSchema, pictureAssetIdSchema } from '@little-say/core';
import { z } from 'zod';
import { PictureJobs, PictureJobError } from './pictures/jobs';
import { searchPictures } from './pictures/catalog';
import { type AiProvider } from './provider';
import { SpeechCache, SpeechCacheError } from './speech-cache';
import release from '../../../release.json';
import { type Accounts } from './accounts/store';
import { type IdentityService } from './accounts/firebase';
import { type Pool } from 'pg';
import { checkDatabase } from './database';
import { accountRoutes } from './accounts/routes';
import { type BoardPreparation } from './board-preparation';
import { AccountError } from './accounts/store';
import { authorizeMedia, hostingRoutes, type HostedServices } from './hosting/api';
import { JobAdmissionError } from './hosting/jobs';

export interface ServerOptions { provider: AiProvider | null; preparation?: BoardPreparation; accounts?: Accounts; auth?: IdentityService; database?: Pool; secureCookies?: boolean; speechCache?: SpeechCache; pictures?: PictureJobs; origins?: string[]; webRoot?: string; maxConcurrent?: number; logger?: boolean;
  hosting?: HostedServices;
}

/**
 * Register validated, rate-limited routes with injected AI, speech, and picture services.
 * When logging is enabled, retain application diagnostics and redact credentials without logging every request.
 * The caller owns listen and close; construction does not open a listening socket.
 */
export async function createServer(options: ServerOptions) {
  const app = Fastify({
    bodyLimit: 128 * 1024,
    logger: options.logger ? { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] } : false,
    logController: new LogController({ disableRequestLogging: true }),
  });
  const origins = options.origins ?? ['http://localhost:8081', 'http://localhost:8787', 'http://127.0.0.1:8787'];
  await app.register(cors, { origin: origins, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type', 'X-Little-Say', 'X-Little-Say-Request', 'Authorization', 'X-Little-Say-Account', 'X-Little-Say-CSRF'], exposedHeaders: ['Retry-After'], credentials: true });
  await app.register(rateLimit, { global: false });
  const aiLimits = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  let active = 0;
  const maxConcurrent = options.maxConcurrent ?? (options.preparation ? 6 : 2);
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    if (request.headers.origin && !origins.includes(request.headers.origin)) return reply.code(403).send({ error: 'This web address is not allowed by the private server.' });
    if (request.method === 'POST' && request.headers['x-little-say'] !== '1') return reply.code(403).send({ error: 'Use the Little Say app to make this request.' });
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof JobAdmissionError) return reply.code(429).send({ error: error.message, reason: error.reason, retryAfterSeconds: error.retryAfterSeconds });
    if (error instanceof AccountError) return reply.code(error.statusCode).send({ error: error.message });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    // Only log metadata, never prompt, board, or provider error bodies.
    app.log.warn({ requestId: request.id, statusCode: status }, 'Request failed');
    reply.code(status >= 400 && status < 500 ? status : 500).send({ error: status === 413 ? 'This request is too large. Try sending less content.' : status === 429 ? 'Too many requests. Please try again shortly.' : status === 400 ? 'The request could not be read. Please try again.' : 'The server could not complete this request.' });
  });

  if (options.hosting) await hostingRoutes(app, options.hosting, options.speechCache);
  app.get('/api/health', async () => ({ status: 'ok', aiConfigured: options.hosting?.enabled ?? options.provider !== null, version: release.version, ...(options.hosting ? { aiJobs: { version: 1 }, authenticationRequired: true } : {}), ...(options.preparation || options.hosting?.enabled ? { preparation: { version: 1 } } : {}), pictures: { version: 1, catalog: Boolean(options.pictures), analysis: options.hosting?.enabled ?? Boolean(options.pictures?.provider), generation: options.hosting?.enabled ? options.pictures?.generationEnabled : Boolean(options.pictures?.provider && options.pictures.generationEnabled) } }));
  app.get('/api/ready', async (_request, reply) => {
    try { if (options.database) await checkDatabase(options.database); return { status: 'ok', version: release.version, ...(process.env.K_REVISION ? { revision: process.env.K_REVISION } : {}) }; }
    catch { return reply.code(503).send({ status: 'unavailable', error: 'Database readiness check failed.' }); }
  });
  let deletionWork: Promise<void> | undefined;
  const sweep = () => {
    if (!deletionWork && options.accounts && options.auth) deletionWork = options.accounts.processDeletions(options.auth.config.projectId, uid => options.auth!.deleteUser(uid)).catch(() => { app.log.error('Account deletion retry failed; pending work remains durable.'); }).finally(() => { deletionWork = undefined; });
  };
  const deletionTimer = !options.hosting && options.accounts && options.auth ? setInterval(sweep, 30000) : undefined;
  deletionTimer?.unref();
  app.addHook('onReady', async () => { if (!options.hosting) sweep(); });
  app.addHook('onClose', async () => { clearInterval(deletionTimer); await deletionWork; options.preparation?.close(); options.pictures?.close(); await options.auth?.close(); await options.database?.end(); });

  if (options.accounts && options.auth) await accountRoutes(app, options.accounts, options.auth, options.secureCookies ?? true);
  app.get<{ Params: { id: string } }>('/api/pictures/batches/:id', async (request, reply) => {
    const batch = await options.preparation?.status(request.params.id);
    return batch ?? reply.code(404).send({ error: 'Picture preparation unavailable.' });
  });
  app.post<{ Params: { id: string } }>('/api/pictures/batches/:id/cancel', aiLimits, async (request, reply) => {
    const batch = await options.preparation?.cancel(request.params.id);
    return batch ?? reply.code(404).send({ error: 'Picture preparation unavailable.' });
  });
  app.get('/api/pictures/search', aiLimits, async (request, reply) => {
    const parsed = z.object({ q: z.string().trim().min(1).max(300), style: z.enum(['color', 'line']) }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide search words and a picture style.' });
    return { entries: searchPictures(parsed.data.q, parsed.data.style) };
  });
  app.get<{ Params: { id: string } }>('/api/pictures/library/:id', aiLimits, async (request, reply) => {
    if (!options.pictures) return reply.code(503).send({ error: 'The picture library is unavailable.' });
    try { return { picture: (await options.pictures.library(request.params.id)).picture }; }
    catch (error) { return reply.code(error instanceof PictureJobError ? error.statusCode : 502).send({ error: 'This library picture could not be downloaded.' }); }
  });
  app.get<{ Params: { file: string } }>('/api/pictures/assets/:file', async (request, reply) => {
    const match = /^([a-f0-9]{64})\.png$/.exec(request.params.file);
    if (!match) return reply.code(404).send({ error: 'Picture unavailable.' });
    const grant = options.hosting ? await authorizeMedia(options.hosting, request, 'pictures', request.params.file) : 'public';
    if (!grant) return reply.code(404).send({ error: 'Media unavailable.' });
    const bytes = await options.pictures?.read(match[1]);
    if (!bytes) return reply.code(404).send({ error: 'Picture unavailable.' });
    return reply.header('Cache-Control', grant === 'owner' ? 'no-store' : 'private, max-age=31536000, immutable').header('X-Content-Type-Options', 'nosniff').type('image/png').send(bytes);
  });
  app.post('/api/pictures/analyze', aiLimits, async (request, reply) => {
    const parsed = pictureAnalysisRequestSchema.safeParse(request.body);
    if (!parsed.success || new Set(parsed.data.tiles.map(tile => tile.id)).size !== parsed.data.tiles.length) return reply.code(400).send({ error: 'Provide up to 24 distinct cards.' });
    if (!options.pictures?.provider) return reply.code(503).send({ error: 'Automatic picture matching needs AI on the server.' });
    if (active >= maxConcurrent) return reply.code(429).send({ error: 'The server is busy. Try picture matching again shortly.' });
    active++;
    try { return await options.pictures.provider.analyze(parsed.data); }
    catch { return reply.code(502).send({ error: 'Picture meanings could not be checked. Your saved pictures are unchanged.' }); }
    finally { active--; }
  });
  app.post('/api/pictures/jobs', aiLimits, async (request, reply) => {
    const parsed = pictureJobRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide a valid picture request.' });
    if (!options.pictures) return reply.code(503).send({ error: 'Picture services are unavailable.' });
    try { return await options.pictures.start(parsed.data); }
    catch (error) { return reply.code(error instanceof PictureJobError ? error.statusCode : 500).send({ error: error instanceof PictureJobError ? error.message : 'Picture work could not start.' }); }
  });
  app.get<{ Params: { id: string } }>('/api/pictures/jobs/:id', async (request, reply) => {
    const job = await options.pictures?.status(request.params.id);
    return job ?? reply.code(404).send({ error: 'Picture request unavailable.' });
  });
  app.post<{ Params: { id: string } }>('/api/pictures/jobs/:id/cancel', aiLimits, async (request, reply) => {
    const job = await options.pictures?.cancel(request.params.id);
    return job ?? reply.code(404).send({ error: 'Picture request unavailable.' });
  });
  app.post('/api/pictures/review', aiLimits, async (request, reply) => {
    const parsed = z.object({ cards: z.array(z.object({ id: z.string().max(100), assetId: pictureAssetIdSchema, concept: pictureConceptSchema })).min(1).max(24) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide saved picture IDs and their meanings.' });
    if (!options.pictures || active >= maxConcurrent) return reply.code(503).send({ error: 'Picture review is unavailable. Retry shortly.' });
    active++;
    try { return { rejected: await options.pictures.review(parsed.data.cards) }; }
    catch { return reply.code(502).send({ error: 'Picture review could not finish. Review the draft before saving.' }); }
    finally { active--; }
  });
  app.post('/api/speech', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    const parsed = speechRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide up to 200 characters and a valid language for this tile.' });
    if (!options.speechCache) return reply.code(503).send({ error: 'AI speech is not configured. Device speech is still available.' });
    try {
      const { text, language, regenerate } = parsed.data;
      return { text, language, ...await options.speechCache.get({ text, language }, regenerate) };
    } catch (error) {
      return reply.code(error instanceof SpeechCacheError ? error.statusCode : 502).send({ error: error instanceof SpeechCacheError ? error.message : 'Audio could not be generated. Your existing audio and device voice are still available.' });
    }
  });
  app.get<{ Params: { file: string } }>('/api/speech/:file', async (request, reply) => {
    const match = /^([a-f0-9]{64})\.wav$/.exec(request.params.file);
    if (!match) return reply.code(404).send({ error: 'Audio not found. Generate it again from the tile editor.' });
    const grant = options.hosting ? await authorizeMedia(options.hosting, request, 'speech', request.params.file) : 'public';
    if (!grant) return reply.code(404).send({ error: 'Media unavailable.' });
    const audio = await options.speechCache?.read(match[1]);
    if (!audio) return reply.code(404).send({ error: 'Audio not found. Generate it again from the tile editor.' });
    return reply.header('Cache-Control', grant === 'owner' ? 'no-store' : 'private, max-age=31536000, immutable').header('X-Content-Type-Options', 'nosniff').type('audio/wav').send(audio);
  });
  app.post('/api/boards/propose', { ...aiLimits, bodyLimit: 512 * 1024 }, async (request, reply) => {
    const parsed = proposalRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide a prompt and a valid board of up to 24 tiles.' });
    if (!options.provider) return reply.code(503).send({ error: 'AI is not configured yet. Add OPENAI_API_KEY on your home server. You can still create and edit boards manually.' });
    if (active >= maxConcurrent) return reply.code(429).send({ error: 'The server is working on another board. Please try again shortly.' });
    active++;
    const start = Date.now();
    try {
      if (parsed.data.preparationId && options.preparation) {
        const id = parsed.data.preparationId;
        const disconnected = () => { if (!reply.raw.writableEnded) void options.preparation!.cancel(id).catch(() => {}); };
        reply.raw.once('close', disconnected);
        try { return await options.preparation.propose(parsed.data); }
        finally { reply.raw.removeListener('close', disconnected); }
      }
      const proposal = validateGeneratedBoard(await options.provider.propose(parsed.data), parsed.data.board);
      app.log.info({ operation: 'propose', durationMs: Date.now() - start }, 'AI request completed');
      return { boardId: parsed.data.board?.id ?? null, baseRevision: parsed.data.board?.revision ?? null, proposal };
    } catch {
      return reply.code(502).send({ error: 'AI could not produce a complete, valid board. Your saved board is unchanged. Try again or simplify the prompt.' });
    } finally { active--; }
  });
  app.post('/api/boards/translate', aiLimits, async (request, reply) => {
    const parsed = translationRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide a valid board and up to six target languages per tile.' });
    if (!options.provider?.translate) return reply.code(503).send({ error: 'Translations need AI configured on your server. You can enter translations in each tile editor.' });
    if (active >= maxConcurrent) return reply.code(429).send({ error: 'The server is working on another board. Please try again shortly.' });
    active++;
    try { return validateTranslations(parsed.data, await options.provider.translate(parsed.data)); }
    catch { return reply.code(502).send({ error: 'AI could not prepare all translations. Your board is unchanged. Please try again.' }); }
    finally { active--; }
  });

  const root = resolve(options.webRoot ?? '../mobile/dist');
  if (existsSync(resolve(root, 'index.html'))) {
    await app.register(staticFiles, { root, setHeaders(response, path) {
      if (path.endsWith('.html') || path.endsWith('sw.js')) response.header('Cache-Control', 'no-cache');
      response.header('X-Content-Type-Options', 'nosniff');
      response.header('Referrer-Policy', 'same-origin');
      response.header('Permissions-Policy', 'microphone=(), camera=()');
      response.header('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
    } });
    app.setNotFoundHandler((request, reply) => request.url.startsWith('/api/') || request.url.includes('.') ? reply.code(404).send({ error: 'Not found' }) : reply.sendFile('index.html'));
  }
  return app;
}
