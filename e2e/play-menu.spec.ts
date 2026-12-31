import type { Page } from '@playwright/test';
import { test, expect, expectPads } from './browser';
import { openBasicWith } from './basic-pack';

const menu = (page: Page) => page.getByRole('dialog', { name: 'Menu', exact: true });
const twoChains = { info: 'title=Browser Test Pack\nproducerName=UniPad Tests\nbuttonX=8\nbuttonY=8\nchain=2\nsquareButton=true\n' };

/** Every pad and shown chain button, in page order. */
const board = (page: Page) => page.locator('[data-pad], [data-player-stage] button').evaluateAll(cells => cells.map(cell => {
  const { left, top, right, bottom } = cell.getBoundingClientRect();
  return { left, top, right, bottom };
}));

/** The board once it holds still: the controls beside it are measured just after it is first drawn. */
async function boardAtRest(page: Page) {
  await expect.poll(async () => {
    const before = await board(page);
    await page.waitForTimeout(300);
    return JSON.stringify(await board(page)) === JSON.stringify(before);
  }).toBe(true);
  return board(page);
}

async function openMenu(page: Page) {
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await expect(menu(page)).toHaveCSS('opacity', '1');
}

/** Grows rem sizes to 200%, as the browser's text size setting does. */
const largeText = (page: Page) => page.addStyleTag({ content: 'html { font-size: 200% !important; }' });

for (const { width, height, large, keepsSize } of [
  { width: 1920, height: 1080, keepsSize: true }, { width: 1440, height: 900, keepsSize: true }, { width: 1280, height: 720, keepsSize: true },
  { width: 1024, height: 700 }, { width: 820, height: 1180 }, { width: 874, height: 402, keepsSize: true }, { width: 740, height: 332, keepsSize: true },
  { width: 1440, height: 900, large: true }, { width: 874, height: 402, large: true }, { width: 740, height: 332, large: true },
]) {
  test(`${width}x${height}${large ? ' with 200% text' : ''}: the menu leaves the board uncovered and gives it back its exact place`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await openBasicWith(page, twoChains);
    if (large) {
      await largeText(page);
      await page.setViewportSize({ width: width - 1, height });
      await page.setViewportSize({ width, height });
    }
    await expectPads(page);
    const closed = await boardAtRest(page);
    expect(closed).toHaveLength(66);
    await openMenu(page);
    await info.attach('open-menu', { body: await page.screenshot(), contentType: 'image/png' });

    const open = await board(page);
    const size = (cells: typeof open) => cells.map(cell => Math.round(cell.right - cell.left));
    if (keepsSize) expect(size(open)).toEqual(size(closed));
    const [left, right] = await Promise.all(['left', 'right'].map(side => menu(page).locator(`[data-menu-column=${side}]`).boundingBox()));
    for (const cell of open) {
      expect(cell.left).toBeGreaterThanOrEqual(left!.x + left!.width - 1);
      expect(cell.right).toBeLessThanOrEqual(right!.x + 1);
      expect(cell.top).toBeGreaterThanOrEqual(0);
      expect(cell.bottom).toBeLessThanOrEqual(height);
    }

    // No scrolling: the current mode, close and Quit are pressable as the menu opens.
    for (const name of ['Play mode: Free play', 'Close menu', 'Quit']) {
      const control = menu(page).getByRole('button', { name, exact: true });
      const box = (await control.boundingBox())!;
      expect(box.y, name).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, name).toBeLessThanOrEqual(height);
      expect(await control.evaluate(element => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      }), name).toBe(true);
    }
    // Every control is at least 44px, stays inside its column and is reached by scrolling that column alone.
    for (const control of await menu(page).locator('button, input').all()) {
      const name = await control.evaluate(element => element.getAttribute('aria-label') ?? element.textContent);
      await control.click({ trial: true });
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height), `${name} size`).toBeGreaterThanOrEqual(44);
      const spill = await control.evaluate(element => element.scrollWidth - element.clientWidth);
      expect(spill, `${name} spills`).toBeLessThanOrEqual(0);
    }
    expect(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, scrollY])).toEqual([0, 0]);

    await menu(page).getByRole('button', { name: 'Close menu', exact: true }).click();
    await expect(menu(page)).toHaveCount(0);
    expect(await board(page)).toEqual(closed);
  });
}

test('opening and closing the menu leaves autoplay running and the pack loaded', async ({ page }) => {
  await openBasicWith(page, { ...twoChains, autoPlay: 'd 100\no 1 1\nd 50\nf 1 1\n'.repeat(200) });
  await expectPads(page);
  await page.getByRole('button', { name: 'Play mode: Auto', exact: true }).click();
  const starts = () => page.evaluate(() => window.browserProbe.audio.starts.length);
  await expect.poll(starts).toBeGreaterThan(1);
  await page.locator('[data-pad="0,0"]').evaluate(element => { element.setAttribute('data-kept', ''); });
  await openMenu(page);
  await expect(menu(page).getByRole('button', { name: 'Play mode: Auto', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const opened = await starts();
  await expect.poll(starts).toBeGreaterThan(opened + 1);
  await menu(page).getByRole('button', { name: 'Close menu', exact: true }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('[data-pad="0,0"][data-kept]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Play mode: Auto', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
});

test('a press on the board closes the menu and plays nothing', async ({ page }) => {
  await openBasicWith(page, twoChains);
  await expectPads(page);
  await openMenu(page);
  const box = (await page.locator('[data-pad="0,0"]').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(menu(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(0);
});
