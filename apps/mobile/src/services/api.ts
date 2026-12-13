/** @file Submits cancellable board and media jobs and pins session and polling requests to the issuing service. */

import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import { proposalSchema, translationEnvelopeSchema, type TranslationRequest, type BoardProposal, type ProposalRequest } from '@little-say/core';
import { resolveBackendUrl } from './backendConfig';
import { applicationHeaders } from './requestAuth';
import { requestJson } from './requestJson';

// Expo inlines these exact property accesses. Remote web uses Metro's same-origin proxy; native goes directly.
const developmentApiUrl = typeof __DEV__ !== 'undefined' && __DEV__
  ? (Platform.OS === 'web' && process.env.EXPO_PUBLIC_WEB_API_URL ? window.location.origin : process.env.EXPO_PUBLIC_API_URL || '')
  : '';

/** Resolve the development override, same-origin web host or compiled native service address. */
export function backendUrl() {
  const fallback = Platform.OS === 'web' ? window.location.origin : Constants.expoConfig?.extra?.serverUrl;
  return resolveBackendUrl(developmentApiUrl, fallback);
}
export class ApiError extends Error {
  /** Preserve the server HTTP status alongside its error message for caller-specific handling. */
  constructor(message: string, readonly status: number) { super(message); }
}

/** An AI submission rejected before admission, distinct from errors while polling accepted work. */
export class AiAdmissionError extends ApiError {
  /** Preserve the server's minimum wait in milliseconds and the reason it declined the submission. */
  constructor(message: string, readonly retryAfterMs?: number, readonly reason?: 'rate-limit' | 'queue-full') { super(message, 429); }
}

/** A speech rejection that the audio queue may safely defer and submit later. */
export class SpeechAdmissionError extends AiAdmissionError {}

function retryAfterMilliseconds(value: string | null) {
  if (!value) return undefined;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(delay) ? Math.max(0, delay) : undefined;
}

type ApiRequest = RequestInit & {
  /** Pin account and follow-up requests to the origin that issued their credentials or job ID. */
  server?: string;
  /** Identify a submission that can be cancelled even before it is acknowledged. */
  jobId?: string;
  /** Report queue and execution states until the server publishes a usable result. */
  onJobState?: (state: 'queued' | 'working') => void;
};

/**
 * Request backend JSON with a 60-second deadline including bounded GET transport retries, and
 * independently poll asynchronous AI results. POSTs are never automatically replayed. Surface
 * exhausted network and HTTP failures as errors. Account requests pin the exact consented server
 * to prevent credentials following a development override or changed backend.
 * Ordinary requests use the configured backend. A supplied signal cancels retries, accepted jobs and pending submissions with a known jobId.
 */
export async function apiFetch(path: string, { server = backendUrl(), signal: externalSignal, jobId, onJobState, ...init }: ApiRequest = {}) {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 60000);
  let accepted: string | undefined;
  const cancel = () => abort.abort();
  externalSignal?.addEventListener('abort', cancel, { once: true });
  if (externalSignal?.aborted) abort.abort();
  try {
    const protectedRequest = !path.startsWith('/api/account/') && !['/api/health', '/api/ready'].includes(path) && !path.startsWith('/api/pictures/search') && !path.startsWith('/api/pictures/library/');
    const authentication = protectedRequest ? await applicationHeaders(server, init.method === 'POST') : {};
    const { response, data } = await requestJson(`${server}${path}`, { ...init, redirect: 'error', credentials: 'include', signal: abort.signal, headers: { 'X-Little-Say': '1', ...(init.method === 'POST' ? { 'X-Little-Say-Request': jobId ?? Crypto.randomUUID() } : {}), ...authentication, ...init.headers } });
    if (!response.ok) {
      const message = data.error || 'The server could not complete this request.';
      if (response.status === 429 && init.method?.toUpperCase() === 'POST') {
        const reason = data.reason === 'rate-limit' || data.reason === 'queue-full' ? data.reason : undefined;
        const seconds = data.retryAfterSeconds;
        const fallback = typeof seconds === 'number' && Number.isSafeInteger(seconds * 1000) && Number.isInteger(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
        const delay = retryAfterMilliseconds(response.headers.get('Retry-After')) ?? fallback;
        const wait = delay ? Math.ceil(delay / 1000) : 0;
        const feedback = reason === 'rate-limit' && wait ? `You’ve reached the AI request limit. Try again in ${wait} ${wait === 1 ? 'second' : 'seconds'}.` : message;
        if (path === '/api/speech') throw new SpeechAdmissionError(feedback, delay, reason);
        if (path === '/api/boards/propose' || reason) throw new AiAdmissionError(feedback, delay, reason);
      }
      throw new ApiError(message, response.status);
    }
    if (response.status === 202 && typeof data.kind === 'string' && typeof data.id === 'string') {
      clearTimeout(timeout); accepted = data.id;
      const deadline = Date.now() + 30 * 60 * 1000;
      let job = data;
      while (true) {
        abort.signal.throwIfAborted();
        if (['cancelled', 'error', 'interrupted'].includes(job.state)) throw new ApiError(job.error || 'AI work stopped. Your saved board is unchanged.', 409);
        if (job.result !== null && job.result !== undefined) return job.result;
        if (job.state === 'queued' || job.state === 'working') onJobState?.(job.state);
        if (Date.now() > deadline) throw new Error('AI work took too long. Your saved board is unchanged.');
        await new Promise<void>((done, reject) => {
          const stop = () => { clearTimeout(timer); abort.signal.removeEventListener('abort', stop); reject(new Error('Cancelled')); };
          const timer = setTimeout(() => { abort.signal.removeEventListener('abort', stop); done(); }, 500);
          abort.signal.addEventListener('abort', stop, { once: true }); if (abort.signal.aborted) stop();
        });
        job = await apiFetch(`/api/ai/jobs/${accepted}`, { server, signal: abort.signal });
      }
    }
    return data;
  } catch (error) {
    const cancelId = accepted ?? (abort.signal.aborted ? jobId : undefined);
    if (cancelId) void apiFetch(`/api/ai/jobs/${cancelId}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', server }).catch(() => {});
    if (abort.signal.aborted) throw new Error(externalSignal?.aborted ? 'Request cancelled. Your board is unchanged.' : 'The server took too long. Your prompt is still here to try again.', { cause: error });
    if (error instanceof TypeError) throw new Error('Cannot reach Little Say. Check your connection and try again, or create a board manually.', { cause: error });
    throw error;
  } finally { clearTimeout(timeout); externalSignal?.removeEventListener('abort', cancel); }
}
/**
 * Submit a board and its picture preparation together. The caller-generated ID lets cancellation
 * reach the batch before the first response. Progress tracks actual queue and draft states.
 */
export async function proposeBoard(request: ProposalRequest, signal?: AbortSignal, progress?: (message: string) => void): Promise<BoardProposal> {
  progress?.('Connecting to AI…');
  const input = { ...request, preparationId: request.preparationId ?? Crypto.randomUUID() };
  const drafting = request.board ? 'Updating words and translations…' : 'Choosing words and translations…';
  progress?.(drafting);
  const response = await apiFetch('/api/boards/propose', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal, jobId: input.preparationId,
    onJobState: state => progress?.(state === 'queued' ? 'Board request queued. It will start automatically.' : drafting),
  });
  return proposalSchema.parse(response);
}

/**
 * Validate translations for the supplied board revision and missing languages from the configured service.
 */
export async function prepareTranslations(request: TranslationRequest, signal?: AbortSignal) {
  return translationEnvelopeSchema.parse(await apiFetch('/api/boards/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal }));
}
