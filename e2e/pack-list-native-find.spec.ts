import { test, expect } from './browser';
import { seedSavedPacks } from './saved-packs';

// Chromium's native page search is the regression target; this does not exercise
// the app's pack filter or a screen reader.
for (const [locale, word] of [['en-US', 'Play'], ['ko-KR', '연주하기']]) {
  test.describe(locale, () => {
    test.use({ locale });

    test('native Find matches only visible text in the rows', async ({ page }, info) => {
      await page.goto('/play');
      await seedSavedPacks(page, [
        { id: 'first', title: 'Alpha', producerName: 'Producer A', addedAt: 2 },
        { id: 'second', title: 'Beta', producerName: 'Producer B', addedAt: 1 },
      ]);
      await page.reload();
      await expect(page.getByRole('option')).toHaveCount(2);

      for (const selectedId of ['first', 'second']) {
        const selected = page.locator(`[data-pack-id="${selectedId}"]`);
        await selected.click();
        await expect(selected).toHaveAttribute('aria-selected', 'true');

        const matches = await page.evaluate(word => {
          const found = [];
          const selection = window.getSelection()!;
          selection.removeAllRanges();
          for (let index = 0; index < 30; index++) {
            if (!Reflect.get(window, 'find').call(window, word, false, false, false, false, false, false)) break;
            const node = selection.anchorNode;
            const element = node?.nodeType === Node.ELEMENT_NODE ? node as Element : node?.parentElement;
            const row = element?.closest('[data-pack-id]');
            found.push({
              text: selection.toString(), row: row?.getAttribute('data-pack-id') ?? null,
              opacity: element ? getComputedStyle(element).opacity : null,
              visibility: element ? getComputedStyle(element).visibility : null,
            });
          }
          return found;
        }, word);
        await info.attach(`native-find-${selectedId}-matches`, {
          body: JSON.stringify(matches, null, 2), contentType: 'application/json',
        });
        await info.attach(`native-find-${selectedId}-screen`, {
          body: await page.screenshot(), contentType: 'image/png',
        });
        // The rows' playback shortcut is a picture; only the visible Autoplay label may hold the word.
        const rowMatches = matches.filter(match => match.row);
        expect(rowMatches.every(match => match.opacity === '1' && match.visibility === 'visible'), JSON.stringify(rowMatches)).toBe(true);
        // The details' Play button proves the search itself works.
        expect(matches.some(match => !match.row && match.visibility === 'visible'), JSON.stringify(matches)).toBe(true);
      }
    });
  });
}
