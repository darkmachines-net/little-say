/** @file Boots a network-free lab for one Playwright worker and reports the ephemeral URL over IPC. */
import { createLab } from './server';
import { environment } from './providers';
import { RunStore } from './storage';

if (!process.send || !process.argv[2]) throw new Error('A test worker must own the store.');
const app = await createLab(await environment(false), new RunStore(process.argv[2]));
process.on('disconnect', () => {
  void app.close();
});
process.send(await app.listen({ host: '127.0.0.1', port: 0 }));
