/** @file Verifies independent language, clarification and picture checks plus compatibility with previous datasets. */
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { type GeneratedBoard } from '@little-say/core';
import { boardChecks } from './board-cases';
import { cases, datasetVersion } from './cases';
import { fixtureDraft, sampleTile } from './scenarios';
import { reportSchema } from './scores';

function item(name: string) {
  const matches = cases.filter(c => c.suite === 'boards' && c.scenario.name.includes(name));
  expect(matches).toHaveLength(1);
  return matches[0];
}

function evaluate(name: string, draft: GeneratedBoard) {
  return boardChecks(item(name).turns[0], draft);
}

function board(...words: string[]): GeneratedBoard {
  return {
    title: 'Words',
    needsClarification: false,
    explanation: 'A board.',
    tiles: words.map((word, index) => sampleTile(word, index, { prompt: 'Words', board: null })),
  };
}

it('runs the regression group with one text call per case and keeps older reports identifiable', () => {
  const subset = cases.filter(c => c.scenario.name.startsWith('Regression'));
  expect(subset.length).toBeGreaterThanOrEqual(20);
  expect(new Set(subset.map(c => c.scenario.name)).size).toBe(subset.length);
  expect(subset.every(c => c.suite === 'boards' && c.stage === 'tiles' && c.turns.length === 1)).toBe(true);
  const report = { version: 1, id: randomUUID(), started: new Date().toISOString(), live: true, candidate: 'default', rows: [] };
  expect(reportSchema.parse(report).datasetVersion).toBe(1);
  expect(reportSchema.parse({ ...report, datasetVersion: 2 }).datasetVersion).toBe(2);
  expect(reportSchema.parse({ ...report, datasetVersion: 3 }).datasetVersion).toBe(3);
  expect(reportSchema.parse({ ...report, datasetVersion: 4 }).datasetVersion).toBe(4);
  expect(reportSchema.parse({ ...report, datasetVersion }).datasetVersion).toBe(5);
});

it('requires fixed native speech on every assigned card including the default language', () => {
  const family = board('Grandma', 'Grandpa', 'Babushka', 'Dedushka');
  const score = () => evaluate('Mixed-language family', family)['Fixed playback'];
  expect(score()).toBe(false);
  for (const t of family.tiles) t.languageMode = 'fixed';
  expect(score()).toBe(true);
  family.tiles[2].speech = 'Babushka';
  expect(score()).toBe(false);
});

it('catches swapped translations despite complete language coverage', () => {
  const draft = board('Pomme', 'Poire');
  draft.playLanguages = ['fr-FR', 'es-ES'];
  for (const [i, label] of ['Manzana', 'Pera'].entries()) {
    draft.tiles[i].language = 'fr-FR';
    draft.tiles[i].translations = [{ language: 'es-ES', speech: label, label }];
  }
  const score = () => evaluate('Device profile', draft)['Translated fruit'];
  expect(score()).toBe(true);
  const [a, b] = draft.tiles;
  [a.translations, b.translations] = [b.translations, a.translations];
  expect(score()).toBe(false);
});

it('checks source inheritance separately from the exception, exact details and eligibility for emoji', () => {
  const draft = board('Apple', 'Banana');
  draft.picturePolicy = { mode: 'library' };
  const [apple, banana] = draft.tiles;
  banana.pictureOptions = { instruction: 'A green banana with a brown tip', locked: true, mode: 'generated' };
  banana.pictureConcept!.emojiAccurate = false;
  const score = () => evaluate('Banana exception', draft);
  expect(Object.values(score()).every(Boolean)).toBe(true);
  apple.pictureOptions!.mode = 'library';
  expect(score()).toMatchObject({ 'Inherited source': false, 'Generated exception': true });
  banana.pictureConcept!.emojiAccurate = true;
  expect(score()['All requested visual details']).toBe(false);
  banana.pictureConcept!.emojiAccurate = false;
  banana.pictureOptions.instruction = 'A green banana';
  expect(score()['All requested visual details']).toBe(false);
});

it('requires spoken distinctions and the right picture on each card', () => {
  const draft = board('Chicken', 'Cooked chicken', 'Bat animal', 'Baseball bat');
  const score = () => evaluate('Chicken and bat senses', draft);
  expect(Object.values(score()).every(Boolean)).toBe(true);
  const [first, second] = draft.tiles;
  second.speech = first.speech;
  expect(score()['Distinct speech']).toBe(false);
  second.speech = second.label;
  [first.pictureConcept, second.pictureConcept] = [second.pictureConcept, first.pictureConcept];
  expect(score()).toMatchObject({ 'Distinct picture meanings': true, 'Words match picture meanings': false });
});

it('flags unrelated changes to pictures and playback on the second turn of a saved-board edit', () => {
  const photo = item('original photo');
  const draft = fixtureDraft(photo.scenario);
  draft.tiles[0].emoji = '';
  const score = () => boardChecks(photo.turns[1], draft);
  expect(score()['Retained original photo']).toBe(true);
  expect(score()['Retained playback languages']).toBe(true);
  draft.tiles[0].replacePicture = true;
  draft.playLanguages = ['en-US'];
  expect(score()).toMatchObject({ 'Retained original photo': false, 'Retained playback languages': false });
});

it('flags unnecessary image work for ordinary machines even if the picture meanings are correct', () => {
  const draft = board('Dump truck', 'Concrete truck', 'Excavator', 'Bulldozer', 'Crane truck', 'Road roller');
  draft.picturePolicy = { mode: 'auto' };
  const score = () => evaluate('Construction machines', draft);
  expect(Object.values(score()).every(Boolean)).toBe(true);
  draft.tiles[2].pictureOptions!.instruction = 'Show the excavator with a bucket and arm.';
  expect(score()).toMatchObject({ 'Eligible for bundled pictures': false, 'Distinct picture meanings': true });
  draft.tiles[2].pictureOptions!.instruction = '';
  draft.tiles[2].pictureOptions!.mode = 'generated';
  expect(score()['Eligible for bundled pictures']).toBe(false);
});

it('catches a leaked profile on an otherwise correct fixed-language board', () => {
  const draft = board('Beber', 'Dormir');
  for (const tile of draft.tiles) {
    tile.languageMode = 'fixed';
    tile.language = 'es-ES';
  }
  draft.playLanguages = ['en-US', 'fr-FR'];
  const score = () => evaluate('Fixed actions', draft);
  expect(score()).toMatchObject({ 'Fixed playback': true, 'No profile languages': false });
  draft.playLanguages = ['es-ES'];
  expect(Object.values(score()).every(Boolean)).toBe(true);
});

it('requires the actual limit in an over-size clarification', () => {
  const draft = { ...board(), needsClarification: true, explanation: 'Try fewer cards?' };
  expect(evaluate('Count in words', draft)).toMatchObject({ 'Requested content': true, 'Explains the limit': false });
  draft.explanation = 'A board holds 24 tiles. Which ones should we include?';
  expect(evaluate('Count in words', draft)['Explains the limit']).toBe(true);
});

it('checks assigned speech separately from words that should follow the board', () => {
  const mixed = board('I am ready', 'Wait for me', 'Merci');
  mixed.playLanguages = ['en-US', 'es-ES'];
  for (const [index, word] of ['Listo', 'Espérame'].entries()) {
    mixed.tiles[index].translations = [{ language: 'es-ES', label: word, speech: word }];
  }
  const score = () => evaluate('Mixed phrase playback', mixed);
  expect(score()).toMatchObject({ 'Switching phrases': true, 'Fixed final phrase': false });
  Object.assign(mixed.tiles[2], { languageMode: 'fixed', language: 'fr-FR' });
  expect(Object.values(score()).every(Boolean)).toBe(true);
  mixed.tiles[0].languageMode = 'fixed';
  expect(score()).toMatchObject({ 'Switching phrases': false, 'Fixed final phrase': true });
});

it('flags an irrelevant size warning or a forced source even when counts match', () => {
  const missing = { ...board(), needsClarification: true, explanation: 'Which items did you mean?' };
  expect(Object.values(evaluate('Missing earlier list', missing)).every(Boolean)).toBe(true);
  missing.explanation = 'Which 24 items did you mean?';
  expect(evaluate('Missing earlier list', missing)['No unrelated size warning']).toBe(false);
  const parts = board('Bridge', 'Body', 'Neck', 'Strings');
  expect(Object.values(evaluate('Parts of an instrument', parts)).every(Boolean)).toBe(true);
  parts.tiles[0].pictureOptions!.mode = 'generated';
  expect(evaluate('Parts of an instrument', parts)['Inherits automatic artwork']).toBe(false);
});
