import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import type { ElementHandle, Page } from '@playwright/test';
import { test, expect, expectPads, stateTimeout } from './browser';
import { connectStore, startEachPageOnSocket } from './database';
import { expectDocumentLanguage } from './document-language';
import { measureElements, resize } from './layout';
import { readSetting, seedSavedPacks, seedSavedThemes, themeSetting } from './saved-packs';

declare global {
  interface Window { liveThemeUrls: Set<string> }
}

const settingsButton = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true });
const title = (page: Page) => page.getByRole('heading', { name: 'Settings', exact: true });
const card = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });
const liveUrls = (page: Page) => page.evaluate(() => window.liveThemeUrls.size);
const row = (page: Page, title: string) => page.getByRole('option', { name: `${title} by Tests`, exact: true });

/** A theme with its own button and background pictures, so its preview has pictures to hold. */
async function pictureTheme(name: string) {
  const zip = new JSZip();
  zip.file('theme.json', JSON.stringify({ name, author: 'Tests' }));
  for (const file of ['btn.png', 'phantom.png', 'playbg.png']) zip.file(file, await readFile(`public/theme/${file}`));
  return { name: 'theme.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

test.beforeEach(async ({ page }) => {
  await startEachPageOnSocket(page.context());
  await page.addInitScript(() => {
    window.liveThemeUrls = new Set();
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = object => {
      const url = createObjectURL.call(URL, object);
      if (object instanceof Blob && object.type.startsWith('image/')) window.liveThemeUrls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { window.liveThemeUrls.delete(url); revokeObjectURL.call(URL, url); };
  });
  await page.goto('/play');
  await seedSavedPacks(page, [
    { id: 'alpha', title: 'Alpha', producerName: 'Tests', addedAt: 2 },
    { id: 'bravo', title: 'Bravo', producerName: 'Tests', addedAt: 1 },
  ]);
  await page.reload();
  await expect(page.getByRole('option')).toHaveCount(2);
});

test('settings open beside the packs from the keyboard, and Escape, a pack or the store leaves them', async ({ page, context }) => {
  const database = await connectStore(context, 0);
  await page.reload();
  await database.publish(0);
  await row(page, 'Bravo').click();
  await settingsButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toBeFocused();
  await expect(row(page, 'Bravo')).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('Escape');
  await expect(title(page)).toHaveCount(0);
  await expect(settingsButton(page)).toBeFocused();
  await expect(row(page, 'Bravo')).toHaveAttribute('aria-selected', 'true');

  await settingsButton(page).click();
  await row(page, 'Bravo').click();
  await expect(title(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Bravo', exact: true })).toBeVisible();

  await settingsButton(page).click();
  await page.getByRole('button', { name: /^Store/ }).click();
  await expect(page.getByRole('dialog', { name: 'Store', exact: true })).toBeVisible();
  await expect(title(page)).toHaveCount(0);
});

test('a theme is added, previewed, applied, reset and deleted, and its pictures are let go', async ({ page }, info) => {
  await seedSavedThemes(page, [{ id: 'broken', name: 'Broken theme', author: 'Tests', addedAt: 1 }]);
  await page.reload();
  await settingsButton(page).click();
  await expect(card(page, 'Default theme').getByText('In use', { exact: true })).toBeVisible();
  // The seeded archive is empty: an unlit board, and no message.
  await expect(card(page, 'Broken theme').locator('[data-theme-preview="none"]')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('');

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add theme', exact: true }).click();
  await (await chooser).setFiles(await pictureTheme('Picture theme'));
  const added = card(page, 'Picture theme');
  await expect(added.getByText('In use', { exact: true })).toBeVisible({ timeout: stateTimeout });
  await expect(added.locator('[data-theme-preview="theme"]')).toHaveCSS('background-image', /^url\("blob:/);
  await info.attach('themes', { body: await page.screenshot(), contentType: 'image/png' });
  const previewUrls = 3;
  // Importing also reads the archive once for its name; closing must let go of the preview's own.
  const withPreview = await liveUrls(page);
  await page.keyboard.press('Escape');
  await expect(title(page)).toHaveCount(0);
  expect(withPreview - await liveUrls(page)).toBe(previewUrls);

  await settingsButton(page).click();
  await expect.poll(() => liveUrls(page)).toBe(withPreview);
  const original = card(page, 'Default theme');
  await original.getByRole('button', { name: 'Apply', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(original.getByText('In use', { exact: true })).toBeFocused();
  await expect.poll(() => themeSetting(page)).toBe('');
  await added.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(added.getByText('In use', { exact: true })).toBeVisible();
  await expect.poll(() => themeSetting(page)).toMatch(/^Picture theme/);

  await added.getByRole('button', { name: 'Delete theme', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(added).toHaveCount(1);
  await added.getByRole('button', { name: 'Delete theme', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(added).toHaveCount(0);
  await expect(original.getByText('In use', { exact: true })).toBeVisible();
  await expect.poll(() => liveUrls(page)).toBe(withPreview - previewUrls);
  await expect.poll(() => themeSetting(page)).toBe('');
});

test('play choices are stored under the play menu\'s own settings and read back', async ({ page }) => {
  await settingsButton(page).click();
  const slide = page.getByRole('switch', { name: 'Slide across pads', exact: true });
  const trace = page.getByRole('combobox', { name: 'Trace style', exact: true });
  await expect(slide).not.toBeChecked();
  await slide.click();
  await trace.selectOption('lines');
  await expect.poll(() => readSetting(page, 'slideMode')).toBe('true');
  await expect.poll(() => readSetting(page, 'traceLogStyle')).toBe('lines');
  await page.reload();
  await settingsButton(page).click();
  await expect(slide).toBeChecked();
  await expect(trace).toHaveValue('lines');
});

test('the first-play guide opens the selected pack with its outlined pad', async ({ page }) => {
  await row(page, 'Bravo').click();
  await settingsButton(page).click();
  await page.getByRole('button', { name: 'Show the first-play guide again', exact: true }).click();
  await expectPads(page);
  await expect(page).toHaveURL(/pack=bravo/);
  await expect(page.locator('[data-first-pad-outline]')).toHaveAttribute('data-first-pad-outline', '1,0');
});

test('the Launchpad row shows the connection made in its dialog, which Escape closes alone', async ({ page }) => {
  // A browser not asked yet: opening the settings asks for nothing.
  await page.evaluate(() => { window.browserProbe.midi.permission = { sysex: 'prompt', plain: 'prompt' }; });
  await settingsButton(page).click();
  const launchpad = page.getByRole('button', { name: /^Launchpad/ });
  await expect(launchpad).toHaveText(/Not connected$/);
  expect(await page.evaluate(() => window.browserProbe.midi.requests.length)).toBe(0);
  await launchpad.click();
  const dialog = page.getByRole('dialog', { name: 'Launchpad Settings', exact: true });
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Reconnect', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(title(page)).toBeVisible();
  await expect(launchpad).toBeFocused();
  await expect(launchpad).toHaveText(/LaunchpadConnected$/);
});

test('choosing a language changes the player and returns to the settings', async ({ page, checkedPage }) => {
  await settingsButton(page).click();
  await checkedPage.navigate(() => page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ko'), { waitForDocument: true });
  await expectDocumentLanguage(page, 'ko');
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
  // Only that choice returns here.
  await page.reload();
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('heading', { name: '설정', exact: true })).toHaveCount(0);
});

for (const [name, viewport, textScale] of [
  ['phone', { width: 390, height: 760 }, 100], ['small phone with large text', { width: 320, height: 568 }, 200],
  ['phone on its side', { width: 874, height: 402 }, 100], ['small wide window with large text', { width: 1024, height: 700 }, 200],
] as const) {
  test(`every settings control can be reached: ${name}`, async ({ page }, info) => {
    await seedSavedThemes(page, [{ id: 'long', name: 'A theme with a rather long name', author: 'Tests', addedAt: 1 }]);
    await page.reload();
    await resize(page, viewport);
    if (textScale === 200) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await settingsButton(page).click();
    const section = page.getByRole('region', { name: 'Settings', exact: true });
    await expect(section.getByRole('switch')).toBeVisible();
    const wide = viewport.width >= 1024;
    if (wide) await expect(page.getByRole('listbox')).toBeVisible();
    else await expect(page.getByRole('listbox')).toBeHidden();
    await page.screenshot({ path: info.outputPath('settings.png') });
    expect(await section.evaluate(element => element.scrollWidth - element.clientWidth), 'no sideways scroll').toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

    const controls = section.locator('button, a, select').filter({ visible: true });
    // Back, Add theme, the saved theme's Apply and Delete, three play rows and five device rows.
    await expect(controls).toHaveCount(wide ? 11 : 12);
    for (const handle of await controls.elementHandles()) {
      const control = handle as ElementHandle<Element>;
      await control.evaluate(element => element.scrollIntoView({ block: 'center' }));
      const [{ box, inside, pressable }] = await measureElements(page, [control]);
      const label = await control.evaluate(element => element.getAttribute('aria-label') ?? element.textContent);
      expect({ inside, pressable }, `${label}`).toEqual({ inside: true, pressable: true });
      expect(Math.min(box.width, box.height), `${label} is large enough to press`).toBeGreaterThanOrEqual(44);
    }
    if (!wide) {
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(settingsButton(page)).toBeFocused();
      await expect(page.getByRole('listbox')).toBeVisible();
    }
  });
}
