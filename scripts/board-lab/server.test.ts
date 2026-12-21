/** @file Exercises loopback admission and competing run requests while a source snapshot is being read. */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { environment } from './providers';
import { scenarios } from './scenarios';
import { createLab } from './server';
import { RunStore } from './storage';

it('reserves one run before snapshot lookup and releases it on failure without accepting cross-origin work', async () => {
  const store = new RunStore(await mkdtemp(join(tmpdir(), 'little-lab-server-')));
  const runtime = await environment(false);
  const app = await createLab(runtime, store);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const headers = { origin, 'x-little-lab': '1', 'content-type': 'application/json' };
  const body = JSON.stringify({
    version: 1, stage: 'tiles', config: runtime.config, scenario: scenarios[0], source: randomUUID(),
  });
  const start = (requestHeaders: HeadersInit = headers) =>
    fetch(origin + '/api/run', { method: 'POST', headers: requestHeaders, body });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const read = vi.spyOn(store, 'load').mockImplementationOnce(async () => {
    await gate;
    throw new Error('Private filesystem failure.');
  });
  try {
    expect((await start({ ...headers, origin: 'https://example.org' })).status).toBe(403);
    expect((await start({ origin, 'content-type': 'application/json' })).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
    const first = start();
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect((await start()).status).toBe(409);
    expect(read).toHaveBeenCalledOnce();
    release();
    const failed = await first;
    expect(failed.status).toBe(400);
    expect(await failed.text()).not.toContain('Private filesystem failure');
    expect((await start()).status).toBe(400);
    expect(read).toHaveBeenCalledTimes(2);
    expect(await store.history()).toEqual([]);
  } finally {
    release();
    await app.close();
    await rm(store.directory, { recursive: true, force: true });
  }
});
