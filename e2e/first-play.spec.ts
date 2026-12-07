import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, expectPads, stateTimeout } from './browser';
import { connectStore } from './database';
import { markFirstPlayDone, readSetting, writeSetting } from './saved-packs';

// From the empty pack list to the first pad: Get a pack, the store's first-download path, and the
// outlined pad over the player. basic.uni sounds on pads 0,0 and 1,0 only; 1,0 is nearer the centre.
const CODE = 'browser-test';
const PACK_URL = 'https://unipack.unipad.io/store/browser-test.zip';
const TARGET = '1,0';
const SILENT = '3,3';
const storeItems = {
  [CODE]: { code: CODE, title: 'Browser Test Pack', producerName: 'UniPad Tests', downloadCount: 1, URL: PACK_URL },
};

/** Serves the one store pack; a download waits for `release` when `hold` is set. */
async function serveStore(page: Page, { hold = false } = {}) {
  const database = await connectStore(page.context(), 1, storeItems);
  const pack = await readFile(resolve('e2e/fixtures/basic.uni'));
  let release!: () => void;
  const released = new Promise<void>(done => { release = done; });
  await page.route(PACK_URL, async route => {
    if (hold) await released;
    await route.fulfill({
      body: pack,
      headers: { 'content-type': 'application/zip', 'content-length': String(pack.length), 'access-control-allow-origin': '*' },
    }).catch(() => {});
  });
  return { database, release };
}

const store = (page: Page) => page.getByRole('dialog', { name: 'Store', exact: true });
const row = (page: Page) => store(page).locator(`[data-store-code="${CODE}"]`);
const outline = (page: Page) => page.locator('[data-first-pad-outline]');
const guide = (page: Page) => page.locator('[data-first-pad-guide]');

async function openStoreFromEmptyList(page: Page, publish: () => Promise<void>) {
  await expect(page.getByRole('heading', { name: 'Start playing with a pack', exact: true })).toBeVisible();
  await publish();
  await page.getByRole('button', { name: 'Get a pack', exact: true }).click();
  await expect(row(page).getByRole('button', { name: 'Download', exact: true })).toBeVisible({ timeout: stateTimeout });
}

test('someone new goes from Get a pack to pressing the outlined pad', async ({ page }, info) => {
  const { database } = await serveStore(page);
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(1));
  await expect(store(page).getByText('Choose a pack to download.', { exact: true })).toBeVisible();

  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  const playNow = row(page).getByRole('button', { name: 'Play now', exact: true });
  await expect(playNow).toBeVisible({ timeout: stateTimeout });
  await expect(row(page).getByText('Pack downloaded.', { exact: true })).toBeVisible();
  await expect(store(page).getByRole('status')).toHaveText('Browser Test Pack Pack downloaded.');
  // No completion notice over Play now, and no second way to play in the details.
  await expect(page.getByText('Downloaded: Browser Test Pack')).toHaveCount(0);
  await expect(store(page).getByRole('button', { name: 'Play Downloaded Pack' })).toHaveCount(0);
  await info.attach('downloaded', { body: await page.screenshot(), contentType: 'image/png' });

  await playNow.click();
  await expectPads(page);
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', TARGET);
  await expect(guide(page).getByRole('status')).toHaveText('Press the highlighted pad.');
  const layout = await page.evaluate(() => {
    const column = document.querySelector('[data-first-pad-guide] > div')!.getBoundingClientRect();
    const pads = [...document.querySelectorAll('[data-pad]')].map(pad => pad.getBoundingClientRect());
    return { coversPad: pads.some(pad => pad.right > column.left && pad.left < column.right && pad.bottom > column.top && pad.top < column.bottom) };
  });
  expect(layout.coversPad, 'the guide stands beside the pads, never over one').toBe(false);
  await info.attach('first-pad', { body: await page.screenshot(), contentType: 'image/png' });

  // A pad without sound keeps the outline and says so.
  await page.locator(`[data-pad="${SILENT}"]`).click();
  await expect(guide(page).getByRole('status')).toHaveText('That pad has no sound. Press the highlighted pad.');
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', TARGET);

  // The outlined pad ends the guide as it is pressed; while the finger stays down the pads do not move.
  const target = page.locator(`[data-pad="${TARGET}"]`);
  const before = await target.boundingBox();
  const starts = await page.evaluate(() => window.browserProbe.audio.starts.length);
  await target.hover();
  await page.mouse.down();
  await expect(guide(page)).toHaveCount(0);
  await expect(outline(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBeGreaterThan(starts);
  expect(await target.boundingBox(), 'the held pad stays where the finger is').toEqual(before);
  await page.mouse.up();
  await expect.poll(() => readSetting(page, 'firstPlayGuide')).toBe('done');

  // It does not come back on its own.
  await page.reload();
  await expectPads(page);
  await expect(guide(page)).toHaveCount(0);
});

for (const [key, value] of [['firstPlayGuide', 'done'], ['lastUniPackId', '']] as const) {
  test(`someone who played before (${key}=${JSON.stringify(value)}) gets the usual store and notice`, async ({ page }) => {
    const { database } = await serveStore(page);
    await writeSetting(page, key, value);
    await openStoreFromEmptyList(page, () => database.publish(1));
    await expect(store(page).getByText('Choose a pack to download.', { exact: true })).toHaveCount(0);
    await row(page).getByRole('button', { name: 'Download', exact: true }).click();
    await expect(page.getByText('Downloaded: Browser Test Pack')).toBeVisible({ timeout: stateTimeout });
    await row(page).getByRole('button', { name: 'Play', exact: true }).click();
    await expectPads(page);
    await expect(guide(page)).toHaveCount(0);
  });
}

test('Close guide in the store ends the whole guide and keeps the store working', async ({ page }) => {
  const { database } = await serveStore(page);
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(1));
  await store(page).getByRole('button', { name: 'Close guide', exact: true }).click();
  await expect(store(page).getByText('Choose a pack to download.', { exact: true })).toHaveCount(0);
  await expect(store(page)).toBeVisible();
  await expect.poll(() => readSetting(page, 'firstPlayGuide')).toBe('done');
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await expect(page.getByText('Downloaded: Browser Test Pack')).toBeVisible({ timeout: stateTimeout });
  await row(page).getByRole('button', { name: 'Play', exact: true }).click();
  await expectPads(page);
  await expect(guide(page)).toHaveCount(0);
});

test('Cancel sits beside the progress, works from the keyboard and returns the row to Download', async ({ page }) => {
  const { database, release } = await serveStore(page, { hold: true });
  await markFirstPlayDone(page);
  await openStoreFromEmptyList(page, () => database.publish(1));
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  const progress = row(page).getByText(/^Downloading \d+%$/);
  const cancel = row(page).getByRole('button', { name: 'Cancel', exact: true });
  await expect(progress).toBeVisible();
  const [progressBox, cancelBox] = [await progress.boundingBox(), await cancel.boundingBox()];
  expect(cancelBox!.height).toBeGreaterThanOrEqual(48);
  expect(Math.abs((progressBox!.y + progressBox!.height / 2) - (cancelBox!.y + cancelBox!.height / 2)), 'on the same line').toBeLessThan(cancelBox!.height / 2);
  await cancel.focus();
  await page.keyboard.press('Enter');
  release();
  await expect(page.getByText('Download canceled.', { exact: true })).toBeVisible();
  await expect(row(page).getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  await expect(row(page).getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(store(page).getByRole('status')).toHaveText('');
});

test('the menu shows the first-pad guide again over the same pack and chain', async ({ page }) => {
  const { database } = await serveStore(page);
  await markFirstPlayDone(page);
  await openStoreFromEmptyList(page, () => database.publish(1));
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await row(page).getByRole('button', { name: 'Play', exact: true }).click({ timeout: stateTimeout });
  await expectPads(page);
  // The player records the opened pack in the address; the guide must leave it as it is.
  await expect(page).toHaveURL(/[?&]pack=/);
  const url = page.url();
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
  await menu.getByRole('button', { name: 'First-play guide', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', TARGET);
  expect(page.url()).toBe(url);
  await guide(page).getByRole('button', { name: 'Close guide', exact: true }).click();
  await expect(guide(page)).toHaveCount(0);
  await expect(outline(page)).toHaveCount(0);
  await expectPads(page);
});

test('when storage cannot say whether someone is new, no guide starts on its own', async ({ page }) => {
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args: Parameters<typeof get>) {
      if (this.name === 'settings' && args[0] === 'firstPlayGuide') throw new DOMException('Read failed', 'UnknownError');
      return Reflect.apply(get, this, args);
    };
  });
  const { database } = await serveStore(page);
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(1));
  await expect(store(page).getByText('Choose a pack to download.', { exact: true })).toHaveCount(0);
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await row(page).getByRole('button', { name: 'Play', exact: true }).click({ timeout: stateTimeout });
  await expectPads(page);
  await expect(guide(page)).toHaveCount(0);
});

test('at 390x844 with 200% text the row keeps Download and Cancel inside it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { database, release } = await serveStore(page, { hold: true });
  await markFirstPlayDone(page);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await openStoreFromEmptyList(page, () => database.publish(1));
  const inside = async (name: string) => {
    const button = row(page).getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    const [rowBox, box] = [await row(page).boundingBox(), await button.boundingBox()];
    expect(box!.x, `${name} starts inside the row`).toBeGreaterThanOrEqual(rowBox!.x);
    expect(box!.x + box!.width, `${name} ends inside the row`).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 0.5);
  };
  await inside('Download');
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await expect(row(page).getByText(/^Downloading \d+%$/)).toBeVisible();
  await inside('Cancel');
  release();
});
