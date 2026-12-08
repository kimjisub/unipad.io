import type { Page } from '@playwright/test';

/**
 * Makes this browser treat the site as one without dynamic viewport units (Chrome before 108, Safari
 * before 15.4). Every dvh value in the served style sheets becomes an unknown unit, so its declaration
 * is dropped and `@supports (height: 100dvh)` fails; class names that spell `100dvh` stay untouched,
 * since an escaped selector character or a hyphen follows them. Scripts see `CSS.supports` say no.
 * Returns how many dvh values were rewritten so far.
 */
export async function withoutDynamicViewportUnits(page: Page) {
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
