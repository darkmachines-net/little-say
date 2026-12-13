/** @file Supplies deterministic prepared boards, picture analysis and speech for local end-to-end checks. */
import { type AiProvider } from '../provider';
import { type PictureProvider } from '../pictures/provider';
import { pcmToWav } from '../synthesis';
import { type GeneratedBoard } from '@little-say/core';

/** Return a prepared emoji board and synthetic media. Production rejects fixture mode. */
export function fixtureProviders() {
  const board: GeneratedBoard = { title: 'Local test board', explanation: 'Local fixture; no AI service was called.', needsClarification: false, picturePolicy: { mode: 'emoji' }, tiles: [{ existingId: null, label: 'Hello', speech: 'Hello', language: 'en-US', emoji: '👋', color: 'sage', pictureConcept: { description: 'hello', features: [], searchTerms: ['hello'], emojiAccurate: true } }] };
  const boards: AiProvider = {
    /** Return one card with a concept that needs no picture generation. */
    async prepare() { return structuredClone(board); },
  };
  const pictures: PictureProvider = {
    model: 'local-fixture',
    /** Return fixture concepts for the submitted card identities. */
    async analyze(input) { return { tiles: input.tiles.map(tile => ({ id: tile.id, emoji: tile.emoji, concept: { description: tile.label, searchTerms: [tile.label], features: [], emojiAccurate: true } })) }; },
    /** Choose only an offered catalog candidate. */
    async select(_concept, candidates) { return candidates[0]?.id ?? null; },
    /** Return a synthetic one-pixel PNG solely for storage and download contracts. */
    async generate() { return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=', 'base64'); },
    /** Preserve supplied pictures in the deterministic fixture. */
    async review() { return []; },
  };
  return { boards, pictures,
    /** Produce a short silent WAV exclusively for fixture persistence checks. */
    speech: async () => pcmToWav(Buffer.alloc(480)),
  };
}
