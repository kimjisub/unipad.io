import { resolve } from 'node:path';
import { type Page } from '@playwright/test';
import { delayImportStages, expectImportStageDelays, readImportStages } from './import-stages';
import { test, expect, expectPads } from './browser';
import { importSavedPacks } from './saved-packs';
import { measureElements, reachable } from './layout';
import { expectClosingConfirmationReleasesPointer, expectConfirmationKeyboard, holdConfirmationExits, observeConfirmationKeys, waitForConfirmationEntrance } from './confirm-dialog';

test('deletion confirmation contains keyboard focus and restores its opener', async ({ page }, info) => {
  await observeConfirmationKeys(page);
  await importFocusPacks(page);
  const opener = page.getByRole('button', { name: 'Delete UniPack', exact: true });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expectConfirmationKeyboard(page, page.getByRole('alertdialog'), info);
  await expect(opener).toBeFocused();
  await expect(page.getByRole('option', { selected: true })).toContainText('Chain Release v1 manual');
  await expect(page.getByRole('option')).toHaveCount(2);
});

for (const answer of ['Enter', 'Escape']) test(`a closed deletion releases list clicks even when its fade-out is held: ${answer}`, async ({ page }, info) => {
  await holdConfirmationExits(page);
  await importFocusPacks(page);
  await page.getByRole('button', { name: 'Delete UniPack', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Confirm deletion', exact: true });
  await waitForConfirmationEntrance(dialog);
  await page.keyboard.press(answer);
  const row = page.getByRole('option', { name: 'Browser Test Pack by UniPad Tests', exact: true });
  await expectClosingConfirmationReleasesPointer(page, 'Confirm deletion', row, info, { screenshot: answer === 'Enter' });
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('option')).toHaveCount(answer === 'Enter' ? 1 : 2);
});

test('a reopened deletion keeps pointer input after a visible stalled exit', async ({ page }, info) => {
  await holdConfirmationExits(page, { transparent: false });
  await importFocusPacks(page);
  const opener = page.getByRole('button', { name: 'Delete UniPack', exact: true });
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: 'Confirm deletion', exact: true });
  await waitForConfirmationEntrance(dialog);
  await expect(dialog).toHaveCSS('transform', 'none');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'heldConfirmationExits'))).toBeGreaterThan(0);
  await page.waitForTimeout(550);
  await expect(opener).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await waitForConfirmationEntrance(dialog);
  await page.waitForTimeout(150);
  await expect(dialog.locator('..')).toHaveCSS('pointer-events', 'auto');
  await info.attach('reopened-confirmation', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 2000 });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('option')).toHaveCount(2);
});

const importFocusPacks = (page: Page) => importSavedPacks(page, [
  resolve('e2e/fixtures/basic.uni'),
  resolve('meta/unipack-conformance/chain-release-v1/packs/manual.uni'),
]);

for (const name of ['Play', 'Delete UniPack']) {
  test(`switching packs with arrow keys preserves focus on ${name}`, async ({ page }, testInfo) => {
    await importFocusPacks(page);
    await expect(page.getByRole('option', { name: 'Chain Release v1 manual by UniPad Tests', exact: true })).toHaveAttribute('aria-selected', 'true');
    const button = page.getByRole('button', { name, exact: true });
    await button.focus();
    await expect(button).toBeFocused();
    for (const [key, selected] of [['ArrowDown', 'Browser Test Pack by UniPad Tests'], ['ArrowUp', 'Chain Release v1 manual by UniPad Tests']]) {
      await page.keyboard.press(key);
      await expect(page.getByRole('option', { name: selected, exact: true })).toHaveAttribute('aria-selected', 'true');
      await testInfo.attach(`focus-after-${key}`, {
        body: JSON.stringify(await page.evaluate(() => ({
          tag: document.activeElement?.tagName,
          label: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim().slice(0, 80),
        }))),
        contentType: 'application/json',
      });
      await testInfo.attach(`screen-after-${key}`, { body: await page.screenshot(), contentType: 'image/png' });
      await expect(button).toBeFocused();
    }
  });
}

// Two drawn frames can still precede a CSS height transition's completion. Tab only in the final layout.
const resizeFocusDetails = (page: Page) => measureElements(page, [], {
  viewport: { width: 640, height: 360 }, transitions: true,
});

test.describe('focused details on a short landscape screen', () => {
  test.use({ reducedMotion: 'reduce' });

  for (const pendingTransition of [false, true]) test(`switching packs keeps the tabbed YouTube link visible at 640x360${pendingTransition ? ' after a pending viewport transition' : ''}`, async ({ page, browserName }, testInfo) => {
    await importFocusPacks(page);
    if (pendingTransition) {
      // Make the real height transition observable even when the browser draws quickly.
      await page.addStyleTag({ content: '.h-screen { transition-duration: 1s !important; }' });
    }
    await resizeFocusDetails(page);
    const link = page.getByRole('link', { name: 'Search on YouTube', exact: true });
    const play = page.getByRole('button', { name: 'Play', exact: true });
    const details = page.locator('div.overflow-y-auto').filter({ has: play });
    await play.focus();
    // WebKit includes links in keyboard navigation with Alt+Tab on macOS.
    const tabKey = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    for (let tab = 0; tab < 3; tab++) await page.keyboard.press(tabKey);
    await expect(link).toBeFocused();
    expect(await reachable(link)).toEqual({ inside: true, pressable: true });
    await testInfo.attach('tabbed-link', { body: await page.screenshot(), contentType: 'image/png' });

    for (const [key, selected] of [['ArrowDown', 'Browser Test Pack by UniPad Tests'], ['ArrowUp', 'Chain Release v1 manual by UniPad Tests']]) {
      await page.keyboard.press(key);
      await expect(page.getByRole('option', { name: selected, exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(link).toBeFocused();
      const geometry = await details.evaluate(panel => {
        const panelBox = panel.getBoundingClientRect();
        const focusedBox = document.activeElement!.getBoundingClientRect();
        return { panelTop: panelBox.top, panelBottom: panelBox.bottom, focusedTop: focusedBox.top, focusedBottom: focusedBox.bottom };
      });
      await testInfo.attach(`link-after-${key}`, { body: JSON.stringify(geometry), contentType: 'application/json' });
      await testInfo.attach(`screen-after-${key}`, { body: await page.screenshot(), contentType: 'image/png' });
      expect(geometry.focusedTop).toBeGreaterThanOrEqual(geometry.panelTop);
      expect(geometry.focusedBottom).toBeLessThanOrEqual(geometry.panelBottom);
      expect(await reachable(link)).toEqual({ inside: true, pressable: true });
    }
  });
});

test('two pack imports finish in one document before returning to the saved list', async ({ page }, testInfo) => {
  const documents: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
  });
  await importFocusPacks(page);
  await testInfo.attach('setup-documents', { body: JSON.stringify(documents), contentType: 'application/json' });
  expect(documents, 'list setup must keep both imports in the document that already initialized the player').toHaveLength(1);
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('option', { name: 'Chain Release v1 manual by UniPad Tests', exact: true })).toHaveAttribute('aria-selected', 'true');
  // Refresh must also restore the last imported pack's selection, not just the Quit path.
  await page.reload();
  await expect(page.getByRole('option', { name: 'Chain Release v1 manual by UniPad Tests', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expectPads(page);
  await expect(page).toHaveTitle('Chain Release v1 manual | UniPad Web Player');
});

// Keep decoding real; delay its completion so a storage assertion cannot win a race with the pads.
// Observe unversioned reads made by the preparation helper; app opens specify a version.
test('pack import preparation reads storage only after pads are ready', async ({ page }, info) => {
  await page.addInitScript(() => {
    const reads: number[] = [];
    Object.assign(window, { storageReadPadCounts: reads });
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (args[0] === 'unipad' && args[1] === undefined) reads.push(document.querySelectorAll('[data-pad]').length);
      return open.apply(this, args);
    };
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = function (...args) {
      return decode.apply(this, args).then(async buffer => {
        await new Promise(resolve => setTimeout(resolve, 2000));
        return buffer;
      });
    };
  });
  await importSavedPacks(page, [resolve('e2e/fixtures/basic.uni')]);
  const reads = await page.evaluate(() => (window as unknown as { storageReadPadCounts: number[] }).storageReadPadCounts);
  await info.attach('storage-read-pad-counts', { body: JSON.stringify(reads), contentType: 'application/json' });
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(count => count === 64)).toBe(true);
});

test('pack import preparation gives decoding and saving separate state budgets', async ({ page }, info) => {
  await page.addInitScript(delayImportStages);
  try {
    await importSavedPacks(page, [resolve('e2e/fixtures/basic.uni')]);
    await expect(page.getByRole('option', { name: 'Browser Test Pack by UniPad Tests', exact: true })).toHaveAttribute('aria-selected', 'true');
    expectImportStageDelays(await readImportStages(page));
  } finally {
    await info.attach('import-stages', {
      body: JSON.stringify(await readImportStages(page)),
      contentType: 'application/json',
    });
  }
});
