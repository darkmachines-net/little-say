/** @file Verifies consent, queue feedback, retry timing and editable prompts for board preparation. */

import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { starterLibrary } from '../../../../tests/fixtures/library';
import { AiAdmissionError, proposeBoard } from './api';
import { useBoardAssistant } from './useBoardAssistant';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('./requestAuth', () => ({ applicationHeaders: vi.fn() }));
vi.mock('./preparedPictures', () => ({ prepareServerPictures: vi.fn() }));
vi.mock('./api', async importOriginal => ({ ...await importOriginal<typeof import('./api')>(), proposeBoard: vi.fn() }));

let screen: ReactTestRenderer | undefined;
afterEach(async () => {
  if (screen) await act(async () => screen!.unmount());
  screen = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks();
});

async function mountAssistant(aiConsent: boolean, onConsent = vi.fn()) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const library = starterLibrary();
  const props = { board: library.boards[0], settings: { ...library.settings, aiConsent }, onConsent, onDraft: vi.fn(), onAccept: vi.fn(), onSpeechReady: vi.fn() };
  let assistant!: ReturnType<typeof useBoardAssistant>;
  function Harness() { assistant = useBoardAssistant(props); return null; }
  await act(async () => { screen = create(React.createElement(Harness)); });
  return () => assistant;
}

it('keeps the prompt local when recording AI consent fails', async () => {
  const consent = vi.fn().mockRejectedValue(new Error('Could not save'));
  const current = await mountAssistant(false, consent);
  await act(async () => current().setPrompt('Add a sheep'));
  await act(async () => current().generate());
  expect(consent).toHaveBeenCalledOnce();
  expect(proposeBoard).not.toHaveBeenCalled();
  expect(current().prompt).toBe('Add a sheep');
});

it('updates the countdown and accepts an explicit retry only after the server wait', async () => {
  vi.useFakeTimers();
  vi.mocked(proposeBoard).mockRejectedValueOnce(new AiAdmissionError('Wait', 3000, 'rate-limit'))
    .mockRejectedValueOnce(new Error('Offline'));
  const current = await mountAssistant(true);
  await act(async () => current().setPrompt('Add five animal cards'));
  await act(async () => current().generate());
  expect(current().prompt).toBe('Add five animal cards');
  expect(current().retrySeconds).toBe(3);
  await act(async () => { current().setPrompt('Add six animal cards'); });
  await act(async () => current().generate());
  expect(proposeBoard).toHaveBeenCalledOnce();
  for (const seconds of [2, 1, 0]) {
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(current().retrySeconds).toBe(seconds);
  }
  expect(proposeBoard).toHaveBeenCalledOnce();
  await act(async () => current().generate());
  expect(vi.mocked(proposeBoard).mock.calls[1][0].prompt).toBe('Add six animal cards');
});
