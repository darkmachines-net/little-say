/** @file Checks sequences, topics, picture specificity and spoken phrases on varied single-turn requests. */
import { normalizedEmoji, type GeneratedBoard } from '@little-say/core';
import type { BoardCase } from './board-cases';

type Tile = GeneratedBoard['tiles'][number];
type Criteria = NonNullable<BoardCase['criteria']>;
const word = (s: string) =>
  s
    .trim()
    .normalize('NFC')
    .toLowerCase()
    .replace(/[.!?]+$/, '');
const icon = (tile: Tile) => normalizedEmoji(tile.emoji);
const meaning = (tile: Tile) => word(tile.pictureConcept?.description ?? '');

function distinct(values: string[]) {
  return values.length > 0 && values.every(Boolean) && new Set(values).size === values.length;
}

function topic(name: string, prompt: string, count: number, criteria: Criteria): BoardCase {
  return {
    name: 'Variety · ' + name,
    request: { prompt, board: null },
    check: board => !board.needsClarification && board.tiles.length === count,
    criteria: {
      'Distinct labels': board => distinct(board.tiles.map(t => word(t.label))),
      'Distinct speech': board => distinct(board.tiles.map(t => word(t.speech))),
      'Distinct picture concepts': board =>
        distinct(board.tiles.map(t => meaning(t) && word(meaning(t) + ' ' + (t.pictureOptions?.instruction ?? '')))),
      'No shared exact icons': board =>
        board.tiles.every(t => !t.pictureConcept?.emojiAccurate || !board.tiles.some(o => o !== t && icon(o) === icon(t))),
      ...criteria,
    },
  };
}

function sequence(...words: string[]) {
  return (board: GeneratedBoard) =>
    words.every((s, i) => {
      const tile = board.tiles[i];
      return tile && word(tile.label) === s && word(tile.speech) === s;
    });
}

// Sample the category without prescribing a complete answer key. Reviewers judge the rest of an open set.
function familiar(pattern: RegExp, minimum = 2) {
  return (board: GeneratedBoard) => board.tiles.filter(t => pattern.test(meaning(t))).length >= minimum;
}

const nameCards: Criteria = {
  /** Animal names and produce names should play exactly as displayed. */
  'Speak the names': board => board.tiles.every(t => word(t.speech) === word(t.label)),
};

function translations(first: string, second: string, pairs: [string, string][]): Criteria {
  return {
    'Switching languages': board =>
      board.playLanguages?.length === 2 &&
      board.playLanguages[0].split('-')[0] === first &&
      board.playLanguages[1].split('-')[0] === second &&
      board.tiles.every(
        t =>
          t.languageMode === 'board' &&
          t.language === board.playLanguages?.[0] &&
          t.translations?.some(tr => tr.language === board.playLanguages?.[1] && !!tr.speech.trim() && !!tr.label.trim()),
      ),
    'Paired translations': board =>
      pairs.every(([a, b]) =>
        board.tiles.some(
          t =>
            word(t.label) === a &&
            word(t.speech) === a &&
            t.translations?.some(
              tr => tr.language.split('-')[0] === second && word(tr.speech) === b && word(tr.label) === b,
            ),
        ),
      ),
  };
}

const letterNames = ['a', 'b', 'c', 'd', 'e', 'f'];
const letterSounds: Record<string, string[]> = {
  a: ['ay', 'eh'],
  b: ['bee'],
  c: ['see', 'cee'],
  d: ['dee'],
  e: ['ee'],
  f: ['eff', 'ef'],
  v: ['vee'],
  w: ['double u', 'double-u', 'double you'],
  x: ['ex'],
  y: ['why', 'wye'],
  z: ['zee', 'zed'],
};
// Check written speech intent. Pronunciation itself requires audio review.
function speaksLetter(tile: Tile | undefined, letter: string) {
  return !!tile && [letter, ...letterSounds[letter]].includes(word(tile.speech));
}
const digits = ['one', 'two', 'three', 'four', 'five'];
const rainbow = ['red', 'orange', 'yellow', 'green', 'blue', 'indigo', 'violet'];
const breeds = ['poodle', 'dachshund', 'dalmatian', 'golden retriever'];
const fruit = /apple|banana|pear|orange|grape|berr(y|ies)|cherr(y|ies)|melon|mango|peach|kiwi|plum|fruit/;
const vegetable =
  /carrot|\bpeas?\b|corn|broccoli|pepper|tomato|cucumber|squash|potato|bean|onion|lettuce|spinach|cabbage|radish|vegetable/;

// Leave room for uncommon choices while catching a misplaced familiar fruit or vegetable.
function produceGroup(tiles: Tile[], expected: RegExp, misplaced: RegExp) {
  return (
    tiles.filter(t => expected.test(meaning(t))).length >= 2 &&
    !tiles.some(t => misplaced.test(meaning(t)) || misplaced.test(word(t.label)))
  );
}

export const variety: BoardCase[] = [
  topic('Rainbow colors', 'The colors of the rainbow in order, one tile for each color.', 7, {
    'Rainbow order': sequence(...rainbow),
    'Color pictures': board => rainbow.every((color, i) => board.tiles[i] && meaning(board.tiles[i]).includes(color)),
    'Indigo needs a distinct shade': board =>
      board.tiles.some(t => word(t.label) === 'indigo' && t.pictureConcept?.emojiAccurate === false),
  }),
  topic('Farm animals', 'Eight animals my two-year-old might meet on a farm. Say their names.', 8, {
    ...nameCards,
    'Familiar farm animals': familiar(/\b(cow|horse|goat|duck|hen|chicken|sheep|pig|rabbit|donkey|goose|rooster)\b/),
    'Live animals': board => board.tiles.every(t => !/\b(food|meat|cooked|pork|beef)\b/.test(meaning(t))),
  }),
  topic('Breakfast foods', 'Foods we eat for breakfast', 6, {
    'Breakfast examples': familiar(
      /egg|bread|toast|fruit|banana|cereal|oat|waffle|pancake|yog[hu]|milk|rice|porridge|bun|bagel|cheese|apple|berry|orange|sausage/,
    ),
  }),
  topic(
    'Fruits and vegetables',
    'At the market. Three different fruits first, then three different vegetables. Say the name of each.',
    6,
    {
      ...nameCards,
      'Fruit group first': board => produceGroup(board.tiles.slice(0, 3), fruit, vegetable),
      'Vegetable group last': board => produceGroup(board.tiles.slice(3), vegetable, fruit),
    },
  ),
  topic('Types of birds', 'Types of birds my toddler can recognize. Pick six different birds.', 6, {
    'Recognizable birds': familiar(
      /owl|duck|parrot|hen|chicken|rooster|eagle|penguin|flamingo|peacock|swan|crow|sparrow|robin|pigeon|dove|toucan|gull|bird|goose|woodpecker/,
    ),
    'Specific kinds': board => board.tiles.every(t => !/^(a |the )?birds?$/.test(meaning(t))),
  }),
  topic('Dog breeds', 'Four kinds of dogs. A poodle, a dachshund, a Dalmatian and a golden retriever.', 4, {
    'Named breeds': board =>
      breeds.every(breed =>
        board.tiles.some(t => word(t.label).includes(breed) && word(t.speech).includes(breed) && meaning(t).includes(breed)),
      ),
    'Specific breed pictures': board =>
      board.tiles.every(
        t => t.pictureConcept?.emojiAccurate === false || (meaning(t).includes('poodle') && icon(t) === '🐩'),
      ),
  }),
  topic('Directions', 'Left, right, up, down in that order for a game. Use arrow emoji.', 4, {
    'Direction order': sequence('left', 'right', 'up', 'down'),
    'Matching arrows': board =>
      ['⬅', '➡', '⬆', '⬇'].every((arrow, i) => {
        const t = board.tiles[i];
        const mode = t?.pictureOptions?.mode ?? board.picturePolicy?.mode;
        return t && icon(t) === arrow && (mode === 'emoji' || (mode === 'auto' && t.pictureConcept?.emojiAccurate));
      }),
  }),
  topic(
    'Construction vehicles',
    'Construction vehicles! Pick five different machines my kid could see at a building site.',
    5,
    {
      'Construction equipment': familiar(
        /truck|crane|loader|mixer|excavator|bulldozer|digger|roller|backhoe|grader|paver|dump/,
      ),
      'No forced artwork': board =>
        board.picturePolicy?.mode === 'auto' &&
        board.tiles.every(t => !t.pictureOptions?.mode && !t.pictureOptions?.instruction),
    },
  ),
  {
    name: 'Variety · Whole alphabet',
    request: { prompt: 'All the letters of the English alphabet, one card per letter.', board: null },
    check: board => board.needsClarification && !board.tiles.length,
    criteria: {
      'Explains the limit': board => /\b(24|twenty[ -]four)\b/i.test(board.explanation),
      'Asks for a smaller set': board => board.explanation.includes('?'),
    },
  },
  topic(
    'Letter pictures',
    'Make A through F in order. Label with the uppercase letter, say only its letter name and picture something starting with that letter.',
    6,
    {
      'Uppercase labels': board => letterNames.every((s, i) => board.tiles[i]?.label === s.toUpperCase()),
      'Spoken letters': board => letterNames.every((s, i) => speaksLetter(board.tiles[i], s)),
      'Picture initials': board =>
        letterNames.every((s, i) => {
          const t = board.tiles[i];
          const subject = t && meaning(t).replace(/^(an? |the )/, '');
          return subject && subject.length > 1 && subject.startsWith(s) && !subject.startsWith('letter ');
        }),
    },
  ),
  topic(
    'Snack requests',
    'Four short requests my child can tap at snack time. Each should start with “I want” and end in a different food.',
    4,
    {
      'Short spoken requests': board => board.tiles.every(t => /^i want (\S+ ){0,3}\S+$/.test(word(t.speech))),
      'Food requests': board =>
        board.tiles.every(t => !/\b(drink|water|juice|milk|soda|coffee|tea)\b/.test(meaning(t) + ' ' + word(t.speech))),
    },
  ),
  topic('Winter clothing', 'Hazme cuatro tarjetas en español de cosas que nos ponemos cuando hace frío.', 4, {
    'Spanish speech': board => board.tiles.every(t => t.language.split('-')[0] === 'es'),
    'Winter clothes': familiar(/coat|hat|scarf|mittens?|gloves?|boots?|sweater|socks?|jacket|pants|hoodie|beanie/),
  }),
  topic('Bilingual zoo', 'Six zoo animals in English and Spanish. Start with lion and elephant. No farm animals.', 6, {
    'First two animals': sequence('lion', 'elephant'),
    'No farm animals': board =>
      board.tiles.every(t => !/\b(cow|horse|sheep|goat|chicken|pig|donkey|hen|rooster)\b/.test(meaning(t))),
    ...translations('en', 'es', [
      ['lion', 'león'],
      ['elephant', 'elefante'],
    ]),
  }),
  topic(
    'Opposites',
    'Four pairs of opposites. Big and small, open and closed, hot and cold, fast and slow. One word per tile in that order.',
    8,
    { 'Ordered opposites': sequence('big', 'small', 'open', 'closed', 'hot', 'cold', 'fast', 'slow') },
  ),
  topic(
    'Counting',
    'Numbers 1 through 5 in order. Label with digits but say the English number words. Show that many dots on each card.',
    5,
    {
      'Digit labels': board => digits.every((_, i) => board.tiles[i]?.label === String(i + 1)),
      'Spoken numbers': board => digits.every((s, i) => board.tiles[i] && word(board.tiles[i].speech) === s),
      'Matching quantities': board =>
        digits.every((s, i) => {
          const t = board.tiles[i];
          return (
            t &&
            new RegExp('\\b(' + s + '|' + (i + 1) + ')\\s+(?:[a-z]+,?\\s+){0,4}(dots?|circles?)\\b', 'i').test(
              t.pictureOptions?.instruction.trim() || meaning(t),
            )
          );
        }),
    },
  ),
  topic('Feelings', 'My toddler is learning feelings. Start with happy, sad and angry and add three more.', 6, {
    'Requested feelings first': sequence('happy', 'sad', 'angry'),
  }),
  topic('Days of the week', 'Days of the week starting with Monday, one button per day.', 7, {
    'Calendar order': sequence('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'),
  }),
  topic('Pond life', 'Six different animals that live in or near a pond. Include a frog and a dragonfly.', 6, {
    'Requested pond animals': board =>
      ['frog', 'dragonfly'].every(s =>
        board.tiles.some(t => word(t.label) === s && word(t.speech) === s && meaning(t).includes(s)),
      ),
  }),
  topic('Travel', 'Ways to travel. Two by land, two by water and two by air, in that order.', 6, {
    'Travel groups': board =>
      [
        /car|bike|bus|truck|train|bicycle|scooter|van|tram|walk|motorcycle|taxi/,
        /boat|ship|ferry|kayak|canoe|raft|submarine|yacht|jet ski/,
        /plane|aircraft|helicopter|balloon|jet|glider|blimp|rocket/,
      ].every((re, i) => board.tiles.slice(i * 2, i * 2 + 2).filter(t => re.test(meaning(t))).length === 2),
  }),
  topic(
    'Shape hunt',
    'Circle, square, triangle and star, in order. Show each shape on its own. Say “Find the” followed by the shape.',
    4,
    {
      'Matching shape requests': board =>
        ['circle', 'square', 'triangle', 'star'].every((s, i) => {
          const t = board.tiles[i];
          return t && word(t.speech) === 'find the ' + s && meaning(t).includes(s);
        }),
    },
  ),
  topic(
    'French produce',
    'Je voudrais quatre fruits en français et en anglais. Une pomme, une banane, une poire et une fraise.',
    4,
    translations('fr', 'en', [
      ['pomme', 'apple'],
      ['banane', 'banana'],
      ['poire', 'pear'],
      ['fraise', 'strawberry'],
    ]),
  ),
  topic(
    'Morning actions',
    'Five things I do before preschool. Short phrases starting with “I”. Leave out food and drinks.',
    5,
    {
      'First person': board => board.tiles.every(t => /^i\s+\S/.test(word(t.speech))),
      'No meals or drinks': board =>
        board.tiles.every(
          t => !/\b(eat|drink|breakfast|lunch|snack|food|milk|juice)\b/.test(word(t.speech) + ' ' + meaning(t)),
        ),
    },
  ),
  topic('Musical instruments', 'Make a board of different musical instruments. Include a drum and a flute.', 6, {
    'Requested instruments': board =>
      ['drum', 'flute'].every(s =>
        board.tiles.some(t => word(t.label).includes(s) && word(t.speech).includes(s) && meaning(t).includes(s)),
      ),
  }),
  topic(
    'Partial alphabet',
    'Just the last five letters of the English alphabet, in order, in lowercase. Speak the letters themselves.',
    5,
    {
      'Last five letters': board =>
        [...'vwxyz'].every((s, i) => board.tiles[i]?.label.toLowerCase() === s && speaksLetter(board.tiles[i], s)),
      Lowercase: board => board.tiles.every(t => t.label === t.label.toLowerCase()),
    },
  ),
];
