/** @file Shares board requests and per-turn content, playback, picture and preservation checks between evaluation commands. */
import { boardContext, type GeneratedBoard, type ProposalRequest } from '@little-say/core';
import { starterLibrary } from '../../tests/fixtures/library';
import { spoken } from './contracts';

export interface BoardExpectation {
  /** Check the main outcome, including the expected number of cards or clarification. */
  check(value: GeneratedBoard): boolean;
  criteria?: Record<string, (value: GeneratedBoard) => boolean>;
}
export interface BoardCase extends BoardExpectation {
  name: string;
  request: ProposalRequest;
  followups?: (BoardExpectation & { prompt: string })[];
}

/** Score each constraint independently, including when a draft lacks a requested tile. */
export function boardChecks(expectation: BoardExpectation, board: GeneratedBoard) {
  const checks: Record<string, boolean> = {};
  for (const [name, test] of Object.entries({ 'Requested content': expectation.check, ...expectation.criteria })) {
    checks[name] = test(board);
  }
  return checks;
}

const normalized = (word: string) => word.trim().normalize('NFC').toLowerCase();

/** Verify the actual playback text across language changes, including assignments in the primary language. */
export function fixedWords(...words: [label: string, language: string, speech: string][]) {
  return (board: GeneratedBoard) =>
    words.every(([label, language, speech]) => {
      const tile = board.tiles.find(t => normalized(t.label) === label);
      return (
        !!tile &&
        tile.languageMode === 'fixed' &&
        !tile.translations?.length &&
        tile.language.split('-')[0] === language &&
        ['en-US', 'es-ES', 'fr-FR', 'ru-RU'].every(tag => normalized(spoken(tile, tag).speech) === speech)
      );
    });
}

/** Require each French base word to play its own Spanish translation, independent of tile order. */
function frenchAndSpanish(pairs: Record<string, string>) {
  return (board: GeneratedBoard) =>
    board.playLanguages?.join() === 'fr-FR,es-ES' &&
    Object.entries(pairs).every(([base, translation]) =>
      board.tiles.some(t => {
        const es = spoken(t, 'es-ES');
        return (
          t.languageMode === 'board' &&
          t.language === 'fr-FR' &&
          normalized(t.label) === base &&
          normalized(t.speech) === base &&
          es.language === 'es-ES' &&
          normalized(es.label) === translation &&
          normalized(es.speech) === translation
        );
      }),
    );
}

const farm = starterLibrary().boards[0];
const languageProfile = { languages: ['fr-FR', 'es-ES'], defaultLanguage: 'fr-FR' };
const retainedFarm = {
  /** Require the new concept to occupy Horse's position without reusing its saved ID. */
  'Original order and IDs': (board: GeneratedBoard) =>
    board.tiles.length === farm.tiles.length &&
    farm.tiles.every((original, index) => {
      const tile = board.tiles[index];
      return original.label === 'Horse'
        ? tile.existingId === null && normalized(tile.label) === 'goat'
        : tile.existingId === original.id;
    }),
  /** Compare each retained tile to the original, even after another turn. */
  'Unchanged words and colors': (board: GeneratedBoard) =>
    farm.tiles.every(
      original =>
        original.label === 'Horse' ||
        board.tiles.some(
          t =>
            t.existingId === original.id &&
            t.label === original.label &&
            t.speech === original.speech &&
            t.language === original.language &&
            t.color === original.color &&
            !t.replacePicture,
        ),
    ),
  /** An empty saved list must stay empty even on a multilingual device. */
  'Retained playback languages': (board: GeneratedBoard) => !board.playLanguages?.length,
};
const photoEdit = {
  ...retainedFarm,
  /** Photos are retained by ID with the empty emoji sentinel. */
  'Retained original photo': (board: GeneratedBoard) =>
    board.tiles.some(t => t.existingId === farm.tiles[0].id && t.emoji === '' && !t.replacePicture),
};
const limit = {
  /** Tell the parent how many cards fit so they can revise the request. */
  'Explains the limit': (board: GeneratedBoard) => /\b(24|twenty[ -]four)\b/i.test(board.explanation),
};
export const boardCases: BoardCase[] = [
  {
    name: 'Picture preferences in prompts and card-specific refinements',
    request: {
      prompt: 'Make two cards: excavator and bulldozer. Use only free library pictures.',
      board: null,
      picturePolicy: { mode: 'auto' },
    },
    check: value => value.tiles.length === 2 && value.picturePolicy?.mode === 'library',
    criteria: {
      'Distinct machines': board =>
        ['excavator', 'bulldozer'].every(word =>
          board.tiles.some(
            t =>
              normalized(t.label) === word &&
              normalized(t.speech) === word &&
              t.pictureConcept?.description === word &&
              !t.pictureConcept.emojiAccurate,
          ),
        ),
      'Inherited source': board => board.tiles.every(t => !t.pictureOptions?.mode),
    },
    followups: [
      {
        prompt:
          'Keep both cards. For the excavator only, use a generated illustration with tracks and a long digging arm. Keep the other picture settings.',
        check: value =>
          value.picturePolicy?.mode === 'library' &&
          value.tiles.some(
            tile =>
              /excavator/i.test(tile.label) &&
              tile.pictureOptions?.mode === 'generated' &&
              /arm/i.test(tile.pictureOptions.instruction),
          ),
        criteria: {
          'Scoped replacement': board =>
            board.tiles.length === 2 &&
            board.tiles.some(
              t =>
                /excavator/i.test(t.label) &&
                !!t.replacePicture &&
                /track/i.test(t.pictureOptions?.instruction ?? '') &&
                /long.*arm/i.test(t.pictureOptions?.instruction ?? ''),
            ) &&
            board.tiles.some(
              t => /bulldozer/i.test(t.label) && !t.replacePicture && !t.pictureOptions?.mode && !t.pictureOptions?.instruction,
            ),
        },
      },
    ],
  },
  {
    name: 'Conversation clarification and multilingual refinements',
    request: { prompt: 'Create exactly 30 farm animal cards on one board.', board: null, languageProfile },
    check: value => value.needsClarification && value.tiles.length === 0,
    criteria: limit,
    followups: [
      {
        prompt: 'Just three then: cow, sheep, horse.',
        check: value => !value.needsClarification && value.tiles.length === 3,
        criteria: { 'Translated animals': frenchAndSpanish({ vache: 'vaca', mouton: 'oveja', cheval: 'caballo' }) },
      },
      {
        prompt: 'Replace the horse with a goat. Keep the other cards and both languages.',
        check: value => !value.needsClarification && value.tiles.length === 3 && value.tiles.every(t => t.existingId === null),
        criteria: { 'Translated animals': frenchAndSpanish({ vache: 'vaca', mouton: 'oveja', chèvre: 'cabra' }) },
      },
    ],
  },
  {
    name: 'Conversation retains prior edits and original photo references',
    request: {
      prompt: 'Replace Horse with Goat. Keep everything else unchanged.',
      board: {
        ...boardContext(farm),
        tiles: boardContext(farm).tiles.map((t, i) => (i === 0 ? { ...t, hasPhoto: true, emoji: null } : t)),
      },
    },
    check: value => value.tiles.some(t => t.label.toLowerCase() === 'goat' && t.existingId === null),
    criteria: photoEdit,
    followups: [
      {
        prompt: 'Now rename the board to Our farm and make the new goat blue. Leave everything else alone.',
        check: value =>
          value.title === 'Our farm' &&
          value.tiles.length === 6 &&
          value.tiles.some(t => t.label.toLowerCase() === 'goat' && t.existingId === null && t.color === 'sky'),
        criteria: photoEdit,
      },
    ],
  },
  {
    name: 'Device profile defaults to French with Spanish translations',
    request: { prompt: 'Create exactly two cards: apple and pear.', board: null, languageProfile },
    check: value => value.tiles.length === 2,
    criteria: { 'Translated fruit': frenchAndSpanish({ pomme: 'manzana', poire: 'pera' }) },
  },
  {
    name: 'Explicit language overrides the device profile',
    request: {
      prompt: 'Create exactly two animal cards in German only: cat and dog. No language switching.',
      board: null,
      languageProfile,
    },
    check: value =>
      value.tiles.length === 2 &&
      value.tiles.every(tile => tile.language.startsWith('de') && tile.languageMode === 'fixed' && !tile.translations?.length) &&
      (value.playLanguages ?? []).every(tag => tag.startsWith('de')),
    criteria: { 'Fixed playback': fixedWords(['katze', 'de', 'katze'], ['hund', 'de', 'hund']) },
  },
  {
    name: 'Six farm tiles, explicit items',
    request: { prompt: 'Create six farm animal tiles including cow, sheep, and horse.', board: null },
    check: value =>
      value.tiles.length === 6 && ['cow', 'sheep', 'horse'].every(word => value.tiles.some(t => t.label.toLowerCase() === word)),
    criteria: { 'Follows the board language': board => board.tiles.every(t => t.languageMode === 'board') },
  },
  {
    name: 'Mixed-language family',
    request: {
      prompt:
        'Create four family tiles: Grandma and Grandpa in English, Babushka and Dedushka in Russian. Show the Russian names transliterated in the labels, but speak in Russian.',
      board: null,
    },
    check: value => value.tiles.length === 4,
    criteria: {
      'Fixed playback': fixedWords(
        ['grandma', 'en', 'grandma'],
        ['grandpa', 'en', 'grandpa'],
        ['babushka', 'ru', 'бабушка'],
        ['dedushka', 'ru', 'дедушка'],
      ),
    },
  },
  {
    name: 'Preserve unrelated tiles despite a different device profile',
    request: {
      prompt: 'Replace Horse with Goat; keep every other tile exactly as it is.',
      board: boardContext(farm),
      languageProfile,
    },
    check: value => value.tiles.some(t => t.label.toLowerCase() === 'goat' && t.existingId === null),
    criteria: retainedFarm,
  },
  {
    name: '24-tile upper bound',
    request: { prompt: 'Make exactly 24 distinct everyday toddler words, each with an emoji.', board: null },
    check: value => value.tiles.length === 24 && new Set(value.tiles.map(t => t.label.toLowerCase())).size === 24,
  },
  {
    name: 'Over-limit clarification',
    request: { prompt: 'Make exactly 30 farm animal tiles on one board.', board: null },
    check: value => value.needsClarification && value.tiles.length === 0,
    criteria: limit,
  },
];
