/** @file Saves optional Chromium counters before Playwright replaces a document and again before closing its page. */
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { test as base, type Page } from '@playwright/test';

export { expect, type Locator, type Page, type Route } from '@playwright/test';

/** Start before navigation and return a flush callback to run before a primary or secondary page closes. */
export async function measurePage(page: Page) {
  const directory = process.env.TEST_COVERAGE_DIR;
  if (!directory || page.context().browser()?.browserType().name() !== 'chromium') return;
  const session = await page.context().newCDPSession(page);
  await session.send('Profiler.enable');
  await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  async function checkpoint() {
    if (page.url() === 'about:blank') return;
    const { result } = await session.send('Profiler.takePreciseCoverage');
    const prefix = `http://127.0.0.1:${process.env.TEST_API_PORT}/_expo/static/js/web/`;
    const bundles = result.filter(script => script.url.startsWith(prefix) && script.url.endsWith('.js'));
    if (bundles.length) await writeFile(join(directory!, randomUUID() + '.json.gz'), gzipSync(JSON.stringify(bundles), { level: 1 }));
  }
  // Chromium can discard the previous document's counters before navigation events reach Node.
  // Await the snapshot before issuing the command, without routing requests or disabling caches.
  const { goto, reload, goBack, goForward } = page;
  page.goto = async (...args) => { await checkpoint(); return goto.apply(page, args); };
  page.reload = async (...args) => { await checkpoint(); return reload.apply(page, args); };
  page.goBack = async (...args) => { await checkpoint(); return goBack.apply(page, args); };
  page.goForward = async (...args) => { await checkpoint(); return goForward.apply(page, args); };
  return async () => {
    Object.assign(page, { goto, reload, goBack, goForward });
    try { await checkpoint(); } finally { await session.detach(); }
  };
}

/** Use the same page fixture for normal and coverage runs, including beforeEach hooks. */
export const test = base.extend({
  /** Flush even on assertion failures so teardown doesn't depend on navigation state. */
  page: async ({ page }, use) => {
    const flush = await measurePage(page);
    try { await use(page); } finally { await flush?.(); }
  },
});
