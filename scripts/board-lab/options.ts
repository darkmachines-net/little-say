/** @file Parses Little Lab launch options before loading credentials or starting billable work. */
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
