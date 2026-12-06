import { test, expect } from './browser';
import { seedSavedPacks } from './saved-packs';

// Chromium's native page search is the regression target; this does not exercise
// the app's pack filter or a screen reader.
for (const [locale, word] of [['en-US', 'Play'], ['ko-KR', '재생']]) {
  test.describe(locale, () => {
    test.use({ locale });

    test('native Find excludes invisible unselected playback labels', async ({ page }, info) => {
      await page.goto('/play');
      await seedSavedPacks(page, [
        { id: 'first', title: 'Alpha', producerName: 'Producer A', addedAt: 2 },
        { id: 'second', title: 'Beta', producerName: 'Producer B', addedAt: 1 },
      ]);
      await page.reload();
      await expect(page.getByRole('option')).toHaveCount(2);

      for (const selectedId of ['first', 'second']) {
        const selected = page.locator(`[data-pack-id="${selectedId}"]`);
        const flag = selected.locator(':scope > [aria-hidden]');
        await selected.click();
        await expect(selected).toHaveAttribute('aria-selected', 'true');
        await expect(flag.locator('span')).toHaveCSS('opacity', '1');
        await expect.poll(() => flag.evaluate(element => element.getBoundingClientRect().width)).toBe(90);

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
              flag: Boolean(element?.closest('[data-pack-id] > [aria-hidden]')),
              selected: row?.getAttribute('aria-selected') ?? null,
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
        // The visible Autoplay badge in each row also contains the word; only hidden text must never match.
        const rowMatches = matches.filter(match => match.row);
        expect(rowMatches.every(match => match.opacity === '1' && match.visibility === 'visible'), JSON.stringify(rowMatches)).toBe(true);
        expect(rowMatches.filter(match => match.flag)).toEqual([
          expect.objectContaining({ text: word, row: selectedId, selected: 'true', opacity: '1', visibility: 'visible' }),
        ]);
      }
    });
  });
}
