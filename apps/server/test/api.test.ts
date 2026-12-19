/** @file Checks durable AI admission, input and origin checks, media ownership, readiness and web shell delivery. */

import { starterLibrary } from '../../../tests/fixtures/library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from '../src/app';
import release from '../../../release.json';
import { JobAdmissionError } from '../src/hosting/jobs';
import { type GeneratedBoard, boardContext } from '@little-say/core';
import { fileURLToPath } from 'node:url';
import { AccountError } from '../src/accounts/store';
import { type HostedServices } from '../src/hosting/api';
import { type PictureJobs } from '../src/pictures/jobs';
import { type SpeechCache } from '../src/speech-cache';
const draft: GeneratedBoard = { title: 'Farm', explanation: 'A cow to start with.', needsClarification: false, tiles: [{ existingId: null, label: 'Cow', speech: 'Cow', language: 'en-US', emoji: '🐄', color: 'sage' }] };
const requestId = randomUUID();
const headers = { 'x-little-say-request': requestId, 'X-Little-Say': '1', 'content-type': 'application/json' };
const servers: Awaited<ReturnType<typeof createServer>>[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(app => app.close())); });
async function server() {
  const submit = vi.fn(async (_owner: string, id: string, kind: string) => ({ id, kind, state: 'queued', result: null, error: null }));
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const hosting = { enabled: true, pool: {}, objects: {}, access: { verify: vi.fn(async () => ({ account: { id: 'owner' } })) }, jobs: { submit }, dispatch } as unknown as HostedServices;
  const app = await createServer({ hosting });
  servers.push(app); await app.ready();
  return { app, submit, dispatch };
}
describe('private generation API', () => {
  it('passes clarification history and the latest draft while retaining the original revision', async () => {
    const board = boardContext(starterLibrary().boards[0]);
    const { app, submit } = await server();
    const history = [{ prompt: 'Make a board with lots of animals', reply: 'How many tiles would you like?' }];
    const payload = { prompt: 'Six, please', board, conversation: { history, draft: null } };
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload })).json()).toMatchObject({ id: requestId, state: 'queued' });
    expect(submit).toHaveBeenLastCalledWith('owner', requestId, 'proposal', payload);
    const refinement = { ...payload, preparationId: randomUUID(), prompt: 'Make the cow blue', conversation: { history: [...history, { prompt: 'Six, please', reply: draft.explanation }], draft } };
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload: refinement })).statusCode).toBe(202);
    expect(submit).toHaveBeenLastCalledWith('owner', refinement.preparationId, 'proposal', refinement);
  });
  it('rejects forged draft references, unbounded history and invalid drafts before spending on AI', async () => {
    const { app, submit } = await server();
    const payload = { prompt: 'Change it', board: boardContext(starterLibrary().boards[0]) };
    const invalid = [
      { history: [], draft: { ...draft, tiles: [{ ...draft.tiles[0], existingId: 'temporary-draft-id' }] } },
      { history: Array(20).fill({ prompt: 'More', reply: 'Done' }), draft },
      { history: [{ prompt: 'x'.repeat(4001), reply: 'Done' }], draft },
      { history: [], draft: { ...draft, needsClarification: true } },
      { history: [], draft: { ...draft, tiles: Array(25).fill(draft.tiles[0]) } },
    ];
    for (const conversation of invalid) expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload: { ...payload, conversation } })).statusCode).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });
  it('forwards device languages to generation and rejects invalid preferences before AI', async () => {
    const { app, submit } = await server();
    const payload = { prompt: 'Animals', board: null, languageProfile: { languages: ['es-MX', 'fr-FR', 'en-US'], defaultLanguage: 'es-MX' } };
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload })).statusCode).toBe(202);
    expect(submit).toHaveBeenCalledWith('owner', requestId, 'proposal', payload);
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload: { ...payload, languageProfile: { ...payload.languageProfile, defaultLanguage: 'not_a_tag' } } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload: { ...payload, languageProfile: { ...payload.languageProfile, languages: [...payload.languageProfile.languages, 'de-DE'] } } })).statusCode).toBe(400);
    expect(submit).toHaveBeenCalledOnce();
  });
  it('queues the requested tile-language pairs with the board revision', async () => {
    const { app, submit } = await server();
    const payload = { boardId: 'farm', baseRevision: 7, tiles: [{ id: 'cow', label: 'Cow', speech: 'Cow', language: 'en-US', targets: ['ru-RU'] }] };
    const result = await app.inject({ method: 'POST', url: '/api/boards/translate', headers, payload });
    expect(result.statusCode).toBe(202);
    expect(submit).toHaveBeenCalledWith('owner', requestId, 'translation', payload);
    expect((await app.inject({ method: 'POST', url: '/api/boards/translate', headers, payload: { ...payload, tiles: [{ ...payload.tiles[0], targets: ['invalid_tag'] }] } })).statusCode).toBe(400);
    expect(submit).toHaveBeenCalledOnce();
  });
  it('accepts only bounded speech requests and dispatches the submitted job', async () => {
    const { app, submit, dispatch } = await server();
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/speech', headers, payload });
    const input = { text: 'Cow', language: 'en-US' };
    for (const payload of [{ ...input, text: '' }, { ...input, text: 'x'.repeat(201) }, { ...input, language: '../../en' }]) expect((await post(payload)).statusCode).toBe(400);
    expect(submit).not.toHaveBeenCalled();
    const response = await post(input);
    expect(response.statusCode).toBe(202);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(dispatch).toHaveBeenCalledWith(requestId, 'speech');
  });
  it('serves the web shell repeatedly without AI throttling and sets valid response headers', async () => {
    const app = await createServer({ webRoot: fileURLToPath(new URL('./fixtures', import.meta.url)) }); servers.push(app);
    for (let i = 0; i < 40; i++) {
      const response = await app.inject('/'); expect(response.statusCode).toBe(200); expect(response.body).toContain('Soundboards'); expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.headers['permissions-policy']).toBe('microphone=(), camera=()');
    }
    expect((await app.inject('/api/missing')).statusCode).toBe(404);
    expect((await app.inject('/missing.js')).statusCode).toBe(404);
  });
  it('never spends the AI rate-limit quota on opening the app or readiness checks', async () => {
    const { app } = await server();
    for (let i = 0; i < 40; i++) expect((await app.inject('/api/health')).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload: { prompt: 'Cow', board: null } })).statusCode).toBe(202);
  });
  it('reports readiness without an AI service', async () => {
    const app = await createServer({}); servers.push(app);
    expect((await app.inject('/api/health')).json()).toEqual({ status: 'ok', aiConfigured: false, version: release.version });
  });
  it('rejects malformed requests before invoking AI', async () => {
    const { app, submit } = await server();
    for (const prompt of ['', 'x'.repeat(4001)]) {
      const response = await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload: { prompt, board: null } }); expect(response.statusCode).toBe(400);
    }
    expect(submit).not.toHaveBeenCalled();
  });
  it('rejects foreign browser origins and missing non-simple request headers', async () => {
    const { app, submit } = await server();
    const payload = { prompt: 'Cow', board: null };
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', headers: { ...headers, origin: 'https://unrelated.example' }, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/boards/propose', payload })).statusCode).toBe(403);
    expect(submit).not.toHaveBeenCalled();
  });
  it('rejects malformed picture identifiers before admission', async () => {
    const { app, submit } = await server();
    const payload = { requestId: randomUUID(), draftId: 'revision-1', tileId: 'mixer', concept: { description: 'concrete mixer truck', features: ['truck-mounted mixing drum'], searchTerms: ['concrete mixer truck'], emojiAccurate: false }, mode: 'generated', allowGeneration: true, regenerate: false, neighbors: ['dump truck'] };
    const url = '/api/pictures/jobs';
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url, headers, payload: { ...payload, requestId: '../private' } })).statusCode).toBe(400);
    expect(submit).not.toHaveBeenCalled();
    expect((await app.inject('/api/pictures/assets/not-a-digest.png')).statusCode).toBe(404);
  });
  it('exposes the admission retry interval without dispatching rejected work', async () => {
    const { app, submit, dispatch } = await server();
    submit.mockRejectedValueOnce(new JobAdmissionError('Please wait.', 12, 'queue-full'));
    const response = await app.inject({ method: 'POST', url: '/api/boards/propose', headers, payload: { prompt: 'Cow', board: null } });
    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('12');
    expect(response.json()).toMatchObject({ reason: 'queue-full', retryAfterSeconds: 12 });
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('enforces hosted media authorization on decoded filenames including percent-encoded URLs', async () => {
    const png = Buffer.from('private-png-bytes');
    const wav = Buffer.from('private-wav-bytes');
    const publicPng = Buffer.from('public-png-bytes');
    const pictureId = createHash('sha256').update(png).digest('hex');
    const speechId = createHash('sha256').update(wav).digest('hex');
    const publicPictureId = createHash('sha256').update(publicPng).digest('hex');
    const encodeFirstHex = (value: string) => `%${value.charCodeAt(0).toString(16)}${value.slice(1)}`;
    const readPicture = vi.fn(async (id: string) => id === pictureId ? png : id === publicPictureId ? publicPng : null);
    const readSpeech = vi.fn(async (id: string) => id === speechId ? wav : null);
    const pool = {
      /** Report public and owner grants matching the tested fixtures. */
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('FROM service_records')) return { rows: [], rowCount: 0 };
        const [namespace, key, account] = (params ?? []) as [string, string, string | null];
        const granted = (namespace === 'pictures' && key === `${publicPictureId}.png`) ||
          (account === 'alice' && ((namespace === 'pictures' && key === `${pictureId}.png`) || (namespace === 'speech' && key === `${speechId}.wav`)));
        return { rows: granted ? [{ '?column?': 1 }] : [], rowCount: granted ? 1 : 0 };
      },
    };
    const hosting = {
      pool,
      jobs: {},
      objects: {},
      enabled: true,
      access: {
        /** Authenticate fixture bearer tokens without contacting Firebase. */
        async verify(request: { headers: { authorization?: string } }) {
          if (request.headers.authorization === 'Bearer alice') return { account: { id: 'alice' } };
          if (request.headers.authorization === 'Bearer bob') return { account: { id: 'bob' } };
          throw new AccountError('Sign in to continue.', 401);
        },
      },
    } as unknown as HostedServices;
    const app = await createServer({
      hosting,
      pictures: { read: readPicture } as unknown as PictureJobs,
      speechCache: { read: readSpeech } as unknown as SpeechCache,
    });
    servers.push(app);
    await app.ready();

    const privateUrls = [
      `/api/pictures/assets/${pictureId}.png`,
      `/api/pictures/assets/${encodeFirstHex(pictureId)}.png`,
      `/api/pictures/assets/${pictureId}%2epng`,
      `/api/speech/${speechId}.wav`,
      `/api/speech/${encodeFirstHex(speechId)}.wav`,
      `/api/speech/${speechId}%2ewav`,
    ];
    for (const url of privateUrls) {
      const anonymous = await app.inject(url);
      expect(anonymous.statusCode).toBe(401);
      expect(String(anonymous.headers['cache-control'] ?? '')).not.toContain('immutable');
      const other = await app.inject({ url, headers: { authorization: 'Bearer bob' } });
      expect(other.statusCode).toBe(404);
      expect(String(other.headers['cache-control'] ?? '')).not.toContain('immutable');
    }
    expect(readPicture).not.toHaveBeenCalled();
    expect(readSpeech).not.toHaveBeenCalled();

    for (const url of privateUrls) {
      const owner = await app.inject({ url, headers: { authorization: 'Bearer alice' } });
      expect(owner.statusCode).toBe(200);
      expect(owner.headers['cache-control']).toBe('no-store');
      expect((await app.inject({ method: 'HEAD', url })).statusCode).toBe(401);
    }
    const publicResponse = await app.inject(`/api/pictures/assets/${encodeFirstHex(publicPictureId)}%2epng`);
    expect(publicResponse.statusCode).toBe(200);
    expect(publicResponse.headers['cache-control']).toContain('immutable');
    expect(publicResponse.rawPayload).toEqual(publicPng);
  });
});
