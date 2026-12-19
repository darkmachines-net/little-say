/** @file Types the untyped V8 counter merge used for repeated loads of one bundle. */
declare module '@bcoe/v8-coverage' {
  import type { Profiler } from 'node:inspector';
  /** Combine a nonempty batch of matching scripts, consuming their original ranges. */
  export function mergeScriptCovs(scripts: Profiler.ScriptCoverage[]): Profiler.ScriptCoverage;
}
