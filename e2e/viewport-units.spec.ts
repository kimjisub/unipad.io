import type { Page } from '@playwright/test';
import { test, expect, expectPads } from './browser';
import { BASIC_PACK, playFirstPad } from './basic-pack';
import { expectLandscapePads } from './pad-layout';

// A Galaxy S8+ held sideways in its own Chrome 101, which predates dynamic viewport units (Chrome 108).
test.use({ viewport: { width: 1080, height: 469 } });

/**
 * Makes this browser treat the site as one without dynamic viewport units (Chrome before 108, Safari
 * before 15.4). Every dvh value in the served style sheets becomes an unknown unit, so its declaration
 * is dropped and `@supports (height: 100dvh)` fails; class names that spell `100dvh` stay untouched,
 * since an escaped selector character or a hyphen follows them. Scripts see `CSS.supports` say no.
 */
async function withoutDynamicViewportUnits(page: Page) {
  let rewritten = 0;
  await page.route('**/_next/static/**/*.css', async route => {
    const response = await route.fetch();
    const css = (await response.text()).replace(/(\d)dvh(?=[\s;:)}!,])/g, (_, digit: string) => {
      rewritten++;
      return `${digit}dvhx`;
    });
    await route.fulfill({ response, body: css });
  });
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
    CSS.supports = ((...args: string[]) => args.join(' ').includes('dvh') ? false : supports(...args)) as typeof CSS.supports;
  });
  return () => rewritten;
}

/** Height values of every rule, inside any @supports or @media that applies, matching the full-screen root. */
const rootHeightRules = (page: Page) => page.evaluate(() => {
  const root = document.querySelector('[data-pad]')!.closest('[class*="visible-height"]')!;
  const values: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSSupportsRule && !CSS.supports(rule.conditionText)) continue;
      if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
      if (rule instanceof CSSStyleRule) {
        if (root.matches(rule.selectorText) && rule.style.height) values.push(rule.style.height.replace(/\s/g, ''));
      } else if ('cssRules' in rule) {
        visit((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  return values;
});

/** The full-screen root's height, the window's height and the fallback height the page set. */
const heights = (page: Page) => page.evaluate(() => ({
  root: document.querySelector('[data-pad]')!.closest('[class*="visible-height"]')!.getBoundingClientRect().height,
  window: window.innerHeight,
  property: document.documentElement.style.getPropertyValue('--visible-height'),
}));

async function openBasicPack(page: Page) {
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles(BASIC_PACK);
  await expectPads(page);
}

test('pads fill the visible screen and play in a browser without dynamic viewport units', async ({ page }, info) => {
  const rewritten = await withoutDynamicViewportUnits(page);
  await openBasicPack(page);
  expect(rewritten(), 'style sheets carried dvh values to remove').toBeGreaterThan(0);
  try {
    // Chrome 101 drew all 64 pads at 0x0 here: the player had no height, so the grid had none to fit.
    await expectLandscapePads(page, '1080x469 without dvh');
  } finally {
    await info.attach('player-without-dvh', { body: await page.screenshot(), contentType: 'image/png' });
  }
  // `100vh` there counts the address bar's space as well, which put most of the bottom row below the
  // screen while the bar showed. The page sizes the player from the window's height instead.
  expect(await rootHeightRules(page)).toEqual(['var(--visible-height,100vh)']);
  expect(await heights(page)).toEqual({ root: 469, window: 469, property: '469px' });
  await playFirstPad(page);

  // The address bar showing again shrinks the window; the player follows it.
  await page.setViewportSize({ width: 1080, height: 412 });
  await expect.poll(() => heights(page)).toEqual({ root: 412, window: 412, property: '412px' });
  await expectLandscapePads(page, '1080x412 without dvh');

  await page.keyboard.press('Alt+h');
  await expect(page.getByRole('button', { name: 'Feedback', exact: true })).toHaveCount(0);
  await expectLandscapePads(page, '1080x412 without dvh, menu hidden');
  expect(await heights(page)).toEqual({ root: 412, window: 412, property: '412px' });
});

test('browsers with dynamic viewport units keep following the visible screen height', async ({ page }) => {
  await openBasicPack(page);
  // The later dvh rule wins, so the player still resizes as a phone's address bar hides, and the
  // page sets no fallback height of its own.
  expect(await rootHeightRules(page)).toEqual(['var(--visible-height,100vh)', '100dvh']);
  expect(await heights(page)).toEqual({ root: 469, window: 469, property: '' });
  await expectLandscapePads(page, '1080x469');
});
