/** @file Edits requests and generation settings and previews effective board, speech and canonical image prompts. */
import { useEffect, useRef, useState } from 'react';
import { defaultPicturePolicy, type PicturePolicy } from '@little-say/core';
import { compilePrompts, isInitialDraft } from '../../../apps/server/src/prompts';
import { canonicalPictureConcept, genericConcept } from '../../../apps/server/src/generic-concepts';
import {
  configSchema,
  differences,
  instructions,
  spoken,
  type RunSpec,
  type GenerationConfig,
  type GenerationScenario,
  type Tile,
} from '../contracts';
import { sections, type Part, type Settings } from './workspace';
import { ModelFields } from './Models';
import { Changes, Field, Icon, ListInput, download, type History, type Setup } from './shared';

type ContextProps = {
  setup: Setup;
  value: GenerationScenario;
  change: (value: GenerationScenario) => void;
  load: (value: GenerationScenario) => void;
};

/** Start without any sample content. Keep language and picture preferences across new prompts. */
export function blankScenario(previous?: GenerationScenario): GenerationScenario {
  return {
    version: 1,
    name: 'New board',
    request: {
      board: null,
      prompt: '',
      languageProfile: previous?.request.languageProfile ?? { languages: ['en-US'], defaultLanguage: 'en-US' },
      picturePolicy: previous?.request.picturePolicy ?? defaultPicturePolicy,
    },
  };
}

/** Create a freeform request, or explicitly start an edit with both a source board and an editable example instruction. */
export function Prompt({ setup, value, change, load, allowEdits }: ContextProps & { allowEdits: boolean }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const { request } = value;
  const reset = (next: GenerationScenario) => {
    load(next);
    input.current?.focus();
  };
  const edit = (id: string) => {
    const board = setup.samples.find(b => b.id === id);
    if (!board) return;
    const next = blankScenario(value);
    reset({
      ...next,
      name: 'Edit ' + board.title,
      request: {
        ...next.request,
        board,
        prompt: 'Replace “' + board.tiles[0].label + '” with a related new word. Keep the other tiles unchanged.',
      },
    });
  };
  return (
    <>
      <div className="row between">
        <h1>
          <label htmlFor="prompt">{request.board ? 'Edit request' : 'Board prompt'}</label>
        </h1>
        <div className="row">
          {allowEdits && !request.board && setup.samples.length > 0 && (
            <button className="link" onClick={() => edit(setup.samples[0].id)}>
              <Icon name="edit" />
              Edit existing board
            </button>
          )}
          <button className="link" onClick={() => reset(blankScenario(value))}>
            <Icon name="refresh" />
            New prompt
          </button>
        </div>
      </div>
      {request.board && (
        <div className="editContext">
          <select aria-label="Board to edit" value={request.board.id} onChange={e => edit(e.target.value)}>
            {!setup.samples.some(b => b.id === request.board?.id) && (
              <option value={request.board.id}>{request.board.title}</option>
            )}
            {setup.samples.map(b => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
          <p>{request.board.tiles.map(t => t.label).join(' · ')}</p>
        </div>
      )}
      <textarea
        ref={input}
        id="prompt"
        autoFocus
        rows={value.fixed ? 2 : 3}
        placeholder="Describe the board you want to create…"
        value={request.prompt}
        onChange={e => {
          const prompt = e.target.value;
          const name = prompt.trim().replace(/\s+/g, ' ').slice(0, 100) || 'New board';
          change({ ...value, name, request: { ...request, prompt } });
        }}
      />
      {!!request.conversation?.history.length && (
        <details>
          <summary>Conversation · {request.conversation.history.length} previous turns</summary>
          {request.conversation.history.map((turn, i) => (
            <div className="turn" key={i}>
              <b>{turn.prompt}</b>
              <p>{turn.reply}</p>
            </div>
          ))}
          <button onClick={() => change({ ...value, request: { ...request, conversation: undefined } })}>Clear history</button>
        </details>
      )}
    </>
  );
}

/** Edit the language profile for new boards or the picture policy used by the selected board. */
export function Preferences({ value, change, stage }: Pick<ContextProps, 'value' | 'change'> & { stage: RunSpec['stage'] }) {
  const { request } = value;
  const profile = request.languageProfile ?? { languages: ['en-US'], defaultLanguage: 'en-US' };
  const policy = (stage === 'pictures' && value.fixed?.picturePolicy) || request.picturePolicy || defaultPicturePolicy;
  return (
    <>
      {stage !== 'pictures' && !request.board && (
        <Field label="Languages · default first">
          <ListInput
            values={profile.languages}
            change={languages =>
              change({ ...value, request: { ...request, languageProfile: { languages, defaultLanguage: languages[0] ?? '' } } })
            }
          />
        </Field>
      )}
      <Field label="Picture source">
        <select
          value={policy.mode}
          onChange={e => {
            const picturePolicy = { ...policy, mode: e.target.value as PicturePolicy['mode'] };
            change({
              ...value,
              request: { ...request, picturePolicy },
              fixed: stage === 'pictures' && value.fixed ? { ...value.fixed, picturePolicy } : value.fixed,
            });
          }}
        >
          <option value="auto">Automatic</option>
          <option value="library">Library only</option>
          <option value="generated">Generated</option>
          <option value="emoji">Emoji only</option>
        </select>
      </Field>
    </>
  );
}

type ConfigProps = {
  settings: Settings;
  request: GenerationScenario['request'];
  setup: Setup;
  change: (config: GenerationConfig) => void;
  tile?: Tile;
  stage: RunSpec['stage'];
  language: string;
  history: History;
  save: (name: string) => void;
  error: (text: string) => void;
};

/** Keep the active protocol's editor open and allow refinement instructions to be tuned before the next turn. */
export function Configuration({
  settings,
  stage,
  request,
  language,
  change,
  setup,
  tile,
  history,
  save,
  error,
}: ConfigProps) {
  const config = settings.editing;
  const [section, setSection] = useState<Part>('tiles');
  const [fragments, setFragments] = useState<Partial<Record<Part, string>>>({});
  const [preview, setPreview] = useState(false);
  useEffect(() => setPreview(false), [stage]);
  const [name, setName] = useState('');
  const base = setup.config;
  const part = stage === 'all' ? section : stage;
  const initial = isInitialDraft(request);
  const compact = initial && config.draftFormat === 'compact';
  const fields = Object.entries(sections[part].fields).filter(([id]) => id !== 'preparation.compact' || compact);
  const field = fields.find(([id]) => id === fragments[part])?.[0] ?? fields[0][0];
  const editingFull = part === 'tiles' && field !== 'preparation.compact';
  const [group, key] = field.split('.');
  const category = group as keyof GenerationConfig['prompts'];
  const current: Record<string, string> = config.prompts[category];
  const original: Record<string, string> = base.prompts[category];
  const set = (text: string) => change({ ...config, prompts: { ...config.prompts, [category]: { ...current, [key]: text } } });
  const available = !settings.errors[part];
  const prompts = available && preview ? compilePrompts(settings.ready.prompts) : undefined;
  const concept = tile?.pictureConcept;
  const known = concept && genericConcept(concept, tile.pictureOptions?.instruction);
  const assembled = !prompts
    ? ''
    : part === 'tiles'
      ? instructions(editingFull ? { ...settings.ready, draftFormat: 'full' } : settings.ready, request).draft
      : part === 'pictures'
        ? prompts.batchInstructions
        : part === 'speech'
          ? prompts.speechInstructions(tile ? spoken(tile, language).language : 'en-US')
          : concept
            ? prompts.pictureGenerationPrompt(
                tile.pictureOptions?.instruction
                  ? { ...concept, features: [...concept.features, 'Picture requirement: ' + tile.pictureOptions.instruction] }
                  : known ? canonicalPictureConcept(known) : concept,
              )
            : 'Choose a tile to preview the image prompt.';
  return (
    <>
      {stage === 'all' && (
        <div className="tabs parts">
          {(Object.keys(sections) as Part[]).map(id => (
            <button
              key={id}
              aria-pressed={part === id}
              onClick={() => {
                setSection(id);
                setPreview(false);
              }}
            >
              {sections[id].name}
            </button>
          ))}
        </div>
      )}
      {sections[part].settings.map(slot => (
        <ModelFields key={slot} slot={slot} config={config} defaults={base} saved={history.configs} change={change} />
      ))}
      {part === 'tiles' && initial && (
        <Field label="New board format">
          <select
            value={config.draftFormat}
            onChange={e => {
              change({ ...config, draftFormat: e.target.value as GenerationConfig['draftFormat'] });
              setFragments({ ...fragments, tiles: undefined });
              setPreview(false);
            }}
          >
            <option value="compact">Compact</option>
            <option value="full">Full</option>
          </select>
        </Field>
      )}
      <div className="instructionEditor">
        <div className="row between">
          <h3>
            {part === 'tiles'
              ? !editingFull
                ? 'New board prompt'
                : !initial || compact
                  ? 'Refinement prompt'
                  : 'Full board prompt'
              : part === 'speech'
                ? 'Speech instructions'
                : 'System prompt'}
          </h3>
          <button className="link" disabled={current[key] === original[key]} onClick={() => set(original[key])}>
            Reset prompt
          </button>
        </div>
        {editingFull && compact && <small>Used for follow-ups and edits. Select New board to change the initial prompt.</small>}
        {fields.length > 1 && (
          <div className="fragments">
            {fields.map(([id, label]) => (
              <button
                key={id}
                aria-pressed={id === field}
                onClick={() => {
                  setFragments({ ...fragments, [part]: id });
                  setPreview(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {preview && available ? (
          <pre className="expanded">{assembled}</pre>
        ) : (
          <textarea
            key={field}
            spellCheck={false}
            className="code"
            aria-label={field}
            value={current[key]}
            onChange={e => set(e.target.value)}
          />
        )}
        <div className="row between">
          <small>{preview && available ? 'Assembled prompt' : field}</small>
          <button className="link" disabled={!available} aria-pressed={preview && available} onClick={() => setPreview(!preview)}>
            {preview && available ? 'Back to editor' : 'Preview prompt'}
          </button>
        </div>
        {settings.errors[part] && <p role="alert">{settings.errors[part]}</p>}
      </div>
      <Changes title="Changes from defaults" before={base} after={config} />
      <details className="presets">
        <summary>Save, load &amp; export settings</summary>
        <div className="row">
          <button onClick={() => change(base)}>
            <Icon name="refresh" />
            Reset all
          </button>
          <button onClick={() => download('little-lab-config', config)}>
            <Icon name="export" />
            Export
          </button>
          <button onClick={() => download('prompt-changes', differences(base, config))}>Diff</button>
        </div>
        <Field label="Named configuration">
          <div className="row">
            <input placeholder="Name this configuration" value={name} onChange={e => setName(e.target.value)} />
            <button disabled={!name || !!Object.keys(settings.errors).length} onClick={() => save(name)}>
              <Icon name="save" />
              Save
            </button>
          </div>
        </Field>
        <Field label="Load preset">
          <select
            value=""
            onChange={e => {
              const selected = history.configs.find(c => c.name === e.target.value);
              if (selected) {
                change(selected.config);
                setName(selected.name);
              }
            }}
          >
            <option value="">Choose a saved configuration</option>
            {history.configs.map(c => (
              <option key={c.name}>{c.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Import configuration">
          <input
            type="file"
            accept=".json"
            onChange={async e => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                change(configSchema.parse(JSON.parse(await file.text())));
              } catch {
                error('Invalid configuration file.');
              }
            }}
          />
        </Field>
      </details>
    </>
  );
}
