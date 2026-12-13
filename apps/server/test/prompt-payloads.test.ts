/** @file Verifies resolved Luna defaults, literal prompt data, scoped candidate IDs and speech usage. */

import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import { openAIProvider } from '../src/provider';
import { openAIPictureProvider } from '../src/pictures/provider';
import { openAISynthesis, speechProfile } from '../src/synthesis';
import { boardPrompts, picturePrompts, pictureGenerationPrompt, pictureSelectionInstructions, pictureReviewInstructions, speechInstructions } from '../src/prompts';
import { type ProposalRequest, type PictureConcept } from '@little-say/core';

const calls = vi.hoisted(() => ({ create: vi.fn(), parse: vi.fn(), generate: vi.fn(), send: vi.fn(), connect: vi.fn(), client: vi.fn() }));
vi.mock('openai', async importOriginal => ({
  ...await importOriginal<typeof import('openai')>(),
  default: class {
    /** Capture client options without opening a connection. */
    constructor(options: unknown) { calls.client(options); }
    responses = { create: calls.create, parse: calls.parse };
    images = { generate: calls.generate };
  },
}));
vi.mock('openai/realtime/ws', () => ({
  OpenAIRealtimeWS: class extends EventEmitter {
    socket = new EventEmitter();
    /** Open a synthetic connection and announce its session after the caller attaches listeners. */
    static async create(client: unknown, options: unknown) {
      calls.connect(options, client);
      const connection = new this();
      setImmediate(() => connection.emit('session.created'));
      return connection;
    }
    /** Return matching speech without network or model calls. */
    send(payload: unknown) {
      calls.send(payload);
      this.emit('response.output_audio.delta', { delta: Buffer.alloc(2).toString('base64') });
      this.emit('response.output_audio_transcript.done', { transcript: 'Bonjour' });
      this.emit('response.done', { response: { status: 'completed', usage: { input_tokens: 15, output_tokens: 27 } } });
    }
    /** No resources are owned by this transport fixture. */
    close() {}
  },
}));
beforeEach(() => vi.clearAllMocks());

const data = 'Café 牛 "quoted" \\ $& $` $\' $$ {{language}} {{concept}}\nsecond line';
const concept: PictureConcept = { description: data, features: [data], searchTerms: [data], emojiAccurate: false };
const environments = [
  { name: 'default', env: { AAC_OPENAI_KEY: 'synthetic-key' }, board: 'gpt-6-luna', effort: 'low', image: 'gpt-image-2.5-flare', speech: 'gpt-realtime-2.1-mini', voice: 'marin' },
  { name: 'configured', env: { AAC_OPENAI_KEY: 'synthetic-key', OPENAI_BOARD_MODEL: 'custom-board', OPENAI_REASONING_EFFORT: 'high', OPENAI_IMAGE_MODEL: 'custom-image', OPENAI_SPEECH_MODEL: 'custom-speech', OPENAI_SPEECH_VOICE: 'cedar' }, board: 'custom-board', effort: 'high', image: 'custom-image', speech: 'custom-speech', voice: 'cedar' },
];

function expectTextRequest(system: string, input: unknown, name: string) {
  expect(calls.parse.mock.lastCall![0]).toMatchObject({ store: false,
    input: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }],
    text: { format: { name, strict: true } },
  });
}

it.each(environments)('keeps board data literal and honors $name model settings', async ({ env, board, effort }) => {
  const provider = openAIProvider(env)!;
  const request: ProposalRequest = { prompt: data, board: null, languageProfile: { defaultLanguage: 'fr-FR', languages: ['fr-FR', 'ja-JP'] }, conversation: { history: [{ prompt: data, reply: data }], draft: null } };
  const draft = { title: data, explanation: data, needsClarification: true, playLanguages: [], tiles: [], picturePolicy: { mode: 'auto' } };
  calls.create.mockResolvedValue({ status: 'completed', output: [], output_text: JSON.stringify(draft) });
  expect(await provider.prepare(request, [])).toEqual(draft);
  expect(calls.create.mock.lastCall![0]).toMatchObject({ model: board, reasoning: { effort }, max_output_tokens: 14000, store: false,
    input: [{ role: 'system', content: expect.stringContaining(boardPrompts.instructions + boardPrompts.pictures) },
      { role: 'user', content: JSON.stringify({ request, templates: [] }) }],
    text: { format: { name: 'prepared_soundboard', strict: true } },
  });
  const translation = { boardId: 'board-1', baseRevision: 2, tiles: [{ id: 'tile-1', label: data, speech: data, language: 'fr-FR', targets: ['ja-JP'] }] };
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { translations: [] } });
  expect(await provider.translate!(translation)).toEqual({ translations: [] });
  expectTextRequest(boardPrompts.translation, translation, 'translations');
  expect(calls.parse.mock.lastCall![0]).toMatchObject({ model: board, reasoning: { effort } });
  expect(calls.client).toHaveBeenCalledWith({ apiKey: 'synthetic-key', timeout: 45000, maxRetries: 0 });
});

it('retains picture protection and locks only deliberate replacement choices', async () => {
  const tile = { existingId: 'cow', label: 'Cow', speech: 'Cow', language: 'en-US', emoji: '🐄', color: 'sage' as const, languageMode: 'fixed' as const, translations: [] };
  const previous = { title: 'Farm', explanation: 'Farm', needsClarification: false, tiles: [{ ...tile, pictureOptions: { locked: true, instruction: '' } }] };
  const request: ProposalRequest = { prompt: 'Change the words', conversation: { history: [], draft: previous },
    board: { id: 'farm', revision: 1, title: 'Farm', tiles: [{ ...tile, id: 'cow', hasPhoto: false }] } };
  const provider = openAIProvider({ AAC_OPENAI_KEY: 'synthetic-key' })!;
  for (const [replacePicture, pictureInstruction, pictureMode, locked] of [
    [false, '', null, true], [true, '', null, false], [true, 'A red cow', null, true], [true, '', 'library', true],
  ] as const) {
    calls.create.mockResolvedValue({ status: 'completed', output: [], output_text: JSON.stringify({
      ...previous, playLanguages: [], picturePolicy: { mode: 'auto' },
      tiles: [{ ...tile, replacePicture, pictureInstruction, pictureMode, pictureConcept: concept }],
    }) });
    const result = await provider.prepare(request, []);
    expect(result.tiles[0]).toEqual({ ...tile, replacePicture, pictureConcept: concept, pictureOptions: { locked, instruction: pictureInstruction, ...(pictureMode ? { mode: pictureMode } : {}) } });
  }
});

it.each(environments)('passes actual candidate pixels and bounded generation options with $name models', async ({ env, board, image }) => {
  const pictures = openAIPictureProvider(env)!;
  const signal = new AbortController().signal;
  const candidate = { id: 'candidate-1', name: data, bytes: Buffer.from('synthetic image bytes') };
  const pixels = { type: 'input_image', image_url: `data:image/png;base64,${candidate.bytes.toString('base64')}`, detail: 'auto' };
  const analysis = { tiles: [{ id: 'tile-1', label: data, emoji: '🐄', language: 'fr-FR', instruction: data }] };
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { tiles: [{ id: 'tile-1', concept }] } });
  await pictures.analyze(analysis);
  expectTextRequest(picturePrompts.analysis, analysis, 'picture_concepts');
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { id: '1-1' } });
  expect(await pictures.select(concept, [candidate], [data], signal)).toBe(candidate.id);
  expect(calls.parse).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gpt-6-luna', reasoning: { effort: 'low' }, store: false, input: [
    { role: 'system', content: pictureSelectionInstructions },
    { role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ concept, neighbors: [data] }) }, { type: 'input_text', text: JSON.stringify({ id: '1-1', name: data }) }, pixels] },
  ] }), { signal });
  calls.generate.mockResolvedValue({ data: [{ b64_json: Buffer.from('image').toString('base64') }] });
  expect(await pictures.generate(concept, signal)).toEqual(Buffer.from('image'));
  expect(calls.generate).toHaveBeenLastCalledWith({ model: image, n: 1, size: '1024x1024', quality: 'medium', background: 'transparent', output_format: 'png', moderation: 'auto', prompt: pictureGenerationPrompt(concept) }, { signal });
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { rejected: [candidate.id] } });
  expect(await pictures.review([{ ...candidate, concept }])).toEqual([candidate.id]);
  expect(calls.parse).toHaveBeenLastCalledWith(expect.objectContaining({ model: board, store: false, input: [
    { role: 'system', content: pictureReviewInstructions },
    { role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ id: candidate.id, concept }) }, pixels] },
  ] }), { timeout: 50000 });
  expect(calls.client).toHaveBeenCalledWith({ apiKey: 'synthetic-key', timeout: 180000, maxRetries: 0 });
});

const asset = { id: 'shared-asset', name: 'drawing', bytes: Buffer.from('pixels') };
const batch = [
  { id: 'tile-91', concept, candidates: [asset, { ...asset, id: 'other-asset' }] },
  { id: 'tile-4', concept, candidates: [asset] },
];

it('scopes aliases to each card, keeps pixels adjacent and restores original IDs after out-of-order replies', async () => {
  const pictures = openAIPictureProvider({
    AAC_OPENAI_KEY: 'test', OPENAI_PICTURE_MATCH_MODEL: 'matcher', OPENAI_PICTURE_MATCH_REASONING_EFFORT: 'medium',
  })!;
  const signal = new AbortController().signal;
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { selections: [
    { id: '2', candidate: '2-1' }, { id: '1', candidate: '1-2' },
  ] } });
  await expect(pictures.selectBatch!(batch, [], signal)).resolves.toEqual([
    { id: 'tile-91', candidate: 'other-asset' }, { id: 'tile-4', candidate: 'shared-asset' },
  ]);
  const body = calls.parse.mock.calls[0][0];
  expect(body).toMatchObject({ model: 'matcher', reasoning: { effort: 'medium' }, store: false });
  expect(JSON.stringify(body.input)).not.toMatch(/tile-91|tile-4|shared-asset|other-asset/);
  const content = body.input[1].content;
  for (const [index, alias] of [[2, '1-1'], [4, '1-2'], [7, '2-1']] as const) {
    expect(JSON.parse(content[index].text)).toEqual({ card: alias[0], candidate: alias, name: asset.name });
    expect(content[index + 1].image_url).toBe('data:image/png;base64,' + asset.bytes.toString('base64'));
  }
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { selections: [{ id: '1', candidate: '1-1' }] } });
  await expect(pictures.validate!(concept, asset, [], signal)).resolves.toBe(true);
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { selections: [{ id: '1', candidate: null }] } });
  await expect(pictures.validate!(concept, asset, [], signal)).resolves.toBe(false);
});

it.each([
  ['cross-card', '1', '2-1'], ['raw', '1', asset.id], ['empty', '1', ''], ['unknown', '1', '1-3'],
  ['duplicate card', '2', null], ['extra card', '3', null],
])('rejects a %s selection without a paid retry', async (_label, id, candidate) => {
  const pictures = openAIPictureProvider({ AAC_OPENAI_KEY: 'test' })!;
  calls.parse.mockResolvedValue({ status: 'completed', output_parsed: { selections: [
    { id, candidate }, { id: '2', candidate: null },
  ] } });
  await expect(pictures.selectBatch!(batch, [], new AbortController().signal)).rejects.toThrow(/picture selection/);
  expect(calls.parse).toHaveBeenCalledOnce();
});

it.each(environments)('uses $name speech settings with literal language and text input', async ({ env, speech, voice }) => {
  const profile = speechProfile(env);
  expect(profile).toEqual({ model: speech, voice, version: 1, format: 'wav-24000-mono' });
  const generate = openAISynthesis(env, profile)!;
  for (const language of ['en-US', 'fr-FR', 'ja-JP', data]) {
    const input = { text: 'Bonjour', language };
    const usage = vi.fn();
    const audio = await generate(input, usage);
    expect(usage).toHaveBeenCalledWith({ inputTokens: 15, outputTokens: 27 });
    expect(audio.subarray(0, 4).toString()).toBe('RIFF');
    expect(calls.send).toHaveBeenLastCalledWith({ type: 'response.create', response: {
      conversation: 'none', output_modalities: ['audio'], max_output_tokens: 1024,
      audio: { output: { voice, format: { type: 'audio/pcm', rate: 24000 } } },
      instructions: speechInstructions(language),
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: JSON.stringify(input) }] }],
    } });
  }
  expect(calls.connect).toHaveBeenCalledWith({ model: speech, options: { handshakeTimeout: 10000 } }, expect.anything());
});

it('shares the federated token source across board, picture and Realtime clients', async () => {
  const env = { OPENAI_IDENTITY_PROVIDER_ID: 'idp-test', OPENAI_SERVICE_ACCOUNT_ID: 'sa-test', OPENAI_API_KEY: 'legacy-key' };
  expect(openAIProvider(env)).not.toBeNull();
  expect(openAIPictureProvider(env)).toBeDefined();
  await openAISynthesis(env, speechProfile(env))!({ text: 'Bonjour', language: 'fr-FR' });
  const credentials = calls.client.mock.calls.map(([options]) => options.apiKey);
  expect(credentials).toHaveLength(3);
  expect(credentials[0]).toBeTypeOf('function');
  expect(credentials).toEqual(Array(3).fill(credentials[0]));
  expect(calls.connect).toHaveBeenCalledOnce();
});

it('makes no provider calls without a key or when there are no pictures to inspect', async () => {
  expect(openAIProvider({})).toBeNull();
  expect(openAIPictureProvider({})).toBeUndefined();
  expect(openAISynthesis({}, speechProfile({}))).toBeNull();
  expect(calls.client).not.toHaveBeenCalled();
  const pictures = openAIPictureProvider({ AAC_OPENAI_KEY: 'synthetic-key' })!;
  expect(await pictures.select(concept, [], [], new AbortController().signal)).toBeNull();
  expect(await pictures.review([])).toEqual([]);
  expect(calls.parse).not.toHaveBeenCalled();
});
