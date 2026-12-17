/** @file Stores isolated run directories, digest-verified media and named configurations under ignored local artifacts. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { configName, configSchema, resultSchema, type RunResult, type RunSummary } from './contracts';

const root = resolve(import.meta.dirname, '../../artifacts/board-lab');
const nameHash = (name: string) => createHash('sha256').update(configName.parse(name)).digest('hex');

/** Atomically publish a complete JSON file. Readers never observe partially serialized state. */
export async function publish(directory: string, name: string, value: unknown) {
  await mkdir(directory, { recursive: true });
  const temp = join(directory, randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n');
  await rename(temp, join(directory, name + '.json'));
}

/** Enumerate only complete valid records. Invalid or future formats remain untouched on disk. */
export async function records<T>(directory: string, schema: z.ZodType<T>) {
  const files = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const rows: T[] = [];
  for (const file of files.filter(file => file.endsWith('.json'))) {
    try {
      rows.push(schema.parse(JSON.parse(await readFile(join(directory, file), 'utf8'))));
    } catch {
      /* A single unreadable record must not hide the rest of the library. */
    }
  }
  return rows;
}

const named = z.object({ name: configName, config: configSchema });
export class RunStore {
  /** Create an isolated store, with a caller-owned root for tests. */
  constructor(readonly directory = root) {}
  /** Confine generated media and resolver caches to a single run. */
  path(id: string) {
    return join(this.directory, 'runs', z.uuid().parse(id));
  }
  /** Read a completed, schema-compatible run. */
  async load(id: string) {
    const result = resultSchema.parse(JSON.parse(await readFile(join(this.path(id), 'result.json'), 'utf8')));
    if (result.id !== id) throw new Error('Inconsistent snapshot.');
    return result;
  }
  /** Publish a new immutable snapshot once its media is durable. */
  async save(result: RunResult) {
    const path = this.path(result.id);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'result.json'), JSON.stringify(resultSchema.parse(result), null, 2), { flag: 'wx' });
  }
  /** List readable runs, newest first, without returning full prompts. */
  async history() {
    const rows: RunSummary[] = [];
    const directory = join(this.directory, 'runs');
    await mkdir(directory, { recursive: true });
    for (const id of await readdir(directory)) {
      try {
        const { mode, state, started, spec } = await this.load(id);
        rows.push({ id, mode, state, started, name: spec.scenario.name, stage: spec.stage });
      } catch {
        /* Ignore unfinished or incompatible snapshots. */
      }
    }
    return rows.sort((a, b) => b.started.localeCompare(a.started));
  }
  /** Remove only a verified completed run. Each descendant owns its own media copies. */
  async delete(id: string) {
    await this.load(id);
    await rm(this.path(id), { recursive: true });
  }
  /** Read only digest-named PNG or WAV files and verify integrity before playback or reuse. */
  async media(id: string, name: string) {
    if (!/^[a-f0-9]{64}\.(png|wav)$/.test(name)) throw new Error('Invalid media name.');
    const bytes = await readFile(join(this.path(id), 'media', name));
    if (!name.startsWith(createHash('sha256').update(bytes).digest('hex'))) throw new Error('Media hash mismatch.');
    return bytes;
  }
  /** Save a validated local preset independently of generated run history. */
  async configure(value: unknown) {
    const row = named.parse(value);
    await publish(join(this.directory, 'configs'), nameHash(row.name), row);
  }
  /** List version-compatible named presets. */
  configs() {
    return records(join(this.directory, 'configs'), named);
  }
}
