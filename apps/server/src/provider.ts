/**
 * @file Requests compact drafts, full edits and translations and retains picture choices across successive edits.
 */

import { defaultDraftFormat, isInitialDraft, productPrompts, type DraftFormat } from './prompts';
import { compactBoardSchema, fullBoardSchema, draftDefaults, expandInitialBoard, validatePreparedDraft } from './compact-board';
import { genericConcepts } from './generic-concepts';
import { generationSettings } from './generation-settings';
import { draftFailure, draftRequestId, DraftResponseError, type DraftMetric } from './draft-diagnostics';
import OpenAI from 'openai';
import { openAICredential } from './openai-auth';
import { type z } from 'zod';
import { zodTextFormat } from 'openai/helpers/zod';
import { aiPreparedBoardSchema, generatedTranslationsSchema, validateGeneratedBoard, type GeneratedBoard, type ProposalRequest, type TranslationRequest, type GeneratedTranslations } from '@little-say/core';

export interface AiProvider {
  /** Produce words and concepts in one cancellable call using sanitized, server-owned templates. */
  prepare(request: ProposalRequest, templates: GeneratedBoard[], signal?: AbortSignal): Promise<GeneratedBoard>;
  /** Generate the requested tile-language pairs when translation is supported by the provider. */
  translate?(request: TranslationRequest): Promise<GeneratedTranslations>;
}

// Unsaved cards have no persistent ID. Only transfer their settings when the unchanged words
// and meaning uniquely identify one card on both sides of an edit, independently of order.
function priorUnsavedCard(tile: GeneratedBoard['tiles'][number], current: GeneratedBoard, prior?: GeneratedBoard | null) {
  if (!prior || tile.existingId !== null || !tile.pictureConcept) return;
  const same = (other: GeneratedBoard['tiles'][number]) => other.existingId === null &&
    other.language === tile.language && other.label === tile.label && other.speech === tile.speech &&
    other.pictureConcept?.description === tile.pictureConcept?.description;
  const matches = prior.tiles.filter(same);
  if (matches.length === 1 && current.tiles.filter(same).length === 1) return matches[0];
}

// Repeating the board source on ordinary cards would pin them when the parent later changes the board.
// Keep existing overrides and explicit replacements, even if they currently agree with the default.
function normalizePictureDraft(draft: z.infer<typeof aiPreparedBoardSchema>, request: ProposalRequest): GeneratedBoard {
  const prior = request.conversation?.draft;
  const creating = !request.board && !prior;
  return {
    ...draft,
    tiles: draft.tiles.map(({ pictureInstruction, pictureMode, replacePicture, ...tile }) => {
      const earlier = tile.existingId === null ? priorUnsavedCard(tile, draft, prior)
        : prior?.tiles.find(value => value.existingId === tile.existingId);
      const previous = earlier ?? request.board?.tiles.find(value => value.id === tile.existingId);
      // Every proposal is applied to the saved board. A later text-only edit must carry forward
      // an earlier replacement, or the original picture would silently come back on save.
      if (!replacePicture && previous?.pictureOptions) {
        const pictureOptions = { ...previous.pictureOptions };
        const pending = tile.existingId !== null && earlier?.replacePicture ? earlier : undefined;
        const concept = pending?.pictureConcept ? structuredClone(pending.pictureConcept) : tile.pictureConcept;
        return {
          ...tile,
          pictureOptions,
          emoji: pending?.emoji ?? tile.emoji,
          replacePicture: !!pending,
          pictureConcept: pictureOptions.instruction ? { ...concept, emojiAccurate: false } : concept,
        };
      }
      const inherited = (creating || previous) && pictureMode === draft.picturePolicy.mode && !replacePicture && !pictureInstruction;
      return {
        ...tile,
        replacePicture,
        pictureOptions: {
          locked: replacePicture && Boolean(pictureInstruction || pictureMode),
          instruction: pictureInstruction,
          ...(pictureMode && !inherited ? { mode: pictureMode } : {}),
        },
      };
    }),
  };
}

/**
 * Create the OpenAI-backed provider from server environment settings, or return null without usable
 * credential settings. Preparation metrics report bounded failure stages and token usage without request or
 * response content; transport and structured-output parsing are measured separately without retries.
 * Only initial preparations may use compact responses. A local comparison can opt into full responses.
 * The prompt snapshot and initial format are private to this client, never selected by a public request.
 */
export function openAIProvider(env: NodeJS.ProcessEnv, metric?: (event: DraftMetric) => void,
  prompts = productPrompts, initialFormat: DraftFormat = defaultDraftFormat): AiProvider | null {
  const apiKey = openAICredential(env);
  if (!apiKey) return null;
  const settings = generationSettings(env);
  const { boardPrompts } = prompts;
  const client = new OpenAI({ apiKey, timeout: 45000, maxRetries: 0 });
  return {
    /** Send compact language defaults once before the parent request. Full edits keep the unmodified profile for context. */
    async prepare(request, templates, signal) {
      const started = Date.now();
      const initial = isInitialDraft(request);
      const format = initial ? initialFormat : 'full';
      const { model, effort } = initial ? settings.draft : settings.refine;
      const { preparationId: _id, ...input } = request;
      const { languageProfile, ...compactInput } = input;
      const payload = format === 'compact'
        ? { defaultsUnlessOverridden: draftDefaults(languageProfile), templates, request: compactInput }
        : { request: input, templates };
      let stage = 'request';
      let usage: { inputTokens: number; outputTokens: number } | undefined;
      try {
        // Separate transport from local parsing so failed structured output is not mislabeled as an outage.
        const response = await client.responses.create({ model, reasoning: { effort: effort as 'none' | 'low' | 'medium' | 'high' }, store: false, max_output_tokens: 14000,
          input: [{ role: 'system', content: prompts.draftInstructions(genericConcepts.map(item => item.id), format) },
            { role: 'user', content: JSON.stringify(payload) }],
          text: { format: zodTextFormat(format === 'compact' ? compactBoardSchema : fullBoardSchema, 'prepared_soundboard') },
        }, { signal });
        usage = { inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 };
        stage = 'response';
        if (response.status !== 'completed') throw new DraftResponseError('incomplete');
        if (response.output.some(item => item.type === 'message' && item.content.some(content => content.type === 'refusal'))) throw new DraftResponseError('refusal');
        if (!response.output_text) throw new DraftResponseError('incomplete');
        stage = 'json'; const decoded: unknown = JSON.parse(response.output_text);
        stage = 'schema'; const draft = format === 'compact' ? expandInitialBoard(decoded, request) : validatePreparedDraft(decoded, request);
        stage = 'normalize';
        const result = validateGeneratedBoard(normalizePictureDraft(draft, request), request.board);
        metric?.({ operation: initial ? 'draft' : 'refine', milliseconds: Date.now() - started, ...usage, requestId: draftRequestId(request.preparationId), outcome: 'success' });
        return result;
      } catch (error) {
        metric?.({ operation: initial ? 'draft' : 'refine', milliseconds: Date.now() - started, ...usage, requestId: draftRequestId(request.preparationId), outcome: 'failure', stage, failure: draftFailure(error, signal?.aborted) });
        throw error;
      }
    },
    async translate(request) {
      const response = await client.responses.parse({
        model: settings.refine.model,
        reasoning: { effort: settings.refine.effort as 'low' | 'medium' | 'high' },
        store: false, max_output_tokens: 12000,
        input: [{ role: 'system', content: boardPrompts.translation }, { role: 'user', content: JSON.stringify(request) }],
        text: { format: zodTextFormat(generatedTranslationsSchema, 'translations') },
      });
      if (!response.output_parsed || response.status !== 'completed') throw new Error('Incomplete translations.');
      return response.output_parsed;
    },
  };
}
