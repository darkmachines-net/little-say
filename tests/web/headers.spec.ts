/** @file Checks responsive headers and actions across account entry, empty Home, Settings and the editor. */

import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { openExistingLibrary } from './existingLibrary';
import { openBoardLanguages, openBoardPictures } from './boardEditor';
import { openSignedInApp } from './accountFixture';

async function headerGeometry(page: Page, title?: string, backLabel?: string) {
  const header = page.getByTestId('app-header').last();
  const bar = page.getByTestId('app-header-bar').last();
  await expect(bar).toBeVisible();
  const settings = bar.getByRole('button', { name: 'Settings', exact: true });
  if (await settings.count() && !title) {
    await expect(settings).toHaveText('');
    // React Native applies its Dimensions update after the browser viewport changes.
    await expect.poll(async () => (await bar.boundingBox())?.height).toBe(page.viewportSize()!.width < 600 ? 64 : 76);
  }
  if (title) await expect(bar.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const bounds = (await bar.boundingBox())!;
  // A contextual toolbar must not create a second row beneath the navigation bar.
  expect((await header.boundingBox())!.height).toBe(bounds.height + 1);
  if (title) {
    const heading = page.getByRole('heading', { name: title, exact: true });
    await expect(heading).toHaveCount(1);
    if (title === 'Edit' || title === 'Create') {
      const label = heading.getByText(title, { exact: true });
      expect(await label.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    await expect(bar.locator('img')).toHaveCount(0);
    const headingBox = (await heading.boundingBox())!;
    expect(headingBox.y).toBeGreaterThanOrEqual(bounds.y);
    expect(headingBox.y + headingBox.height).toBeLessThanOrEqual(bounds.y + bounds.height);
    if (backLabel) {
      const back = (await bar.getByRole('button', { name: backLabel, exact: true }).boundingBox())!;
      expect(back.x + back.width).toBeLessThanOrEqual(headingBox.x);
      for (const button of await bar.getByRole('button').all()) {
        if (await button.getAttribute('aria-label') === backLabel) continue;
        expect((await button.boundingBox())!.x).toBeGreaterThanOrEqual(headingBox.x + headingBox.width);
      }
    }
  } else {
    await expect(bar.getByText('Little Say', { exact: true })).toBeVisible();
    await expect(bar.locator('img')).toBeVisible();
  }
  for (const button of await bar.getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  return { height: bounds.height, x: bounds.x, width: bounds.width };
}

for (const viewport of [{ width: 320, height: 740 }, { width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`parent pages use one conventional navigation row at ${viewport.width} units`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      Object.defineProperty(window.speechSynthesis, 'getVoices', { configurable: true, value: () => [
        { voiceURI: 'header-en', name: 'Test English', lang: 'en-US', localService: true },
      ] });
      Element.prototype.requestFullscreen = async () => {};
    });
    await openExistingLibrary(page, { voiceSources: { 'en-US': 'device', 'ru-RU': 'device' } });
    await mkdir('artifacts/screenshots/headers', { recursive: true });
    const dashboard = await headerGeometry(page);
    await page.screenshot({ path: `artifacts/screenshots/headers/home-${viewport.width}.png` });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    expect(await headerGeometry(page, 'Settings', 'Boards')).toEqual(dashboard);
    await page.screenshot({ path: `artifacts/screenshots/headers/settings-${viewport.width}.png` });
    await page.getByRole('button', { name: 'Languages', exact: true }).click();
    expect(await headerGeometry(page, 'Languages', 'Settings')).toEqual(dashboard);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Boards', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Sign-in methods', exact: true }).click();
    expect(await headerGeometry(page, 'Sign-in methods', 'Settings')).toEqual(dashboard);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Boards', exact: true }).click();
    await page.getByRole('button', { name: 'New board', exact: true }).click();
    expect(await headerGeometry(page, 'Create', 'Boards')).toEqual(dashboard);
    await page.screenshot({ path: `artifacts/screenshots/headers/ai-${viewport.width}.png` });
    await openBoardPictures(page);
    await expect(page.getByRole('heading', { name: 'Board pictures', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close Board pictures', exact: true }).click();
    await page.getByRole('button', { name: 'Boards', exact: true }).click();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Farmyard friends', exact: true }).click();
    expect(await headerGeometry(page, 'Edit', 'Boards')).toEqual(dashboard);
    await expect(page.getByRole('heading', { name: 'Edit', exact: true })).toBeFocused();
    // The short route heading and every toolbar action fit even on the smallest phone viewport.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByTestId('app-header').getByRole('button', { name: 'Languages', exact: true })).toHaveCount(0);
    await page.screenshot({ path: `artifacts/screenshots/headers/editor-${viewport.width}.png` });
    await openBoardLanguages(page);
    await page.getByRole('button', { name: 'Close Board languages', exact: true }).click();
    await page.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.getByTestId('play-board')).toBeVisible();
    await expect(page.getByTestId('app-header')).toHaveCount(0);
    await expect(page.getByTestId('board-back')).toBeVisible();
  });
}

test('privacy opens offline before sign-in and preserves the email form', async ({ page, context }) => {
  await mkdir('artifacts/screenshots', { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app');
  const privacy = page.getByRole('button', { name: 'Privacy Policy', exact: true });
  await expect(privacy).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Sign in with Email' })).toBeEnabled();
  await page.screenshot({ path: 'artifacts/screenshots/privacy-welcome.png', animations: 'disabled' });
  await context.setOffline(true);
  for (const width of [390, 820]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1024 });
    await privacy.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Privacy Policy', exact: true })).toBeInViewport();
    await expect(page.getByText(/never sends personal photo images to OpenAI/)).toBeVisible();
    await expect(page.getByText(/Unsynced changes can be lost/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'OpenAI data policy' })).toHaveCount(0);
    await page.screenshot({ path: `artifacts/screenshots/privacy-${width}.png`, animations: 'disabled' });
    const deletion = page.getByText(/Access to backups stops/);
    await deletion.scrollIntoViewIfNeeded();
    await expect(deletion).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: 'Close Privacy Policy' }).click();
    if (width === 390) {
      await page.getByRole('button', { name: 'Sign in with Email' }).click();
      await page.getByLabel('Email', { exact: true }).fill('parent@example.test');
    }
  }
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('parent@example.test');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('account-welcome')).toBeVisible();
});

test('welcome anchors account actions below its artwork while forms and empty Home keep compact route headers', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/app');
  await expect(page.getByRole('button', { name: 'Continue without an account', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Little Say: Learn to Talk!', exact: true })).toBeVisible();
  await expect(page.getByTestId('app-header')).toHaveCount(0);
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 740 }]) {
    await page.setViewportSize(viewport);
    const actions = page.getByTestId('account-welcome-actions');
    await expect(page.getByText('Make your own custom speaking soundboards for learning new words in seconds.', { exact: true })).toBeVisible();
    await expect(page.getByText("Free with no ads to support your child's learning.", { exact: true })).toBeVisible();
    await expect.poll(async () => {
      const box = (await actions.boundingBox())!;
      return Math.abs(viewport.height - box.y - box.height - 20);
    }).toBeLessThan(2);
    await expect(actions.getByRole('button', { name: 'Create Little Say account', exact: true })).toBeInViewport();
    await expect(actions.getByRole('button', { name: 'Sign in with Email', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByRole('button', { name: 'Sign in with Email', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  const desktop = await headerGeometry(page, 'Sign in', 'Back');
  await page.setViewportSize({ width: 320, height: 740 });
  await expect.poll(async () => (await page.getByTestId('app-header-bar').last().boundingBox())!.height).toBeLessThan(desktop.height);
  const phone = await headerGeometry(page, 'Sign in', 'Back');
  expect(phone.height).toBeLessThan(desktop.height);
  await openSignedInApp(page);
  await expect(page.getByText('No boards yet', { exact: true })).toBeVisible();
  expect(await headerGeometry(page)).toEqual(phone);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  expect(await headerGeometry(page, 'Settings', 'Boards')).toEqual(phone);
  await page.getByRole('button', { name: 'Boards', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New board', exact: true })).toBeVisible();
});
