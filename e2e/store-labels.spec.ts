import type { Locator, Page } from '@playwright/test';
import { test, expect, stateTimeout } from './browser';
import { connectStore } from './database';
import { markFirstPlayDone } from './saved-packs';
import { reachable, resize } from './layout';

// The store sorts by download count, most first, and selects the first pack.
const PACKS = [
  { code: 'labels-plain', title: 'Plain Pack', isLED: false, isAutoPlay: false, downloadCount: 30 },
  { code: 'labels-autoplay', title: 'Autoplay Pack', isLED: true, isAutoPlay: true, downloadCount: 20 },
].map(pack => ({ ...pack, producerName: 'Browser Test', url: `https://unipad-browser-test.invalid/${pack.code}.zip` }));

const COPY = {
  'ko-KR': { store: '팩 받기', all: '전체', led: 'LED', autoplay: '자동재생', downloads: '인기순', az: '가나다순', noFeatures: 'LED / 자동재생 없음' },
  'en-US': { store: 'Get a pack', all: 'All', led: 'LED', autoplay: 'Autoplay', downloads: 'Popular', az: 'A-Z', noFeatures: 'No LED / Autoplay' },
};

const screens = [{ width: 320, height: 640 }, { width: 360, height: 600 }];

/** The chip's own text box: the label must not spill out of it or past its neighbours. */
async function boxes(chips: Locator[]) {
  return Promise.all(chips.map(chip => chip.evaluate(element => {
    const { left, right, top, bottom, height } = element.getBoundingClientRect();
    return { left, right, top, bottom, height, clipped: element.scrollWidth > element.clientWidth, text: element.textContent };
  })));
}

async function openStore(page: Page, copy: (typeof COPY)[keyof typeof COPY]) {
  const store = page.getByRole('dialog');
  await page.getByRole('button', { name: copy.store, exact: true }).click();
  await expect(store.getByRole('option')).toHaveCount(PACKS.length, { timeout: stateTimeout });
  return store;
}

for (const [locale, copy] of Object.entries(COPY)) {
  test.describe(locale, () => {
    test.use({ locale });

    for (const textPercent of [100, 200]) {
      for (const screen of screens) {
        test(`the autoplay filter and the no-feature note use the autoplay name and fit (${screen.width}x${screen.height}, ${textPercent}% text)`, async ({ page, context }, info) => {
          const database = await connectStore(context, PACKS.length, Object.fromEntries(PACKS.map(pack => [pack.code, pack])));
          await markFirstPlayDone(page);
          await database.publish(PACKS.length);
          const store = await openStore(page, copy);
          await page.addStyleTag({ content: `html { font-size: ${textPercent}% !important; }` });
          await resize(page, screen);
          await expect(store.getByRole('heading', { level: 3 })).toHaveText('Plain Pack');
          const name = `store-${locale}-${screen.width}x${screen.height}-${textPercent}`;
          const shot = await page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
          await info.attach(name, { body: shot, contentType: 'image/png' });

          const note = store.getByText(copy.noFeatures, { exact: true });
          await expect(note).toBeVisible();
          const chips = [copy.all, copy.led, copy.autoplay, copy.downloads, copy.az]
            .map(name => store.getByRole('button', { name, exact: true }));
          for (const chip of chips) await expect(chip).toBeVisible();

          // Larger text may move the sort pair onto a second line, but no chip may break its label,
          // leave the row or the screen, or cover another chip.
          const row = await chips[0].evaluate(element => {
            const { left, right } = element.parentElement!.getBoundingClientRect();
            return { left, right };
          });
          const measured = await boxes(chips);
          for (const [i, box] of measured.entries()) {
            expect(box.clipped, `${box.text} is cut off`).toBe(false);
            // A label broken onto two lines doubles the chip's height; allow only sub-pixel rounding.
            expect(box.height, `${box.text} keeps its label on one line`).toBeCloseTo(measured[0].height, 1);
            expect(box.left, `${box.text} starts inside the chip row`).toBeGreaterThanOrEqual(row.left);
            expect(box.right, `${box.text} ends inside the chip row`).toBeLessThanOrEqual(row.right);
            expect(box.right, `${box.text} ends on the screen`).toBeLessThanOrEqual(screen.width);
            for (const other of measured.slice(0, i)) {
              const apart = box.left >= other.right || box.right <= other.left || box.top >= other.bottom || box.bottom <= other.top;
              expect(apart, `${box.text} does not cover ${other.text}`).toBe(true);
            }
          }
          expect(measured[4].top, 'the sort chips stay together').toBeCloseTo(measured[3].top, 1);
          const noteBox = await note.evaluate(element => {
            const { left, right } = element.getBoundingClientRect();
            const parent = element.parentElement!.getBoundingClientRect();
            return { left, right, parentLeft: parent.left, parentRight: parent.right };
          });
          expect(noteBox.left).toBeGreaterThanOrEqual(noteBox.parentLeft);
          expect(noteBox.right).toBeLessThanOrEqual(noteBox.parentRight);
          expect(noteBox.right, 'the note ends on the screen').toBeLessThanOrEqual(screen.width);
          // With larger text the note sits below the first view; scrolled to, nothing covers it.
          await note.scrollIntoViewIfNeeded();
          expect(await reachable(note), 'the whole note is on screen and uncovered').toEqual({ inside: true, pressable: true });
          const noteShot = await page.screenshot({ path: info.outputPath(`${name}-note.png`), animations: 'disabled' });
          await info.attach(`${name}-note`, { body: noteShot, contentType: 'image/png' });

          await chips[2].click();
          await expect(chips[2]).toHaveAttribute('aria-pressed', 'true');
          await expect(chips[0]).toHaveAttribute('aria-pressed', 'false');
          await expect(store.getByRole('option')).toHaveCount(1);
          await expect(store.getByRole('option')).toHaveAccessibleName('Autoplay Pack by Browser Test');
        });
      }
    }
  });
}
