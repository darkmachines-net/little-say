/** @file Queues saved clips with automatic Web Speech fallback for missing or failed playback. */

import { type Tile, type SpeechAsset } from '@little-say/core';
import { LatestSpeechQueue } from '@little-say/core/interaction';
import { hybridSpeech } from './hybridSpeech';
import { audioPlayback } from './audioPlayback';
export type Voice = { identifier: string; name: string; language: string; localService?: boolean };
/** Read the browser voice list currently available; return an empty list when Web Speech is unavailable. */
export async function getVoices(): Promise<Voice[]> {
  return (window.speechSynthesis?.getVoices() ?? []).map(v => ({ identifier: v.voiceURI, name: v.name, language: v.lang, localService: v.localService }));
}
/** Match the browser locale, then its base language, preferring local device voices. */
export function matchingVoice(tile: Pick<Tile, 'language'>, voices: Voice[]) {
  const base = tile.language.split('-')[0].toLowerCase();
  return voices.find(v => v.language.toLowerCase() === tile.language.toLowerCase() && v.localService !== false)
    ?? voices.find(v => v.language.split('-')[0].toLowerCase() === base && v.localService !== false)
    ?? voices.find(v => v.language.split('-')[0].toLowerCase() === base);
}
/** Finish the active word and retain only the newest queued tile. Stop on leaving browser playback. */
export function speechQueue(voices: Voice[], change: (active: Tile | null, pending: Tile | null) => void, failure: (tile: Tile) => void, asset: (tile: Tile) => SpeechAsset | undefined) {
  return new LatestSpeechQueue<Tile>(hybridSpeech({
    speak(tile, done, error) {
      if (!window.speechSynthesis) { error(); return; }
      const utterance = new SpeechSynthesisUtterance(tile.speech);
      const selected = matchingVoice(tile, voices);
      const native = window.speechSynthesis.getVoices().find(v => v.voiceURI === selected?.identifier);
      if (native) utterance.voice = native;
      utterance.lang = tile.language; utterance.rate = 0.88; utterance.onend = done; utterance.onerror = error;
      window.speechSynthesis.speak(utterance);
    },
    stop() { window.speechSynthesis?.cancel(); },
  }, audioPlayback(), asset), change, failure);
}
