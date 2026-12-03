import { test, expect, expectPads } from './browser';
import { seedSavedPacks } from './saved-packs';
import { resize } from './layout';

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

      test('selected play label fits at 200% text on short phones', async ({ page }, info) => {
        await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
        const row = page.locator('[data-pack-id="first"]');
        const flag = row.locator(':scope > [aria-hidden]');
        await flag.evaluate(element => {
          const widths = [element.getBoundingClientRect().width];
          const observer = new ResizeObserver(() => widths.push(element.getBoundingClientRect().width));
          observer.observe(element);
          Reflect.set(window, 'playFlagResize', { widths, observer });
        });
        await row.click();
        await expect(row).toHaveAttribute('aria-selected', 'true');
        await expect(flag.locator('span')).toHaveCSS('opacity', '1');
        // Include JavaScript springs: native getAnimations() cannot see their changing width.
        await flag.evaluate(async element => {
          let previous = -1;
          let stable = 0;
          while (stable < 6) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const width = element.getBoundingClientRect().width;
            stable = width === previous ? stable + 1 : 0;
            previous = width;
          }
        });
        const widths: number[] = await page.evaluate(() => {
          const { widths, observer } = Reflect.get(window, 'playFlagResize');
          observer.disconnect();
          return widths;
        });
        await info.attach('expansion-widths', { body: JSON.stringify(widths), contentType: 'application/json' });
        // Auto-size measurement can expose a near-final intrinsic width for one frame.
        // The expansion spring also travels through the first half; an immediate resize does not.
        const halfway = (widths[0] + widths.at(-1)!) / 2;
        const intermediate = widths.filter(width => width > widths[0] + 0.1 && width < halfway);
        expect(intermediate.length > 0, 'only normal motion animates the expansion').toBe(reducedMotion === 'no-preference');
        for (const screen of screens) {
          await resize(page, screen);
          // The spring is driven by JavaScript, so wait for the actual rectangles to settle.
          await expect(flag).toBeVisible();
          const state = await row.evaluate(element => {
            const flag = element.firstElementChild!;
            const label = flag.querySelector('span')!;
            const text = [...label.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!;
            const range = document.createRange();
            range.selectNodeContents(text);
            const box = (target: Element) => {
              const { x, y, width, height, right } = target.getBoundingClientRect();
              return { x, y, width, height, right };
            };
            const content = flag.nextElementSibling!;
            return {
              text: { left: range.getBoundingClientRect().left, right: range.getBoundingClientRect().right },
              flag: box(flag), row: box(element), content: box(content),
              icon: box(content.firstElementChild!),
              title: box(content.children[1].firstElementChild!),
              documentWidth: document.documentElement.scrollWidth,
              viewportWidth: innerWidth,
            };
          });
          await info.attach(`layout-${screen.width}x${screen.height}`, { body: JSON.stringify(state, null, 2), contentType: 'application/json' });
          await info.attach(`screen-${screen.width}x${screen.height}`, { body: await page.screenshot(), contentType: 'image/png' });
          expect.soft(state.text.left, 'text starts inside the orange flag').toBeGreaterThanOrEqual(state.flag.x);
          expect.soft(state.text.right, 'text ends inside the orange flag').toBeLessThanOrEqual(state.flag.right);
          expect.soft(state.content.right, 'content stays inside its row').toBeLessThanOrEqual(state.row.right + 0.1);
          expect.soft(state.row.right, 'row stays on screen').toBeLessThanOrEqual(screen.width);
          expect.soft(state.documentWidth).toBe(state.viewportWidth);
          expect.soft(state.icon.right, 'pad icon stays inside the content').toBeLessThanOrEqual(state.content.right);
          expect.soft(state.title.width, 'title keeps space for its existing truncation').toBeGreaterThan(0);
        }
      });

      test('default text keeps 90px playback, selection and pointer shortcuts', async ({ page }) => {
        for (const screen of screens) {
          await resize(page, screen);
          for (const action of ['flag', 'double-click'] as const) {
            const first = page.locator('[data-pack-id="first"]');
            const second = page.locator('[data-pack-id="second"]');
            await first.click();
            await expect(first).toHaveAttribute('aria-selected', 'true');
            await second.click();
            await expect(second).toHaveAttribute('aria-selected', 'true');
            await expect(first).toHaveAttribute('aria-selected', 'false');
            await expect.poll(() => first.locator(':scope > [aria-hidden]').evaluate(el => el.getBoundingClientRect().width)).toBe(3);
            const flag = second.locator(':scope > [aria-hidden]');
            await expect.poll(() => flag.evaluate(el => el.getBoundingClientRect().width)).toBe(90);
            if (action === 'flag') await flag.click();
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
