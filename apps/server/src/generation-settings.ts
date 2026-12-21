/** @file Shares Luna generation defaults and explicit deployment overrides between the server and Little Lab. */

const defaultModel = 'gpt-6-luna';

/** Capture only the public inference settings for one provider instance. */
export function generationSettings(env: NodeJS.ProcessEnv) {
  return {
    draft: { model: env.OPENAI_DRAFT_MODEL || defaultModel, effort: env.OPENAI_DRAFT_REASONING_EFFORT || 'low' },
    refine: { model: env.OPENAI_BOARD_MODEL || defaultModel, effort: env.OPENAI_REASONING_EFFORT || 'low' },
    match: { model: env.OPENAI_PICTURE_MATCH_MODEL || defaultModel, effort: env.OPENAI_PICTURE_MATCH_REASONING_EFFORT || 'low' },
    image: { model: env.OPENAI_IMAGE_MODEL || 'gpt-image-2.5-flare', quality: env.OPENAI_IMAGE_QUALITY === 'low' ? 'low' as const : 'medium' as const },
    speech: { model: env.OPENAI_SPEECH_MODEL || 'gpt-realtime-2.1-mini', voice: env.OPENAI_SPEECH_VOICE || 'marin' },
  };
}
