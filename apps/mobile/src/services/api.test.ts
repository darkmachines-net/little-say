/** @file Verifies origin selection, single submission, job progress, cancellation and retry deadlines. */
import { afterEach, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ OS: 'web' }));
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: { serverUrl: 'https://app.example' } } } }));
vi.mock('expo-crypto', () => ({ randomUUID: () => '10000000-0000-4000-8000-000000000001' }));
vi.mock('./accountSession', () => ({ loadAccountSession: async () => null }));
vi.mock('./requestAuth', () => ({ applicationHeaders: async () => ({}) }));
afterEach(() => { platform.OS = 'web'; vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

it('reports queue and drafting states until a usable partial board is available', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__DEV__', false); vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const envelope = { boardId: null, baseRevision: null, proposal: { title: '', explanation: 'Which animals?', needsClarification: true, tiles: [] } };
  const job = { id: '10000000-0000-4000-8000-000000000001', kind: 'proposal', state: 'queued', result: null };
  const response = (data: unknown, status = 200) => ({ ok: true, status, json: async () => data });
  const fetch = vi.fn().mockResolvedValueOnce(response(job, 202))
    .mockResolvedValueOnce(response({ ...job, state: 'working' }))
    .mockResolvedValueOnce(response({ ...job, state: 'working', result: envelope }));
  vi.stubGlobal('fetch', fetch);
  const { proposeBoard } = await import('./api'); const progress = vi.fn();
  const work = proposeBoard({ prompt: 'Animals', board: null }, undefined, progress);
  await vi.advanceTimersByTimeAsync(0);
  expect(progress).toHaveBeenLastCalledWith('Board request queued. It will start automatically.');
  await vi.advanceTimersByTimeAsync(500);
  expect(progress).toHaveBeenLastCalledWith('Choosing words and translations…');
  await vi.advanceTimersByTimeAsync(500);
  expect(await work).toEqual(envelope);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('continues the accepted board job after a socket failure without resubmitting or cancelling it', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__DEV__', false); vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const envelope = { boardId: null, baseRevision: null, proposal: { title: '', explanation: 'Which animals?', needsClarification: true, tiles: [] } };
  const job = { id: '10000000-0000-4000-8000-000000000001', kind: 'proposal', state: 'queued', result: null };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(job), { status: 202 }))
    .mockRejectedValueOnce(new Error('java.net.SocketException: Connection reset'))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...job, state: 'complete', result: envelope })));
  vi.stubGlobal('fetch', fetch);
  const { proposeBoard } = await import('./api');
  const work = proposeBoard({ prompt: 'Animals', board: null });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await work).toEqual(envelope);
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET'])).toEqual([
    ['https://app.example/api/boards/propose', 'POST'],
    [`https://app.example/api/ai/jobs/${job.id}`, 'GET'],
    [`https://app.example/api/ai/jobs/${job.id}`, 'GET'],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each<[string | undefined, number | undefined]>([
  ['45', 45_000],
  ['Sat, 14 Nov 2026 18:00:45 GMT', 45_000],
  [undefined, undefined],
  ['invalid', undefined],
])('surfaces a rejected submission with Retry-After %s without replaying it', async (retryAfter, delay) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-14T18:00:00Z'));
  vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const headers = retryAfter ? { 'Retry-After': retryAfter } : undefined;
  const fetch = vi.fn().mockResolvedValue(new Response('{"error":"Speech is busy."}', { status: 429, headers }));
  vi.stubGlobal('fetch', fetch);
  const { apiFetch, SpeechAdmissionError } = await import('./api');
  const error = await apiFetch('/api/speech', { method: 'POST' }).catch(reason => reason);
  expect(error).toBeInstanceOf(SpeechAdmissionError);
  expect(error).toMatchObject({ status: 429, retryAfterMs: delay });
  expect(fetch).toHaveBeenCalledOnce();
});

it('does not classify a throttled status poll as rejection of the original submission', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const job = { id: '10000000-0000-4000-8000-000000000001', kind: 'speech', state: 'working', result: null };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(job), { status: 202 }))
    .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'Retry-After': '45' } }))
    .mockResolvedValueOnce(new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  const { apiFetch, ApiError, SpeechAdmissionError } = await import('./api');
  const work = apiFetch('/api/speech', { method: 'POST' }).catch(error => error);
  await vi.advanceTimersByTimeAsync(500);
  const error = await work;
  expect(error).toBeInstanceOf(ApiError);
  expect(error).not.toBeInstanceOf(SpeechAdmissionError);
  expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/api/speech'))).toHaveLength(1);
});

it.each(['rate-limit', 'queue-full'] as const)('preserves %s board feedback when Retry-After is supplied in the body', async reason => {
  vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Wait', reason, retryAfterSeconds: 7 }), { status: 429 }));
  vi.stubGlobal('fetch', fetch);
  const { AiAdmissionError, proposeBoard } = await import('./api');
  const error = await proposeBoard({ prompt: 'Animals', board: null, preparationId: '10000000-0000-4000-8000-000000000001' }).catch(cause => cause);
  expect(error).toBeInstanceOf(AiAdmissionError);
  expect(error).toMatchObject({ reason, retryAfterMs: 7000 });
  if (reason === 'rate-limit') expect(error.message).toContain('Try again in 7 seconds.');
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([false, true])('shows a readable Android connection error without replaying a submission (__DEV__=%s)', async development => {
  platform.OS = 'android'; vi.stubGlobal('__DEV__', development); vi.stubEnv('EXPO_PUBLIC_API_URL', '');
  // Expo's native FetchError extends Error, not the TypeError used by browser fetch.
  const fetch = vi.fn().mockRejectedValue(new Error('fetch failed: java.net.SocketException: Socket closed'));
  vi.stubGlobal('fetch', fetch);
  const { proposeBoard } = await import('./api');
  await expect(proposeBoard({ prompt: 'Animals', board: null })).rejects.toThrow('Cannot reach Little Say');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('https://app.example/api/boards/propose', expect.objectContaining({ method: 'POST' }));
});

it('cancels the accepted job when stopped during a polling retry delay', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__DEV__', false); vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const job = { id: '10000000-0000-4000-8000-000000000001', kind: 'proposal', state: 'working', result: null };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(job), { status: 202 }))
    .mockRejectedValueOnce(new TypeError('Network request failed'))
    .mockResolvedValueOnce(new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  const { apiFetch } = await import('./api'); const controller = new AbortController();
  const work = apiFetch('/api/boards/propose', { method: 'POST', body: '{}', signal: controller.signal });
  const assertion = expect(work).rejects.toThrow('Request cancelled');
  await vi.advanceTimersByTimeAsync(750);
  controller.abort(); await assertion;
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method ?? 'GET'])).toEqual([
    ['https://app.example/api/boards/propose', 'POST'],
    [`https://app.example/api/ai/jobs/${job.id}`, 'GET'],
    [`https://app.example/api/ai/jobs/${job.id}/cancel`, 'POST'],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps the original HTTP deadline across retries', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__DEV__', false); vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError('Network request failed'))
    .mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('java.net.SocketException: Socket closed')), { once: true })));
  vi.stubGlobal('fetch', fetch);
  const { apiFetch } = await import('./api');
  const work = apiFetch('/api/health');
  const assertion = expect(work).rejects.toThrow('The server took too long');
  await vi.advanceTimersByTimeAsync(59999);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1); await assertion;
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('pins account credentials to the consented server while ordinary requests follow the development backend', async () => {
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('window', { location: { origin: 'https://development.example' } });
  vi.stubEnv('EXPO_PUBLIC_WEB_API_URL', 'https://development.example');
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal('fetch', fetch);
  const { apiFetch } = await import('./api');
  await apiFetch('/api/account/session', { server: 'https://consented.example', headers: { Authorization: 'Bearer synthetic-token' } });
  expect(fetch).toHaveBeenLastCalledWith('https://consented.example/api/account/session', expect.objectContaining({ headers: { 'X-Little-Say': '1', Authorization: 'Bearer synthetic-token' } }));
  await apiFetch('/api/health');
  expect(fetch).toHaveBeenLastCalledWith('https://development.example/api/health', expect.objectContaining({ headers: { 'X-Little-Say': '1' } }));
});

it('binds the board request to a preparation ID without a discovery request', async () => {
  vi.stubGlobal('__DEV__', false); vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const envelope = { boardId: null, baseRevision: null, proposal: { title: '', explanation: 'Which animals?', needsClarification: true, tiles: [] } };
  const fetch = vi.fn().mockResolvedValue(Response.json(envelope));
  vi.stubGlobal('fetch', fetch);
  const { proposeBoard } = await import('./api');
  const request = { prompt: 'Animals', board: null };
  await proposeBoard(request);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toBe('https://app.example/api/boards/propose');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ ...request, preparationId: '10000000-0000-4000-8000-000000000001' });
});

it('sends cancellation even when an initial prepared proposal has not returned', async () => {
  vi.stubGlobal('__DEV__', false); vi.stubGlobal('window', { location: { origin: 'https://app.example' } });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/propose')) return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('Aborted')), { once: true }));
    return { ok: true, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetch);
  const { proposeBoard } = await import('./api'); const controller = new AbortController();
  const work = proposeBoard({ prompt: 'Animals', board: null }, controller.signal);
  const assertion = expect(work).rejects.toThrow('cancelled');
  await vi.waitFor(() => expect(fetch.mock.calls.some(call => call[0].endsWith('/propose'))).toBe(true));
  controller.abort(); await assertion;
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://app.example/api/boards/propose',
    'https://app.example/api/ai/jobs/10000000-0000-4000-8000-000000000001/cancel',
  ]);
});
