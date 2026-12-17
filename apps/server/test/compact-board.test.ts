/** @file Tests playback, context-dependent emoji judgments and picture retention in compact and full provider replies. */
import { afterEach, expect, it, vi } from 'vitest';
import { validateGeneratedBoard, type ProposalRequest } from '@little-say/core';
import { draftDefaults, expandInitialBoard, validatePreparedDraft } from '../src/compact-board';
import { openAIProvider } from '../src/provider';
import { isInitialDraft, productPrompts } from '../src/prompts';

const request: ProposalRequest = {
  board: null,
  prompt: 'Two family cards',
  languageProfile: { defaultLanguage: 'fr-FR', languages: ['es-ES', 'fr-FR'] },
};
const normal = {
  label: 'Grand-mère',
  emoji: '👵',
  color: 'sage',
  meaning: 'grandmother',
  exact: false,
  voice: null,
  translations: [{ language: 'es-ES', label: 'Abuela', speech: 'Abuela' }],
  picture: null,
};
const fixed = {
  label: 'Dedushka',
  emoji: '👴',
  color: 'sky',
  meaning: 'grandfather',
  exact: false,
  voice: { language: 'ru-RU', speech: 'Дедушка', fixed: true },
  translations: [],
  picture: null,
};
const board = {
  title: 'Famille',
  explanation: 'Two cards.',
  needsClarification: false,
  playLanguages: ['fr-FR', 'es-ES'],
  picturePolicy: { mode: 'auto' },
  tiles: [normal, fixed],
};
const details = {
  mode: 'generated',
  replace: true,
  instruction: 'A blue hat',
  features: ['blue hat'],
  terms: ['grandmother in a hat'],
};
afterEach(() => vi.unstubAllGlobals());

it('expands a switching base word, an assigned native-script voice and an explicit picture override', () => {
  expect(draftDefaults(request.languageProfile)).toEqual({ titleAndLabelLanguage: 'fr-FR', boardLanguages: ['fr-FR', 'es-ES'] });
  const expanded = expandInitialBoard(board, request);
  expect(expanded.tiles[0]).toMatchObject({
    existingId: null,
    label: normal.label,
    speech: normal.label,
    language: 'fr-FR',
    languageMode: 'board',
    translations: normal.translations,
    pictureConcept: { emojiAccurate: false },
  });
  expect(expanded.tiles[1]).toMatchObject({
    existingId: null,
    language: 'ru-RU',
    speech: 'Дедушка',
    languageMode: 'fixed',
    translations: [],
    pictureConcept: { emojiAccurate: false },
  });
  expect(() => expandInitialBoard({ ...board, playLanguages: ['fr-FR', 'es-es'] }, request)).not.toThrow();
  const custom = expandInitialBoard(
    { ...board, tiles: [{ ...normal, picture: details, voice: { language: 'fr-FR', speech: 'Mamie', fixed: false } }] },
    request,
  );
  expect(custom.tiles[0]).toMatchObject({
    speech: 'Mamie',
    languageMode: 'board',
    pictureMode: 'generated',
    pictureInstruction: details.instruction,
    replacePicture: true,
    pictureConcept: { description: normal.meaning, emojiAccurate: false, features: details.features, searchTerms: details.terms },
  });
});

it.each([
  ['grandmother', '👵'],
  ['mother', '👩'],
  ['road roller', '🚜'],
  ['ball of yarn', '🧶'],
  ['wind direction', '➡️'],
])('preserves either assessment for %s in both formats independently of vocabulary membership', (meaning, emoji) => {
  for (const exact of [true, false]) {
    const tile = { ...normal, meaning, emoji, exact };
    const compact = expandInitialBoard({ ...board, tiles: [tile] }, request);
    expect(compact.tiles[0].pictureConcept.emojiAccurate).toBe(exact);
    const full = structuredClone(compact);
    full.tiles[0].pictureConcept.emojiAccurate = !exact;
    expect(validatePreparedDraft(full, request).tiles[0].pictureConcept.emojiAccurate).toBe(!exact);
  }
});

it('uses the primary language for complete switching cards without swapping separate labels and speech or fixed cards', () => {
  const reversed = {
    ...normal, label: 'Abuela', voice: { language: 'es-ES', speech: 'Abuelita', fixed: false },
    translations: [{ language: 'fr-FR', label: 'Grand-mère', speech: 'Mamie' }],
  };
  const result = expandInitialBoard({ ...board, tiles: [reversed, fixed] }, request);
  expect(result.tiles[0]).toMatchObject({
    label: 'Grand-mère', speech: 'Mamie', language: 'fr-FR', languageMode: 'board',
    translations: [{ language: 'es-ES', label: 'Abuela', speech: 'Abuelita' }],
  });
  expect(result.tiles[1]).toMatchObject({ language: 'ru-RU', languageMode: 'fixed', translations: [] });
  const missing = { ...reversed, translations: [] };
  expect(() => expandInitialBoard({ ...board, tiles: [missing] }, request)).toThrow(/Missing playback translation/);
});

it('rejects a shared icon for different meanings even across presentation selectors, while allowing the same sense', () => {
  const first = { ...normal, meaning: 'hot', emoji: '☀', exact: true };
  const second = { ...normal, meaning: 'sun', emoji: '☀️', exact: true };
  const expanded = expandInitialBoard({ ...board, tiles: [first, second] }, request);
  expect(expanded.tiles.map(t => t.pictureConcept.emojiAccurate)).toEqual([false, false]);
  const same = expandInitialBoard({ ...board, tiles: [first, { ...second, meaning: 'Hot' }] }, request);
  expect(same.tiles.map(t => t.pictureConcept.emojiAccurate)).toEqual([true, true]);
  const dog = { ...normal, meaning: 'dog', emoji: '🐕', exact: true };
  const breeds = ['spotted', 'curly coat'].map(feature => ({
    ...dog, picture: { instruction: '', mode: null, replace: false, features: [feature], terms: ['dog'] },
  }));
  expect(expandInitialBoard({ ...board, tiles: breeds }, request).tiles.map(t => t.pictureConcept.emojiAccurate)).toEqual([false, false]);
});

it('rejects duplicate source languages, extraneous speech and switching cards without a playback language', () => {
  const primary = { language: 'fr-fr', label: 'Grand-mère', speech: 'Mamie' };
  const extra = { ...primary, language: 'de-DE' };
  for (const variant of [primary, extra]) {
    const tile = { ...normal, translations: [...normal.translations, variant] };
    expect(() => expandInitialBoard({ ...board, tiles: [tile] }, request)).toThrow(/one variant/);
  }
  const empty = { ...board, playLanguages: [] };
  expect(() => expandInitialBoard({ ...empty, tiles: [{ ...normal, translations: [] }] }, request)).toThrow(/one variant/);
  expect(expandInitialBoard({ ...empty, tiles: [fixed] }, request).tiles[0].language).toBe('ru-RU');
  expect(() => expandInitialBoard({ ...board, tiles: [{ ...normal, meaning: 'a'.repeat(81) }] }, request)).toThrow();
});

it('checks playback on a full clarification answer but leaves the source language of an existing draft alone', () => {
  const full = expandInitialBoard(board, request);
  const { label, language, speech, translations } = full.tiles[0];
  const reversed = { ...full.tiles[0], ...translations[0], translations: [{ label, language, speech }] };
  const raw = { ...full, tiles: [reversed] };
  const history = [{ prompt: 'Family', reply: 'Which people?' }];
  const answer = { ...request, conversation: { history, draft: null } };
  expect(validatePreparedDraft(raw, answer).tiles[0]).toMatchObject({ label, language, speech, translations });
  const edit = { ...request, conversation: { history, draft: raw } };
  expect(validatePreparedDraft(raw, edit).tiles[0].language).toBe('es-ES');
  expect(() => validatePreparedDraft({ ...raw, tiles: [{ ...reversed, translations: [] }] }, answer))
    .toThrow(/Missing playback translation/);
});

it('keeps a saved picture choice and a pending replacement through text-only edits until explicitly changed', async () => {
  const full = expandInitialBoard({ ...board, tiles: [normal] }, request);
  const reply = { ...full.tiles[0], existingId: 'saved' };
  const pictureOptions = { locked: true, instruction: 'Green hat', mode: 'library' as const };
  const edit = {
    ...request,
    board: {
      id: 'family', title: board.title, revision: 1,
      tiles: [{ ...reply, id: 'saved', hasPhoto: false, pictureOptions }],
    },
  };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    object: 'response', status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [
      { type: 'output_text', text: JSON.stringify({ ...full, tiles: [reply] }) },
    ] }],
  })));
  const client = openAIProvider({ OPENAI_API_KEY: 'test' })!;
  const retained = await client.prepare(edit, []);
  expect(retained.tiles[0]).toMatchObject({ pictureOptions, replacePicture: false, pictureConcept: { emojiAccurate: false } });
  Object.assign(reply, { replacePicture: true, pictureInstruction: 'Blue hat', pictureMode: 'generated' });
  const replaced = await client.prepare(edit, []);
  expect(replaced.tiles[0].pictureOptions).toEqual({ instruction: 'Blue hat', mode: 'generated', locked: true });
  Object.assign(reply, { replacePicture: false, pictureInstruction: '', pictureMode: null, color: 'rose', emoji: '👒' });
  const next = { ...edit, conversation: { history: [], draft: replaced } };
  const changed = await client.prepare(next, []);
  expect(changed.tiles[0]).toMatchObject({ color: 'rose', emoji: normal.emoji, pictureOptions: replaced.tiles[0].pictureOptions, replacePicture: true });
  Object.assign(reply, { replacePicture: true, pictureMode: 'emoji' });
  expect((await client.prepare(next, [])).tiles[0].pictureOptions).toEqual({ instruction: '', mode: 'emoji', locked: true });
});

it('requires artwork for custom instructions in either format without mutating the model response', () => {
  const tile = { ...normal, meaning: 'umbrella', emoji: '☂️', exact: true };
  const picture = { ...details, instruction: 'Bright green stripes', features: [], terms: ['striped umbrella'] };
  const custom = expandInitialBoard({ ...board, tiles: [{ ...tile, picture }] }, request);
  expect(custom.tiles[0].pictureConcept.emojiAccurate).toBe(false);
  expect(custom.tiles[0].pictureInstruction).toBe(picture.instruction);
  const full = expandInitialBoard({ ...board, tiles: [tile] }, request);
  full.tiles[0].pictureInstruction = picture.instruction;
  expect(validatePreparedDraft(full, request).tiles[0].pictureConcept.emojiAccurate).toBe(false);
  expect(full.tiles[0].pictureConcept.emojiAccurate).toBe(true);
});

it('preserves inherited pictures and explicit overrides on new boards and unambiguous edits', async () => {
  const source = { ...board, picturePolicy: { mode: 'library' }, tiles: [normal, fixed] };
  const full = expandInitialBoard(source, request);
  full.tiles[0].pictureMode = 'library';
  full.tiles[1].pictureMode = 'generated';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        object: 'response',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(full) }] }],
      }),
    ),
  );
  const client = openAIProvider({ OPENAI_API_KEY: 'test' }, undefined, undefined, 'full')!;
  const generated = await client.prepare(request, []);
  expect(generated.tiles.map(t => t.pictureOptions?.mode)).toEqual([undefined, 'generated']);
  const followup = (draft: typeof generated) => client.prepare({ ...request, conversation: { history: [], draft } }, []);
  const previous = structuredClone(generated);
  previous.tiles[1].pictureOptions!.locked = true;
  const reordered = await followup({ ...previous, tiles: [...previous.tiles].reverse() });
  expect(reordered.tiles[0].pictureOptions?.mode).toBeUndefined();
  expect(reordered.tiles[1].pictureOptions).toMatchObject({ mode: 'generated', locked: true });
  const ambiguous = await followup({ ...previous, tiles: [...previous.tiles, ...previous.tiles] });
  expect(ambiguous.tiles[0].pictureOptions?.mode).toBe('library');
  expect(ambiguous.tiles[1].pictureOptions?.locked).toBe(false);
  previous.tiles[0].pictureOptions!.mode = 'library';
  const edit = await followup(previous);
  expect(edit.tiles.map(t => t.pictureOptions?.mode)).toEqual(['library', 'generated']);
  full.tiles[0].replacePicture = true;
  expect((await client.prepare(request, [])).tiles[0].pictureOptions).toMatchObject({ mode: 'library', locked: true });
});

it('sends an ordered language profile once so explicit requests can override the defaults', async () => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json({
      object: 'response',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(board) }] }],
    }),
  );
  vi.stubGlobal('fetch', fetch);
  await openAIProvider({ OPENAI_API_KEY: 'test' })!.prepare(request, []);
  const body = JSON.parse(fetch.mock.calls[0][1]!.body as string);
  expect(body.text.format.schema.properties.tiles.items.properties.emoji).toMatchObject({ minLength: 1, maxLength: 32 });
  expect(JSON.parse(body.input[1].content)).toEqual({
    defaultsUnlessOverridden: { titleAndLabelLanguage: 'fr-FR', boardLanguages: ['fr-FR', 'es-ES'] },
    templates: [],
    request: { board: null, prompt: request.prompt },
  });
});

it('rejects references, invalid fallback symbols, inconsistent speech, empty search terms and partial clarifications', () => {
  for (const tile of [
    { ...normal, existingId: 'saved' },
    { ...normal, emoji: '' },
    { ...normal, emoji: 'a'.repeat(33) },
    { ...normal, translations: [] },
    { ...fixed, translations: normal.translations },
    { ...normal, picture: { ...details, terms: [] } },
    { ...normal, voice: { ...fixed.voice, extra: true } },
  ])
    expect(() => expandInitialBoard({ ...board, tiles: [tile] }, request)).toThrow();
  expect(() => expandInitialBoard({ ...board, needsClarification: true }, request)).toThrow();
  expect(expandInitialBoard({ ...board, needsClarification: true, tiles: [] }, request).tiles).toEqual([]);
});

it('uses full responses for clarification answers, unsaved drafts and saved photos', async () => {
  const previous = {
    ...expandInitialBoard(board, request),
    playLanguages: [],
    tiles: [{ ...expandInitialBoard(board, request).tiles[1], existingId: 'photo', emoji: '' }],
  };
  const saved = {
    id: 'original',
    title: board.title,
    revision: 2,
    playLanguages: [],
    tiles: [
      {
        id: 'photo',
        label: fixed.label,
        language: 'ru-RU',
        speech: fixed.voice.speech,
        emoji: null,
        color: 'sky' as const,
        hasPhoto: true,
        pictureOptions: { instruction: '', locked: true },
      },
    ],
  };
  const history = [{ prompt: 'Family', reply: 'Which people?' }];
  const full = expandInitialBoard(board, request);
  const unsaved = validateGeneratedBoard(full, null);
  const turns: ProposalRequest[] = [
    { ...request, conversation: { history, draft: null } },
    { ...request, conversation: { history: [], draft: unsaved } },
    { ...request, board: saved },
  ];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string);
    expect(body.model).toBe('gpt-6-luna');
    expect(body.reasoning.effort).toBe('low');
    expect(body.input[0].content.startsWith(productPrompts.boardPrompts.instructions)).toBe(true);
    expect(body.text.format.schema.properties.tiles.items.required).toContain('existingId');
    expect(body.text.format.schema.required.slice(0, 2)).toEqual(['needsClarification', 'explanation']);
    expect(body.text.format.schema.properties.explanation).toMatchObject({ minLength: 1, maxLength: 1000 });
    const input = JSON.parse(body.input[1].content);
    expect(input).not.toHaveProperty('defaultsUnlessOverridden');
    const text = JSON.stringify(input.request.board ? previous : full);
    return Response.json({
      object: 'response',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    });
  });
  vi.stubGlobal('fetch', fetch);
  const client = openAIProvider({ OPENAI_API_KEY: 'test', OPENAI_DRAFT_MODEL: 'initial-only' })!;
  for (const turn of turns) {
    expect(isInitialDraft(turn)).toBe(false);
    expect(() => expandInitialBoard(board, turn)).toThrow();
    const result = await client.prepare(turn, []);
    if (turn.board) {
      expect(result.playLanguages).toEqual([]);
      expect(result.tiles[0]).toMatchObject({
        existingId: 'photo',
        emoji: '',
        replacePicture: false,
        pictureOptions: { locked: true },
      });
    }
  }
  expect(fetch).toHaveBeenCalledTimes(turns.length);
});
