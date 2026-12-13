/** @file Binds isolated experiments to live or fixture providers and records call timings, usage and HTTP failures. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import sharp from 'sharp';
import { loadDevelopmentEnv, withDevelopmentApiKey } from '../dev-config';
import { openAIProvider, type AiProvider } from '../../apps/server/src/provider';
import { draftFailure } from '../../apps/server/src/draft-diagnostics';
import { openAIPictureProvider, type PictureProvider } from '../../apps/server/src/pictures/provider';
import { PictureJobs } from '../../apps/server/src/pictures/jobs';
import { openAISynthesis, pcmToWav, speechProfile } from '../../apps/server/src/synthesis';
import { compilePrompts } from '../../apps/server/src/prompts';
import { fixtureDraft } from './scenarios';
import { defaults, type RunResult } from './contracts';

const root = join(import.meta.dirname, '../..');

/** Resolve local credentials only for live runs. Offline fixtures ignore the development environment. */
export async function environment(live: boolean) {
  const env = live ? await withDevelopmentApiKey(await loadDevelopmentEnv(root)) : {};
  const key = env.AAC_OPENAI_KEY?.trim() || env.OPENAI_API_KEY?.trim();
  if (live && (!key || env.AAC_AI_ENABLED === 'false' || env.AAC_AI_FIXTURES === 'true')) {
    throw new Error('Live mode requires AAC_OPENAI_KEY or OPENAI_API_KEY, AAC_AI_ENABLED enabled and AAC_AI_FIXTURES disabled.');
  }
  let revision = 'unknown';
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  } catch {
    /* Source archives may not include a Git checkout. */
  }
  return { live, key, revision, images: env.AAC_IMAGE_GENERATION !== 'false', config: defaults(env) };
}
export type Runtime = Awaited<ReturnType<typeof environment>>;

class OfflinePictures extends PictureJobs {
  /** Block every external catalog download, even for user-edited search terms. */
  override async library(id: string) {
    if (!(await this.seed(id))) throw new Error('No bundled source.');
    return super.library(id);
  }
}

function tone(text: string) {
  const pcm = Buffer.alloc(24000);
  const frequency = 250 + createHash('sha256').update(text).digest()[0];
  for (let i = 0; i < 12000; i++)
    pcm.writeInt16LE(Math.round(4500 * Math.sin((i * frequency * Math.PI) / 12000) * Math.sin((i * Math.PI) / 12000)), i * 2);
  return pcmToWav(pcm);
}

/** Create fresh clients for a snapshot. Only allowlisted model options are copied into provider settings. */
export function providers(runtime: Runtime, result: RunResult, path: string, signal: AbortSignal) {
  const { config, scenario } = result.spec;
  const prompts = compilePrompts(config.prompts);
  const env = {
    AAC_OPENAI_KEY: runtime.key,
    OPENAI_DRAFT_MODEL: config.draft.model,
    OPENAI_DRAFT_REASONING_EFFORT: config.draft.effort,
    OPENAI_BOARD_MODEL: config.refine.model,
    OPENAI_REASONING_EFFORT: config.refine.effort,
    OPENAI_IMAGE_MODEL: config.image.model,
    OPENAI_IMAGE_QUALITY: config.image.quality,
    OPENAI_SPEECH_MODEL: config.speech.model,
    OPENAI_SPEECH_VOICE: config.speech.voice,
  };
  const model = (operation: string) =>
    operation === 'draft'
      ? config.draft.model
      : operation === 'refine'
        ? config.refine.model
        : operation === 'generate'
          ? config.image.model
          : operation === 'validate'
            ? config.validation.model
            : config.match.model;
  const boards: AiProvider = runtime.live
    ? openAIProvider(
        env,
        event => {
          result.calls.push({ ...event, model: model(event.operation), status: event.failure?.status });
        },
        prompts,
        config.draftFormat,
      )!
    : {
        async prepare() {
          return fixtureDraft(scenario);
        },
      };
  // Each image runs alongside other calls. Keep its provider usage paired even if a sibling fails.
  type Call = RunResult['calls'][number];
  const active = new AsyncLocalStorage<Call>();
  async function record<T>(operation: string, execute: () => Promise<T>) {
    if (!runtime.live) return execute();
    const call: Call = { model: model(operation), operation, milliseconds: 0, outcome: 'failure' };
    const start = Date.now();
    try {
      const value = await active.run(call, execute);
      call.outcome = 'success';
      return value;
    } catch (error) {
      call.status = draftFailure(error).status;
      throw error;
    } finally {
      call.milliseconds = Date.now() - start;
      result.calls.push(call);
    }
  }

  const pictures: PictureProvider = runtime.live
    ? openAIPictureProvider(
        env,
        event => {
          const call = active.getStore();
          if (call) {
            call.inputTokens = event.inputTokens;
            call.outputTokens = event.outputTokens;
          }
        },
        prompts,
        config.match,
        config.validation,
      )!
    : {
        model: 'fixture',
        async analyze() {
          throw new Error('Use combined preparation.');
        },
        async select(_concept, candidates) {
          return candidates[0]?.id ?? null;
        },
        async selectBatch(cards) {
          return cards.map(c => ({ id: c.id, candidate: c.candidates[0]?.id ?? null }));
        },
        async validate() {
          return true;
        },
        async review() {
          return [];
        },
        async generate(concept) {
          const fill = createHash('sha256')
            .update(JSON.stringify([concept, config.image, config.prompts.pictures.color]))
            .digest('hex')
            .slice(0, 6);
          return sharp(
            Buffer.from(
              `<svg width="256" height="256"><path fill="#${fill}" stroke="#203b35" stroke-width="8" d="M128 26 228 102 192 222 64 222 28 102Z"/><circle fill="white" cx="128" cy="135" r="41"/></svg>`,
            ),
          )
            .png()
            .toBuffer();
        },
      };
  const generate = pictures.generate;
  const validate = pictures.validate!;
  const select = pictures.selectBatch!;
  pictures.generate = (...args) => record('generate', () => generate(...args));
  pictures.validate = (...args) => record('validate', () => validate(...args));
  pictures.selectBatch = async (cards, neighbors, abort) => {
    if (!cards.length) return [];
    const choices = await record('selectBatch', () => select(cards, neighbors, abort));
    for (const card of cards) {
      const item = result.pictures.find(p => p.index === Number(card.id));
      if (item) {
        item.candidates = card.candidates.map(c => c.id);
        item.chosen = choices.find(c => c.id === card.id)?.candidate ?? null;
      }
    }
    return choices;
  };
  const profile = speechProfile(env);
  const synthesize = runtime.live
    ? openAISynthesis(env, profile, prompts, signal)!
    : async (input: { text: string; language: string }) => tone(JSON.stringify([input, config.speech]));
  const jobs = new (runtime.live ? PictureJobs : OfflinePictures)(join(path, 'media'), pictures, runtime.images);
  return { boards, jobs, profile, synthesize, prompts };
}
