/** @file Assembles product and saved experiment prompts from static resources without loading board or emoji logic. */

import board from '../../../prompts/server/board.json' with { type: 'json' };
import pictures from '../../../prompts/server/pictures.json' with { type: 'json' };
import speech from '../../../prompts/server/speech.json' with { type: 'json' };
import preparation from '../../../prompts/server/preparation.json' with { type: 'json' };
import reviewed from './pictures/data/reviewed-concepts.json' with { type: 'json' };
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

// Older experiments explicitly requested catalog keys. Keep their substitution literal and validate
// unknown fields, while leaving the product prompts independent of the available artwork.
function draftFragment(text: string, name: string) {
  if (!text.includes('{{')) return text;
  return loadPromptTemplate(text, ['concepts'], name)({ concepts: reviewed.map(item => item.id).join(', ') });
}

/** Validate the resources and capture the prompt text, resolving any explicit catalog reference once. */
export function compilePrompts(resources: PromptResources) {
  const boardPrompts = loadPromptResource(resources.board, ['instructions', 'pictures', 'translation'], 'server/board');
  const picturePrompts = loadPromptResource(resources.pictures, ['visualRules', 'analysis', 'selection', 'review', 'color', 'generation'], 'server/pictures');
  const preparationPrompts = loadPromptResource(resources.preparation, ['compact', 'draft', 'concepts', 'templates', 'matching', 'batch'], 'server/preparation');
  const compact = draftFragment(preparationPrompts.compact, 'server/preparation.compact');
  const concepts = draftFragment(preparationPrompts.concepts, 'server/preparation.concepts');
  const speechPrompts = loadPromptResource(resources.speech, ['instructions'], 'server/speech');
  const pictureSelectionInstructions = loadPromptTemplate(picturePrompts.selection, ['visualRules'], 'server/pictures.selection')({ visualRules: picturePrompts.visualRules });
  const pictureReviewInstructions = loadPromptTemplate(picturePrompts.review, ['visualRules'], 'server/pictures.review')({ visualRules: picturePrompts.visualRules });
  const generation = loadPromptTemplate(picturePrompts.generation, ['look', 'concept'], 'server/pictures.generation');
  const speechText = loadPromptTemplate(speechPrompts.instructions, ['language'], 'server/speech.instructions');
  return Object.freeze({
    boardPrompts: Object.freeze(boardPrompts), picturePrompts: Object.freeze(picturePrompts),
    preparationPrompts: Object.freeze(preparationPrompts), pictureSelectionInstructions, pictureReviewInstructions,
    batchInstructions: pictureSelectionInstructions + preparationPrompts.matching + preparationPrompts.batch,
    /** Select the compiled instructions for this turn's response schema. */
    draftInstructions(format: DraftFormat) {
      if (format === 'compact') return compact;
      return boardPrompts.instructions + boardPrompts.pictures + '\n' + picturePrompts.analysis
        + preparationPrompts.draft + concepts + preparationPrompts.templates;
    },
    /** Serialize the concept as data, preserving any template-looking text inside it. */
    pictureGenerationPrompt(concept: PictureConcept) { return generation({ look: picturePrompts.color, concept: JSON.stringify(concept) }); },
    /** Insert the language tag exactly once. */
    speechInstructions(language: string) { return speechText({ language }); },
  });
}

export const productPrompts = compilePrompts(promptDefaults);
export const { boardPrompts, picturePrompts, preparationPrompts, pictureSelectionInstructions, pictureReviewInstructions,
  pictureGenerationPrompt, speechInstructions } = productPrompts;
