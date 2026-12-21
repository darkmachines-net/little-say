/** @file Shows playable grids, policy-aware sample artwork, forced image provenance and paired tile inspection. */
import type { Stage } from './workspace';
import { useEffect, useRef, useState } from 'react';
import { gridLayout } from '@little-say/core/boardLayout';
import { speechInputSchema, type GeneratedBoard, type PicturePolicy } from '@little-say/core';
import { genericConcept } from '../../../apps/server/src/generic-concepts';
import { pictureInputs, speechInputs, spoken, type GenerationConfig, type RunResult, type Tile } from '../contracts';
import { Field, Icon, ListInput, type Setup } from './shared';

type Preview = {
  setup: Setup;
  draft: GeneratedBoard;
  result?: RunResult;
  config: GenerationConfig;
  index: number;
  language?: string;
};

function media(props: Preview, index: number) {
  const { draft, result, config, setup, language } = props;
  const tile = draft.tiles[index];
  const item = result?.pictures.find(p => p.index === index);
  const picture = item?.picture;
  const stale =
    item && result?.draft && pictureInputs(result.spec.config, result.draft, index) !== pictureInputs(config, draft, index);
  const mode = tile.pictureOptions?.mode ?? draft.picturePolicy?.mode ?? 'auto';
  const example =
    !result &&
    (mode === 'auto' || mode === 'library') &&
    tile.pictureConcept &&
    genericConcept(tile.pictureConcept, tile.pictureOptions?.instruction)?.source;
  const art =
    picture && picture.kind !== 'unresolved'
      ? '/api/media/' + result?.id + '/' + picture.assetId + '.png'
      : example && setup.artwork[example]
        ? '/api/sample/' + example
        : undefined;
  const provenance = picture?.kind === 'library' ? picture.provenance : example ? setup.artwork[example] : undefined;
  const words = spoken(tile, language);
  const input = speechInputSchema.safeParse({ text: words.speech, language: words.language }).data;
  const clip = result?.clips.find(c => c.text === input?.text && c.language === input?.language);
  const oldWords = result?.draft?.tiles[index] && spoken(result.draft.tiles[index], language);
  const staleVoice =
    result &&
    (clip
      ? speechInputs(config) !== speechInputs(result.spec.config)
      : oldWords && result.clips.some(c => c.text === oldWords.speech && c.language === oldWords.language));
  return {
    item,
    art,
    provenance,
    words,
    clip,
    stale,
    staleVoice,
    audio: clip && !staleVoice ? '/api/media/' + result?.id + '/' + clip.id + '.wav' : undefined,
  };
}

type BoardProps = Preview & {
  title: string;
  drafting: boolean;
  pick: (i: number) => void;
  selected?: number[];
  toggle?: (i: number) => void;
};

/** Play only clips matching current inputs. The active inspector index is shared by both comparison panels. */
export function Board(props: BoardProps) {
  const { draft, index, result, selected, toggle, title, pick } = props;
  const grid = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 520, height: 380 });
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(-1);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const node = grid.current!;
    const pane = node.closest('.center')!;
    const observer = new ResizeObserver(() => {
      const width = node.clientWidth;
      const room = pane.clientHeight - (props.drafting ? 200 : 155);
      const height = Math.max(220, Math.min(room, Math.max(310, width * 0.78), 580));
      setSize(previous => (previous.width === width && previous.height === height ? previous : { width, height }));
    });
    observer.observe(node);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [props.drafting]);
  useEffect(() => {
    player.current?.pause();
    setPlaying(-1);
    setMessage('');
  }, [result, props.language, draft]);
  const layout = gridLayout(draft.tiles.length, width, height, 12, {
    minWidth: 80,
    minHeight: 100,
    maxHeight: 205,
    maxWidth: 240,
    scroll: true,
  });
  let offset = 0;
  return (
    <section className="preview">
      <div className="row between">
        <div>
          <div className="eyebrow">{title}</div>
          <h2>{draft.title || 'Clarification'}</h2>
        </div>
        <span className="badge">{draft.tiles.length} tiles</span>
      </div>
      {props.drafting && <p>{draft.explanation}</p>}
      <audio ref={player} onEnded={() => setPlaying(-1)} onError={() => setPlaying(-1)} />
      <div className="board" ref={grid}>
        {layout.rowCounts.map((count, row) => {
          const first = offset;
          offset += count;
          return (
            <div className="tileRow" key={row}>
              {draft.tiles.slice(first, offset).map((tile, j) => {
                const i = first + j;
                const { art, words, audio, item, stale, staleVoice } = media(props, i);
                return (
                  <div
                    className={'tile ' + tile.color + (i === index ? ' focus' : '')}
                    key={i}
                    style={{ height: layout.rects[i].height }}
                  >
                    <button
                      className="face"
                      aria-label={title + ' · ' + words.label}
                      aria-pressed={index === i}
                      onClick={() => {
                        pick(i);
                        const element = player.current!;
                        element.pause();
                        setPlaying(-1);
                        setMessage(
                          audio
                            ? ''
                            : staleVoice
                              ? 'Speech changed. Generate a new clip.'
                              : 'No clip yet for ' + words.label + '.',
                        );
                        if (audio) {
                          element.src = audio;
                          setPlaying(i);
                          void element.play().catch(() => {
                            setPlaying(-1);
                            setMessage('Playback unavailable.');
                          });
                        }
                      }}
                    >
                      {art ? <img alt="" src={art} /> : <span className="emoji">{tile.emoji || '❔'}</span>}
                      <strong>{words.label}</strong>
                      {audio && (
                        <span className={'sound' + (playing === i ? ' playing' : '')}>
                          <Icon name="sound" />
                        </span>
                      )}
                      {(stale || staleVoice || item?.source === 'fallback') && (
                        <small>{stale || staleVoice ? 'Stale' : 'Fallback'}</small>
                      )}
                    </button>
                    {toggle && (
                      <input
                        type="checkbox"
                        aria-label={'Select ' + words.label}
                        checked={selected?.includes(i) ?? false}
                        onChange={() => toggle(i)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {message && <p role="status">{message}</p>}
      {result && (
        <div className="metrics">
          <span>
            <b>{(result.milliseconds / 1000).toFixed(2)}s</b> elapsed
          </span>
          <span>
            <b>{result.calls.length}</b> calls
          </span>
          <span>
            <b>{result.calls.reduce((sum, c) => sum + (c.inputTokens ?? 0) + (c.outputTokens ?? 0), 0)}</b> tokens reported
          </span>
          <span>
            <b>{result.clips.length}</b> clips
          </span>
        </div>
      )}
      {result?.errors.map((e, i) => (
        <p className="warning" key={i}>
          {e}
        </p>
      ))}
      {!!toggle && draft.tiles.length > 0 && (
        <p className="hint">Click a tile to inspect and play it. Check tiles to limit media runs.</p>
      )}
    </section>
  );
}

function Evidence(props: Preview) {
  const { result, index } = props;
  const { item, words, art, clip, audio, provenance, stale, staleVoice } = media(props, index);
  return (
    <div className="evidence">
      <div className="mediaSummary">
        <div className={'tileArt ' + props.draft.tiles[index].color}>
          {art ? <img src={art} alt={words.label} /> : props.draft.tiles[index].emoji}
        </div>
        <div>
          <strong>{words.label}</strong> <span>{words.language}</span>
          <p>
            Picture · {stale ? 'Stale' : (item?.source ?? (result ? 'Not run' : 'Sample'))}{' '}
            {item?.forced && '· forced '}
            {item?.validation && '· ' + item.validation}
          </p>
          <p>
            Speech ·{' '}
            {staleVoice
              ? 'Stale'
              : clip
                ? clip.source +
                  ' · ' +
                  clip.seconds.toFixed(2) +
                  's · ' +
                  (clip.verified ? 'transcript verified' : 'synthetic tone')
                : 'Not run'}
          </p>
          {words.speech !== words.label && <p>“{words.speech}”</p>}
        </div>
      </div>
      {audio && <audio controls src={audio} preload="none" />}
      {item?.rejected && (
        <div className="warning">
          Rejected by validator
          <img width="125" src={'/api/media/' + result?.id + '/' + item.rejected + '.png'} alt="Rejected image" />
        </div>
      )}
      {(provenance || item?.candidates || item?.prompt || clip) && (
        <details>
          <summary>Sources and prompts</summary>
          {provenance && (
            <p className="credit">
              <a href={provenance.sourceUrl} target="_blank" rel="noreferrer">
                {provenance.library} · {provenance.author}
              </a>{' '}
              · {provenance.license} · {provenance.modified}
            </p>
          )}
          {item?.candidates && (
            <p>
              Candidates · {item.candidates.join(', ')}
              <br />
              Selected · {item.chosen ?? 'none'}
            </p>
          )}
          {item?.prompt && (
            <details>
              <summary>Image prompt</summary>
              <pre>{item.prompt}</pre>
            </details>
          )}
          {clip && (
            <details>
              <summary>Speech prompt</summary>
              <pre>{clip.prompt}</pre>
            </details>
          )}
        </details>
      )}
    </div>
  );
}

type InspectorProps = {
  stage: Stage;
  preview: Preview;
  original: boolean;
  compare?: (original: boolean) => void;
  change: (tile: Tile) => void;
  disabled: boolean;
  close?: () => void;
};

/** Keep evidence and fields together for the clicked tile. Baseline data is always read-only. */
export function Inspector({ stage, preview, original, compare, change, disabled, close }: InspectorProps) {
  const tile = preview.draft.tiles[preview.index];
  return (
    <div className="tileDetails">
      <div className="row between">
        <h2>Tile {preview.index + 1}</h2>
        {compare ? (
          <div className="tabs" aria-label="Inspected board">
            <button aria-pressed={original} onClick={() => compare(true)}>
              Baseline
            </button>
            <button aria-pressed={!original} onClick={() => compare(false)}>
              Candidate
            </button>
          </div>
        ) : (
          original && <span className="badge">Baseline</span>
        )}
        {close && (
          <button aria-label="Close inspector" onClick={close}>
            <Icon name="close" />
          </button>
        )}
      </div>
      <Evidence {...preview} />
      {original && <p>Baseline · read only</p>}
      <fieldset disabled={disabled || original}>
        <TileFields stage={stage} tile={tile} language={preview.language} change={change} />
      </fieldset>
    </div>
  );
}

function TileFields({
  tile,
  change,
  stage,
  language,
}: {
  tile: Tile;
  change: (tile: Tile) => void;
  stage: Stage;
  language?: string;
}) {
  const concept = tile.pictureConcept!;
  const opts = tile.pictureOptions ?? { locked: false, instruction: '' };
  const voice = stage === 'speech' && language ? spoken(tile, language) : tile;
  if (voice.language !== tile.language) {
    const edit = (field: 'label' | 'speech', value: string) =>
      change({
        ...tile,
        translations: tile.translations?.map(t => (t.language === voice.language ? { ...t, [field]: value } : t)),
      });
    return (
      <>
        <h3>Translation · {voice.language}</h3>
        <Field label="Label">
          <input value={voice.label} onChange={e => edit('label', e.target.value)} />
        </Field>
        <Field label="Spoken text">
          <input value={voice.speech} onChange={e => edit('speech', e.target.value)} />
        </Field>
        <p>Choose All variants to edit the base tile and other translations.</p>
      </>
    );
  }
  return (
    <>
      <div className="pair">
        <Field label="Label">
          <input value={tile.label} onChange={e => change({ ...tile, label: e.target.value })} />
        </Field>
        {stage !== 'pictures' && stage !== 'fresh' && (
          <Field label="Spoken text">
            <input value={tile.speech} onChange={e => change({ ...tile, speech: e.target.value })} />
          </Field>
        )}
      </div>
      {stage !== 'pictures' && stage !== 'fresh' && (
        <>
          <div className="pair">
            <Field label="Language">
              <input value={tile.language} onChange={e => change({ ...tile, language: e.target.value })} />
            </Field>
            <Field label="Mode">
              <select
                value={tile.languageMode ?? 'fixed'}
                onChange={e => change({ ...tile, languageMode: e.target.value as Tile['languageMode'] })}
              >
                <option value="board">Board</option>
                <option value="fixed">Fixed</option>
              </select>
            </Field>
          </div>
          {tile.translations?.map((v, i) => (
            <details key={i}>
              <summary>
                {v.language} · {v.label}
              </summary>
              {(['label', 'speech', 'language'] as const).map(k => (
                <Field label={k} key={k}>
                  <input
                    value={v[k]}
                    onChange={e =>
                      change({
                        ...tile,
                        translations: tile.translations?.map((t, j) => (i === j ? { ...t, [k]: e.target.value } : t)),
                      })
                    }
                  />
                </Field>
              ))}
            </details>
          ))}
        </>
      )}
      {stage !== 'speech' && (
        <>
          <hr />
          <h3>
            <Icon name="image" />
            Picture
          </h3>
          <Field label="Concept">
            <textarea
              rows={2}
              value={concept.description}
              onChange={e => change({ ...tile, pictureConcept: { ...concept, description: e.target.value } })}
            />
          </Field>
          <Field label="Picture instruction">
            <textarea
              rows={2}
              placeholder="Add distinguishing features…"
              value={opts.instruction}
              onChange={e => change({ ...tile, pictureOptions: { ...opts, instruction: e.target.value }, replacePicture: true })}
            />
          </Field>
          {stage !== 'fresh' && (
            <Field label="Tile source">
              <select
                value={opts.mode ?? ''}
                onChange={e =>
                  change({
                    ...tile,
                    pictureOptions: { ...opts, mode: (e.target.value || undefined) as PicturePolicy['mode'] },
                    replacePicture: true,
                  })
                }
              >
                <option value="">Follow board</option>
                {['auto', 'generated', 'library', 'emoji'].map(m => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </Field>
          )}
          <details>
            <summary>{stage === 'fresh' ? 'Concept details' : 'Search and matching'}</summary>
            {(['features', 'searchTerms'] as const).map(k => (
              <Field key={k} label={k}>
                <ListInput
                  values={concept[k]}
                  change={values => change({ ...tile, pictureConcept: { ...concept, [k]: values } })}
                />
              </Field>
            ))}
            <label>
              <input
                type="checkbox"
                checked={concept.emojiAccurate}
                onChange={e => change({ ...tile, pictureConcept: { ...concept, emojiAccurate: e.target.checked } })}
              />{' '}
              Accurate emoji
            </label>
          </details>
        </>
      )}
    </>
  );
}
