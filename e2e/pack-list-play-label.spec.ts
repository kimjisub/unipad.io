import { test, expect, expectPads } from './browser';
import { seedSavedPacks } from './saved-packs';
import { resize } from './layout';

// The picture at the end of each row plays its pack: a pointer shortcut beside Enter and double-click.
const screens = [{ width: 320, height: 640 }, { width: 360, height: 600 }];
const packs = [
  { id: 'first', title: 'First pack', producerName: 'First producer', addedAt: 2 },
  { id: 'second', title: 'Second pack', producerName: 'Second producer', addedAt: 1 },
];

for (const locale of ['en-US', 'ko-KR']) {
  for (const reducedMotion of ['reduce', 'no-preference'] as const) {
    test.describe(`${locale} ${reducedMotion}`, () => {
      test.use({ locale, reducedMotion });

      test.beforeEach(async ({ page }) => {
        await page.goto('/play');
        await seedSavedPacks(page, packs);
        await page.reload();
        await expect(page.getByRole('option')).toHaveCount(2);
      });

      for (const textPercent of [100, 200]) {
        test(`the row's cover, title and play shortcut share a short phone's width at ${textPercent}% text`, async ({ page }, info) => {
          await page.addStyleTag({ content: `html { font-size: ${textPercent}% !important; }` });
          const row = page.locator('[data-pack-id="first"]');
          await row.click();
          await expect(row).toHaveAttribute('aria-selected', 'true');
          for (const screen of screens) {
            await resize(page, screen);
            const state = await row.evaluate(element => {
              const box = (target: Element) => {
                const { x, width, right } = target.getBoundingClientRect();
                return { x, width, right };
              };
              const [cover, text, shortcut] = element.children;
              return {
                row: box(element), cover: box(cover), title: box(text.firstElementChild!), shortcut: box(shortcut),
                documentWidth: document.documentElement.scrollWidth,
                viewportWidth: innerWidth,
              };
            });
            await info.attach(`layout-${screen.width}x${screen.height}`, { body: JSON.stringify(state, null, 2), contentType: 'application/json' });
            await info.attach(`screen-${screen.width}x${screen.height}`, { body: await page.screenshot(), contentType: 'image/png' });
            expect.soft(state.cover.x, 'cover starts inside its row').toBeGreaterThanOrEqual(state.row.x);
            expect.soft(state.title.x, 'title starts after the cover').toBeGreaterThanOrEqual(state.cover.right);
            expect.soft(state.title.width, 'title keeps space for its truncation').toBeGreaterThan(0);
            expect.soft(state.title.right, 'title ends before the shortcut').toBeLessThanOrEqual(state.shortcut.x + 0.1);
            expect.soft(state.shortcut.width, 'shortcut keeps a finger-sized width').toBeGreaterThanOrEqual(44);
            expect.soft(state.shortcut.right, 'shortcut stays inside its row').toBeLessThanOrEqual(state.row.right + 0.1);
            expect.soft(state.row.right, 'row stays on screen').toBeLessThanOrEqual(screen.width);
            expect.soft(state.documentWidth).toBe(state.viewportWidth);
          }
        });
      }

      test('selection and the pointer shortcuts play the pack they are on', async ({ page }) => {
        for (const screen of screens) {
          await resize(page, screen);
          for (const action of ['shortcut', 'double-click'] as const) {
            const first = page.locator('[data-pack-id="first"]');
            const second = page.locator('[data-pack-id="second"]');
            await first.click();
            await expect(first).toHaveAttribute('aria-selected', 'true');
            await second.click();
            await expect(second).toHaveAttribute('aria-selected', 'true');
            await expect(first).toHaveAttribute('aria-selected', 'false');
            if (action === 'shortcut') await second.locator(':scope > [aria-hidden]').click();
            else await second.dblclick();
            await expectPads(page);
            await page.goto('/play');
            await expect(page.getByRole('option')).toHaveCount(2);
          }
        }
      });
    });
  }
}
