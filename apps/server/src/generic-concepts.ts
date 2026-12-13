/** @file Matches approved English artwork descriptions and checks board-wide emoji conflicts independently. */

import { normalizedEmoji, pictureMeaning, type PictureConcept } from '@little-say/core';
import { preparationConceptInstructions } from './prompts';
import reviewed from './pictures/data/reviewed-concepts.json' with { type: 'json' };

export interface GenericConcept {
  id: string;
  source?: string;
  aliases: string[];
  features: string[];
  labels?: Record<string, string[] | undefined>;
}

// Only unambiguous English search keys identify artwork. Display labels require an established sense and language.
export const genericConcepts: GenericConcept[] = reviewed.map(item => ({
  ...item, aliases: [item.id, ...(item.aliases ?? [])], features: item.features ?? [],
}));

/** Normalize lookup text without erasing sense-bearing words or qualifiers. */
export function genericWords(value: string): string { return value.normalize('NFKC').toLocaleLowerCase('en-US').trim().replace(/\s+/g, ' '); }

type PicturedWord = { emoji: string; pictureConcept?: PictureConcept };

/** Identical icons can stand for the same meaning across languages. Distinct meanings need separate artwork. */
export function ambiguousEmoji(tile: PicturedWord, tiles: readonly PicturedWord[]): boolean {
  const icon = normalizedEmoji(tile.emoji);
  const meaning = tile.pictureConcept && pictureMeaning(tile.pictureConcept);
  return tiles.some(other => normalizedEmoji(other.emoji) === icon && (other.pictureConcept && pictureMeaning(other.pictureConcept)) !== meaning);
}

/** Require one reviewed English sense and approved features. Instructions and localized labels cannot authorize reuse. */
export function genericConcept(concept: PictureConcept, instruction = ''): GenericConcept | undefined {
  if (instruction.trim()) return undefined;
  const description = genericWords(concept.description);
  const matches = genericConcepts.filter(item => item.aliases.includes(description));
  if (matches.length !== 1) return undefined;
  const [item] = matches;
  return concept.features.every(feature => item.features.includes(genericWords(feature))) ? item : undefined;
}

/** A reviewed subject has no associated emoji. Only a draft can assess a proposed symbol in context. */
export function canonicalPictureConcept(item: GenericConcept): PictureConcept {
  return { description: item.id, features: [...item.features], searchTerms: [item.id], emojiAccurate: false };
}

/** Compact server-owned vocabulary supplied to drafting; it grants no authority to persist model text. */
export function genericConceptInstructions(): string {
  return preparationConceptInstructions(genericConcepts.map(item => item.id));
}
