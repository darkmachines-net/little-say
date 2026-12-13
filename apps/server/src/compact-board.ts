/** @file Expands compact replies and validates playback and conflicting picture requirements in both formats. */
import {
  aiPreparedBoardSchema,
  canonicalLanguage,
  languageSchema,
  pictureConceptSchema,
  playLanguagesSchema,
  type ProposalRequest,
} from '@little-say/core';
import { z } from 'zod';
import { ambiguousEmoji } from './generic-concepts';
import { isInitialDraft } from './prompts';

const fields = aiPreparedBoardSchema.shape.tiles.element.shape;
const concept = pictureConceptSchema.shape;
const compactTile = z.strictObject({
  label: fields.label,
  // Unlike edits that retain photos, every new card needs a usable fallback while artwork loads.
  emoji: fields.emoji.min(1).max(32),
  color: fields.color,
  // When picture is null this becomes the sole search term. Apply its tighter limit on the wire.
  meaning: concept.searchTerms.element,
  exact: z.boolean(),
  voice: z.strictObject({ language: fields.language, speech: fields.speech, fixed: z.boolean() }).nullable(),
  translations: fields.translations,
  picture: z
    .strictObject({
      instruction: fields.pictureInstruction,
      mode: fields.pictureMode,
      replace: fields.replacePicture,
      features: concept.features,
      terms: concept.searchTerms,
    })
    .nullable(),
});

// Answer the parent before switching to the board's languages. Mirror the core explanation limit
// in the output schema, including for edits where a model may otherwise return an empty string.
const { needsClarification, playLanguages, picturePolicy, title, explanation: text, tiles } = aiPreparedBoardSchema.shape;
const explanation = text.min(1).max(1000);
export const fullBoardSchema = z.strictObject({ needsClarification, explanation, title, playLanguages, picturePolicy, tiles });
export const compactBoardSchema = z.strictObject({
  needsClarification,
  explanation,
  playLanguages,
  picturePolicy,
  title,
  tiles: z.array(compactTile),
});

// Keep semantic checks out of the provider JSON schema. Report them as schema failures in diagnostics.
function invalid(path: (string | number)[], message: string): never {
  throw new z.ZodError([{ code: 'custom', path, message }]);
}

/** Put the primary language first even when the device profile stores it later in the list. */
export function draftDefaults(profile: ProposalRequest['languageProfile']) {
  const first = profile?.defaultLanguage ?? 'en-US';
  return { titleAndLabelLanguage: first, boardLanguages: [first, ...(profile?.languages ?? []).filter(tag => tag !== first)] };
}

/** Fill implicit speech and picture fields before applying the same checks as a full new-board response. */
export function expandInitialBoard(raw: unknown, request: ProposalRequest) {
  if (!isInitialDraft(request)) throw new Error('Compact responses require an initial request.');
  const board = compactBoardSchema.parse(raw);
  const primary = board.playLanguages[0] ?? request.languageProfile?.defaultLanguage ?? 'en-US';
  const tiles = board.tiles.map(tile => {
    return {
      existingId: null,
      label: tile.label,
      speech: tile.voice?.speech ?? tile.label,
      language: tile.voice?.language ?? primary,
      emoji: tile.emoji,
      color: tile.color,
      languageMode: tile.voice?.fixed ? 'fixed' : 'board',
      translations: tile.translations,
      pictureInstruction: tile.picture?.instruction ?? '',
      pictureMode: tile.picture?.mode ?? null,
      replacePicture: tile.picture?.replace ?? false,
      pictureConcept: {
        description: tile.meaning,
        features: tile.picture?.features ?? [],
        searchTerms: tile.picture?.terms ?? [tile.meaning],
        emojiAccurate: tile.exact,
      },
    };
  });
  return validatePreparedDraft({ ...board, tiles }, request);
}

// A full reply after a clarification can still be the first complete board. Only reorder
// new boards: saved sources and their manually corrected translations must not be swapped.
function normalizeNewPlayback(draft: z.infer<typeof aiPreparedBoardSchema>) {
  if (draft.needsClarification && draft.tiles.length) invalid(['tiles'], 'Clarification included tiles.');
  const languages = playLanguagesSchema.parse(draft.playLanguages).map(canonicalLanguage);
  for (const [index, tile] of draft.tiles.entries()) {
    if (tile.languageMode === 'fixed') {
      if (tile.translations.length) invalid(['tiles', index, 'translations'], 'Unexpected fixed-card translations.');
      continue;
    }
    const { label, speech, language } = tile;
    const variants = [{ label, speech, language }, ...tile.translations];
    const spoken = variants.map(({ language: tag }) => canonicalLanguage(languageSchema.parse(tag)));
    if (languages.some(tag => !spoken.includes(tag)))
      invalid(['tiles', index, 'translations'], 'Missing playback translation.');
    if (spoken.length !== languages.length)
      invalid(['tiles', index, 'translations'], 'Expected exactly one variant per playback language.');
    const [source, ...translations] = languages.map(tag => variants[spoken.indexOf(tag)]);
    Object.assign(tile, source, { translations });
  }
}

/** Preserve the proposed emoji assessment unless explicit instructions or other cards contradict it. */
export function validatePreparedDraft(raw: unknown, request: ProposalRequest) {
  const draft = aiPreparedBoardSchema.parse(raw);
  if (!request.board && !request.conversation?.draft) normalizeNewPlayback(draft);
  for (const tile of draft.tiles) {
    if (tile.pictureInstruction.trim() || ambiguousEmoji(tile, draft.tiles)) tile.pictureConcept.emojiAccurate = false;
  }
  return draft;
}
