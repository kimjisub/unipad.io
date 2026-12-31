import { test, expect, expectPads } from './browser';
import { measureReachability, resize } from './layout';
import { seedSavedPacks } from './saved-packs';

// From 1024px the packs stay in a left column and the selected one fills the rest as a playing board.
const screens = [
  { width: 1024, height: 700 }, { width: 1280, height: 720 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 },
];

test.beforeEach(async ({ page }) => {
  await page.goto('/play');
  await seedSavedPacks(page, [
    { id: 'long', title: 'Martin Garrix ft. Dua Lipa - _Scared_To_Be_Lonely (Beau Collins Remix)', producerName: 'A producer', addedAt: 2 },
    { id: 'short', title: 'Short', producerName: 'B producer', addedAt: 1 },
  ]);
  await page.reload();
  await page.locator('[data-pack-id="long"]').click();
  await expect(page.locator('[data-pack-id="long"]')).toHaveAttribute('aria-selected', 'true');
});

test('the board, the details and the pack column share the screen without clipping or overlap', async ({ page }, info) => {
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const controls = {
    store: button(/^Store/), sort: button('Date added'), direction: button('Sort descending'), import: button('+ Import'), settings: button('Settings'),
    play: button('Play'), bookmark: button('Add bookmark'), youtube: page.getByRole('link', { name: 'Search on YouTube', exact: true }), remove: button('Delete UniPack'),
  };
  const board = page.locator('div[aria-hidden="true"].aspect-square');
  for (const screen of screens) {
    await resize(page, screen);
    await info.attach(`wide-${screen.width}x${screen.height}`, { body: await page.screenshot(), contentType: 'image/png' });
    const measured = await measureReachability(Object.values(controls));
    for (const [index, name] of Object.keys(controls).entries()) {
      const { inside, pressable } = measured[index];
      expect({ inside, pressable }, `${name} at ${screen.width}px`).toEqual({ inside: true, pressable: true });
    }
    const [boardBox, title, column] = await Promise.all([
      board.boundingBox(), page.getByRole('heading', { name: /Scared/ }).boundingBox(), page.getByRole('listbox').boundingBox(),
    ]);
    expect(boardBox!.x, 'the board starts after the pack column').toBeGreaterThan(column!.x + column!.width);
    expect(boardBox!.x + boardBox!.width, 'the board ends before the details').toBeLessThan(title!.x);
    expect(boardBox!.width, 'the board stays a readable size').toBeGreaterThanOrEqual(280);
    expect(Math.abs(boardBox!.width - boardBox!.height), 'the board is square').toBeLessThanOrEqual(1);
    expect(boardBox!.y).toBeGreaterThanOrEqual(0);
    expect(boardBox!.y + boardBox!.height).toBeLessThanOrEqual(screen.height);
    expect(title!.x + title!.width).toBeLessThanOrEqual(screen.width);
    const overflow = await page.evaluate(() => [...document.querySelectorAll('.overflow-y-auto')].map(e => e.scrollHeight - e.clientHeight));
    expect(overflow, 'nothing needs scrolling with two packs').toEqual([0, 0]);
  }
});

test('clicking the board plays the selected pack', async ({ page }) => {
  await page.locator('div[aria-hidden="true"].aspect-square').click();
  await expectPads(page);
  await expect(page).toHaveURL(/pack=long/);
});

test('Tab goes through the pack column, then the details, as they are drawn', async ({ page }) => {
  await page.getByRole('button', { name: 'Sort descending', exact: true }).focus();
  const names = [];
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press('Tab');
    names.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent));
  }
  expect(names).toEqual([
    expect.stringContaining('Scared_To_Be_Lonely'), '+ Import', 'Settings', 'Pack menu', 'Play', 'Add bookmark', 'Search on YouTube', 'Delete UniPack',
  ]);
});
