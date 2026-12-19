/** @file Checks failed or cancelled consent, stale reply isolation, and explicit retries after a rate limit. */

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
let assistant: ReturnType<typeof useBoardAssistant>;
async function mount(aiConsent = true) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const library = starterLibrary();
  const props = { board: library.boards[0], settings: { ...library.settings, aiConsent }, onConsent: vi.fn(), onDraft: vi.fn(), onAccept: vi.fn(), onSpeechReady: vi.fn() };
  function Harness() { assistant = useBoardAssistant(props); return null; }
  await act(async () => { screen = create(React.createElement(Harness)); });
  await act(async () => assistant.setPrompt('Add five animal cards'));
  return props;
}

afterEach(async () => {
  if (screen) await act(async () => screen!.unmount());
  screen = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks();
});

it('keeps the prompt local when recording AI consent fails', async () => {
  const { onConsent } = await mount(false);
  onConsent.mockRejectedValueOnce(new Error('Could not save'));
  await act(async () => assistant.generate());
  expect(onConsent).toHaveBeenCalledOnce();
  expect(proposeBoard).not.toHaveBeenCalled();
  expect(assistant.prompt).toBe('Add five animal cards');
});

it('does not submit a stopped prompt when consent finishes saving', async () => {
  const { onConsent } = await mount(false);
  let finish!: () => void;
  onConsent.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  let pending!: Promise<void>;
  await act(async () => { pending = assistant.generate(); });
  expect(onConsent).toHaveBeenCalledOnce();
  await act(async () => { await assistant.stop(); finish(); await pending; });
  expect(proposeBoard).not.toHaveBeenCalled();
  expect(assistant.prompt).toBe('Add five animal cards');
  expect(assistant.busy).toBeNull();
});

it.each(['board', 'revision'])('ignores a clarification for the wrong %s without changing the prompt or history', async mismatch => {
  const { board, onAccept } = await mount();
  vi.mocked(proposeBoard).mockResolvedValueOnce({
    boardId: mismatch === 'board' ? 'other' : board.id,
    baseRevision: mismatch === 'revision' ? board.revision + 1 : board.revision,
    proposal: { needsClarification: true, explanation: 'Which animals?', title: '', tiles: [] },
  });
  await act(async () => assistant.generate());
  expect(assistant.error).toContain('different board');
  expect(assistant.prompt).toBe('Add five animal cards');
  expect(assistant.history).toEqual([]);
  expect(assistant.reply).toBe('');
  expect(onAccept).not.toHaveBeenCalled();
});

it('updates the countdown and accepts an explicit retry only after the server wait', async () => {
  vi.useFakeTimers();
  vi.mocked(proposeBoard).mockRejectedValueOnce(new AiAdmissionError('Wait', 3000, 'rate-limit'))
    .mockRejectedValueOnce(new Error('Offline'));
  await mount();
  await act(async () => assistant.generate());
  expect(assistant.prompt).toBe('Add five animal cards');
  expect(assistant.retrySeconds).toBe(3);
  await act(async () => { assistant.setPrompt('Add six animal cards'); });
  await act(async () => assistant.generate());
  expect(proposeBoard).toHaveBeenCalledOnce();
  for (const seconds of [2, 1, 0]) {
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(assistant.retrySeconds).toBe(seconds);
  }
  expect(proposeBoard).toHaveBeenCalledOnce();
  await act(async () => assistant.generate());
  expect(vi.mocked(proposeBoard).mock.calls[1][0].prompt).toBe('Add six animal cards');
});
