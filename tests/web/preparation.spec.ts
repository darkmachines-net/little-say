/** @file Verifies word previews during lookup and durable saving of downloaded pictures when generation stops. */

import { expect, test } from '@playwright/test';
import { waitForAiTurn } from './boardEditor';
import { openExistingLibrary } from './existingLibrary';
import seeds from '../../apps/server/src/pictures/data/picture-seeds.json' with { type: 'json' };

test('shows editable words during picture lookup without an acceptance action', async ({ page }) => {
  let id = '';
  const batch = () => ({ id, state: 'working', tiles: [0, 1].map(index => ({ index, state: 'finding' })) });
  await page.route('**/api/pictures/batches/*', route => route.fulfill({ json: batch() }));
  await page.route('**/api/boards/propose', route => {
    id = route.request().postDataJSON().preparationId;
    return route.fulfill({ json: { preparation: batch(), boardId: null, baseRevision: null, proposal: { title: 'Animals and machines', explanation: 'Here is your draft.', needsClarification: false, picturePolicy: { mode: 'auto', style: 'color', consistent: false }, tiles: [
      { existingId: null, label: 'Cow', speech: 'Cow', language: 'en-US', emoji: '🐄', color: 'sage' },
      { existingId: null, label: 'Excavator', speech: 'Excavator', language: 'en-US', emoji: '🚜', color: 'peach' },
    ] } } });
  });
  await openExistingLibrary(page);
  await page.getByRole('button', { name: 'New board', exact: true }).click();
  await page.getByLabel('Message to AI', { exact: true }).fill('Cow and excavator');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toBeEnabled();
  await expect(page.getByTestId('editor-preview').getByRole('button')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Keep changes', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('board-assistant').getByText('Finding pictures · 0 of 2 ready', { exact: true })).toBeVisible();
});

test('saves exactly the visible draft and cancels pending generation', async ({ page }) => {
  const seed = seeds['mulberry-806']; let batchId = ''; let cancelled = false; let polls = 0;
  await page.route('**/api/boards/propose', route => {
    const input = route.request().postDataJSON(); batchId = input.preparationId;
    return route.fulfill({ json: { boardId: null, baseRevision: null, proposal: { title: 'Animals and machines', explanation: 'Here is your draft.', needsClarification: false, picturePolicy: { mode: 'auto', style: 'color', consistent: false }, tiles: [
      { existingId: null, label: 'Cow', speech: 'Cow', language: 'en-US', emoji: '🐄', color: 'sage' },
      { existingId: null, label: 'Excavator', speech: 'Excavator', language: 'en-US', emoji: '🚜', color: 'peach' },
    ] }, preparation: { id: batchId, state: 'working', tiles: [{ index: 0, state: 'ready', result: { kind: 'generated', assetId: seed.digest, description: 'cow', model: 'fixture', style: 'color' } }, { index: 1, state: 'generating' }] } } });
  });
  await page.route('**/api/pictures/assets/**', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(seed.png, 'base64') }));
  await page.route('**/api/pictures/batches/**', async route => {
    if (route.request().url().endsWith('/cancel')) { cancelled = true; await route.fulfill({ json: {} }); return; }
    polls++; await route.fulfill({ json: { id: batchId, state: 'working', tiles: [{ index: 0, state: 'ready' }, { index: 1, state: 'generating' }] } });
  });
  await openExistingLibrary(page);
  await page.getByRole('button', { name: 'New board', exact: true }).click();
  await page.getByLabel('Message to AI', { exact: true }).fill('Cow and excavator');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByTestId('card-picture')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop request', exact: true })).toBeEnabled();
  await expect(page.getByText('Generating illustration', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stop request', exact: true }).click();
  await waitForAiTurn(page);
  await expect.poll(() => cancelled).toBe(true);
  const saved = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => { const open = indexedDB.open('little-say'); open.onsuccess = () => resolve(open.result); });
    const library = await new Promise<any>(resolve => { const read = db.transaction('state').objectStore('state').get('library'); read.onsuccess = () => resolve(read.result); }); db.close(); return library;
  });
  const board = saved.boards.find((board: any) => board.title === 'Animals and machines');
  expect(board.tiles[0].illustration.assetId).toBe(seed.digest); expect(board.tiles[1].illustration.kind).toBe('emoji');
  const stopped = polls; await page.waitForTimeout(800); expect(polls).toBe(stopped);
});
