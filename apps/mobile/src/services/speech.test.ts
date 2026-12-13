/** @file Checks native and web voice selection and how each device speech engine settles the playback queue. */

import { afterEach, expect, it, vi } from 'vitest';
import { starterLibrary } from '../../../../tests/fixtures/library';
import * as native from './speech';
import * as web from './speech.web';

const expo = vi.hoisted(() => ({ speak: vi.fn(), stop: vi.fn(), getAvailableVoicesAsync: vi.fn() }));
vi.mock('expo-speech', () => expo);
vi.mock('./audioPlayback', () => ({ audioPlayback: () => ({ speak: vi.fn(), stop: vi.fn() }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const tile = { ...starterLibrary().boards[0].tiles[0], label: '1', speech: 'One' };
const spanish = { identifier: 'spanish', name: 'Spanish', language: 'es-ES', localService: true };
const remote = { identifier: 'remote', name: 'Online', language: 'en-US', localService: false };
const regional = { identifier: 'regional', name: 'British', language: 'en-GB', localService: true };
const exact = { identifier: 'exact', name: 'American', language: 'en-US', localService: true };
const voices = [spanish, remote, regional, exact];

for (const [platform, adapter] of [['native', native], ['web', web]] as const) {
  it(`selects a compatible saved ${platform} voice, then a local voice, then a remote fallback`, () => {
    expect(adapter.matchingVoice(tile, voices, { 'en-US': 'regional' })).toBe(regional);
    expect(adapter.matchingVoice(tile, voices, { 'en-US': 'spanish' })).toBe(exact);
    expect(adapter.matchingVoice(tile, [remote, regional], {})).toBe(regional);
    expect(adapter.matchingVoice(tile, [spanish, remote], {})).toBe(remote);
    expect(adapter.matchingVoice(tile, [spanish], {})).toBeUndefined();
  });
}

it('passes the spoken word and voice ID to Expo and recovers from a device error', async () => {
  expo.getAvailableVoicesAsync.mockResolvedValue(voices);
  const change = vi.fn(), failure = vi.fn();
  const queue = native.speechQueue(await native.getVoices(), {}, change, failure);
  queue.enqueue(tile);
  expect(expo.speak).toHaveBeenCalledWith('One', expect.objectContaining({ language: 'en-US', voice: 'exact' }));
  expo.speak.mock.calls[0][1].onError();
  expect(failure).toHaveBeenCalledExactlyOnceWith(tile);
  expect(expo.stop).toHaveBeenCalledOnce();
  expect(change).toHaveBeenLastCalledWith(null, null);
});

it('maps browser voices back to the actual device voice and completes on the utterance end event', async () => {
  const voice = { voiceURI: 'local', name: 'English', lang: 'en-US', localService: true };
  const speak = vi.fn(), change = vi.fn();
  vi.stubGlobal('window', { speechSynthesis: { getVoices: () => [voice], speak, cancel: vi.fn() } });
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    /** Retain the word passed to the browser for inspection. */
    constructor(readonly text: string) {}
  });
  const queue = web.speechQueue(await web.getVoices(), {}, change, vi.fn());
  queue.enqueue(tile);
  const utterance = speak.mock.calls[0][0];
  expect(utterance).toMatchObject({ text: 'One', lang: 'en-US' });
  expect(utterance.voice).toBe(voice);
  utterance.onend();
  expect(change).toHaveBeenLastCalledWith(null, null);
});
