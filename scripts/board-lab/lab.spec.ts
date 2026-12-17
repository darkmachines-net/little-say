/** @file Verifies editable languages, history, media playback and matching-only reruns from offline reports. */
import { test as base, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';

const test = base.extend<{ origin: string }>({
  /** Give each browser workflow its own network-free server and local artifacts. */
  async origin({ page }, use, info) {
    const app = fork(new URL('./test-host.ts', import.meta.url), [info.outputPath('data')], { execArgv: ['--import', 'tsx'] });
    const [origin] = await once(app, 'message');
    try {
      await page.goto(origin);
      await use(origin);
    } finally {
      app.disconnect();
    }
  },
});

test('media stages open directly on editable samples and preserve the freeform request', async ({ page, origin }, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByLabel('Board prompt').fill('My unfinished request');
  await button('Concept analysis').click();
  await page.getByLabel('pictures.analysis').fill('My custom analysis');
  await button('Speech').click();
  await expect(page.getByLabel('Board prompt')).toHaveCount(0);
  await expect(page.getByLabel('Initial draft model')).toHaveCount(0);
  await expect(page.getByLabel('speech.instructions')).toBeInViewport();
  const speech = page.getByRole('combobox', { name: 'Realtime model' });
  await expect(speech.locator('option:checked')).toHaveText('GPT Realtime 2.1 Mini');
  await expect(speech.locator('option[value="gpt-6-luna"]')).toHaveCount(0);
  await speech.selectOption({ label: 'GPT Realtime 2.1' });
  const voice = page.getByRole('combobox', { name: 'Voice', exact: true });
  await expect(voice).toHaveValue('marin');
  await expect(voice.locator('option')).toHaveText([
    'Alloy',
    'Ash',
    'Ballad',
    'Cedar',
    'Coral',
    'Echo',
    'Marin',
    'Sage',
    'Shimmer',
    'Verse',
    'Custom voice…',
  ]);
  await voice.selectOption({ label: 'Cedar' });
  await expect(page.getByLabel('Input board')).toHaveValue('Farm animals');
  await page.getByLabel('Input board').selectOption('Everyday requests');
  await page.getByLabel('Speech language').selectOption('es-ES');
  await expect(page.getByLabel('Spoken text')).toHaveValue('Más');
  await page.getByLabel('Spoken text').fill('Más por favor');
  await expect(page.getByLabel('Concept', { exact: true })).toHaveCount(0);
  await page.getByLabel('speech.instructions').fill('Read once in {{language}}.');
  await button('Preview prompt').click();
  await expect(page.getByText('Read once in es-ES.')).toBeVisible();
  await button('Back to editor').click();
  await page.screenshot({ path: info.outputPath('speech.png') });
  await button('Generate speech').click();
  await expect(page.getByText('fixture · complete')).toBeVisible();
  const history = await (await page.request.get(origin + '/api/history')).json();
  expect(history.runs).toHaveLength(1);
  const run = await (await page.request.get(origin + '/api/run/' + history.runs[0].id)).json();
  expect(run.spec).toMatchObject({ stage: 'speech', indices: [0], language: 'es-ES' });
  expect(run.spec.config.speech).toEqual({ model: 'gpt-realtime-2.1', voice: 'cedar' });
  expect(run.pictures).toEqual([]);
  expect(run.clips).toHaveLength(1);
  expect(run.clips[0].prompt).toBe('Read once in es-ES.');
  expect(run.clips[0].text).toBe('Más por favor');
  expect(run.draft.tiles[0].speech).toBe('More');
  await button('Picture selection').click();
  const matching = page.getByRole('combobox', { name: 'Matching model' });
  await expect(matching).toHaveValue('gpt-6-luna');
  await expect(page.getByLabel('Matching reasoning')).toHaveValue('low');
  await matching.selectOption('gpt-6.2-sol');
  await expect(page.getByLabel('Matching reasoning')).toHaveValue('low');
  const none = page.getByLabel('Matching reasoning').getByRole('option', { name: 'none' });
  await expect(none).toHaveJSProperty('disabled', true);
  await matching.selectOption({ label: 'Custom model…' });
  await page.getByLabel('Matching model ID').fill('my-experimental-model');
  await expect(page.getByLabel('pictures.visualRules')).toBeVisible();
  await expect(page.getByLabel('Voice', { exact: true })).toHaveCount(0);
  await page.getByLabel('Input board').selectOption('Construction vehicles');
  await page.getByLabel('Run on').selectOption('all');
  await expect(page.getByText(/Up to 6 images/)).toBeVisible();
  await button('Image generation').click();
  const image = page.getByRole('combobox', { name: 'Image model' });
  await expect(image.locator('option[value="gpt-realtime-2.1"]')).toHaveCount(0);
  await image.selectOption({ label: 'GPT Image 2.6 Flare' });
  await expect(page.getByRole('combobox', { name: 'Validation model' })).toHaveValue('gpt-6-luna');
  await expect(page.getByLabel('Validation reasoning')).toHaveValue('low');
  await button('Picture selection').click();
  await expect(matching).toHaveValue('my-experimental-model');
  await matching.selectOption('gpt-6-luna');
  await button('Tile selection').click();
  await expect(page.getByLabel('Board prompt')).toHaveValue('My unfinished request');
  await expect(page.getByLabel('pictures.analysis')).toHaveValue('My custom analysis');
  await expect(page.locator('.tile')).toHaveCount(0);
  await button('Full pipeline').click();
  await page
    .getByRole('complementary', { name: 'Generation settings' })
    .getByRole('button', { name: 'Speech', exact: true })
    .click();
  await expect(voice).toHaveValue('cedar');
  await button('Edit existing board').click();
  await expect(page.getByLabel('Edit request')).toHaveValue(/Replace/);
  await page.getByLabel('Board to edit').selectOption({ label: 'Our family' });
  await expect(page.getByLabel('Edit request')).toHaveValue(/Keep the other tiles/);
});

test('reviews the pictures offered to the matcher alongside its decision', async ({ page, origin }, info) => {
  const { config, scenarios } = await (await page.request.get(origin + '/api/setup')).json();
  const scenario = scenarios[0];
  scenario.fixed.tiles = scenario.fixed.tiles.slice(0, 1);
  const response = await page.request.post(origin + '/api/run', {
    headers: { origin, 'x-little-lab': '1' },
    data: { version: 1, scenario, config, stage: 'pictures', candidateSets: [['cow', 'sheep']] },
  });
  expect(response.ok()).toBe(true);
  const job = origin + '/api/job/' + (await response.json()).id;
  const result = async () => (await (await page.request.get(job)).json()).result;
  await expect.poll(async () => (await result())?.state).toBe('complete');
  const { id } = await result();
  const candidate = { id, checks: { valid: true }, incomplete: false, ms: 10, calls: 0, tokens: 0, images: 0, clips: 0 };
  await mkdir(info.outputPath('data', 'reports'), { recursive: true });
  await writeFile(
    info.outputPath('data', 'reports', 'matches.json'),
    JSON.stringify({
      id: randomUUID(),
      version: 1,
      datasetVersion: 2,
      started: new Date().toISOString(),
      candidate: 'default',
      live: false,
      rows: [{ suite: 'pictures', name: 'Visual matches', repeat: 1, candidate }],
    }),
  );
  await page.getByRole('button', { name: 'Evaluations', exact: true }).click();
  await expect(page.getByRole('option', { name: /Fixtures · Dataset v2/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const decision = page.locator('.thumbnail').filter({ hasText: 'Selected · cow' });
  for (const label of ['cow', 'sheep']) {
    const candidate = decision.getByAltText(label, { exact: true });
    await expect.poll(() => candidate.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
  await page.getByRole('button', { name: 'Inspect board' }).click();
  await expect(page.getByText(/1 picture matching call · no image or audio generation/)).toBeVisible();
  await expect(page.getByLabel('Run on')).toHaveCount(0);
  await page.getByLabel('Picture instruction').fill('Show a green hat');
  const rerun = page.waitForRequest(request => request.url() === origin + '/api/run');
  await page.getByRole('button', { name: 'Resolve pictures' }).click();
  expect((await rerun).postDataJSON()).toMatchObject({ stage: 'pictures', candidateSets: [['cow', 'sheep']], indices: [] });
  await expect(page.getByRole('button', { name: 'Resolve pictures' })).toBeEnabled();
});

test('keeps incomplete language edits local and pairs a refinement with the last submitted request', async ({ page, origin }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const prompt = page.getByLabel('Board prompt');
  const submitted = 'Make two cards for apple and pear';
  await prompt.fill(submitted);
  await page.getByLabel('Languages · default first').fill('en-US, es-ES');
  await button('Generate tiles').click();
  await expect(button('Result · Apple')).toBeVisible();
  await prompt.fill('Unsent changes');
  await button('Speech').click();
  const tag = page.getByRole('complementary', { name: 'Tile inspector' }).getByLabel('Language', { exact: true }).first();
  await tag.fill('en-');
  await expect(button('Generate speech')).toBeDisabled();
  await tag.fill('en-US');
  await expect(button('Generate speech')).toBeEnabled();
  await button('Tile selection').click();
  await page.getByLabel('Follow-up request').fill('Rename the board to Fruit');
  const followup = page.waitForRequest(request => request.url() === origin + '/api/run');
  await button('Refine tiles').click();
  expect((await followup).postDataJSON().scenario.request.conversation.history[0].prompt).toBe(submitted);
  await expect(page.getByRole('heading', { name: 'Fruit', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('selective experiments preserve the pinned board and replayable media', async ({ page, origin }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(page.getByText('Offline fixtures', { exact: true })).toBeVisible();
  const prompt = page.getByLabel('Board prompt');
  await expect(prompt).toHaveValue('');
  await expect(button('Generate tiles')).toBeDisabled();
  await expect(page.locator('.tile')).toHaveCount(0);
  const model = page.getByRole('combobox', { name: 'Initial draft model' });
  await expect(model).toHaveValue('gpt-6-luna');
  await expect(page.getByRole('combobox', { name: 'Refinement model' })).toHaveValue('gpt-6-luna');
  await expect(page.getByLabel('Initial draft reasoning')).toHaveValue('low');
  await expect(page.getByLabel('Refinement reasoning')).toHaveValue('low');
  await expect(page.getByLabel('Voice', { exact: true })).toHaveCount(0);
  const format = page.getByLabel('New board format');
  const { config } = await (await page.request.get(origin + '/api/setup')).json();
  await expect(format).toHaveValue('compact');
  await expect(page.getByLabel('preparation.compact')).toBeInViewport();
  await expect(page.getByLabel('preparation.compact')).toHaveValue(config.prompts.preparation.compact);
  await page.screenshot({ path: info.outputPath('blank.png') });
  await button('Preview prompt').click();
  await expect(page.locator('.expanded')).toContainText('voice=null');
  await expect(page.locator('.expanded')).toContainText('cow, sheep');
  await format.selectOption('full');
  await expect(page.getByLabel('board.instructions')).toHaveValue(config.prompts.board.instructions);
  await format.selectOption('compact');
  await expect(page.getByLabel('Starting board')).toHaveCount(0);
  await page.getByLabel('Initial draft reasoning').selectOption('medium');
  await model.selectOption({ label: 'GPT-6.1 Terra' });
  await prompt.fill('Make two cards for apple and pear');
  await button('Generate tiles').click();
  await expect(button('Result · Apple')).toBeVisible();
  const first = (await (await page.request.get(origin + '/api/history')).json()).runs[0];
  const snapshot = await (await page.request.get(origin + '/api/run/' + first.id)).json();
  expect(snapshot.spec.scenario.request.prompt).toBe('Make two cards for apple and pear');
  expect(snapshot.spec.scenario.request.board).toBeNull();
  expect(snapshot.spec.scenario.fixed).toBeUndefined();
  expect(snapshot.spec.config.draft).toEqual({ model: 'gpt-6.1-terra', effort: 'medium' });
  expect(snapshot.spec.config.draftFormat).toBe('compact');
  expect(snapshot.instructions.draft).toContain('voice=null');
  await button('Image generation').click();
  await expect(page.getByLabel('Input board')).toHaveValue('draft');
  await expect(page.getByLabel('pictures.generation')).toBeVisible();
  await page.getByLabel('Input board').selectOption('Farm animals');
  await expect(page.getByText('Sample board', { exact: true })).toBeVisible();
  await expect(page.locator('.tile img')).toHaveCount(6);
  await page.screenshot({ path: info.outputPath('lab.png'), fullPage: true });
  await button('Tile selection').click();
  await expect(button('Result · Apple')).toBeVisible();
  await button('New prompt').click();
  await expect(prompt).toHaveValue('');
  await expect(page.getByLabel('Initial draft reasoning')).toHaveValue('medium');
  await prompt.fill('Create six farm animal tiles.');
  await button('Full pipeline').click();
  await button('Run everything').click();
  await expect(page.getByText('fixture · complete')).toBeVisible();
  await expect(page.locator('.tile img').first()).toHaveJSProperty('complete', true);
  await button('Result · Cow').click();
  await expect
    .poll(() =>
      page
        .locator('audio')
        .first()
        .evaluate((el: HTMLAudioElement) => el.currentTime),
    )
    .toBeGreaterThan(0);
  await button('Pin baseline').click();
  await button('Image generation').click();
  await page.getByLabel('Select Cow').check();
  await button('Generate fresh images').click();
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await expect(inspector.getByText(/Picture · generated · forced · accepted/)).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 760 });
  await expect(inspector.getByLabel('Label', { exact: true })).toBeInViewport();
  await expect(inspector.getByLabel('Picture instruction')).toBeInViewport();
  await expect(inspector.getByLabel('Tile source')).toHaveCount(0);
  await expect(button('Color style')).toBeVisible();
  await expect(inspector.locator('audio').first()).toBeInViewport();
  await page.screenshot({ path: info.outputPath('comparison.png'), fullPage: true });
  await button('Baseline · Cow').click();
  await expect(inspector.getByLabel('Label', { exact: true })).toBeDisabled();
  await expect(inspector.getByText(/Picture · bundled/)).toBeVisible();
  await button('Candidate').click();
  await expect(inspector.getByLabel('Label', { exact: true })).toBeEditable();
  await page.setViewportSize({ width: 960, height: 720 });
  await button('Candidate · Sheep').click();
  const drawer = page.getByRole('dialog', { name: 'Tile inspector' });
  await expect(drawer.getByLabel('Label', { exact: true })).toHaveValue('Sheep');
  await drawer.getByLabel('Label', { exact: true }).fill('Lamb');
  await expect(drawer.getByLabel('Concept')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('drawer.png') });
  await page.keyboard.press('Escape');
  await expect(button('Candidate · Lamb')).toBeVisible();
  await expect(button('Baseline · Sheep')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 970 });
  await button('Candidate · Cow').click();
  await button('Speech').click();
  await page.getByLabel('speech.instructions').fill('Missing token');
  await expect(button('Generate speech')).toBeDisabled();
  await button('Reset prompt').click();
  const voice = page.getByRole('combobox', { name: 'Voice', exact: true });
  await voice.selectOption({ label: 'Custom voice…' });
  await page.getByLabel('Voice ID', { exact: true }).fill('different');
  await expect(page.getByText(/Speech · Stale/)).toBeVisible();
  await button('Tile selection').click();
  await button('Speech').click();
  await expect(voice).toHaveValue('different');
  await voice.selectOption({ label: 'Coral' });
  await expect(page.getByText(/Speech · Stale/)).toBeVisible();
  await button('Generate speech').click();
  await expect(inspector.getByText(/synthetic tone/).first()).toBeVisible();
  await button('Tile selection').click();
  await prompt.fill('A new board of my own');
  await expect(button('Generate tiles')).toBeEnabled();
  await page.getByRole('button', { name: /History/ }).click();
  await expect(button('Open')).toHaveCount(4);
  await button('Open').nth(2).click();
  await expect(page.getByText(/Picture · bundled/).first()).toBeVisible();
  await page.getByLabel('Follow-up request').fill('Rename the board to Friends');
  await button('Refine tiles').click();
  await expect(page.getByRole('heading', { name: 'Friends' })).toBeVisible();
  await expect(format).toHaveCount(0);
  await expect(page.getByLabel('board.instructions')).toHaveValue(config.prompts.board.instructions);
  await expect(page.getByRole('heading', { name: 'Refinement prompt' })).toBeVisible();
  const response = await page.request.get(origin + '/api/history');
  const history = await response.json();
  const id = history.runs.at(-2).id;
  await mkdir(info.outputPath('data', 'reports'), { recursive: true });
  await writeFile(
    info.outputPath('data', 'reports', 'sample.json'),
    JSON.stringify({
      id: randomUUID(),
      version: 1,
      started: new Date().toISOString(),
      candidate: 'default',
      live: false,
      rows: [
        {
          suite: 'complete',
          name: 'Farm animals',
          repeat: 1,
          candidate: { id, checks: { valid: true }, incomplete: false, ms: 14, calls: 0, tokens: 0, images: 0, clips: 0 },
        },
      ],
    }),
  );
  await button('Evaluations').click();
  await expect(page.getByRole('option', { name: /Fixtures · Dataset v1/ })).toHaveCount(1);
  await button('Review').click();
  await expect(page.getByText(/Reply to parent · Offline example/)).toBeVisible();
  await page.getByLabel('Parent reply').selectOption('3');
  await page.getByLabel('Suitability').selectOption('4');
  await page.getByLabel('Reviewer notes').fill('Clear artwork');
  await button('Save review').click();
  await expect(page.getByText('Saved', { exact: false }).first()).toBeVisible();
  await expect
    .poll(async () => (await (await page.request.get(origin + '/api/reports')).json()).reviews[0]?.ratings)
    .toMatchObject({ Suitability: 4, 'Parent reply': 3 });
  const denied = await page.request.post(origin + '/api/run', {
    headers: { origin: 'https://unrelated.example', 'x-little-lab': '1' },
    data: {},
  });
  expect(denied.status()).toBe(403);
  expect(errors).toEqual([]);
});
