/** @file Parses Little Lab launch options and rejects empty or ambiguous filters before billable work. */
import { parseArgs } from 'node:util';

const modeOptions = { live: { type: 'boolean' }, offline: { type: 'boolean' } } as const;

function liveMode({ live, offline }: { live?: boolean; offline?: boolean }) {
  if (live && offline) throw new Error('Choose either --live or --offline.');
  return !offline;
}

/** Start the playground live unless the caller explicitly requests fixtures. */
export function playgroundLive(args: string[]): boolean {
  if (args.length > 1) throw new Error('Usage: npm run lab:boards [-- --offline | --live]');
  return liveMode(parseArgs({ args, options: modeOptions }).values);
}

/** Resolve batch options with live generation by default and optional model grading for live runs only. */
export function evaluationOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      ...modeOptions,
      config: { type: 'string', default: 'default' },
      baseline: { type: 'string' },
      suite: { type: 'string' },
      filter: { type: 'string' },
      case: { type: 'string' },
      repeat: { type: 'string', default: '1' },
      judge: { type: 'boolean' },
      fresh: { type: 'boolean' },
    },
  });
  const live = liveMode(values);
  if (values.judge && !live) throw new Error('The model judge cannot run with --offline.');
  if (values.case !== undefined && values.filter !== undefined) throw new Error('Choose either --case or --filter.');
  for (const key of ['case', 'filter', 'suite', 'config', 'baseline'] as const) {
    if (values[key] !== undefined && !values[key].trim()) throw new Error('--' + key + ' cannot be empty.');
  }
  const repeat = Number(values.repeat);
  if (!Number.isSafeInteger(repeat) || repeat < 1) throw new Error('Repeat must be a positive integer.');
  return { ...values, live, repeat };
}
