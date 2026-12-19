/** @file Exercises missing translations, browser reconnection, clip identity and sign-out during admission delays. */

import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { editTileTranslation, speechKey, type Library } from '@little-say/core';
import { starterLibrary } from '../../../../tests/fixtures/library';
import { useSpeechLibrary } from './useSpeechLibrary';

const { load, save } = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock('../data/storage', () => ({ loadSpeechAssets: load, saveSpeechAsset: save }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, AppState: { addEventListener: () => ({ remove: vi.fn() }) } }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'request-id' }));
vi.mock('./requestAuth', () => ({ applicationHeaders: async () => ({}) }));

const origin = 'https://app.test', id = 'a'.repeat(64);
const word = { text: 'Vaca', language: 'es-ES' };
const request = vi.fn<typeof fetch>();
let screen: ReactTestRenderer;
let speech: ReturnType<typeof useSpeechLibrary>;
function Harness({ library }: { library: Library | null }) {
  speech = useSpeechLibrary(library);
  return null;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { origin } }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', request);
  save.mockResolvedValue({ id, uri: 'blob:clip' });
});
afterEach(async () => {
  await act(async () => screen?.unmount());
  vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

async function mount() {
  const library = starterLibrary({ languages: ['en-US', 'es-ES', 'fr-FR'], defaultLanguage: 'en-US' });
  const board = library.boards[0];
  const cow = { ...board.tiles[0], languageMode: 'board' as const };
  load.mockResolvedValue({ [speechKey({ text: cow.speech, language: cow.language })]: { id: 'b'.repeat(64), uri: 'blob:cow' } });
  const spanish = editTileTranslation(cow, 'es-ES', { label: 'Vaca', speech: 'Vaca' });
  board.tiles = [editTileTranslation(spanish, 'fr-FR', { label: 'Vache', speech: 'Vache' })];
  board.playLanguageSubset = ['es-ES'];
  library.boards = [board];
  await act(async () => { screen = create(React.createElement(Harness, { library })); });
}

it('waits for reconnection and prepares only missing pronunciations in the board’s play subset', async () => {
  const network = { onLine: false };
  vi.stubGlobal('navigator', network);
  request.mockResolvedValue(Response.json({ ...word, id, cacheHit: true }));
  await mount();
  expect(request).not.toHaveBeenCalled();
  expect(speech.backgroundWork()).toEqual({ pending: 1, state: 'offline' });
  network.onLine = true;
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(request).toHaveBeenCalledOnce();
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ ...word, regenerate: false });
  expect(save).toHaveBeenCalledExactlyOnceWith(speechKey(word), id, `${origin}/api/speech/${id}.wav`);
  expect(speech.backgroundWork().pending).toBe(0);
});

it('never stores a clip returned for the wrong pronunciation', async () => {
  request.mockResolvedValue(Response.json({ ...word, language: 'en-US', id, cacheHit: true }));
  await mount();
  expect(speech.status({ speech: word.text, language: word.language })).toMatchObject({ state: 'error', error: expect.stringContaining('did not match') });
  expect(save).not.toHaveBeenCalled();
});

it('waits a minute for a 429 without a delay hint and cancels a deferred retry at sign-out', async () => {
  vi.useFakeTimers();
  request.mockImplementation(async () => Response.json({ error: 'Busy' }, { status: 429 }));
  await mount();
  await act(async () => vi.advanceTimersByTimeAsync(59_999));
  expect(request).toHaveBeenCalledOnce();
  expect(speech.backgroundWork()).toEqual({ pending: 1, state: 'waiting' });
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => screen.update(React.createElement(Harness, { library: null })));
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(request).toHaveBeenCalledTimes(2);
  expect(speech.backgroundWork().pending).toBe(0);
});
