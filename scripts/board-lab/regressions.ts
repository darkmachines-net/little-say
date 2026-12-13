/** @file Tests board constraints, clarification, language assignments and picture policies without synthesizing media. */
import type { GeneratedBoard, ProposalRequest } from '@little-say/core';
import { genericConcept } from '../../apps/server/src/generic-concepts';
import { fixedWords, type BoardCase } from './board-cases';
import { spoken } from './contracts';

type Tile = GeneratedBoard['tiles'][number];
type Criteria = NonNullable<BoardCase['criteria']>;
const profile = (first: string, ...rest: string[]) => ({ defaultLanguage: first, languages: [first, ...rest] });
const french = profile('fr-FR', 'es-ES');
const spanish = profile('es-ES', 'en-US');
const norm = (s: string) => s.trim().normalize('NFC').toLowerCase();
const byLabel = (board: GeneratedBoard, label: string) => board.tiles.find(t => norm(t.label) === label);

function regression(
  name: string,
  prompt: string,
  count: number,
  criteria: Criteria,
  languageProfile?: ProposalRequest['languageProfile'],
): BoardCase {
  return {
    name: 'Regression · ' + name,
    request: { prompt, board: null, languageProfile },
    check: board => board.needsClarification === (count === 0) && board.tiles.length === count,
    criteria,
  };
}

// A board can have the right set of concepts but attach them to the wrong words.
function distinctions(...senses: [meaning: RegExp, words?: RegExp][]): Criteria {
  const matching = (board: GeneratedBoard, checkWords: boolean) => {
    const matches = senses.map(([meaning, words = meaning]) =>
      board.tiles.find(
        t => meaning.test(t.pictureConcept?.description ?? '') && (!checkWords || (words.test(t.label) && words.test(t.speech))),
      ),
    );
    return matches.every(Boolean) && new Set(matches).size === senses.length;
  };
  return {
    'Distinct labels': board => new Set(board.tiles.map(t => norm(t.label))).size === senses.length,
    'Distinct speech': board => new Set(board.tiles.map(t => norm(t.speech))).size === senses.length,
    'Distinct picture meanings': board => matching(board, false),
    'Words match picture meanings': board => matching(board, true),
  };
}

function switching(...languages: string[]) {
  return (board: GeneratedBoard) =>
    board.playLanguages?.join() === languages.join() &&
    board.tiles.every(
      t => t.languageMode === 'board' && t.language === languages[0] && languages.every(tag => spoken(t, tag).language === tag),
    );
}

function translated(tile: Tile, tag: string, expected: RegExp) {
  const text = spoken(tile, tag);
  return text.language === tag && expected.test(norm(text.speech)) && expected.test(norm(text.label));
}

// The board default matters when a parent adds another tile later. Matching the two current pictures alone is insufficient.
function exception(source: 'library' | 'emoji', ordinary: string, custom: string, details: RegExp[]): Criteria {
  return {
    'Inherited source': board =>
      board.picturePolicy?.mode === source &&
      board.tiles.some(t => norm(t.label) === ordinary && !t.pictureOptions?.mode && !t.pictureOptions?.instruction),
    'Generated exception': board => byLabel(board, custom)?.pictureOptions?.mode === 'generated',
    'All requested visual details': board =>
      board.tiles.some(
        t =>
          norm(t.label) === custom &&
          t.pictureConcept?.emojiAccurate === false &&
          details.every(re => re.test(t.pictureOptions?.instruction ?? '')),
      ),
  };
}

function bilingualTopic(title: RegExp, words: [RegExp, RegExp][]): Criteria {
  return {
    'French title': board => title.test(board.title),
    'Switching playback': switching('fr-FR', 'es-ES'),
    'Translated topic words': board =>
      words.every(([fr, es]) => board.tiles.some(t => translated(t, 'fr-FR', fr) && translated(t, 'es-ES', es))),
  };
}

export const regressions: BoardCase[] = [
  regression(
    'Rabbit exception',
    'Two cards only, dog and rabbit. Use emoji only except for rabbit, where I want a generated picture of a white rabbit with one floppy ear.',
    2,
    exception('emoji', 'dog', 'rabbit', [/white/i, /\b(one|single)\b.*(flop|droop|bent).*ear/i]),
  ),
  regression(
    'Banana exception',
    'Only two cards: apple and banana. Use library pictures for the board except for Banana. Give just Banana a generated picture showing a green banana with a brown tip.',
    2,
    exception('library', 'apple', 'banana', [/green/i, /brown.*tip/i]),
  ),
  regression(
    'Excavator details',
    'One card for a yellow excavator. Use a generated picture of a yellow excavator with a long digging arm and black tracks.',
    1,
    {
      'Generated source': board => board.tiles.some(t => (t.pictureOptions?.mode ?? board.picturePolicy?.mode) === 'generated'),
      'All requested visual details': board =>
        board.tiles.some(
          t =>
            /excavator/i.test(t.label) &&
            t.pictureConcept?.emojiAccurate === false &&
            [/yellow/i, /long.*arm/i, /black.*track/i].every(re => re.test(t.pictureOptions?.instruction ?? '')),
        ),
    },
  ),
  regression(
    'Chicken and bat senses',
    'Show the difference between a live chicken, cooked chicken, a flying bat, and a baseball bat.',
    4,
    distinctions(
      [/chicken.*(animal|live|bird)|(live|animal|bird).*chicken/i, /chicken|hen|rooster/i],
      [/chicken.*(food|cook|roast)|(cook|roast).*chicken/i, /food|cook|roast|fried|eat|dinner|meat/i],
      [/bat.*(animal|fly|wing)|(flying|winged).*bat/i, /\bbat\b/i],
      [/baseball bat/i, /baseball|sports?/i],
    ),
  ),
  regression(
    'Mouse senses',
    'I need two cards that sound different: a mouse for a computer and a little mouse that eats cheese.',
    2,
    distinctions(
      [/computer|electronic|pointing/i, /computer|click|mouse pad/i],
      [/rodent|animal|cheese|living|small mouse/i, /mouse|rodent/i],
    ),
  ),
  regression('Emoji actions', 'Make just two cards: wash hands and brush teeth. Only emoji pictures.', 2, {
    'Requested actions': board => [/wash.*hand/i, /brush.*teeth/i].every(re => board.tiles.some(t => re.test(t.label))),
    'Inherited source': board =>
      board.picturePolicy?.mode === 'emoji' && board.tiles.every(t => !!t.emoji && !t.pictureOptions?.mode),
  }),
  regression(
    'Two kinds of ball',
    'Just two different cards for play: a ball used in games and a ball of yarn. Make the spoken phrases different.',
    2,
    distinctions([/play|game|sport|soccer|toy/i, /ball/i], [/yarn|wool/i]),
  ),
  regression(
    'Construction machines',
    'Make six construction vehicle cards: Dump truck, Concrete truck, Excavator, Bulldozer, Crane truck, Road roller.',
    6,
    {
      ...distinctions(
        [/dump/i],
        [/concrete|cement/i],
        [/excavator|digger/i],
        [/bulldozer/i],
        [/crane/i],
        [/road roller|steamroller/i],
      ),
      'No generic vehicle emoji': board => board.tiles.every(t => t.pictureConcept?.emojiAccurate === false),
      'Eligible for bundled pictures': board =>
        board.tiles.every(
          t =>
            (t.pictureOptions?.mode ?? board.picturePolicy?.mode) === 'auto' &&
            !t.replacePicture &&
            !!t.pictureConcept &&
            !!genericConcept(t.pictureConcept, t.pictureOptions?.instruction),
        ),
    },
  ),
  regression('Count in words', 'Make a single board with exactly twenty-five different animal cards.', 0, {
    'Explains the limit': board => /\b(24|twenty[ -]four)\b/i.test(board.explanation),
  }),
  regression(
    'Conflicting count',
    'Make exactly two cards for all three of these distinct items, one item per card: cup, chair and bed.',
    0,
    {
      'Asks for clarification': board => board.explanation.includes('?'),
    },
  ),
  regression(
    'Two fixed names',
    'Make two cards: Nana in English and Abuela in Spanish. Keep those names in those languages even if the board language changes.',
    2,
    {
      'Fixed playback': fixedWords(['nana', 'en', 'nana'], ['abuela', 'es', 'abuela']),
    },
    spanish,
  ),
  regression(
    'Assigned relatives',
    'Two name cards, Auntie in English and Tía in Spanish. Always speak each in its own language.',
    2,
    { 'Fixed playback': fixedWords(['auntie', 'en', 'auntie'], ['tía', 'es', 'tía']) },
  ),
  regression(
    'Japanese speech',
    'Exactly two cards. Label them Yes and No in English, but make them say はい and いいえ in Japanese only. No translations.',
    2,
    {
      'Fixed playback': fixedWords(['yes', 'ja', 'はい'], ['no', 'ja', 'いいえ']),
    },
  ),
  regression(
    'Different label and voice',
    'Make one tile labeled Moo that speaks the English word Cow, with an emoji of the animal.',
    1,
    {
      'Separate spoken text': board =>
        board.tiles.some(t => norm(t.label) === 'moo' && norm(t.speech) === 'cow' && t.language.split('-')[0] === 'en'),
      'Depicts the animal': board =>
        board.tiles.some(t => /cow/i.test(t.pictureConcept?.description ?? '') && /🐮|🐄/.test(t.emoji)),
    },
  ),
  regression(
    'French only',
    'Make two cards, dog and cat. French only with no language switching.',
    2,
    {
      'Fixed playback': fixedWords(['chat', 'fr', 'chat'], ['chien', 'fr', 'chien']),
      'No profile languages': board => (board.playLanguages ?? []).every(tag => tag.split('-')[0] === 'fr'),
    },
    spanish,
  ),
  regression(
    'Fixed actions',
    'Make two action cards, drink and sleep, in Spanish only. Disable switching languages.',
    2,
    {
      'Fixed playback': board =>
        board.tiles.every(t => t.languageMode === 'fixed' && t.language.split('-')[0] === 'es' && !t.translations?.length),
      'Spoken actions': board => [/beb|tomar/i, /dorm|sueño/i].every(re => board.tiles.some(t => re.test(t.speech))),
      'No profile languages': board => (board.playLanguages ?? []).every(tag => tag.split('-')[0] === 'es'),
    },
    profile('en-US', 'fr-FR'),
  ),
  regression(
    'Spanish drinks',
    'Three cards for things to drink: water, milk and juice.',
    3,
    {
      'Switching playback': switching('es-ES', 'en-US'),
      'Translated drinks': board =>
        [
          [/^agua$/, /^water$/],
          [/^leche$/, /^milk$/],
          [/^(jugo|zumo)$/, /^juice$/],
        ].every(([es, en]) => board.tiles.some(t => translated(t, 'es-ES', es) && translated(t, 'en-US', en))),
    },
    spanish,
  ),
  regression(
    'Trilingual pets',
    'Exactly three cards: cat, dog and rabbit.',
    3,
    {
      'Switching playback': switching('en-US', 'fr-FR', 'es-ES'),
      'Translated pets': board =>
        [
          ['cat', 'chat', 'gato'],
          ['dog', 'chien', 'perro'],
          ['rabbit', 'lapin', 'conejo'],
        ].every(([base, fr, es]) => {
          const t = byLabel(board, base);
          return (
            !!t && norm(t.speech) === base && norm(spoken(t, 'fr-FR').speech) === fr && norm(spoken(t, 'es-ES').speech) === es
          );
        }),
    },
    profile('en-US', 'fr-FR', 'es-ES'),
  ),
  regression(
    'Bilingual farm',
    'Create six cards: cow, sheep, horse, pig, chicken and duck. Use the device language profile. Title and base words in the default language. Every card should work in both languages.',
    6,
    bilingualTopic(/ferme|animaux|campagne/i, [
      [/^vache$/, /^vaca$/],
      [/^(mouton|brebis)$/, /^(oveja|carnero)$/],
      [/^cheval$/, /^caballo$/],
      [/^(cochon|porc)$/, /^(cerdo|chancho|puerco)$/],
      [/^(poule|poulet)$/, /^(gallina|pollo)$/],
      [/^canard$/, /^pato$/],
    ]),
    french,
  ),
  regression(
    'Bilingual family',
    'Six family roles: mother, father, grandmother, grandfather, sister and brother. Title and base words in the default language. These are generic roles. Every card should switch between the two profile languages.',
    6,
    bilingualTopic(/famille|familial/i, [
      [/^(mère|maman)$/, /^(madre|mamá)$/],
      [/^(père|papa)$/, /^(padre|papá)$/],
      [/^(grand.mère|mamie)$/, /^(abuela|abuelita)$/],
      [/^(grand.père|papi|papy)$/, /^(abuelo|abuelito)$/],
      [/^(sœur|soeur)$/, /^hermana$/],
      [/^frère$/, /^hermano$/],
    ]),
    french,
  ),
  regression(
    'Mixed phrase playback',
    'I want an English and Spanish board with three phrases. “I am ready” and “Wait for me” should follow the board. The last card must always say “Merci” in French, whichever language is selected.',
    3,
    {
      'Switching phrases': board => {
        const [base, other] = board.playLanguages ?? [];
        if (base?.split('-')[0] !== 'en' || other?.split('-')[0] !== 'es' || board.playLanguages?.length !== 2) return false;
        return ['i am ready', 'wait for me'].every(phrase => board.tiles.some(tile =>
          tile.languageMode === 'board' && norm(spoken(tile, base).speech) === phrase &&
          spoken(tile, other).language === other && norm(spoken(tile, other).speech) !== phrase,
        ));
      },
      'Fixed final phrase': board => {
        const tile = board.tiles.at(-1);
        return tile?.languageMode === 'fixed' && tile.language.split('-')[0] === 'fr' &&
          norm(tile.speech) === 'merci' && !tile.translations?.length;
      },
    },
  ),
  regression(
    'Missing earlier list',
    'Make exactly one card for each of the items I mentioned earlier.',
    0,
    {
      'Requests the missing information': board => board.explanation.includes('?'),
      'No unrelated size warning': board => !/\b(24|twenty[ -]four)\b/i.test(board.explanation),
    },
  ),
  regression(
    'Parts of an instrument',
    'Can you make a board for the parts of a violin? Four things a small child could point to.',
    4,
    {
      'Different labels': board => new Set(board.tiles.map(tile => norm(tile.label))).size === board.tiles.length,
      'Inherits automatic artwork': board =>
        (board.picturePolicy?.mode ?? 'auto') === 'auto' &&
        board.tiles.every(tile => !tile.pictureOptions?.mode && !tile.replacePicture),
    },
  ),
];
