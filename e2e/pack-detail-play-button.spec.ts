import { test, expect } from './browser';
import { seedSavedPacks } from './saved-packs';
import { reachable, resize } from './layout';

const COPY = {
  'ko-KR': { play: '재생', delete: '유니팩 삭제' },
  'en-US': { play: 'Play', delete: 'Delete UniPack' },
};

// Phones, the narrowest phone (folded), and the side column from 768px, where the panel is narrowest.
const screens = [
  { width: 280, height: 653 },
  { width: 320, height: 640 },
  { width: 360, height: 600 },
  { width: 768, height: 800 },
  { width: 900, height: 700 },
];
const packs = [
  { id: 'first', title: 'First pack', producerName: 'First producer', addedAt: 2 },
  { id: 'second', title: 'Second pack', producerName: 'Second producer', addedAt: 1 },
];

for (const [locale, copy] of Object.entries(COPY)) {
  test.describe(locale, () => {
    test.use({ locale });

    for (const textPercent of [100, 200]) {
      for (const screen of screens) {
        test(`the selected pack's play button keeps its word whole and the delete button in its row (${screen.width}x${screen.height}, ${textPercent}% text)`, async ({ page }, info) => {
          await page.goto('/play');
          await seedSavedPacks(page, packs);
          await page.reload();
          await page.addStyleTag({ content: `html { font-size: ${textPercent}% !important; }` });
          await resize(page, screen);
          const row = page.locator('[data-pack-id="first"]');
          await row.click();
          await expect(row).toHaveAttribute('aria-selected', 'true');

          const play = page.getByRole('button', { name: copy.play, exact: true });
          const remove = page.getByRole('button', { name: copy.delete, exact: true });
          await expect(play).toBeVisible();
          await expect(remove).toBeVisible();
          const name = `detail-${locale}-${screen.width}x${screen.height}-${textPercent}`;
          const shot = await page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
          await info.attach(name, { body: shot, contentType: 'image/png' });

          const removeHandle = (await remove.elementHandle())!;
          const state = await play.evaluate((button, removeButton) => {
            const text = [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!;
            const range = document.createRange();
            range.selectNodeContents(text);
            const box = (rect: DOMRect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
            return {
              // A word broken across lines gives one rectangle per line.
              lineTops: [...new Set([...range.getClientRects()].map(rect => Math.round(rect.top)))],
              label: box(range.getBoundingClientRect()),
              icon: box(button.querySelector('svg')!.getBoundingClientRect()),
              button: box(button.getBoundingClientRect()),
              remove: box(removeButton!.getBoundingClientRect()),
              removeIcon: box(removeButton!.querySelector('svg')!.getBoundingClientRect()),
              row: box(button.parentElement!.getBoundingClientRect()),
              // The panel clips what leaves it.
              panel: box(button.parentElement!.parentElement!.getBoundingClientRect()),
              documentWidth: document.documentElement.scrollWidth,
              viewportWidth: innerWidth,
            };
          }, removeHandle).finally(() => removeHandle.dispose());
          await info.attach(`${name}-layout`, { body: JSON.stringify(state, null, 2), contentType: 'application/json' });

          expect(state.lineTops, `"${copy.play}" stays on one line`).toHaveLength(1);
          // Keep at least 8px between the button's rounded edge and its icon or label.
          expect(state.icon.left, 'the icon keeps room from the button\'s left edge').toBeGreaterThanOrEqual(state.button.left + 8);
          expect(state.icon.right, 'the icon sits before the label').toBeLessThanOrEqual(state.label.left);
          expect(state.label.right, 'the label keeps room from the button\'s right edge').toBeLessThanOrEqual(state.button.right - 8);
          // Side by side when both fit, otherwise the delete button moves below the play button.
          if (state.remove.top < state.button.bottom) {
            expect(state.button.right, 'the play button ends before the delete button').toBeLessThanOrEqual(state.remove.left);
          }
          expect(state.button.left, 'the play button starts in its row').toBeGreaterThanOrEqual(state.row.left - 0.1);
          expect(state.button.right, 'the play button ends in its row').toBeLessThanOrEqual(state.row.right + 0.1);
          expect(state.remove.left, 'the delete button starts in its row').toBeGreaterThanOrEqual(state.row.left - 0.1);
          expect(state.removeIcon.left, 'the delete icon starts inside its button').toBeGreaterThanOrEqual(state.remove.left);
          expect(state.removeIcon.right, 'the delete icon ends inside its button').toBeLessThanOrEqual(state.remove.right);
          expect(state.remove.right, 'the delete button ends in its row').toBeLessThanOrEqual(state.row.right + 0.1);
          expect(state.row.right, 'the row ends inside the panel, which would cut it off').toBeLessThanOrEqual(state.panel.right + 0.1);
          expect(state.remove.right, 'the delete button ends on the screen').toBeLessThanOrEqual(screen.width);
          expect(state.documentWidth, 'the page does not scroll sideways').toBe(state.viewportWidth);
          expect(await reachable(play), 'the play button can be pressed').toEqual({ inside: true, pressable: true });
          // On the shortest screens a delete button moved below can start under the panel's lower edge;
          // the panel scrolls to it.
          await remove.scrollIntoViewIfNeeded();
          if (state.remove.top >= state.button.bottom) {
            const below = await page.screenshot({ path: info.outputPath(`${name}-delete.png`), animations: 'disabled' });
            await info.attach(`${name}-delete`, { body: below, contentType: 'image/png' });
          }
          expect(await reachable(remove), 'the delete button can be pressed').toEqual({ inside: true, pressable: true });
        });
      }
    }
  });
}
