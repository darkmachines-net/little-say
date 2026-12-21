/** @file Verifies compact request constraints, safe failure telemetry, cancellation and single-attempt decoding. */

import { afterEach, expect, it, vi } from 'vitest';
import OpenAI from 'openai';
import { randomUUID } from 'node:crypto';
import { openAIProvider } from '../src/provider';
import { draftFailure, draftRequestId, type DraftMetric } from '../src/draft-diagnostics';

afterEach(() => vi.unstubAllGlobals());
const request = { prompt: 'Private name must never enter diagnostics', board: null, preparationId: randomUUID() };
const draft = { title: 'Food', explanation: 'Your cards.', needsClarification: false, playLanguages: ['en-US'], picturePolicy: { mode: 'auto' }, tiles: [{ label: 'Apple', emoji: '🍎', color: 'sage', meaning: 'apple', exact: true, voice: null, translations: [], picture: null }] };
function response(text = JSON.stringify(draft), status = 'completed', refusal = false) {
  return { id: 'resp_fixture', object: 'response', status, output: [{ type: 'message', role: 'assistant', content: [refusal ? { type: 'refusal', refusal: 'Private refusal text' } : { type: 'output_text', text, annotations: [] }] }], usage: { input_tokens: 10, output_tokens: 20 } };
}

it.each([
  { name: 'upstream 503', status: 503, payload: { error: { message: request.prompt, type: 'server_error' } }, stage: 'request', category: 'provider-http' },
  { name: 'rate limit', status: 429, payload: { error: { message: request.prompt, type: 'rate_limit_error' } }, stage: 'request', category: 'provider-http' },
  { name: 'invalid JSON', status: 200, payload: response('{private bad JSON'), stage: 'json', category: 'invalid-json' },
  { name: 'invalid schema', status: 200, payload: response(JSON.stringify({ ...draft, tiles: [{ ...draft.tiles[0], meaning: null }] })), stage: 'schema', category: 'schema' },
  { name: 'missing language', status: 200, payload: response(JSON.stringify({ ...draft, playLanguages: ['en-US', 'es-ES'] })), stage: 'schema', category: 'schema' },
  { name: 'incomplete output', status: 200, payload: response('{partial', 'incomplete'), stage: 'response', category: 'incomplete' },
  { name: 'refusal', status: 200, payload: response('', 'completed', true), stage: 'response', category: 'refusal' },
])('classifies $name without private content or automatic retry', async ({ status, payload, stage, category }) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', 'x-request-id': 'req_fixture' } }));
  vi.stubGlobal('fetch', fetch); const events: DraftMetric[] = [];
  await expect(openAIProvider({ OPENAI_API_KEY: 'test-key' }, event => events.push(event))!.prepare(request, [])).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ requestId: request.preparationId, outcome: 'failure', stage, failure: { category } });
  if (status !== 200) expect(events[0].failure).toEqual({ category, status, providerRequestId: 'req_fixture' });
  else expect(events[0]).toMatchObject({ inputTokens: 10, outputTokens: 20 });
  expect(JSON.stringify(events)).not.toMatch(/Private|private|test-key|partial/);
});

it('expands an initial mobile request with empty history and reports successful usage once', async () => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json(response())); vi.stubGlobal('fetch', fetch);
  const events: DraftMetric[] = [];
  const result = await openAIProvider({ OPENAI_API_KEY: 'test-key' }, event => events.push(event))!.prepare({
    ...request, conversation: { history: [], draft: null },
  }, []);
  expect(result.tiles[0]).toEqual({ existingId: null, label: 'Apple', speech: 'Apple', language: 'en-US', languageMode: 'board',
    emoji: '🍎', color: 'sage', translations: [], replacePicture: false, pictureOptions: { locked: false, instruction: '' },
    pictureConcept: { description: 'apple', features: [], searchTerms: ['apple'], emojiAccurate: true } });
  const body = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
  expect(body).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'low' }, store: false, text: { format: { strict: true, name: 'prepared_soundboard' } } });
  expect(JSON.parse(body.input[1].content)).toEqual({ request: { prompt: request.prompt, board: null, conversation: { history: [], draft: null } },
    templates: [], defaultsUnlessOverridden: { titleAndLabelLanguage: 'en-US', boardLanguages: ['en-US'] } });
  expect(body.text.format.schema.required).toEqual(['needsClarification', 'explanation', 'playLanguages', 'picturePolicy', 'title', 'tiles']);
  expect(body.text.format.schema.properties.explanation).toMatchObject({ minLength: 1, maxLength: 1000 });
  const tile = body.text.format.schema.properties.tiles.items;
  expect(tile.additionalProperties).toBe(false);
  expect(tile.required).toEqual(['label', 'emoji', 'color', 'meaning', 'exact', 'voice', 'translations', 'picture']);
  expect(events).toEqual([{ operation: 'draft', milliseconds: expect.any(Number), requestId: request.preparationId, outcome: 'success', inputTokens: 10, outputTokens: 20 }]);
});

it('separates transport timeout, connection, cancellation and storage errors without arbitrary messages', () => {
  expect(draftFailure(new OpenAI.APIConnectionTimeoutError())).toEqual({ category: 'timeout' });
  expect(draftFailure(new OpenAI.APIConnectionError({ message: request.prompt }))).toEqual({ category: 'connection' });
  expect(draftFailure(new Error(request.prompt), true)).toEqual({ category: 'cancelled' });
  expect(draftFailure(Object.assign(new Error(request.prompt), { code: 'EPERM', path: request.prompt }))).toEqual({ category: 'storage' });
  expect(draftFailure(new Error(request.prompt))).toEqual({ category: 'unknown' });
  expect(draftRequestId(request.prompt)).toBeUndefined();
});

it('cancels a waiting provider once without retrying or misreporting an outage', async () => {
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Private abort', 'AbortError')))));
  vi.stubGlobal('fetch', fetch); const controller = new AbortController(); const events: DraftMetric[] = [];
  const work = openAIProvider({ OPENAI_API_KEY: 'test-key' }, event => events.push(event))!.prepare(request, [], controller.signal);
  const assertion = expect(work).rejects.toThrow();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1)); controller.abort(); await assertion;
  expect(events[0]).toMatchObject({ stage: 'request', outcome: 'failure', failure: { category: 'cancelled' } });
  expect(fetch).toHaveBeenCalledTimes(1);
});
