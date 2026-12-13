/** @file Configures Fastify request limits, authenticated job and account routes, media downloads and the web shell. */

import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { PictureJobs } from './pictures/jobs';
import { searchPictures } from './pictures/catalog';
import type { SpeechCache } from './speech-cache';
import release from '../../../release.json';
import { type Accounts } from './accounts/store';
import { type IdentityService } from './accounts/firebase';
import { type Pool } from 'pg';
import { checkDatabase } from './database';
import { accountRoutes } from './accounts/routes';
import { AccountError } from './accounts/store';
import { authorizeMedia, hostingRoutes, type HostedServices } from './hosting/api';
import { JobAdmissionError } from './hosting/jobs';

export interface ServerOptions {
  hosting?: HostedServices;
  accounts?: Accounts;
  auth?: IdentityService;
  database?: Pool;
  secureCookies?: boolean;
  speechCache?: SpeechCache;
  pictures?: PictureJobs;
  origins?: string[];
  webRoot?: string;
  logger?: boolean;
}

/**
 * Register rate-limited routes. Only the authenticated job service accepts AI work.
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
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    if (request.headers.origin && !origins.includes(request.headers.origin)) return reply.code(403).send({ error: 'This web address is not allowed by the private server.' });
    if (request.method === 'POST' && request.headers['x-little-say'] !== '1') return reply.code(403).send({ error: 'Use the Little Say app to make this request.' });
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof JobAdmissionError) return reply.header('Retry-After', error.retryAfterSeconds).code(429).send({ error: error.message, reason: error.reason, retryAfterSeconds: error.retryAfterSeconds });
    if (error instanceof AccountError) return reply.code(error.statusCode).send({ error: error.message });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    // Only log metadata, never prompt, board, or provider error bodies.
    app.log.warn({ requestId: request.id, statusCode: status }, 'Request failed');
    reply.code(status >= 400 && status < 500 ? status : 500).send({ error: status === 413 ? 'This request is too large. Try sending less content.' : status === 429 ? 'Too many requests. Please try again shortly.' : status === 400 ? 'The request could not be read. Please try again.' : 'The server could not complete this request.' });
  });

  if (options.hosting) await hostingRoutes(app, options.hosting, options.speechCache);
  app.get('/api/health', async () => ({ status: 'ok', aiConfigured: options.hosting?.enabled ?? false, version: release.version }));
  app.get('/api/ready', async (_request, reply) => {
    try { if (options.database) await checkDatabase(options.database); return { status: 'ok', version: release.version, ...(process.env.K_REVISION ? { revision: process.env.K_REVISION } : {}) }; }
    catch { return reply.code(503).send({ status: 'unavailable', error: 'Database readiness check failed.' }); }
  });
  app.addHook('onClose', async () => { await options.auth?.close(); await options.database?.end(); });

  if (options.accounts && options.auth) await accountRoutes(app, options.accounts, options.auth, options.secureCookies ?? true);
  app.get('/api/pictures/search', aiLimits, async (request, reply) => {
    const parsed = z.object({ q: z.string().trim().min(1).max(300) }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide search words.' });
    return { entries: searchPictures(parsed.data.q) };
  });
  app.get<{ Params: { file: string } }>('/api/pictures/assets/:file', async (request, reply) => {
    const match = /^([a-f0-9]{64})\.png$/.exec(request.params.file);
    if (!match) return reply.code(404).send({ error: 'Picture unavailable.' });
    const grant = options.hosting ? await authorizeMedia(options.hosting, request, 'pictures', request.params.file) : null;
    if (!grant) return reply.code(404).send({ error: 'Media unavailable.' });
    const bytes = await options.pictures?.read(match[1]);
    if (!bytes) return reply.code(404).send({ error: 'Picture unavailable.' });
    return reply.header('Cache-Control', grant === 'owner' ? 'no-store' : 'private, max-age=31536000, immutable').header('X-Content-Type-Options', 'nosniff').type('image/png').send(bytes);
  });
  app.get<{ Params: { file: string } }>('/api/speech/:file', async (request, reply) => {
    const match = /^([a-f0-9]{64})\.wav$/.exec(request.params.file);
    if (!match) return reply.code(404).send({ error: 'Audio not found. Generate it again from the tile editor.' });
    const grant = options.hosting ? await authorizeMedia(options.hosting, request, 'speech', request.params.file) : null;
    if (!grant) return reply.code(404).send({ error: 'Media unavailable.' });
    const audio = await options.speechCache?.read(match[1]);
    if (!audio) return reply.code(404).send({ error: 'Audio not found. Generate it again from the tile editor.' });
    return reply.header('Cache-Control', grant === 'owner' ? 'no-store' : 'private, max-age=31536000, immutable').header('X-Content-Type-Options', 'nosniff').type('audio/wav').send(audio);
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
