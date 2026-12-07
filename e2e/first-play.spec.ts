import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, expectPads, stateTimeout } from './browser';
import { connectStore, expectReceivedStoreCount } from './database';
import { openBasicWith } from './basic-pack';
import { chain2 } from './touch';
import { markFirstPlayDone, readSetting, writeSetting } from './saved-packs';

// From the empty pack list to the first pad: Get a pack, the store's first-download path, and the
// outlined pad over the player. basic.uni sounds on pads 0,0 and 1,0 only; 1,0 is nearer the centre.
const CODE = 'browser-test';
const PACK_URL = 'https://unipack.unipad.io/store/browser-test.zip';
const TARGET = '1,0';
const SILENT = '3,3';
const SECOND_CODE = 'browser-test-2';
const SECOND_URL = 'https://unipack.unipad.io/store/browser-test-2.zip';
const storeItems = {
  [CODE]: { code: CODE, title: 'Browser Test Pack', producerName: 'UniPad Tests', downloadCount: 2, URL: PACK_URL },
};
const twoStoreItems = {
  ...storeItems,
  [SECOND_CODE]: { code: SECOND_CODE, title: 'Second Test Pack', producerName: 'UniPad Tests', downloadCount: 1, URL: SECOND_URL },
};

/** Serves the store's packs; a download waits for `release` when `hold` is set, and the second pack's for `releaseSecond`. */
async function serveStore(page: Page, { hold = false, items = storeItems }: { hold?: boolean; items?: Record<string, unknown> } = {}) {
  const database = await connectStore(page.context(), Object.keys(items).length, items);
  const pack = await readFile(resolve('e2e/fixtures/basic.uni'));
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>(done => { open = done; });
    return { open, opened };
  };
  const [first, second] = [gate(), gate()];
  for (const [url, wait] of [[PACK_URL, first.opened], [SECOND_URL, second.opened]] as const) {
    await page.route(url, async route => {
      if (hold) await wait;
      await route.fulfill({
        body: pack,
        headers: { 'content-type': 'application/zip', 'content-length': String(pack.length), 'access-control-allow-origin': '*' },
      }).catch(() => {});
    });
  }
  return { database, release: first.open, releaseSecond: second.open };
}

const store = (page: Page) => page.getByRole('dialog', { name: 'Store', exact: true });
const row = (page: Page, code = CODE) => store(page).locator(`[data-store-code="${code}"]`);
const outline = (page: Page) => page.locator('[data-first-pad-outline]');

async function openStoreFromEmptyList(page: Page, publish: () => Promise<void>) {
  await expect(page.getByRole('heading', { name: 'No UniPacks installed', exact: true })).toBeVisible();
  await publish();
  await page.getByRole('button', { name: 'Get a pack', exact: true }).click();
  await expect(row(page).getByRole('button', { name: 'Download', exact: true })).toBeVisible({ timeout: stateTimeout });
}

test('someone new goes from Get a pack to pressing the outlined pad', async ({ page }, info) => {
  const { database } = await serveStore(page);
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(1));

  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  const playNow = row(page).getByRole('button', { name: 'Play now', exact: true });
  await expect(playNow).toBeVisible({ timeout: stateTimeout });
  // Play now in the row shows it is saved; only the status region says so in words.
  await expect(store(page).getByRole('status')).toHaveText('Browser Test Pack Pack downloaded.');
  // No completion notice over Play now, and no second way to play in the details.
  await expect(page.getByText('Downloaded: Browser Test Pack')).toHaveCount(0);
  await expect(store(page).getByRole('button', { name: 'Play Downloaded Pack' })).toHaveCount(0);
  await info.attach('downloaded', { body: await page.screenshot(), contentType: 'image/png' });

  await playNow.click();
  await expectPads(page);
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', TARGET);
  await info.attach('first-pad', { body: await page.screenshot(), contentType: 'image/png' });
  // The outline is all there is: no words and nothing that takes room beside the pads.
  const padsWithOutline = await page.evaluate(() => [...document.querySelectorAll('[data-pad]')].map(pad => {
    const { x, y, width, height } = pad.getBoundingClientRect();
    return { x, y, width, height };
  }));

  // A pad without sound leaves the outline where it is.
  await page.locator(`[data-pad="${SILENT}"]`).click();
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', TARGET);

  // The outlined pad ends the guide as it is pressed, and no pad moves when it goes.
  const target = page.locator(`[data-pad="${TARGET}"]`);
  const starts = await page.evaluate(() => window.browserProbe.audio.starts.length);
  await target.hover();
  await page.mouse.down();
  await expect(outline(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBeGreaterThan(starts);
  expect(await page.evaluate(() => [...document.querySelectorAll('[data-pad]')].map(pad => {
    const { x, y, width, height } = pad.getBoundingClientRect();
    return { x, y, width, height };
  })), 'every pad stays where it was').toEqual(padsWithOutline);
  await page.mouse.up();
  await expect.poll(() => readSetting(page, 'firstPlayGuide')).toBe('done');

  // It does not come back on its own.
  await page.reload();
  await expectPads(page);
  await expect(outline(page)).toHaveCount(0);
});

for (const [key, value] of [['firstPlayGuide', 'done'], ['lastUniPackId', '']] as const) {
  test(`someone who played before (${key}=${JSON.stringify(value)}) gets the usual store and notice`, async ({ page }) => {
    const { database } = await serveStore(page);
    await writeSetting(page, key, value);
    await openStoreFromEmptyList(page, () => database.publish(1));
    await row(page).getByRole('button', { name: 'Download', exact: true }).click();
    await expect(page.getByText('Downloaded: Browser Test Pack')).toBeVisible({ timeout: stateTimeout });
    await row(page).getByRole('button', { name: 'Play', exact: true }).click();
    await expectPads(page);
    await expect(outline(page)).toHaveCount(0);
  });
}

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
  // Download back in the row shows the cancel; only the status region says so in words.
  await expect(store(page).getByRole('status')).toHaveText('Browser Test Pack Download canceled.');
  await expect(row(page).getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  await expect(row(page).getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(page.getByText('Download canceled.', { exact: true })).toHaveCount(0);
});

test('the menu shows the first-pad guide again over the same pack and chain, and ends it when pressed again', async ({ page }) => {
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
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  const again = menu.getByRole('button', { name: 'First-play guide', exact: true });
  await expect(again).toHaveAttribute('aria-pressed', 'true');
  await again.click();
  await expect(menu).toHaveCount(0);
  await expect(outline(page)).toHaveCount(0);
  await expectPads(page);
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await expect(again).toHaveAttribute('aria-pressed', 'false');
});

test('a chain with no sounding pad shows no outline until the player switches to one that has', async ({ page }) => {
  await markFirstPlayDone(page);
  // Two chains; only the second one sounds, on its first pad.
  await openBasicWith(page, {
    info: 'title=Browser Test Pack\nproducerName=UniPad Tests\nbuttonX=8\nbuttonY=8\nchain=2\nsquareButton=true\n',
    keySound: '2 1 1 tone.wav 0\n',
  }, ['autoPlay', 'keyLED/1 1 1 1', 'keyLED/1 2 1 1']);
  const words = () => page.evaluate(() => document.body.innerText);
  const before = await words();
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await page.getByRole('dialog', { name: 'Menu', exact: true }).getByRole('button', { name: 'First-play guide', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Menu', exact: true })).toHaveCount(0);
  await expectPads(page);
  await expect(outline(page)).toHaveCount(0);
  // The guide says nothing in words, here or once the outline shows.
  expect(await words()).toBe(before);
  await chain2(page).click();
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', '0,0');
  expect(await words()).toBe(before);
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
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await row(page).getByRole('button', { name: 'Play', exact: true }).click({ timeout: stateTimeout });
  await expectPads(page);
  await expect(outline(page)).toHaveCount(0);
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

test('while another pack downloads, Play now in a downloaded row waits like every other play', async ({ page }) => {
  const { database, release, releaseSecond } = await serveStore(page, { hold: true, items: twoStoreItems });
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(2));
  // The first pack comes at once; the second one waits.
  release();
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  const playNow = row(page).getByRole('button', { name: 'Play now', exact: true });
  await expect(playNow).toBeVisible({ timeout: stateTimeout });

  await row(page, SECOND_CODE).getByRole('button', { name: 'Download', exact: true }).click();
  await expect(row(page, SECOND_CODE).getByText(/^Downloading \d+%$/)).toBeVisible();
  await expect(playNow).toBeDisabled();
  await playNow.click({ force: true });
  await expect(store(page)).toBeVisible();
  await expect(page.locator('[data-pad]')).toHaveCount(0);

  releaseSecond();
  await expect(row(page, SECOND_CODE).getByRole('button', { name: 'Play now', exact: true })).toBeVisible({ timeout: stateTimeout });
  await expect(store(page).getByRole('status')).toHaveText('Second Test Pack Pack downloaded.');
  await expect(playNow).toBeEnabled();
});

test('when Cancel leaves because the pack arrived, focus moves to Play now in the same row', async ({ page }) => {
  const { database, release } = await serveStore(page, { hold: true });
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(1));
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  const cancel = row(page).getByRole('button', { name: 'Cancel', exact: true });
  await cancel.focus();
  await expect(cancel).toBeFocused();
  // A real download redraws the store with each progress step while Cancel keeps focus; a new store
  // count redraws it the same way here, where the held file arrives in one piece. Focus stays on
  // Cancel through a redraw either way; what a redraw can lose is the row Cancel belongs to, which
  // only the focus on Play now below shows.
  await database.publish(2);
  await expectReceivedStoreCount(page, 2);
  await expect(cancel).toBeFocused();
  release();
  await expect(row(page).getByRole('button', { name: 'Play now', exact: true })).toBeFocused({ timeout: stateTimeout });
});

test('when the pack arrives while the window is in the background, focus is on Play now on return', async ({ page }) => {
  const { database, release } = await serveStore(page, { hold: true });
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(1));
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  const cancel = row(page).getByRole('button', { name: 'Cancel', exact: true });
  await cancel.focus();
  await expect(cancel).toBeFocused();
  // Another tab or window takes focus: Cancel is still on the page and loses focus with the window.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
    // React's onBlur listens for focusout.
    document.activeElement!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  release();
  await expect(row(page).getByRole('button', { name: 'Play now', exact: true })).toBeFocused({ timeout: stateTimeout });
});

test('a search that leaves out the downloading pack still shows its row and Cancel', async ({ page }) => {
  const { database, release } = await serveStore(page, { hold: true });
  await markFirstPlayDone(page);
  await openStoreFromEmptyList(page, () => database.publish(1));
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await expect(row(page).getByText(/^Downloading \d+%$/)).toBeVisible();
  await store(page).getByRole('textbox', { name: 'Search store items' }).fill('no pack has this name');
  await row(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(store(page).getByRole('status')).toHaveText('Browser Test Pack Download canceled.');
  release();
  // Once it is no longer downloading, the search applies to it like any other row.
  await expect(row(page)).toHaveCount(0);
});

test('the menu shows the first-pad guide while autoplay plays', async ({ page }) => {
  const { database } = await serveStore(page);
  await markFirstPlayDone(page);
  await openStoreFromEmptyList(page, () => database.publish(1));
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await row(page).getByRole('button', { name: 'Play', exact: true }).click({ timeout: stateTimeout });
  await expectPads(page);
  await page.getByRole('button', { name: 'Play mode: Auto', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Play mode: Auto', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await page.getByRole('dialog', { name: 'Menu', exact: true }).getByRole('button', { name: 'First-play guide', exact: true }).click();
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', TARGET);
});

test('the pack list\'s Store is a plain visit even when the first pad was never pressed', async ({ page }) => {
  const { database } = await serveStore(page);
  await page.goto('/play');
  await openStoreFromEmptyList(page, () => database.publish(1));
  await row(page).getByRole('button', { name: 'Download', exact: true }).click();
  await row(page).getByRole('button', { name: 'Play now', exact: true }).click({ timeout: stateTimeout });
  await expectPads(page);
  await expect(outline(page)).toHaveAttribute('data-first-pad-outline', TARGET);
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await page.getByRole('button', { name: /^Store/ }).click();
  await expect(row(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: stateTimeout });
  await expect(row(page).getByRole('button', { name: 'Play now', exact: true })).toHaveCount(0);
});
