import { test, expect } from './browser';
import { openBasicWith } from './basic-pack';
import { expectLandscapePads } from './pad-layout';

// A phone held sideways, as in the landscape checks of play.spec.ts.
test.use({ viewport: { width: 915, height: 412 } });

test('the player keeps its pads in browsers without dynamic viewport units', async ({ page }, info) => {
  // Chrome before 108 (still on phones whose Chrome no longer updates) does not know `dvh`: it drops
  // `height: 100dvh` and fails `@supports (height: 100dvh)`. Renaming the unit in the served style
  // sheets makes this browser treat those rules the same way.
  let renamed = 0;
  await page.route(/\.css(\?|$)/, async route => {
    const response = await route.fetch();
    const css = await response.text();
    renamed += css.split('dvh').length - 1;
    await route.fulfill({ response, body: css.replaceAll('dvh', 'unknown-dvh') });
  });
  await openBasicWith(page, {});
  expect(renamed).toBeGreaterThan(0);
  try {
    await expectLandscapePads(page, '915x412 without dvh');
  } finally {
    await info.attach('player-without-dvh', { body: await page.screenshot(), contentType: 'image/png' });
  }
});
