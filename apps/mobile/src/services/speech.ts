/** @file Queues saved clips with automatic Expo speech fallback for missing or failed playback. */

import * as Speech from 'expo-speech';
import { type Tile, type SpeechAsset, LatestSpeechQueue } from '@little-say/core';
import { hybridSpeech } from './hybridSpeech';
import { audioPlayback } from './audioPlayback';

export type Voice = { identifier: string; name: string; language: string; localService?: boolean };
/** List voices available through the native speech engine. */
export async function getVoices(): Promise<Voice[]> { return Speech.getAvailableVoicesAsync(); }
/** Match the native locale, then its base language, preferring local device voices. */
export function matchingVoice(tile: Pick<Tile, 'language'>, voices: Voice[]) {
  return voices.find(v => v.language.toLowerCase() === tile.language.toLowerCase() && v.localService !== false)
    ?? voices.find(v => v.language.split('-')[0] === tile.language.split('-')[0] && v.localService !== false)
    ?? voices.find(v => v.language.split('-')[0] === tile.language.split('-')[0]);
}
/** Finish the active word and retain only the newest queued tile. Stop on leaving native playback. */
export function speechQueue(voices: Voice[], change: (active: Tile | null, pending: Tile | null) => void, failure: (tile: Tile) => void, asset: (tile: Tile) => SpeechAsset | undefined) {
  return new LatestSpeechQueue<Tile>(hybridSpeech({
    speak(tile, done, error) {
      const voice = matchingVoice(tile, voices);
      Speech.speak(tile.speech, { language: tile.language, voice: voice?.identifier, rate: 0.88, onDone: done, onStopped: done, onError: error });
    },
    stop() { void Speech.stop(); },
  }, audioPlayback(), asset), change, failure);
}
