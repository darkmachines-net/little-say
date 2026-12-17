/** @file Matches pixels with per-card candidate IDs and keeps analysis, validation and generation settings private to each provider. */

import { productPrompts } from '../prompts';
import { generationSettings } from '../generation-settings';
import OpenAI from 'openai';
import { openAICredential } from '../openai-auth';
import { zodTextFormat } from 'openai/helpers/zod';
import { z } from 'zod';
import { pictureAnalysisSchema, type PictureAnalysisRequest, type PictureConcept } from '@little-say/core';

export interface PictureCandidate { id: string; name: string; bytes: Buffer; }
export interface PictureMetric { operation: 'analyze' | 'select' | 'generate' | 'review' | 'selectBatch' | 'validate'; milliseconds: number; inputTokens: number; outputTokens: number; }
export interface PictureProvider {
  model: string;
  /** Describe requested meanings in English for search while preserving language-independent distinctions. */
  analyze(request: PictureAnalysisRequest): Promise<z.infer<typeof pictureAnalysisSchema>>;
  /** Inspect actual candidate pixels with caller cancellation; null means no suitable picture. */
  select(concept: PictureConcept, candidates: PictureCandidate[], neighbors: string[], signal: AbortSignal): Promise<string | null>;
  /** Generate one picture from the color illustration brief; the caller owns cancellation and result validation. */
  generate(concept: PictureConcept, signal: AbortSignal): Promise<Buffer>;
  /** Inspect a board's actual downloaded images and report cards that are inaccurate or visually ambiguous. */
  review(cards: (PictureCandidate & { concept: PictureConcept })[]): Promise<string[]>;
  /** Select uncertain library candidates together; results must name only supplied card/candidate IDs. */
  selectBatch?(cards: { id: string; concept: PictureConcept; candidates: PictureCandidate[] }[], neighbors: string[], signal: AbortSignal): Promise<{ id: string; candidate: string | null }[]>;
  /** Validate one new image once with the lightweight matcher before it can be shared. */
  validate?(concept: PictureConcept, candidate: PictureCandidate, neighbors: string[], signal: AbortSignal): Promise<boolean>;
}
const selectionSchema = z.object({ id: z.string().nullable() });
const reviewSchema = z.object({ rejected: z.array(z.string()) });
const batchSchema = z.object({ selections: z.array(z.object({ id: z.string(), candidate: z.string().nullable() })) });
const image = (bytes: Buffer): OpenAI.Responses.ResponseInputImage => ({ type: 'input_image', image_url: `data:image/png;base64,${bytes.toString('base64')}`, detail: 'auto' });

// The same artwork can be offered to multiple cards. Only a card's own aliases may select it.
function scopeCandidates(card: string, candidates: PictureCandidate[]) {
  return new Map(candidates.map((candidate, index) => [`${card}-${index + 1}`, candidate]));
}

function originalId(scope: Map<string, PictureCandidate>, alias: string | null) {
  if (alias === null) return null;
  const candidate = scope.get(alias);
  if (!candidate) throw new Error('Invalid picture selection.');
  return candidate.id;
}

/**
 * Build the image provider when backend credentials are configured; disable generation separately through server
 * configuration. Single and batch matching share the same model, reasoning and card-scoped IDs.
 * OPENAI_IMAGE_QUALITY defaults to medium; low is an explicit option for comparative evaluation.
 * Prompt, batch matching and generated-image validation overrides are scoped to this provider instance.
 */
export function openAIPictureProvider(env: NodeJS.ProcessEnv, metric?: (event: PictureMetric) => void,
  prompts = productPrompts, matching = generationSettings(env).match, validation = matching): PictureProvider | undefined {
  const apiKey = openAICredential(env);
  if (!apiKey) return undefined;
  const client = new OpenAI({ apiKey, timeout: 180000, maxRetries: 0 });
  // Synchronous endpoints must return before the app's 60-second request deadline.
  const synchronousTimeout = 50000;
  const settings = generationSettings(env);
  const { picturePrompts, pictureSelectionInstructions, pictureReviewInstructions, pictureGenerationPrompt } = prompts;
  const { model, quality } = settings.image;
  const inference = ({ model, effort }: typeof matching) => ({
    model, reasoning: { effort: effort as 'none' | 'low' | 'medium' | 'high' },
  });
  const board = inference(settings.refine);
  const selection = inference(matching);
  const match = (options: typeof matching, operation: 'selectBatch' | 'validate'): NonNullable<PictureProvider['selectBatch']> => {
    const parameters = inference(options);
    return async (cards, neighbors, signal) => {
      if (!cards.length) return [];
      const started = Date.now();
      const content: OpenAI.Responses.ResponseInputContent[] = [{ type: 'input_text', text: JSON.stringify({ neighbors }) }];
      const scopes = cards.map((card, index) => {
        const id = String(index + 1);
        const candidates = scopeCandidates(id, card.candidates);
        content.push({ type: 'input_text', text: JSON.stringify({ id, concept: card.concept }) });
        for (const [alias, candidate] of candidates) {
          content.push({ type: 'input_text', text: JSON.stringify({ card: id, candidate: alias, name: candidate.name }) }, image(candidate.bytes));
        }
        return { id, original: card.id, candidates };
      });
      const response = await client.responses.parse({ ...parameters, store: false, max_output_tokens: 2000,
        input: [{ role: 'system', content: prompts.batchInstructions }, { role: 'user', content }], text: { format: zodTextFormat(batchSchema, 'picture_selections') },
      }, { signal, timeout: synchronousTimeout });
      metric?.({ operation, milliseconds: Date.now() - started, inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 });
      const result = response.output_parsed?.selections;
      if (response.status !== 'completed' || !result || result.length !== cards.length) throw new Error('Invalid picture selections.');
      const choices = new Map(result.map(item => [item.id, item.candidate]));
      return scopes.map(({ id, original, candidates }) => {
        const alias = choices.get(id);
        if (alias === undefined) throw new Error('Missing picture selection.');
        return { id: original, candidate: originalId(candidates, alias) };
      });
    };
  };
  const validateBatch = match(validation, 'validate');
  return {
    model,
    selectBatch: match(matching, 'selectBatch'),
    async validate(concept, candidate, neighbors, signal) {
      const selected = await validateBatch([{ id: 'new', concept, candidates: [candidate] }], neighbors, signal);
      return selected[0]?.candidate === candidate.id;
    },
    async analyze(request) {
      const started = Date.now();
      const response = await client.responses.parse({ ...board, store: false, max_output_tokens: 7000,
          input: [{ role: 'system', content: picturePrompts.analysis }, { role: 'user', content: JSON.stringify(request) }],
        text: { format: zodTextFormat(pictureAnalysisSchema, 'picture_concepts') },
      }, { timeout: synchronousTimeout });
      const result = response.output_parsed;
      metric?.({ operation: 'analyze', milliseconds: Date.now() - started, inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 });
      if (!result || response.status !== 'completed' || result.tiles.length !== request.tiles.length || new Set(result.tiles.map(tile => tile.id)).size !== result.tiles.length || result.tiles.some(tile => !request.tiles.some(input => input.id === tile.id))) throw new Error('Incomplete picture descriptions.');
      return result;
    },
    async select(concept, candidates, neighbors, signal) {
      if (!candidates.length) return null;
      const started = Date.now();
      const content: OpenAI.Responses.ResponseInputContent[] = [{ type: 'input_text', text: JSON.stringify({ concept, neighbors }) }];
      const scope = scopeCandidates('1', candidates);
      for (const [id, candidate] of scope) content.push({ type: 'input_text', text: JSON.stringify({ id, name: candidate.name }) }, image(candidate.bytes));
      const result = await client.responses.parse({ ...selection, store: false, max_output_tokens: 300, input: [{ role: 'system', content: pictureSelectionInstructions }, { role: 'user', content }], text: { format: zodTextFormat(selectionSchema, 'picture_selection') } }, { signal });
      metric?.({ operation: 'select', milliseconds: Date.now() - started, inputTokens: result.usage?.input_tokens ?? 0, outputTokens: result.usage?.output_tokens ?? 0 });
      if (result.status !== 'completed' || !result.output_parsed) throw new Error('Invalid picture selection.');
      return originalId(scope, result.output_parsed.id);
    },
    async generate(concept, signal) {
      const started = Date.now();
      const response = await client.images.generate({ model, n: 1, size: '1024x1024', quality, background: 'transparent', output_format: 'png', moderation: 'auto', prompt: pictureGenerationPrompt(concept) }, { signal });
      const encoded = response.data?.[0]?.b64_json;
      metric?.({ operation: 'generate', milliseconds: Date.now() - started, inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 });
      if (!encoded || encoded.length > 12 * 1024 * 1024) throw new Error('No usable image was returned.');
      return Buffer.from(encoded, 'base64');
    },
    async review(cards) {
      if (!cards.length) return [];
      const started = Date.now();
      const content: OpenAI.Responses.ResponseInputContent[] = [];
      for (const card of cards) content.push({ type: 'input_text', text: JSON.stringify({ id: card.id, concept: card.concept }) }, image(card.bytes));
      const result = await client.responses.parse({ ...board, store: false, max_output_tokens: 1000, input: [{ role: 'system', content: pictureReviewInstructions }, { role: 'user', content }], text: { format: zodTextFormat(reviewSchema, 'picture_review') } }, { timeout: synchronousTimeout });
      if (!result.output_parsed || result.status !== 'completed' || result.output_parsed.rejected.some(id => !cards.some(card => card.id === id))) throw new Error('Picture review unavailable.');
      metric?.({ operation: 'review', milliseconds: Date.now() - started, inputTokens: result.usage?.input_tokens ?? 0, outputTokens: result.usage?.output_tokens ?? 0 });
      return result.output_parsed.rejected;
    },
  };
}
