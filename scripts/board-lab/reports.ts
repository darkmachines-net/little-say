/** @file Exposes local evaluation summaries and saves human reviews separately from immutable model results. */
import type { FastifyInstance } from 'fastify';
import { join } from 'node:path';
import { reportSchema, reviewSchema } from './scores';
import { publish, records, type RunStore } from './storage';

/** Add local read and review endpoints without any provider execution surface. */
export function addReports(app: FastifyInstance, store: RunStore) {
  const reviews = join(store.directory, 'reviews');
  app.get('/api/reports', async () => ({
    reports: (await records(join(store.directory, 'reports'), reportSchema)).sort((a, b) => b.started.localeCompare(a.started)),
    reviews: await records(reviews, reviewSchema),
  }));
  app.post('/api/review', async request => {
    const review = reviewSchema.parse(request.body);
    await store.load(review.id);
    await publish(reviews, review.id, review);
    return review;
  });
}
