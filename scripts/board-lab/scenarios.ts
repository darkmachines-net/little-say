/** @file Supplies synthetic board text and emoji for repeatable media tests and offline drafting. */
import { boardContext, colors, defaultPicturePolicy, type GeneratedBoard, type ProposalRequest } from '@little-say/core';
import { starterLibrary } from '../../tests/fixtures/library';
import { canonicalPictureConcept, genericConcepts } from '../../apps/server/src/generic-concepts';
import type { GenerationScenario, Tile } from './contracts';

export const samples = starterLibrary().boards.map(boardContext);
export const animals = ['Cow', 'Sheep', 'Horse', 'Rabbit', 'Chicken', 'Duck'];
export const vehicles = ['Dump truck', 'Concrete truck', 'Excavator', 'Bulldozer', 'Crane truck', 'Road roller'];
export const animalEmoji = ['🐄', '🐑', '🐎', '🐇', '🐓', '🦆'];
export const vehicleEmoji = ['🚚', '🚚', '🚜', '🚜', '🏗️', '🚜'];
const topics = {
  'Farm animals': animals,
  'Construction vehicles': vehicles,
  'Multilingual family': ['Mama', 'Papa', 'Babushka', 'Dedushka'],
  'Everyday requests': ['More', 'Water', 'Help', 'All done', 'Eat', 'Love you'],
  'Ambiguous concepts': ['Chicken', 'Cooked chicken', 'Bat animal', 'Baseball bat'],
  'Board size limit': animals,
  'Edit a farm board': ['Cow', 'Sheep', 'Goat', 'Pig', 'Chicken', 'Duck'],
};
const titles = Object.keys(topics) as (keyof typeof topics)[];
const requests = [
  'Create six farm animal tiles with a cow, sheep, horse, rabbit, chicken and duck.',
  'Make six construction vehicle cards: ' + vehicles.join(', ') + '.',
  'Make four cards. Mama and Papa in English, Babushka and Dedushka labelled in English but spoken in Russian.',
  'Make six everyday toddler requests with words in English and Spanish.',
  'Show the difference between a live chicken, cooked chicken, a flying bat, and a baseball bat.',
  'Make exactly 30 farm animal cards on one board.',
  'Replace Horse with Goat. Keep everything else unchanged.',
];
export const scenarios: GenerationScenario[] = titles.map((name, i) => ({
  version: 1,
  name,
  request: {
    board: i === 6 ? samples[0] : null,
    prompt: requests[i],
    languageProfile: { languages: i === 3 ? ['en-US', 'es-ES'] : ['en-US'], defaultLanguage: 'en-US' },
    picturePolicy: defaultPicturePolicy,
  },
}));
const spanish: Record<string, string> = {
  Cow: 'Vaca',
  Sheep: 'Oveja',
  Horse: 'Caballo',
  Rabbit: 'Conejo',
  Chicken: 'Gallina',
  Duck: 'Pato',
  More: 'Más',
  Water: 'Agua',
  Help: 'Ayuda',
  'All done': 'Terminé',
  Eat: 'Comer',
  'Love you': 'Te quiero',
  Apple: 'Manzana',
  Pear: 'Pera',
};
const french: Record<string, string> = {
  Cow: 'Vache',
  Sheep: 'Mouton',
  Horse: 'Cheval',
  Goat: 'Chèvre',
  Apple: 'Pomme',
  Pear: 'Poire',
};
// Keep synthetic board inputs independent of the order and contents of the reviewed artwork catalog.
const everyday = {
  ...Object.fromEntries(animals.map((name, i) => [name, animalEmoji[i]])),
  'Cooked chicken': '🍗',
  'Bat animal': '🦇',
  Cat: '🐈',
  Dog: '🐕',
  Apple: '🍎',
  Pear: '🍐',
  Banana: '🍌',
  Bread: '🍞',
  Milk: '🥛',
  Water: '💧',
  Eat: '🍽️',
  Goat: '🐐',
  Pig: '🐷',
  More: '➕',
  Help: '🙋',
  'All done': '✅',
  'Love you': '❤️',
  Sleep: '😴',
};
const fixtureEmoji: Record<string, string> = {
  ...everyday,
  ...Object.fromEntries(vehicles.map((name, i) => [name, vehicleEmoji[i]])),
  Mama: '👩',
  Papa: '👨',
  Babushka: '👵',
  Dedushka: '👴',
  'Baseball bat': '⚾',
};

function words(label: string, tag: string) {
  const value = (tag.startsWith('es') ? spanish[label] : tag.startsWith('fr') ? french[label] : undefined) ?? label;
  return { label: value, speech: value, language: tag };
}

/** Give a sample card its fixture emoji or retained symbol, then attach a reviewed concept for offline artwork lookup. */
export function sampleTile(label: string, index: number, request: ProposalRequest): Tile {
  const known = genericConcepts.find(
    item => item.id === (label === 'Chicken' ? 'chicken animal' : label.toLowerCase()) || item.aliases.includes(label.toLowerCase()),
  );
  const retained = request.board?.tiles.find(tile => tile.label === label);
  const language = retained?.language ?? request.board?.tiles[0]?.language ?? request.languageProfile?.defaultLanguage ?? 'en-US';
  const russian = label === 'Babushka' || label === 'Dedushka';
  return {
    existingId: retained?.id ?? null,
    ...words(label, language),
    emoji: retained?.emoji ?? fixtureEmoji[label] ?? '💬',
    color: retained?.color ?? colors[index % colors.length],
    languageMode: russian ? 'fixed' : 'board',
    ...(russian ? { speech: label === 'Babushka' ? 'бабушка' : 'дедушка', language: 'ru-RU' } : {}),
    translations: russian
      ? []
      : (request.board ? (request.board.playLanguages ?? []) : (request.languageProfile?.languages ?? []))
          .filter(tag => tag !== language)
          .map(tag => words(label, tag)),
    pictureOptions: { locked: false, instruction: '' },
    pictureConcept: known
      ? canonicalPictureConcept(known)
      : { description: label, features: [], searchTerms: [label], emojiAccurate: true },
  };
}

/** Build a synthetic response from fixed examples, including a full board of everyday words for the size test. */
export function fixtureDraft(scenario: GenerationScenario): GeneratedBoard {
  const { name, request } = scenario;
  const prompt = request.prompt;
  const clarify = /\b30\b/.test(prompt);
  const title =
    titles.find(value => value === name) ??
    (/construction|excavator|bulldozer/i.test(prompt)
      ? 'Construction vehicles'
      : /babushka/i.test(prompt)
        ? 'Multilingual family'
        : /replace horse/i.test(prompt)
          ? 'Edit a farm board'
          : 'Farm animals');
  let labels: string[] = topics[title];
  const german = /German only/i.test(prompt);
  if (german) labels = ['Cat', 'Dog'];
  if (/apple and pear/i.test(prompt)) labels = ['Apple', 'Pear'];
  if (/two cards: excavator/i.test(prompt)) labels = ['Excavator', 'Bulldozer'];
  if (/just three/i.test(prompt)) labels = animals.slice(0, 3);
  if (/\b24\b/.test(prompt)) labels = Object.keys(everyday).slice(0, 24);
  let tiles =
    request.conversation?.draft?.tiles.map(t => structuredClone(t)) ?? labels.map((label, i) => sampleTile(label, i, request));
  if (/replace.*horse.*goat/i.test(prompt))
    tiles = tiles.map((tile, i) => (tile.pictureConcept?.description === 'horse' ? sampleTile('Goat', i, request) : tile));
  if (german)
    tiles = tiles.map((t, i) => ({ ...t, ...words(i ? 'Hund' : 'Katze', 'de-DE'), languageMode: 'fixed', translations: [] }));
  if (/goat blue/i.test(prompt)) tiles = tiles.map(t => (t.label === 'Goat' ? { ...t, color: 'sky' } : t));
  if (/excavator only/i.test(prompt))
    tiles = tiles.map(t =>
      t.label === 'Excavator'
        ? {
            ...t,
            replacePicture: true,
            pictureOptions: { mode: 'generated', locked: true, instruction: 'Tracks and a long digging arm' },
          }
        : t,
    );
  const rename = prompt.match(/rename .*? to (.+?)(?:[.,]| and |$)/i);
  return {
    title: rename?.[1] ?? request.conversation?.draft?.title ?? title,
    needsClarification: clarify,
    explanation: clarify
      ? 'A board holds up to 24 tiles. How many would you like?'
      : 'Offline example based on the selected scenario.',
    playLanguages: german
      ? ['de-DE']
      : request.board
        ? (request.board.playLanguages ?? [])
        : (request.languageProfile?.languages ?? ['en-US']),
    picturePolicy: /only free library/i.test(prompt)
      ? { ...defaultPicturePolicy, mode: 'library' }
      : (request.conversation?.draft?.picturePolicy ?? request.picturePolicy ?? defaultPicturePolicy),
    tiles: clarify ? [] : tiles,
  };
}
