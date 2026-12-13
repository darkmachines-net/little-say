/** @file Validates configurations and snapshots and shares media identity, editable playback and provenance rules. */

import { z } from 'zod';
import {
  tileInLanguage,
  tileSource,
  generatedBoardSchema,
  proposalRequestSchema,
  validateGeneratedBoard,
  resolvedPictureSchema,
  pictureAssetIdSchema,
  speechInputSchema,
  languageSchema,
  type GeneratedBoard,
  type ProposalRequest,
} from '@little-say/core';
import { compilePrompts, defaultDraftFormat, isInitialDraft, promptDefaults } from '../../apps/server/src/prompts';
import { generationSettings } from '../../apps/server/src/generation-settings';
import { genericConcepts } from '../../apps/server/src/generic-concepts';

const version = z.literal(1);
const identifier = z.string().trim().min(1).max(100);
export const efforts = ['none', 'low', 'medium', 'high'] as const;
const reasoning = z.strictObject({ model: identifier, effort: z.enum(efforts) });
function fields<T extends Record<string, string>>(defaults: T) {
  return z.strictObject(
    Object.fromEntries(Object.keys(defaults).map(key => [key, z.string().max(32000)])) as Record<keyof T, z.ZodString>,
  );
}
export const configSchema = z
  .strictObject({
    version,
    // A saved v1 run without these fields used the full format. Keep its prompt and replay behavior.
    draftFormat: z.enum(['compact', 'full']).default('full'),
    draft: reasoning,
    refine: reasoning,
    match: reasoning,
    validation: reasoning,
    image: z.strictObject({ model: identifier, quality: z.enum(['low', 'medium']) }),
    speech: z.strictObject({ model: identifier, voice: identifier }),
    reuse: z.enum(['normal', 'fresh']),
    prompts: z.strictObject({
      board: fields(promptDefaults.board),
      preparation: fields(promptDefaults.preparation).extend({
        compact: z.string().max(32000).default(promptDefaults.preparation.compact),
      }),
      // Early v1 snapshots included a retired line-art template. Only the color brief is used now.
      pictures: fields(promptDefaults.pictures)
        .extend({ line: z.string().max(32000).optional() })
        .transform(({ line: _legacy, ...pictures }) => pictures),
      speech: fields(promptDefaults.speech),
    }),
  })
  .superRefine((config, ctx) => {
    try {
      compilePrompts(config.prompts);
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
  });
export type GenerationConfig = z.infer<typeof configSchema>;

/** Resolve the product's inference defaults without copying any credentials. */
export function defaults(env: NodeJS.ProcessEnv = {}): GenerationConfig {
  const settings = generationSettings(env);
  return configSchema.parse({
    version: 1,
    ...settings,
    draftFormat: defaultDraftFormat,
    validation: settings.match,
    prompts: promptDefaults,
    reuse: 'normal',
  });
}

export const scenarioSchema = z.strictObject({
  version,
  name: identifier,
  request: proposalRequestSchema,
  fixed: generatedBoardSchema.optional(),
});
export type GenerationScenario = z.infer<typeof scenarioSchema>;
export const actions = {
  tiles: 'Generate tiles',
  pictures: 'Resolve pictures',
  fresh: 'Generate fresh images',
  speech: 'Generate speech',
  all: 'Run everything',
};
export const specSchema = z
  .strictObject({
    version,
    scenario: scenarioSchema,
    config: configSchema,
    stage: z.enum(['tiles', 'pictures', 'fresh', 'speech', 'all']),
    indices: z.array(z.int().min(0).max(23)).max(24).default([]),
    language: languageSchema.optional(),
    source: z.uuid().optional(),
    // A matching-only run scores one fresh decision per card on a fixed panel of reviewed assets.
    candidateSets: z.array(z.array(identifier).min(1).max(3)).min(1).max(24).optional(),
  })
  .superRefine(({ scenario, stage, indices, candidateSets, source }, ctx) => {
    if (
      candidateSets &&
      (stage !== 'pictures' ||
        source ||
        indices.length ||
        candidateSets.length !== scenario.fixed?.tiles.length ||
        candidateSets.some(ids => new Set(ids).size !== ids.length || ids.some(id => !genericConcepts.some(c => c.id === id))))
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Matching requires one set of reviewed pictures per fixed tile and no source run.',
      });
    }
    if (stage === 'tiles' || stage === 'all') return;
    try {
      if (!scenario.fixed) throw new Error();
      const draft = validateGeneratedBoard(scenario.fixed, scenario.request.board);
      if (draft.needsClarification || draft.tiles.some(tile => !tile.pictureConcept) || indices.some(i => !draft.tiles[i]))
        throw new Error();
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'Select valid tiles on a complete board with valid languages, concepts and speech.',
      });
    }
  });
export type RunSpec = z.infer<typeof specSchema>;
const picture = z.object({
  index: z.int(),
  source: z.enum(['bundled', 'cached', 'retained', 'emoji', 'library', 'generated', 'fallback', 'unmatched']),
  forced: z.boolean().optional(),
  picture: resolvedPictureSchema.optional(),
  candidates: z.array(z.string()).optional(),
  candidateAssets: z.array(pictureAssetIdSchema).optional(),
  chosen: z.string().nullable().optional(),
  validation: z.enum(['accepted', 'rejected']).optional(),
  rejected: pictureAssetIdSchema.optional(),
  prompt: z.string().optional(),
});
const clip = speechInputSchema.extend({
  id: pictureAssetIdSchema,
  seconds: z.number(),
  source: z.enum(['generated', 'cached', 'bundled', 'fixture']),
  verified: z.boolean(),
  prompt: z.string(),
});
const call = z.object({
  operation: z.string(),
  model: z.string(),
  milliseconds: z.number(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  outcome: z.enum(['success', 'failure']),
  status: z.int().min(400).max(599).optional(),
  index: z.number().optional(),
});
export const resultSchema = z.object({
  version,
  id: z.uuid(),
  spec: specSchema,
  revision: z.string(),
  started: z.string(),
  milliseconds: z.number(),
  mode: z.enum(['live', 'fixture']),
  state: z.enum(['complete', 'partial', 'failed', 'cancelled']),
  draft: generatedBoardSchema.optional(),
  pictures: z.array(picture),
  clips: z.array(clip),
  calls: z.array(call),
  errors: z.array(z.string()),
  instructions: z.object({ draft: z.string(), matching: z.string() }),
});
export type RunResult = z.infer<typeof resultSchema>;
export type Tile = GeneratedBoard['tiles'][number];
export type RunSummary = Pick<RunResult, 'id' | 'mode' | 'state' | 'started'> & { name: string; stage: RunSpec['stage'] };
export const configName = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,63}$/, 'Use letters, numbers, spaces, hyphens or underscores.')
  .refine(name => name !== 'default', 'The default name is reserved for product settings.');

/** Resolve the exact preparation and batch matching prompts for a particular turn, including clarification answers. */
export function instructions(config: GenerationConfig, request: ProposalRequest) {
  const prompts = compilePrompts(config.prompts);
  const format = isInitialDraft(request) ? config.draftFormat : 'full';
  return {
    draft: prompts.draftInstructions(
      genericConcepts.map(concept => concept.id),
      format,
    ),
    matching: prompts.batchInstructions,
  };
}

/** Include neighboring concepts and emoji since duplicate or ambiguous neighbors change picture selection. */
export function pictureInputs(config: GenerationConfig, draft: GeneratedBoard, index: number) {
  const { pictures, preparation } = config.prompts;
  const t = draft.tiles[index];
  return JSON.stringify([
    config.match,
    config.validation,
    config.image,
    pictures.visualRules,
    pictures.selection,
    pictures.generation,
    pictures.color,
    preparation.matching,
    preparation.batch,
    draft.picturePolicy,
    t?.existingId,
    t?.label,
    t?.pictureOptions,
    t?.pictureConcept,
    t?.replacePicture,
    draft.tiles.map(tile => [tile.emoji, tile.pictureConcept?.description, tile.pictureConcept?.features]),
  ]);
}

/** Return the synthesis parameters that must match before reusing a normalized text/language pair. */
export function speechInputs(config: GenerationConfig) {
  return JSON.stringify([config.speech, config.prompts.speech]);
}

/** Collect paired differences, preserving exact whitespace and visible removed fields. */
export function differences(before: unknown, after: unknown, key = ''): { key: string; before: unknown; after: unknown }[] {
  if (Object.is(before, after)) return [];
  if (before && after && typeof before === 'object' && typeof after === 'object') {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(field =>
      differences(Reflect.get(before, field), Reflect.get(after, field), key ? key + '.' + field : field),
    );
  }
  return [{ key, before, after }];
}

/** Preview the base words during incomplete language edits. Only valid tags may reach core playback and tileSource. */
export function spoken(tile: Tile, language?: string) {
  if (
    !language ||
    !languageSchema.safeParse(language).success ||
    !languageSchema.safeParse(tile.language).success ||
    tile.translations?.some(t => !languageSchema.safeParse(t.language).success)
  ) return tile;
  return tileInLanguage(
    {
      ...tile,
      id: 'preview',
      illustration: { kind: 'emoji', emoji: tile.emoji },
      translations: tile.translations?.map(v => ({ ...v, source: tileSource(tile) })),
    },
    language,
  );
}

/** Deduplicate spoken variants before estimating or starting synthesis. */
export function speechPlan(draft: GeneratedBoard, indices: number[], language?: string) {
  const inputs = new Map<string, z.infer<typeof speechInputSchema>>();
  for (const i of indices) {
    const tile = draft.tiles[i];
    for (const tag of language ? [language] : [undefined, ...(draft.playLanguages ?? [])]) {
      const value = spoken(tile, tag);
      const input = speechInputSchema.parse({ text: value.speech, language: value.language });
      inputs.set(JSON.stringify(input), input);
    }
  }
  return [...inputs.values()];
}
