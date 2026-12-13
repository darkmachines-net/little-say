/** @file Summarizes versioned reports and distinguishes interruptions and unmatched checks from ties. */
import { z } from 'zod';

export const suites = ['boards', 'pictures', 'speech', 'complete'] as const;
export type Suite = (typeof suites)[number];
const scores = z.record(z.string(), z.number().min(1).max(5));
export const reviewSchema = z.object({ id: z.uuid(), ratings: scores, notes: z.string().max(4000) });
export type Review = z.infer<typeof reviewSchema>;
export const measurementSchema = z.object({
  id: z.uuid(),
  checks: z.record(z.string(), z.boolean()),
  incomplete: z.boolean(),
  ms: z.number(),
  calls: z.number(),
  tokens: z.number(),
  images: z.number(),
  clips: z.number(),
  model: scores.optional(),
  reason: z.string().optional(),
});
export type Measurement = z.infer<typeof measurementSchema>;
const row = z.object({
  suite: z.enum(suites),
  name: z.string(),
  repeat: z.number(),
  candidate: measurementSchema,
  baseline: measurementSchema.optional(),
  judgeError: z.boolean().optional(),
  interrupted: z.boolean().optional(),
});
export const reportSchema = z.object({
  version: z.literal(1),
  datasetVersion: z.number().int().positive().default(1),
  id: z.uuid(),
  started: z.string(),
  live: z.boolean(),
  candidate: z.string(),
  baseline: z.string().optional(),
  grader: z.object({ model: z.string(), version: z.number(), effort: z.string() }).optional(),
  rows: z.array(row),
});
export type Report = z.infer<typeof reportSchema>;
export type ReportRow = Report['rows'][number];

const pct = (n: number) => Math.round(n * 100) + '%';
const mean = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0) / numbers.length;

/** Aggregate independently per criterion. Never count missing grades as a zero. */
export function summarize(values: Measurement[], reviews: Review[]) {
  const latency = values.map(v => v.ms).sort((a, b) => a - b);
  const percentile = (p: number) => latency[Math.ceil(p * latency.length) - 1];
  const criteria: Record<string, number[]> = {};
  const complete = values.filter(v => !v.incomplete);
  for (const value of values) {
    for (const [key, passed] of Object.entries(value.checks)) (criteria['Check · ' + key] ??= []).push(Number(passed));
    for (const [key, score] of Object.entries(value.model ?? {})) (criteria['Model · ' + key] ??= []).push(score);
    const review = reviews.find(r => r.id === value.id);
    for (const [key, score] of Object.entries(review?.ratings ?? {})) (criteria['Human · ' + key] ??= []).push(score);
  }
  const sum = (key: 'calls' | 'tokens' | 'images' | 'clips') => values.reduce((total, v) => total + v[key], 0);
  return {
    count: values.length,
    incomplete: values.length - complete.length,
    pass: complete.length ? pct(complete.filter(v => Object.values(v.checks).every(Boolean)).length / complete.length) : '—',
    p50: percentile(0.5),
    p95: percentile(0.95),
    calls: sum('calls'),
    tokens: sum('tokens'),
    images: sum('images'),
    clips: sum('clips'),
    criteria: Object.entries(criteria).map(([key, numbers]) => ({
      key,
      count: numbers.length,
      score: key.startsWith('Check') ? pct(mean(numbers)) : mean(numbers).toFixed(2) + '/5',
      range: Math.min(...numbers) + '–' + Math.max(...numbers),
    })),
  };
}

/** Compare matched deterministic criteria, keeping missing runs and grader failures visible. */
export function comparison(row: ReportRow) {
  const { candidate: a, baseline: b } = row;
  if (a.incomplete || b?.incomplete || row.judgeError || row.interrupted) return 'Incomplete';
  if (!b) return Object.values(a.checks).every(Boolean) ? 'Pass' : 'Fail';
  const shared = Object.keys(a.checks).filter(k => Object.hasOwn(b.checks, k));
  const delta = shared.map(k => Number(a.checks[k]) - Number(b.checks[k]));
  if (delta.includes(1) && delta.includes(-1)) return 'Mixed';
  if (delta.includes(1)) return 'Improved';
  if (delta.includes(-1)) return 'Regressed';
  return shared.length && shared.length === Object.keys(a.checks).length && shared.length === Object.keys(b.checks).length
    ? 'Tie' : 'Incomplete';
}
