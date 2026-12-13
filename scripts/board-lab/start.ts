/** @file Starts the loopback playground with Little Lab's default live mode or explicit offline fixtures. */
import { playgroundLive } from './options';
import { environment } from './providers';
import { createLab } from './server';

const runtime = await environment(playgroundLive(process.argv.slice(2)));
const app = await createLab(runtime);
const url = await app.listen({ host: '127.0.0.1', port: 0 });
console.log('Little Lab · ' + (runtime.live ? 'Live · billable' : 'Offline fixtures') + ' · ' + url);
for (const event of ['SIGINT', 'SIGTERM'])
  process.once(event, () => {
    void app.close();
  });
