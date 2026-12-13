/** @file Compiles immutable prompt snapshots and selects the same prepared-board protocol in production and Little Lab. */

import board from '../../../prompts/server/board.json' with { type: 'json' };
import pictures from '../../../prompts/server/pictures.json' with { type: 'json' };
import speech from '../../../prompts/server/speech.json' with { type: 'json' };
import preparation from '../../../prompts/server/preparation.json' with { type: 'json' };
import { loadPromptResource, loadPromptTemplate } from './prompt-resources';
import { type PictureConcept, type ProposalRequest } from '@little-say/core';

export const promptDefaults = { board, pictures, speech, preparation };
export type PromptResources = typeof promptDefaults;
export type DraftFormat = 'compact' | 'full';
export const defaultDraftFormat: DraftFormat = 'compact';

/** Mobile sends an empty conversation on its first turn. Any actual history or prior board requires full edit semantics. */
export function isInitialDraft(request: ProposalRequest) {
  return !request.board && !request.conversation?.draft && !request.conversation?.history.length;
}

/** Validate each resource and capture a private snapshot with literal, single-pass substitutions. */
export function compilePrompts(resources: PromptResources) {
  const boardPrompts = loadPromptResource(resources.board, ['instructions', 'pictures', 'translation'], 'server/board');
  const picturePrompts = loadPromptResource(resources.pictures, ['visualRules', 'analysis', 'selection', 'review', 'color', 'generation'], 'server/pictures');
  const preparationPrompts = loadPromptResource(resources.preparation, ['compact', 'draft', 'concepts', 'templates', 'matching', 'batch'], 'server/preparation');
  const compact = loadPromptTemplate(preparationPrompts.compact, ['concepts'], 'server/preparation.compact');
  const concepts = loadPromptTemplate(preparationPrompts.concepts, ['concepts'], 'server/preparation.concepts');
  const speechPrompts = loadPromptResource(resources.speech, ['instructions'], 'server/speech');
  const pictureSelectionInstructions = loadPromptTemplate(picturePrompts.selection, ['visualRules'], 'server/pictures.selection')({ visualRules: picturePrompts.visualRules });
  const pictureReviewInstructions = loadPromptTemplate(picturePrompts.review, ['visualRules'], 'server/pictures.review')({ visualRules: picturePrompts.visualRules });
  const generation = loadPromptTemplate(picturePrompts.generation, ['look', 'concept'], 'server/pictures.generation');
  const speechText = loadPromptTemplate(speechPrompts.instructions, ['language'], 'server/speech.instructions');
  return Object.freeze({
    boardPrompts: Object.freeze(boardPrompts), picturePrompts: Object.freeze(picturePrompts),
    preparationPrompts: Object.freeze(preparationPrompts), pictureSelectionInstructions, pictureReviewInstructions,
    batchInstructions: pictureSelectionInstructions + preparationPrompts.matching + preparationPrompts.batch,
    /** Only server-owned vocabulary is supplied here. GenericContent separately authorizes reuse. */
    preparationConceptInstructions(words: string[]) { return concepts({ concepts: words.join(', ') }); },
    /** Supply only the instructions for the response schema in use, with a single vocabulary substitution. */
    draftInstructions(words: string[], format: DraftFormat) {
      if (format === 'compact') return compact({ concepts: words.join(', ') });
      return boardPrompts.instructions + boardPrompts.pictures + '\n' + picturePrompts.analysis
        + preparationPrompts.draft + concepts({ concepts: words.join(', ') }) + preparationPrompts.templates;
    },
    /** Serialize the concept as data, preserving any template-looking text inside it. */
    pictureGenerationPrompt(concept: PictureConcept) { return generation({ look: picturePrompts.color, concept: JSON.stringify(concept) }); },
    /** Insert the language tag exactly once. */
    speechInstructions(language: string) { return speechText({ language }); },
  });
}

export const productPrompts = compilePrompts(promptDefaults);
export const { boardPrompts, picturePrompts, preparationPrompts, pictureSelectionInstructions, pictureReviewInstructions,
  preparationConceptInstructions, pictureGenerationPrompt, speechInstructions } = productPrompts;
