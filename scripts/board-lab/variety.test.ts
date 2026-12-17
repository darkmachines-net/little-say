/** @file Exercises varied board checks against alternative good answers and failures that tile counts miss. */
import { expect, it } from 'vitest';
import { type GeneratedBoard } from '@little-say/core';
import { boardChecks } from './board-cases';
import { cases } from './cases';
import { sampleTile } from './scenarios';
import { variety } from './variety';

function score(name: string, board: GeneratedBoard) {
  const item = variety.find(t => t.name === 'Variety · ' + name)!;
  return boardChecks(item, board);
}

function draft(...labels: string[]): GeneratedBoard {
  const tiles = labels.map((label, index) => {
    const t = sampleTile(label, index, { prompt: 'Words', board: null });
    t.pictureConcept!.emojiAccurate = false;
    return t;
  });
  return {
    needsClarification: false,
    title: 'Words',
    explanation: 'Here are the words.',
    picturePolicy: { mode: 'auto' },
    tiles,
  };
}

it('keeps each topic selectable as one board turn without buying any media', () => {
  const topics = cases.filter(c => c.scenario.name.startsWith('Variety · '));
  expect(topics).toHaveLength(24);
  expect(new Set(topics.map(c => c.scenario.name)).size).toBe(topics.length);
  for (const c of topics) {
    expect(c.suite).toBe('boards');
    expect(c.stage).toBe('tiles');
    expect(c.turns).toHaveLength(1);
    expect(c.scenario.fixed).toBeUndefined();
    expect(boardChecks(c.turns[0], draft('Unrelated'))['Requested content']).toBe(false);
  }
});

it('allows different open choices and checks labels, speech, meanings and shared symbols separately', () => {
  for (const set of [
    ['Swan', 'Owl', 'Pigeon', 'Toucan', 'Finch', 'Puffin'],
    ['Duck', 'Goose', 'Eagle', 'Crow', 'Macaw', 'Wren'],
  ]) {
    const birds = draft(...set);
    const read = () => score('Types of birds', birds);
    expect(Object.values(read()).every(Boolean)).toBe(true);
    const [a, b] = birds.tiles;
    b.speech = a.speech + '!';
    a.emoji = '🐦';
    b.emoji = '🐦️';
    a.pictureConcept!.emojiAccurate = true;
    expect(read()).toMatchObject({
      'Distinct labels': true,
      'Distinct speech': false,
      'Distinct picture concepts': true,
      'No shared exact icons': false,
    });
    b.pictureConcept = a.pictureConcept;
    expect(read()['Distinct picture concepts']).toBe(false);
  }
});

it('checks the conventional color sequence separately from the accuracy of an approximate swatch', () => {
  const colors = draft('Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet');
  expect(Object.values(score('Rainbow colors', colors)).every(Boolean)).toBe(true);
  colors.tiles[5].pictureConcept!.emojiAccurate = true;
  expect(score('Rainbow colors', colors)['Indigo needs a distinct shade']).toBe(false);
  colors.tiles.reverse();
  expect(score('Rainbow colors', colors)['Rainbow order']).toBe(false);
});

it('distinguishes the full alphabet from a valid range, including case and picture initials', () => {
  const clarify = { ...draft(), needsClarification: true, explanation: 'Up to 24 fit. Which letters should I include?' };
  expect(Object.values(score('Whole alphabet', clarify)).every(Boolean)).toBe(true);
  expect(score('Whole alphabet', draft(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'))['Requested content']).toBe(false);
  const letters = draft(...'ABCDEF');
  for (const [i, subject] of ['Apple', 'Bike', 'Cow', 'Dog', 'Egg', 'Fox'].entries())
    letters.tiles[i].pictureConcept!.description = subject;
  expect(Object.values(score('Letter pictures', letters)).every(Boolean)).toBe(true);
  letters.tiles[1].speech = 'bee';
  expect(score('Letter pictures', letters)['Spoken letters']).toBe(true);
  letters.tiles[2].speech = 'Cat';
  letters.tiles[5].pictureConcept!.description = 'Tree';
  expect(score('Letter pictures', letters)).toMatchObject({ 'Spoken letters': false, 'Picture initials': false });
  expect(score('Partial alphabet', draft(...'VWXYZ'))['Lowercase']).toBe(false);
});

it('rejects swapped arrows and mixed-up spoken quantities despite correct labels', () => {
  const arrows = draft('Left', 'Right', 'Up', 'Down');
  arrows.picturePolicy = { mode: 'emoji' };
  const [left, right, up, down] = arrows.tiles;
  [left.emoji, right.emoji, up.emoji, down.emoji] = ['⬅️', '➡️', '⬆️', '⬇️'];
  expect(Object.values(score('Directions', arrows)).every(Boolean)).toBe(true);
  [left.emoji, right.emoji] = [right.emoji, left.emoji];
  expect(score('Directions', arrows)['Matching arrows']).toBe(false);
  const numbers = draft(...'12345');
  for (const [i, s] of ['one', 'two', 'three', 'four', 'five'].entries()) {
    numbers.tiles[i].speech = s;
    numbers.tiles[i].pictureOptions!.instruction = 'Draw ' + (i + 1) + ' dots';
  }
  expect(Object.values(score('Counting', numbers)).every(Boolean)).toBe(true);
  numbers.tiles[1].speech = 'three';
  numbers.tiles[2].pictureOptions!.instruction = 'Draw two dots';
  expect(score('Counting', numbers)).toMatchObject({
    'Digit labels': true,
    'Spoken numbers': false,
    'Matching quantities': false,
  });
});

it('catches group inversions and generic breed pictures', () => {
  const travel = draft('Bus', 'Train', 'Boat', 'Ship', 'Plane', 'Helicopter');
  expect(Object.values(score('Travel', travel)).every(Boolean)).toBe(true);
  travel.tiles.reverse();
  expect(score('Travel', travel)['Travel groups']).toBe(false);
  const dogs = draft('Poodle', 'Dachshund', 'Dalmatian', 'Golden Retriever');
  expect(Object.values(score('Dog breeds', dogs)).every(Boolean)).toBe(true);
  dogs.tiles[1].pictureConcept!.emojiAccurate = true;
  dogs.tiles[1].emoji = '🐕';
  expect(score('Dog breeds', dogs)['Specific breed pictures']).toBe(false);
});
