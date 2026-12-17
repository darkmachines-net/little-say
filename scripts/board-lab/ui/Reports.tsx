/** @file Reviews saved results, parent replies and picture choices alongside comparisons and manual rubric scores. */
import { useEffect, useState } from 'react';
import { comparison, summarize, suites, type Report, type Review, type ReportRow, type Measurement } from '../scores';
import type { RunResult } from '../contracts';
import { api, Field } from './shared';

type Open = (candidate: RunResult, baseline?: RunResult) => void;
const rubrics = {
  boards: ['Request fit', 'Parent reply', 'Toddler vocabulary', 'Translations'],
  pictures: ['Concept accuracy', 'Distinctness', 'Visual simplicity'],
  speech: ['Pronunciation', 'Naturalness', 'Clarity and pace'],
  complete: ['Suitability', 'Parent reply', 'Picture and speech agreement', 'Coherence'],
};

function ReviewForm({
  row,
  value,
  review,
  save,
}: {
  row: ReportRow;
  value: Measurement;
  review?: Review;
  save: (v: Review) => void;
}) {
  const [ratings, rate] = useState(review?.ratings ?? {});
  const [notes, write] = useState(review?.notes ?? '');
  const [status, setStatus] = useState('');
  const [run, setRun] = useState<RunResult>();
  useEffect(() => {
    void api<RunResult>('run/' + value.id)
      .then(setRun)
      .catch(() => setStatus('Snapshot unavailable.'));
  }, [value.id]);
  return (
    <div className="panel">
      <h3>{run?.draft?.title}</h3>
      <p>{run?.spec.scenario.request.prompt}</p>
      {run?.draft && (row.suite === 'boards' || row.suite === 'complete') && (
        <p>
          <strong>{run.draft.needsClarification ? 'Clarification' : 'Reply to parent'}</strong> · {run.draft.explanation}
        </p>
      )}
      {run?.draft?.tiles.map((t, i) => {
        const row = run.pictures.find(p => p.index === i);
        const picture = row?.picture;
        if (row?.candidateAssets)
          return (
            <div className="thumbnail" key={i}>
              {t.label}
              <span>
                {row.candidateAssets.map((id, j) => (
                  <img
                    key={id}
                    width="68"
                    src={'/api/media/' + value.id + '/' + id + '.png'}
                    alt={row.candidates?.[j] ?? 'Candidate'}
                    style={{ outline: row.chosen && row.chosen === row.candidates?.[j] ? '3px solid currentColor' : undefined }}
                  />
                ))}
              </span>
              {row.chosen === undefined ? 'Incomplete' : row.chosen === null ? 'No match' : 'Selected · ' + row.chosen}
            </div>
          );
        return (
          <span className="thumbnail" key={i}>
            {picture && picture.kind !== 'unresolved' ? (
              <img width="68" src={'/api/media/' + value.id + '/' + picture.assetId + '.png'} alt={t.label} />
            ) : (
              t.emoji
            )}{' '}
            {t.label}
          </span>
        );
      })}
      {run?.clips.map(c => (
        <div key={c.id}>
          {c.text} · {c.language} · {c.source}
          <audio controls preload="none" src={'/api/media/' + value.id + '/' + c.id + '.wav'} />
        </div>
      ))}
      <p>1 · Unusable &nbsp; 3 · Needs edits &nbsp; 5 · Ready to use</p>
      {rubrics[row.suite].map(k => (
        <Field key={k} label={k}>
          <select
            value={ratings[k] ?? ''}
            onChange={e => {
              const next = { ...ratings };
              if (e.target.value) next[k] = Number(e.target.value);
              else delete next[k];
              rate(next);
              setStatus('');
            }}
          >
            <option value="">Unrated</option>
            {[1, 2, 3, 4, 5].map(v => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </Field>
      ))}
      <Field label="Reviewer notes">
        <textarea
          value={notes}
          maxLength={4000}
          onChange={e => {
            write(e.target.value);
            setStatus('');
          }}
        />
      </Field>
      <button
        onClick={async () => {
          try {
            save(await api<Review>('review', { id: value.id, ratings, notes }));
            setStatus('Saved');
          } catch {
            setStatus('Review unavailable.');
          }
        }}
      >
        Save review
      </button>{' '}
      {status}
      <details>
        <summary>Checks and advisory grades</summary>
        <pre>{JSON.stringify(value, null, 2)}</pre>
      </details>
    </div>
  );
}

/** Inspect CLI reports by suite, criterion and example. Pairwise results open in the same playground. */
export function Reports({ open }: { open: Open }) {
  const [data, setData] = useState<{ reports: Report[]; reviews: Review[] }>({ reports: [], reviews: [] });
  const [index, setIndex] = useState(0);
  const [filter, setFilter] = useState('');
  const [selected, review] = useState<ReportRow>();
  const [error, setError] = useState('');
  useEffect(() => {
    void api<typeof data>('reports')
      .then(setData)
      .catch(() => setError('Cannot read reports.'));
  }, []);
  const report = data.reports[index];
  const rows = report?.rows.filter(row => !filter || row.suite === filter) ?? [];
  const labels = ['Pass', 'Fail', 'Improved', 'Regressed', 'Mixed', 'Tie', 'Incomplete'];
  const save = (v: Review) => setData(prev => ({ ...prev, reviews: [...prev.reviews.filter(r => r.id !== v.id), v] }));
  return (
    <main className="library">
      <h1>Evaluations</h1>
      <p>
        Batch evaluations are billable by default. Run one case with{' '}
        <code>npm run eval:boards -- --suite boards --case "Six farm"</code>, then reopen this tab to review the results.
      </p>
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <Field label="Evaluation">
            <select
              value={index}
              onChange={e => {
                setIndex(Number(e.target.value));
                review(undefined);
                setFilter('');
              }}
            >
              {data.reports.map((r, i) => (
                <option value={i} key={r.id}>
                  {new Date(r.started).toLocaleString()} · {r.candidate} {r.baseline && 'vs ' + r.baseline} ·{' '}
                  {r.live ? 'Live' : 'Fixtures'} · Dataset v{r.datasetVersion}
                </option>
              ))}
            </select>
          </Field>
          <div className="row">
            {['', ...suites].map(s => (
              <button
                key={s}
                aria-pressed={s === filter}
                onClick={() => {
                  setFilter(s);
                  review(undefined);
                }}
              >
                {s || 'All suites'}
              </button>
            ))}
          </div>
          <p>{labels.map(l => l + ' ' + rows.filter(r => comparison(r) === l).length).join(' · ')}</p>
          {report.grader && (
            <p>
              Advisory judge · {report.grader.model} · rubric v{report.grader.version}. Compare with human ratings before relying
              on these grades.
            </p>
          )}
          <div className="panel">
            <table>
              <thead>
                <tr>
                  {['Suite', 'Variant', 'Pass', 'Missing', 'p50 ms', 'p95 ms', 'Calls', 'Tokens', 'Images', 'Clips'].map(k => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {suites.flatMap(suite =>
                  (['candidate', 'baseline'] as const).map(side => {
                    const values = rows.flatMap(r => (r.suite === suite && r[side] ? [r[side]!] : []));
                    if (!values.length) return null;
                    const a = summarize(values, data.reviews);
                    return (
                      <tr key={suite + side}>
                        <td>
                          <details>
                            <summary>
                              {suite} ({a.count})
                            </summary>
                            {a.criteria.map(c => (
                              <p key={c.key}>
                                {c.key} · {c.score} · n={c.count} · range {c.range}
                              </p>
                            ))}
                          </details>
                        </td>
                        {[side, a.pass, a.incomplete, a.p50, a.p95, a.calls, a.tokens, a.images, a.clips].map((v, i) => (
                          <td key={i}>{v}</td>
                        ))}
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
            <p>
              Pass uses completed deterministic checks. Expand a suite for criteria and grade ranges. Calls and tokens cover
              generation only.
            </p>
          </div>
          {selected && (
            <div className="panel">
              <div className="row between">
                <h2>{selected.name}</h2>
                <button onClick={() => review(undefined)}>Close review</button>
              </div>
              <div className="reviews">
                {[selected.baseline, selected.candidate].map(
                  (value, i) =>
                    value && (
                      <div key={value.id}>
                        <h3>{i ? 'Candidate' : 'Baseline'}</h3>
                        <ReviewForm row={selected} value={value} review={data.reviews.find(r => r.id === value.id)} save={save} />
                      </div>
                    ),
                )}
              </div>
            </div>
          )}
          {rows.map(row => (
            <div className="entry" key={row.candidate.id}>
              <div>
                <b>{row.name}</b>
                <details>
                  <summary>Case checks and variation</summary>
                  {(['candidate', 'baseline'] as const).map(side => {
                    const values = rows.flatMap(r => (r.name === row.name && r.suite === row.suite && r[side] ? [r[side]!] : []));
                    if (!values.length) return null;
                    const stats = summarize(values, data.reviews);
                    return (
                      <div key={side}>
                        <b>
                          {side} · {stats.count} runs · {stats.pass} pass · {stats.p50}–{stats.p95} ms (p50–p95)
                        </b>
                        {stats.criteria.map(c => (
                          <p key={c.key}>
                            {c.key} · {c.score} · range {c.range}
                          </p>
                        ))}
                      </div>
                    );
                  })}
                </details>
                <p>
                  {row.suite} · repeat {row.repeat} · {comparison(row)} · {row.candidate.ms} ms ·{' '}
                  {Object.keys(row.candidate.checks)
                    .filter(k => !row.candidate.checks[k])
                    .join(', ')}
                </p>
              </div>
              <div className="row">
                <button
                  onClick={() => {
                    review(row);
                    window.scrollTo(0, 300);
                  }}
                >
                  Review
                </button>
                <button
                  onClick={async () => {
                    try {
                      open(await api('run/' + row.candidate.id), row.baseline ? await api('run/' + row.baseline.id) : undefined);
                    } catch {
                      setError('Snapshot unavailable.');
                    }
                  }}
                >
                  Inspect board
                </button>
              </div>
            </div>
          ))}
        </>
      )}
    </main>
  );
}
