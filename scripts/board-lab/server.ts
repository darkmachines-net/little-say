/** @file Serves a loopback-only playground with same-origin checks and one reserved, cancellable run at a time. */
import Fastify from 'fastify';
import { build } from 'esbuild';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { specSchema, type RunResult } from './contracts';
import { RunStore } from './storage';
import { runExperiment } from './runner';
import type { Runtime } from './providers';
import { scenarios, samples, fixtureDraft } from './scenarios';
import seeds from '../../apps/server/src/pictures/data/picture-seeds.json';
import { catalogPicture } from '../../apps/server/src/pictures/catalog';
import { addReports } from './reports';

type Job = { id: string; controller: AbortController; message: string; result?: RunResult; failed?: boolean };

/** Bundle only the local client in memory. Validate the listener origin before exposing snapshots or starting work. */
export async function createLab(runtime: Runtime, store = new RunStore()) {
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  const ui = join(import.meta.dirname, 'ui');
  const bundle = await build({
    entryPoints: [join(ui, 'main.tsx')],
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    minify: true,
    target: 'es2022',
  });
  let job: Job | undefined;
  app.addHook('onRequest', async (request, reply) => {
    const host = '127.0.0.1:' + request.socket.localPort;
    const origin = request.headers.origin;
    const site = request.headers['sec-fetch-site'];
    if (
      request.headers.host !== host ||
      (origin && origin !== 'http://' + host) ||
      (site && site !== 'same-origin' && site !== 'none') ||
      (request.method !== 'GET' && (!origin || request.headers['x-little-lab'] !== '1'))
    ) {
      return reply.code(403).send({ error: 'Local origin required.' });
    }
    reply.headers({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
      'content-security-policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    });
  });
  app.setErrorHandler((error, _request, reply) => {
    const message = error instanceof ZodError ? error.issues[0].message : 'Unavailable or incompatible local data.';
    return reply.code(400).send({ error: message });
  });
  app.get('/', async (_, reply) => reply.type('text/html; charset=utf-8').send(await readFile(join(ui, 'index.html'))));
  app.get('/main.js', async (_, reply) => reply.type('text/javascript').send(Buffer.from(bundle.outputFiles[0].contents)));
  app.get('/style.css', async (_, reply) => reply.type('text/css').send(await readFile(join(ui, 'style.css'))));
  app.get('/mark.png', async (_, reply) =>
    reply.type('image/png').send(await readFile(join(ui, '../../../apps/mobile/assets/brand/mountain@2x.png'))),
  );
  app.get('/api/setup', async () => ({
    live: runtime.live,
    images: runtime.images,
    config: runtime.config,
    samples,
    scenarios: scenarios.map(scenario => ({ ...scenario, fixed: fixtureDraft(scenario) })),
    artwork: Object.fromEntries(Object.keys(seeds).map(id => [id, catalogPicture(id)?.provenance])),
  }));
  app.get<{ Params: { id: string } }>('/api/sample/:id', async ({ params }, reply) => {
    if (!Object.hasOwn(seeds, params.id)) return reply.code(404).send();
    return reply.type('image/png').send(Buffer.from(seeds[params.id as keyof typeof seeds].png, 'base64'));
  });
  app.get('/api/history', async () => ({ runs: await store.history(), configs: await store.configs() }));
  app.post('/api/config', async req => {
    await store.configure(req.body);
    return { saved: true };
  });
  app.get<{ Params: { id: string } }>('/api/run/:id', async req => store.load(req.params.id));
  app.delete<{ Params: { id: string } }>('/api/run/:id', async req => {
    await store.delete(req.params.id);
    return { deleted: true };
  });
  app.get<{ Params: { id: string; name: string } }>('/api/media/:id/:name', async ({ params }, reply) =>
    reply.type(params.name.endsWith('.png') ? 'image/png' : 'audio/wav').send(await store.media(params.id, params.name)),
  );
  app.post('/api/run', async (req, reply) => {
    if (job && !job.result && !job.failed) return reply.code(409).send({ error: 'Another run is active.' });
    const spec = specSchema.parse(req.body);
    // Reserve before the first await. Two tabs can request a billable run against the same snapshot.
    const current: Job = { id: randomUUID(), controller: new AbortController(), message: 'Starting…' };
    job = current;
    try {
      if (spec.source) await store.load(spec.source);
    } catch (error) {
      current.failed = true;
      throw error;
    }
    void runExperiment(spec, runtime, store, current.controller.signal, message => {
      current.message = message;
    }).then(
      result => {
        current.result = result;
      },
      () => {
        current.failed = true;
      },
    );
    return { id: current.id };
  });
  app.get<{ Params: { id: string } }>('/api/job/:id', async ({ params }, reply) => {
    if (params.id !== job?.id) return reply.code(404).send({ error: 'Run closed. Check History for the completed result.' });
    if (job.failed) return reply.code(500).send({ error: 'Could not save experiment.' });
    return { message: job.message, result: job.result };
  });
  app.post<{ Params: { id: string } }>('/api/cancel/:id', async ({ params }) => {
    if (job?.id === params.id) job.controller.abort();
    return { cancelled: true };
  });
  app.addHook('onClose', async () => {
    job?.controller.abort();
  });
  addReports(app, store);
  return app;
}
