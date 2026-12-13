/** @file Provides the local API client, comparison helpers, pipeline icons and reusable lab controls. */
import { useState, type ReactNode } from 'react';
import { differences, type GenerationConfig, type GenerationScenario, type RunSummary } from '../contracts';
import type { BoardContext, CatalogEntry } from '@little-say/core';

export type Setup = {
  live: boolean;
  images: boolean;
  config: GenerationConfig;
  scenarios: GenerationScenario[];
  samples: BoardContext[];
  artwork: Record<string, CatalogEntry['provenance']>;
};
export type History = { runs: RunSummary[]; configs: { name: string; config: GenerationConfig }[] };

/** Read JSON responses without exposing transport details to the UI. Mutations require a same-origin header. */
export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const response = await fetch('/api/' + path, {
    method,
    headers: { 'X-Little-Lab': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Request failed.');
  return data;
}

/** Download an editable JSON snapshot without granting the server a working-tree path. */
export function download(name: string, data: unknown) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }));
  a.download = name + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const paths = {
  spark: 'M10 3Q10 12 2 12Q10 12 10 21Q10 12 18 12Q10 12 10 3ZM18 2V8M15 5H21M19 16V21M16.5 18.5H21.5',
  play: 'M6 4l13 8-13 8Z',
  pin: 'M9 3h6l1 7 4 4H4l4-4Z M12 14v7',
  clock: 'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l4 2',
  close: 'M6 6l12 12M6 18 18 6',
  refresh: 'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',
  sound: 'M3 9h4l5-4v14l-5-4H3Z M16 9q3 3 0 6 M19 6q6 6 0 12',
  sliders: 'M3 6h4m4 0h10M3 18h10m4 0h4M3 12h11m4 0h3 M7 4v4h4V4H7 M13 16v4h4v-4h-4 M14 10v4h4v-4h-4',
  grid: 'M3 3h7v7H3Z M14 3h7v7h-7Z M3 14h7v7H3Z M14 14h7v7h-7Z',
  edit: 'M4 16 16 4l4 4L8 20H4Z M13 7l4 4',
  save: 'M5 3h12l4 4v14H3V3Z M8 3v6h8V3 M8 21v-7h8v7',
  export: 'M12 3v12M7 10l5 5 5-5M4 16v5h16v-5',
  check: 'M4 12l5 5L20 6',
  chart: 'M5 20V9M12 20V4M19 20v-7',
  image: 'M3 4h18v16H3Z M3 16l6-6 5 5 3-3 4 4 M16 8h1',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};
/** Decorative line icon with its label provided by the surrounding control. */
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill={name === 'play' ? 'currentColor' : 'none'}
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

/** Render an accessible labeled control with optional contextual actions. */
export function Field({ label, children, extra }: { label: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="field">
      <label>
        <span>{label}</span>
        {children}
      </label>
      {extra}
    </div>
  );
}

/** Collapse unchanged content and show before and after values verbatim. */
export function Changes({ before, after, title }: { before: unknown; after: unknown; title: string }) {
  const rows = differences(before, after);
  return (
    <details>
      <summary>
        {title} <span className="count">{rows.length}</span>
      </summary>
      {rows.map(row => (
        <div className="diff" key={row.key}>
          <b>{row.key}</b>
          <pre>
            {String(row.before === undefined ? '—' : typeof row.before === 'object' ? JSON.stringify(row.before) : row.before)}
          </pre>
          <pre>{String(row.after === undefined ? '—' : typeof row.after === 'object' ? JSON.stringify(row.after) : row.after)}</pre>
        </div>
      ))}
      {!rows.length && <p>No changes</p>}
    </details>
  );
}

/** Allow partially typed comma-separated values until the user leaves the field. */
export function ListInput({ values, change }: { values: string[]; change: (values: string[]) => void }) {
  const [raw, setRaw] = useState<string>();
  return (
    <input
      value={raw ?? values.join(', ')}
      onBlur={() => setRaw(undefined)}
      onChange={e => {
        setRaw(e.target.value);
        change(
          e.target.value
            .split(',')
            .map(v => v.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}
