/** @file Offers stage-specific models and Realtime voices while preserving saved and custom identifiers. */
import { useState } from 'react';
import { efforts, type GenerationConfig } from '../contracts';
import { Field, type History } from './shared';

type Choice = { id: string; name: string; requiresReasoning?: boolean };

// Keep this shortlist local so browsing the playground never needs a provider request.
// Check model IDs and reasoning support against https://developers.openai.com/api/docs/models.
const text: Choice[] = [
  { id: 'gpt-6-luna', name: 'GPT-6 Luna' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', requiresReasoning: true },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', requiresReasoning: true },
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', requiresReasoning: true },
];
const images: Choice[] = [
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare' },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst' },
  { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare' },
  { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst' },
];
const realtime: Choice[] = [
  { id: 'gpt-realtime-2.1-mini', name: 'GPT Realtime 2.1 Mini' },
  { id: 'gpt-realtime-2.1', name: 'GPT Realtime 2.1' },
];
// Realtime has a different voice catalog from the text-to-speech endpoint.
const voices: Choice[] = ['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'marin', 'sage', 'shimmer', 'verse'].map(id => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
}));
const slots = {
  draft: { label: 'Initial draft', choices: text },
  refine: { label: 'Refinement', choices: text },
  match: { label: 'Matching', choices: text },
  validation: { label: 'Validation', choices: text },
  image: { label: 'Image', choices: images },
  speech: { label: 'Realtime', choices: realtime },
};

function IdentifierPicker({
  label,
  kind,
  value,
  choices,
  extraIds,
  change,
}: {
  label: string;
  kind: 'model' | 'voice';
  value: string;
  choices: Choice[];
  extraIds: string[];
  change: (id: string) => void;
}) {
  const [custom, setCustom] = useState<string>();
  const manual = custom === value || !value;
  const options = new Map(choices.map(choice => [choice.id, choice]));
  for (const id of [...extraIds, value]) {
    if (id && !options.has(id)) options.set(id, { id, name: id });
  }
  return (
    <>
      <Field label={label}>
        <select
          title={value}
          value={manual ? '' : value}
          onChange={e => {
            const id = e.target.value;
            setCustom(id ? undefined : value);
            if (id) change(id);
          }}
        >
          {[...options.values()].map(({ id, name }) => (
            <option key={id} value={id} title={id}>
              {name}
            </option>
          ))}
          <option value="">Custom {kind}…</option>
        </select>
      </Field>
      {manual && (
        <div className="customId">
          <Field label={label + ' ID'}>
            <input
              autoFocus
              spellCheck={false}
              value={value}
              onFocus={e => e.target.select()}
              onChange={e => {
                setCustom(e.target.value);
                change(e.target.value);
              }}
            />
          </Field>
        </div>
      )}
    </>
  );
}

type Props = {
  slot: keyof typeof slots;
  config: GenerationConfig;
  defaults: GenerationConfig;
  saved: History['configs'];
  change: (config: GenerationConfig) => void;
};

/** Store model and voice IDs in the run config and adjust reasoning when a model requires it. */
export function ModelFields({ slot, config, defaults, saved, change }: Props) {
  const { label, choices } = slots[slot];
  const settings = config[slot];
  const requiresReasoning = (model: string) => choices.find(choice => choice.id === model)?.requiresReasoning;
  const update = (fields: Partial<typeof settings>) => change({ ...config, [slot]: { ...settings, ...fields } });
  const choose = (model: string) => {
    const needsEffort = 'effort' in settings && settings.effort === 'none' && requiresReasoning(model);
    update(needsEffort ? { model, effort: 'low' } : { model });
  };
  return (
    <div className="pair model">
      <IdentifierPicker
        label={label + ' model'}
        kind="model"
        value={settings.model}
        choices={choices}
        extraIds={[defaults[slot].model, ...saved.map(entry => entry.config[slot].model)]}
        change={choose}
      />
      {'effort' in settings && (
        <Field label="Reasoning">
          <select
            aria-label={label + ' reasoning'}
            value={settings.effort}
            onChange={e => update({ effort: e.target.value as typeof settings.effort })}
          >
            {efforts.map(e => (
              <option key={e} disabled={e === 'none' && requiresReasoning(settings.model)}>
                {e}
              </option>
            ))}
          </select>
        </Field>
      )}
      {'quality' in settings && (
        <Field label="Quality">
          <select value={settings.quality} onChange={e => update({ quality: e.target.value as typeof settings.quality })}>
            <option>low</option>
            <option>medium</option>
          </select>
        </Field>
      )}
      {'voice' in settings && (
        <IdentifierPicker
          label="Voice"
          kind="voice"
          value={settings.voice}
          choices={voices}
          extraIds={[defaults.speech.voice, ...saved.map(entry => entry.config.speech.voice)]}
          change={voice => update({ voice })}
        />
      )}
    </div>
  );
}
