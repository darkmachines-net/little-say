/** @file Coordinates scoped generation runs, conversation history, fixed comparisons and playback of local experiments. */
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MAX_AI_TURNS } from '@little-say/core';
import { isInitialDraft } from '../../../apps/server/src/prompts';
import {
  actions,
  differences,
  instructions,
  specSchema,
  spoken,
  speechPlan,
  type RunSpec,
  type RunResult,
  type GenerationScenario,
} from '../contracts';
import { api, Changes, Field, Icon, download, type History, type Setup } from './shared';
import { blankScenario, Preferences, Configuration, Prompt } from './Editors';
import { Board, Inspector } from './Board';
import { Reports } from './Reports';
import { boardInput, editSettings, stageError, stages, stageRequest, type BoardInput, type Stage } from './workspace';

function costs(input: RunSpec) {
  if (input.candidateSets) return '1 picture matching call · no image or audio generation';
  if (input.stage === 'all') return '1 draft · up to 24 images and 168 clips';
  if (input.stage === 'tiles') return '1 draft · no media';
  const draft = input.scenario.fixed!;
  const indices = input.indices.length ? input.indices : draft.tiles.map((_, i) => i);
  if (input.stage === 'speech') {
    const count = speechPlan(draft, indices, input.language).length;
    return count + (count === 1 ? ' possible speech call' : ' possible speech calls');
  }
  return 'Up to ' + indices.length + (indices.length === 1 ? ' image' : ' images') + ' + matching and validation';
}

const compact = window.matchMedia('(max-width: 1120px)');

function Lab({ setup }: { setup: Setup }) {
  const [stage, setStage] = useState<Stage>('tiles');
  const drafting = stage === 'all' || stage === 'tiles';
  const samples = setup.scenarios.filter(item => item.fixed?.tiles.length && !item.fixed.needsClarification);
  const [boards, setBoards] = useState<Record<string, BoardInput>>(() => ({
    draft: boardInput(blankScenario()),
    ...Object.fromEntries(samples.map(s => [s.name, boardInput(s)])),
  }));
  const [mediaSource, setMediaSource] = useState('draft');
  const current = boards.draft.scenario.fixed;
  const available = !!current?.tiles.length && !current.needsClarification;
  const source = drafting ? 'draft' : mediaSource === 'draft' && !available ? samples[0].name : mediaSource;
  const board = boards[source];
  const { scenario, result, index, language, selection } = board;
  const update = (patch: Partial<BoardInput>) =>
    setBoards(previous => ({
      ...previous,
      [source]: { ...previous[source], ...patch },
    }));
  const setScenario = (value: GenerationScenario) => update({ scenario: value });
  const indices = selection ?? [];
  const [settings, setSettings] = useState(() => editSettings(setup.config, setup.config));
  const config = settings.editing;
  const setConfig = (next: typeof config) => setSettings(prev => editSettings(next, prev.ready));
  const [baseline, pin] = useState<RunResult>();
  const [history, setHistory] = useState<History>({ runs: [], configs: [] });
  const [narrow, setNarrow] = useState(compact.matches);
  const drawer = useRef<HTMLDialogElement>(null);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const resize = () => setNarrow(compact.matches);
    compact.addEventListener('change', resize);
    return () => compact.removeEventListener('change', resize);
  }, []);
  const [page, setPage] = useState('Playground');
  const [viewBaseline, setViewBaseline] = useState(false);
  const [message, setMessage] = useState('');
  const [job, setJob] = useState('');
  const [error, setError] = useState('');
  const [follow, setFollow] = useState('');
  const draft = scenario.fixed;
  const tile = draft?.tiles[index];
  const busy = !!message;
  const changed = differences(setup.config, config).length;
  const origin = board.origin;
  const panel = stage === 'pictures' && origin?.candidateSets;
  const invalid = panel ? settings.errors.pictures : stageError(stage, settings.errors);
  const initial = isInitialDraft(scenario.request);
  const modelSlot = initial ? 'draft' : 'refine';
  const staleDraft =
    drafting &&
    origin &&
    (differences(scenario.request, origin.scenario.request).length > 0 ||
      differences(config[modelSlot], origin.config[modelSlot]).length > 0 ||
      (initial && config.draftFormat !== origin.config.draftFormat) ||
      instructions(settings.ready, scenario.request).draft !== instructions(origin.config, origin.scenario.request).draft);
  const spec = stageRequest(board, stage, settings.ready);
  const refresh = () => api<History>('history').then(setHistory);
  useEffect(() => {
    void refresh().catch(e => setError(e.message));
  }, []);
  const resetView = () => {
    setViewBaseline(false);
    setError('');
    results.current?.scrollTo(0, 0);
  };
  const load = (value: GenerationScenario, run?: RunResult) => {
    setBoards(previous => ({ ...previous, draft: boardInput(value, run) }));
    setMediaSource('draft');
    setFollow('');
    resetView();
  };
  const open = (run: RunResult, base?: RunResult) => {
    load(run.spec.scenario, run);
    setStage(run.spec.stage);
    setConfig(run.spec.config);
    if (base) pin(base);
    setPage('Playground');
  };
  async function start(input: RunSpec, replay = false) {
    if (busy) return;
    if (setup.live && !window.confirm('Billable live run · ' + actions[input.stage] + '\n' + costs(input) + '\nContinue?'))
      return;
    setError('');
    setMessage('Starting…');
    try {
      const { id } = await api<{ id: string }>('run', input);
      setJob(id);
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 250));
        const progress = await api<{ message: string; result?: RunResult }>('job/' + id);
        if (progress.result) {
          const run = progress.result;
          if (run.draft) {
            if (replay) open(run);
            else if (input.stage === 'tiles' || input.stage === 'all') {
              load(run.spec.scenario, run);
              setStage(run.spec.stage);
            } else {
              update({ scenario: { ...scenario, fixed: run.draft }, result: run });
              setViewBaseline(false);
            }
          } else setError(run.errors.join(' · ') || run.state);
          await refresh();
          break;
        }
        setMessage(progress.message);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setMessage('');
      setJob('');
    }
  }
  function refine() {
    if (!draft || !follow.trim()) return;
    const request = scenario.request;
    // The input may contain an unsent rewrite. Pair the reply with the request that actually produced it.
    const prompt = origin?.scenario.request.prompt ?? request.prompt;
    const history = [...(request.conversation?.history ?? []), { prompt, reply: draft.explanation }].slice(-(MAX_AI_TURNS - 1));
    const next = {
      ...request,
      prompt: follow,
      conversation: { history, draft: draft.needsClarification ? (request.conversation?.draft ?? null) : draft },
    };
    const parsed = specSchema.safeParse({
      version: 1,
      scenario: { ...scenario, name: origin?.scenario.name ?? scenario.name, request: next, fixed: undefined },
      config: settings.ready,
      stage: 'tiles',
      source: result?.id,
    });
    if (parsed.success) void start(parsed.data);
    else setError(parsed.error.issues[0].message);
  }
  const languages = [
    ...new Set([
      ...(draft?.playLanguages ?? []),
      ...(draft?.tiles.flatMap(t => t.translations?.map(v => v.language) ?? []) ?? []),
    ]),
  ];
  const inspect = (i: number, original = false) => {
    update({ index: i });
    setViewBaseline(original);
    drawer.current?.showModal();
  };
  const comparison = baseline?.draft && {
    setup,
    draft: baseline.draft,
    result: baseline,
    index,
    language,
    config: baseline.spec.config,
  };
  const candidate = draft && { setup, draft, result, index, language, config };
  const original = comparison?.draft.tiles[index];
  const inspectingOriginal = !!original && (viewBaseline || !tile);
  const preview = inspectingOriginal ? comparison : candidate;
  const hasTile = !!(tile || original);
  const inspector = preview && hasTile && (
    <Inspector
      key={index + '-' + inspectingOriginal}
      stage={stage}
      preview={preview}
      original={inspectingOriginal}
      compare={comparison && tile && original ? setViewBaseline : undefined}
      disabled={busy}
      close={narrow ? () => drawer.current?.close() : undefined}
      change={updated => {
        if (draft)
          setScenario({ ...scenario, fixed: { ...draft, tiles: draft.tiles.map((t, i) => (i === index ? updated : t)) } });
      }}
    />
  );
  const context = { setup, value: scenario, change: setScenario, load };
  const empty = drafting && !scenario.request.prompt.trim();
  const selectedTitle = result ? (baseline ? 'Candidate' : 'Result') : 'Sample board';
  return (
    <>
      <header>
        <div className="brand">
          <img src="/mark.png" alt="" />
          Little Lab
        </div>
        <nav>
          {['Playground', 'Evaluations', 'History'].map((name, i) => (
            <button
              key={name}
              disabled={busy}
              aria-pressed={page === name}
              onClick={() => {
                setPage(name);
                setError('');
              }}
            >
              <Icon name={(['grid', 'chart', 'clock'] as const)[i]} />
              {name}
              {i === 2 && <span className="count">{history.runs.length}</span>}
            </button>
          ))}
        </nav>
        <span className={'status' + (setup.live ? ' live' : '')}>
          <i />
          {setup.live ? 'Live · billable' : 'Offline fixtures'}
        </span>
      </header>
      {error && (
        <div role="alert">
          {error}
          <button aria-label="Dismiss" onClick={() => setError('')}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {page === 'History' ? (
        <main className="library">
          <h1>Run history</h1>
          <p>Opening a local snapshot never starts generation.</p>
          {!history.runs.length && <h3>Run a prompt to save your first snapshot.</h3>}
          {history.runs.map(row => {
            const read = () => api<RunResult>('run/' + row.id);
            return (
              <div key={row.id} className="entry">
                <div>
                  <h3>{row.name}</h3>
                  <p>
                    {new Date(row.started).toLocaleString()} · {row.mode} · {actions[row.stage]} · {row.state}
                  </p>
                </div>
                <div className="row">
                  <button
                    onClick={() =>
                      void read()
                        .then(run => open(run))
                        .catch(e => setError(e.message))
                    }
                  >
                    Open
                  </button>
                  <button
                    onClick={() =>
                      void read().then(run => {
                        pin(run);
                        setPage('Playground');
                      })
                    }
                  >
                    Pin
                  </button>
                  <button
                    onClick={() =>
                      void read().then(run => {
                        setConfig(run.spec.config);
                        setPage('Playground');
                      })
                    }
                  >
                    Copy settings
                  </button>
                  <button onClick={() => void read().then(run => download('run-' + row.id, run))}>Export</button>
                  <button
                    onClick={async () => {
                      if (confirm('Delete this snapshot and its media?')) {
                        await api('run/' + row.id, undefined, 'DELETE');
                        setBoards(previous =>
                          Object.fromEntries(
                            Object.entries(previous).map(([key, input]) => [
                              key,
                              input.result?.id === row.id ? { ...input, result: undefined } : input,
                            ]),
                          ),
                        );
                        if (baseline?.id === row.id) pin(undefined);
                        await refresh();
                      }
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </main>
      ) : page === 'Evaluations' ? (
        <Reports open={open} />
      ) : (
        <>
          <div className="stageBar" role="group" aria-label="Pipeline stage">
            {(Object.keys(stages) as Stage[]).map(id => (
              <button
                key={id}
                disabled={busy}
                aria-pressed={stage === id}
                onClick={() => {
                  setStage(id);
                  resetView();
                }}
              >
                <Icon name={stages[id].icon} />
                {stages[id].name}
              </button>
            ))}
          </div>
          <main
            className={['workspace', hasTile && 'inspecting', comparison && candidate && 'comparing'].filter(Boolean).join(' ')}
          >
            <aside className="panel controls" aria-label="Generation settings">
              <div className="row between">
                <h2>
                  <Icon name="sliders" /> Settings
                </h2>
                <span className="badge">{changed ? changed + (changed === 1 ? ' change' : ' changes') : 'Product defaults'}</span>
              </div>
              <fieldset disabled={busy}>
                <Configuration
                  stage={stage}
                  request={scenario.request}
                  language={language}
                  setup={setup}
                  settings={settings}
                  tile={tile}
                  history={history}
                  error={setError}
                  change={setConfig}
                  save={name =>
                    void api('config', { name, config })
                      .then(refresh)
                      .catch(e => setError(e.message))
                  }
                />
              </fieldset>
            </aside>
            <section className="panel composer">
              <fieldset disabled={busy}>
                {drafting ? (
                  <>
                    <Prompt {...context} allowEdits={stage === 'all'} />
                    <div className="pair inputOptions">
                      <Preferences {...context} stage={stage} />
                    </div>
                  </>
                ) : (
                  <div className="mediaOptions">
                    <Field label="Input board">
                      <select
                        value={source}
                        onChange={e => {
                          setMediaSource(e.target.value);
                          resetView();
                        }}
                      >
                        {available && <option value="draft">Current · {current?.title}</option>}
                        <optgroup label="Sample boards">
                          {samples.map(sample => (
                            <option key={sample.name} value={sample.name}>
                              {sample.name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </Field>
                    {panel ? (
                      <p>Fixed comparison · {panel.length} saved candidate {panel.length === 1 ? 'set' : 'sets'}</p>
                    ) : (
                      <Field label="Run on">
                        <select
                          value={selection === undefined ? 'focus' : indices.length ? 'checked' : 'all'}
                          onChange={e => update({ selection: e.target.value === 'focus' ? undefined : [] })}
                        >
                          <option value="focus">This tile · {tile ? spoken(tile, language).label : 'Unavailable'}</option>
                          {indices.length > 0 && <option value="checked">{indices.length} checked</option>}
                          <option value="all">All {draft?.tiles.length} tiles</option>
                        </select>
                      </Field>
                    )}
                    {stage === 'pictures' && !panel && <Preferences {...context} stage={stage} />}
                    {stage === 'speech' && (
                      <Field label="Language">
                        <select
                          aria-label="Speech language"
                          value={language}
                          onChange={e => update({ language: e.target.value })}
                        >
                          <option value="">All variants</option>
                          {languages.map(tag => (
                            <option key={tag}>{tag}</option>
                          ))}
                        </select>
                      </Field>
                    )}
                  </div>
                )}
              </fieldset>
              <div className="run">
                {(stage === 'all' || stage === 'speech') && (
                  <label className="check">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={config.reuse === 'fresh'}
                      onChange={e => setConfig({ ...config, reuse: e.target.checked ? 'fresh' : 'normal' })}
                    />
                    {stage === 'speech' ? 'Force new clips' : 'Generate fresh media'}
                  </label>
                )}
                {busy ? (
                  <button className="primary" disabled={!job} onClick={() => void api('cancel/' + job, {})}>
                    Stop run
                  </button>
                ) : (
                  <button
                    className="primary"
                    disabled={!!invalid || !spec.success}
                    onClick={() => spec.success && !invalid && void start(spec.data)}
                  >
                    <Icon name="play" />
                    {actions[stage]}
                  </button>
                )}
              </div>
              {busy ? (
                <p role="status">{message}</p>
              ) : invalid ? (
                <p className="warning">{invalid}</p>
              ) : spec.success ? (
                <p>
                  {setup.live ? 'Billable' : 'Simulated'} · {costs(spec.data)}
                </p>
              ) : empty ? (
                <p>Enter a prompt to get started.</p>
              ) : (
                <p className="warning">{spec.error.issues[0].message}</p>
              )}
              {!setup.images && stage !== 'speech' && stage !== 'tiles' && <p>Image generation disabled locally</p>}
            </section>
            <div className="center" ref={results}>
              {!draft && !comparison ? (
                <section className="emptyBoard">
                  <div className="emptyTiles" aria-hidden="true">
                    <span className="peach">
                      <Icon name="image" />
                    </span>
                    <span className="sage">
                      <Icon name="grid" />
                    </span>
                    <span className="sky">
                      <Icon name="sound" />
                    </span>
                  </div>
                  <h2>Your board will appear here</h2>
                  <p>Generate tiles first or choose Full pipeline to include pictures and speech.</p>
                </section>
              ) : (
                <>
                  <div className="row between tools">
                    <div className="row">
                      {stage !== 'speech' && languages.length > 1 && (
                        <select
                          aria-label="Playback language"
                          value={language}
                          onChange={e => update({ language: e.target.value })}
                        >
                          <option value="">All languages</option>
                          {languages.map(tag => (
                            <option key={tag}>{tag}</option>
                          ))}
                        </select>
                      )}
                      {!drafting && !panel && indices.length > 0 && (
                        <button className="link" onClick={() => update({ selection: undefined })}>
                          {indices.length} selected · Clear
                        </button>
                      )}
                      {narrow && hasTile && (
                        <button onClick={() => inspect(index, inspectingOriginal)}>
                          <Icon name="edit" />
                          Inspect tile
                        </button>
                      )}
                    </div>
                    <button
                      disabled={!baseline && !result?.draft}
                      onClick={() => {
                        if (!tile) update({ index: 0 });
                        setViewBaseline(false);
                        pin(baseline ? undefined : result);
                      }}
                    >
                      <Icon name="pin" />
                      {baseline ? 'Unpin baseline' : 'Pin baseline'}
                    </button>
                  </div>
                  {staleDraft && (
                    <p className="warning">
                      Draft inputs changed. Generate tiles to update the board, or keep these tiles for media experiments.
                    </p>
                  )}
                  <div className="previews">
                    {comparison && <Board drafting={drafting} title="Baseline" {...comparison} pick={i => inspect(i, true)} />}
                    {candidate && (
                      <Board
                        title={selectedTitle}
                        drafting={drafting}
                        {...candidate}
                        pick={inspect}
                        selected={indices}
                        toggle={
                          drafting || panel
                            ? undefined
                            : i => {
                                const next = indices.includes(i) ? indices.filter(n => n !== i) : [...indices, i];
                                update({ selection: next.length ? next : undefined, index: i });
                                setViewBaseline(false);
                              }
                        }
                      />
                    )}
                  </div>
                  {baseline && draft && (
                    <div className="panel">
                      <Changes title="Configuration differences" before={baseline.spec.config} after={config} />
                      <Changes title="Board differences" before={baseline.draft} after={draft} />
                    </div>
                  )}
                  {drafting && draft && (
                    <div className="follow row">
                      <input
                        aria-label="Follow-up request"
                        value={follow}
                        onChange={e => setFollow(e.target.value)}
                        placeholder={draft.needsClarification ? 'Answer the question…' : 'Refine this board…'}
                      />
                      <button disabled={busy || !!settings.errors.tiles || !follow.trim()} onClick={refine}>
                        Refine tiles
                        <Icon name="arrow" />
                      </button>
                    </div>
                  )}
                  {result && (
                    <div className="panel diagnostics">
                      <div className="row between">
                        <h3>
                          {result.mode} · {result.state}
                        </h3>
                        <button
                          disabled={busy}
                          onClick={() =>
                            void start(
                              {
                                ...result.spec,
                                source:
                                  result.spec.source && history.runs.some(r => r.id === result.spec.source)
                                    ? result.spec.source
                                    : undefined,
                              },
                              true,
                            )
                          }
                        >
                          <Icon name="refresh" />
                          Replay snapshot
                        </button>
                      </div>
                      <p>
                        {new Date(result.started).toLocaleString()} · {result.revision.slice(0, 9)}
                      </p>
                      <details>
                        <summary>Provider calls</summary>
                        <pre>{JSON.stringify(result.calls, null, 2)}</pre>
                      </details>
                      <details>
                        <summary>Resolved instructions and settings</summary>
                        <pre>{JSON.stringify(result.spec.config, null, 2)}</pre>
                        <pre>{result.instructions.draft}</pre>
                        <pre>{result.instructions.matching}</pre>
                      </details>
                      <details>
                        <summary>Structured response</summary>
                        <pre>{JSON.stringify(result.draft, null, 2)}</pre>
                      </details>
                    </div>
                  )}
                </>
              )}
            </div>
            {narrow ? (
              <dialog ref={drawer} aria-label="Tile inspector" className="inspector">
                {inspector}
              </dialog>
            ) : (
              hasTile && (
                <aside className="panel inspector" aria-label="Tile inspector">
                  {inspector}
                </aside>
              )
            )}
          </main>
        </>
      )}
    </>
  );
}

const root = createRoot(document.getElementById('root')!);
void api<Setup>('setup')
  .then(setup => root.render(<Lab setup={setup} />))
  .catch(() => root.render(<p>Little Lab could not start. Reload the local URL.</p>));
