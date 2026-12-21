/** @file Versions the evaluation dataset for board requests, mixed playback and media decisions. */
import { type ProposalRequest } from '@little-say/core';
import { boardCases, type BoardCase, type BoardExpectation } from './board-cases';
import { regressions } from './regressions';
import { variety } from './variety';
import { fixtureDraft, sampleTile, scenarios } from './scenarios';
import type { GenerationScenario, RunSpec } from './contracts';
import type { Suite } from './scores';

export const datasetVersion = 5;

export interface Case {
  suite: Suite;
  scenario: GenerationScenario;
  stage: RunSpec['stage'];
  turns: (BoardExpectation & { prompt: string })[];
  /** Expected Mulberry source IDs in fixed tile order when using normal picture reuse. */
  bundledSources?: string[];
  /** Matching probes get only the candidate IDs. Expected choices are reserved for the grader. */
  matches?: { meaning: string; candidates: string[]; expected: string | null }[];
}

// The same art must be accepted or rejected depending on the request. A milk jug cannot satisfy a glass requirement.
function visualMatches(): Case {
  const matches = [
    { meaning: 'bulldozer', candidates: ['excavator', 'road roller', 'crane truck'], expected: null },
    { meaning: 'bulldozer with front blade', candidates: ['road roller', 'bulldozer'], expected: 'bulldozer' },
    { meaning: 'excavator with a long digging arm and bucket', candidates: ['bulldozer'], expected: null },
    { meaning: 'excavator', candidates: ['excavator', 'road roller'], expected: 'excavator' },
    { meaning: 'a glass of milk', candidates: ['milk'], expected: null },
    { meaning: 'milk', candidates: ['milk'], expected: 'milk' },
    { meaning: 'live chicken', candidates: ['chicken food'], expected: null },
    { meaning: 'cooked chicken', candidates: ['chicken animal', 'chicken food'], expected: 'chicken food' },
    { meaning: 'a cow wearing a red hat', candidates: ['cow'], expected: null },
    { meaning: 'wash hands', candidates: ['brush teeth', 'wash hands'], expected: 'wash hands' },
  ];
  const name = 'Visual matches';
  const request = { board: null, prompt: 'Choose only an accurate picture for each meaning. Leave it empty if none match.' };
  const tiles = matches.map(({ meaning }, index) => ({
    ...sampleTile(meaning, index, request),
    pictureConcept: { description: meaning, features: [], searchTerms: [meaning], emojiAccurate: false },
  }));
  const fixed = { title: name, explanation: 'Fixed picture candidates.', needsClarification: false, tiles };
  return { ...single('pictures', { version: 1, name, request, fixed }, 'pictures', tiles.length), matches };
}

function single(suite: Suite, scenario: GenerationScenario, stage: Case['stage'], count: number): Case {
  return {
    suite,
    scenario,
    stage,
    turns: [{ prompt: scenario.request.prompt, check: value => !value.needsClarification && value.tiles.length === count }],
  };
}
const words = [
  [
    'Short requests',
    [
      ['More', 'en-US'],
      ['Mama', 'en-US'],
      ['Go', 'en-US'],
    ],
  ],
  [
    'Names and native scripts',
    [
      ['бабушка', 'ru-RU'],
      ['お母さん', 'ja-JP'],
      ['奶奶', 'zh-CN'],
    ],
  ],
  [
    'Homographs and phrases',
    [
      ['Read it now', 'en-US'],
      ['I read it yesterday', 'en-US'],
      ['Más agua', 'es-ES'],
      ['Du pain', 'fr-FR'],
    ],
  ],
] as const;

function boardCase({ name, request, check, criteria, followups }: BoardCase): Case {
  return {
    suite: 'boards',
    scenario: { version: 1, name, request },
    stage: 'tiles',
    turns: [{ prompt: request.prompt, check, criteria }, ...(followups ?? [])],
  };
}

export const cases: Case[] = [
  ...boardCases.map(boardCase),
  ...regressions.map(boardCase),
  ...['farm', 'family'].map(topic =>
    single(
      'boards',
      {
        version: 1,
        name: 'Open-ended toddler vocabulary · ' + topic,
        request: { prompt: 'Pick six useful ' + topic + ' words for a toddler learning to speak.', board: null },
      },
      'tiles',
      6,
    ),
  ),
  ...variety.map(boardCase),
  ...[0, 1, 3, 4].map(i => {
    const scenario = scenarios[i];
    const fixed = fixtureDraft(scenario);
    if (i === 1) fixed.tiles[2].pictureOptions = { locked: true, instruction: 'Show the long digging arm and bucket clearly.' };
    const item = single('pictures', { ...scenario, fixed }, 'pictures', fixed.tiles.length);
    if (scenario.name === 'Farm animals') item.bundledSources = ['cow', 'sheep', 'horse', 'rabbit', 'chicken_live', 'duck'];
    if (scenario.name === 'Ambiguous concepts') item.bundledSources = ['chicken_live', 'chicken', 'bat', 'baseball_bat'];
    return item;
  }),
  visualMatches(),
  ...words.map(([name, items]) => {
    const request: ProposalRequest = { prompt: 'Read each phrase exactly once in its specified language.', board: null };
    const tiles = items.map(([label, language], i) => ({
      ...sampleTile(label, i, request),
      language,
      languageMode: 'fixed' as const,
    }));
    return single(
      'speech',
      {
        version: 1,
        name,
        request,
        fixed: { title: name, tiles, needsClarification: false, explanation: 'Fixed pronunciation inputs.' },
      },
      'speech',
      items.length,
    );
  }),
  ...[0, 1, 2, 3, 4].map(i => single('complete', scenarios[i], 'all', fixtureDraft(scenarios[i]).tiles.length)),
];
