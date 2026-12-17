/** @file Validates independent workspace edits and retains the original request and fixed matching panels on reruns. */
import {
  configSchema,
  specSchema,
  type GenerationConfig,
  type GenerationScenario,
  type RunResult,
  type RunSpec,
} from '../contracts';

export const stages = {
  tiles: { name: 'Tile selection', icon: 'grid' },
  pictures: { name: 'Picture selection', icon: 'image' },
  fresh: { name: 'Image generation', icon: 'spark' },
  speech: { name: 'Speech', icon: 'sound' },
  all: { name: 'Full pipeline', icon: 'play' },
} as const;

export type Stage = RunSpec['stage'];

export type Part = Exclude<Stage, 'all'>;
export const sections = {
  tiles: {
    name: 'Tiles',
    settings: ['draft', 'refine'],
    fields: {
      'preparation.compact': 'New board',
      'board.instructions': 'Board rules',
      'board.pictures': 'Pictures',
      'pictures.analysis': 'Concept analysis',
      'preparation.draft': 'Draft',
      'preparation.concepts': 'Vocabulary',
      'preparation.templates': 'Templates',
    },
  },
  pictures: {
    name: 'Matching',
    settings: ['match'],
    fields: {
      'pictures.visualRules': 'Visual rules',
      'pictures.selection': 'Selection',
      'preparation.matching': 'Matching',
      'preparation.batch': 'Batch',
    },
  },
  fresh: {
    name: 'Images',
    settings: ['image', 'validation'],
    fields: {
      'pictures.generation': 'Image prompt',
      'pictures.color': 'Color style',
    },
  },
  speech: { name: 'Speech', settings: ['speech'], fields: { 'speech.instructions': 'Speech instructions' } },
} as const;

export type Settings = {
  editing: GenerationConfig;
  ready: GenerationConfig;
  errors: Partial<Record<Part, string>>;
};

/** Preserve unfinished edits locally. Only complete, validated sections can enter an experiment snapshot. */
export function editSettings(editing: GenerationConfig, previous: GenerationConfig): Settings {
  if (configSchema.safeParse(editing).success) return { editing, ready: editing, errors: {} };
  let ready = { ...previous, reuse: editing.reuse, draftFormat: editing.draftFormat };
  const errors: Settings['errors'] = {};
  for (const part of Object.keys(sections) as Part[]) {
    const next = structuredClone(ready);
    for (const key of sections[part].settings) Object.assign(next[key], editing[key]);
    for (const path of Object.keys(sections[part].fields)) {
      const [group, key] = path.split('.');
      const category = group as keyof GenerationConfig['prompts'];
      const fields: Record<string, string> = next.prompts[category];
      fields[key] = Reflect.get(editing.prompts[category], key);
    }
    const checked = configSchema.safeParse(next);
    if (checked.success) ready = next;
    else errors[part] = checked.error.issues[0].message;
  }
  return { editing, ready, errors };
}

/** Picture resolution may generate missing artwork. Fresh generations also use matching instructions for validation. */
export function stageError(stage: Stage, errors: Settings['errors']) {
  const related: Part[] =
    stage === 'all'
      ? ['tiles', 'pictures', 'fresh', 'speech']
      : stage === 'pictures' || stage === 'fresh'
        ? ['pictures', 'fresh']
        : [stage];
  const invalid = related.find(part => errors[part]);
  return invalid && stages[invalid].name + ' · ' + errors[invalid];
}

export type BoardInput = {
  scenario: GenerationScenario;
  result?: RunResult;
  origin?: RunSpec;
  index: number;
  language: string;
  /** Undefined follows the inspected tile. An empty array means all tiles, as in the runner contract. */
  selection?: number[];
};

/** Restore saved inputs, including the precise selection for a saved media run. */
export function boardInput(scenario: GenerationScenario, result?: RunResult): BoardInput {
  const spec = result?.spec;
  const media = spec && spec.stage !== 'tiles' && spec.stage !== 'all';
  return {
    scenario: result?.draft ? { ...scenario, fixed: result.draft } : scenario,
    result,
    origin: spec,
    index: spec?.indices[0] ?? 0,
    language: spec?.language ?? '',
    selection: media ? spec.indices : undefined,
  };
}

/** A media experiment uses the draft's original context even if the next parent request is still being typed. */
export function stageRequest(board: BoardInput, stage: Stage, config: GenerationConfig) {
  const { scenario, result, selection, language, index } = board;
  const drafting = stage === 'tiles' || stage === 'all';
  const context = board.origin?.scenario ?? scenario;
  const candidateSets = stage === 'pictures' ? board.origin?.candidateSets : undefined;
  return specSchema.safeParse({
    version: 1,
    stage,
    config: stage === 'pictures' ? { ...config, reuse: 'normal' } : config,
    scenario: drafting
      ? { ...scenario, fixed: undefined }
      : {
          ...context,
          request: { ...context.request, picturePolicy: scenario.fixed?.picturePolicy ?? context.request.picturePolicy },
          fixed: scenario.fixed,
        },
    indices: drafting || candidateSets ? [] : (selection ?? [index]),
    language: stage === 'speech' ? language || undefined : undefined,
    source: stage === 'tiles' || candidateSets ? undefined : result?.id,
    candidateSets,
  });
}
