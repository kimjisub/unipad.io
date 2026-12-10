import type { Page } from '@playwright/test';
import { test, expect } from './browser';
import { logoLayout } from './top-bar';

const SITE_BACKGROUND = 'rgba(22, 30, 43, 255)';
const pages = ['/', '/docs', '/notices'] as const;

/** Reads screen pixels, so a translucent bar is judged by what it shows over the page, not by its style value. */
async function pixels(page: Page, points: { x: number; y: number }[]) {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async ({ png, points }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const scale = image.width / innerWidth;
    return points.map(({ x, y }) => Array.from(context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3)));
  }, { png, points });
}

for (const path of pages) {
  test(`${path}: the top bar and the page under it share the site background`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path);
    // Browsers write some colours as `color(srgb …)`; painting each on a canvas compares them as screen values.
    const painted = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      return Object.fromEntries(['body', '.radix-themes'].map(selector => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = getComputedStyle(document.querySelector(selector)!).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
        return [selector, `rgba(${r}, ${g}, ${b}, ${a})`];
      }));
    });
    expect(painted).toEqual({ body: SITE_BACKGROUND, '.radix-themes': SITE_BACKGROUND });

    // The bar's empty middle and the page's empty left edge just below it.
    const [bar, below] = await pixels(page, [{ x: 720, y: 28 }, { x: 2, y: 70 }]);
    for (const [name, pixel] of [['bar', bar], ['page below the bar', below]] as const) {
      pixel.forEach((channel, i) => expect(Math.abs(channel - [22, 30, 43][i]), `${name} ${pixel}`).toBeLessThanOrEqual(2));
    }
  });
}

/** 180px is inside the bar's `max-width: 12em` branch at default text size. */
for (const { width, height } of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 180, height: 640 }]) {
  for (const path of pages) {
    test(`${path} at ${width}px: the bar shows the whole logo file, as the player does`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(path);
      const logo = await logoLayout(page);
      expect(logo.src).toBe('/logo-text.svg');
      expect(logo.naturalRatio).toBeCloseTo(3.91, 2);
      expect(logo.drawn.height, 'logo height').toBeGreaterThanOrEqual(23);
      expect(logo.left, 'logo starts on screen').toBeGreaterThanOrEqual(0);
      expect(logo.right, 'logo ends before the bar buttons').toBeLessThanOrEqual(logo.firstControlLeft);
      expect(logo.right, 'logo ends on screen').toBeLessThanOrEqual(logo.viewportWidth);
      expect(logo.pressable, 'a press on the logo reaches the home link').toBe(true);
    });
  }
}

test('the logo link goes to the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/docs');
  await page.locator('nav#navigation').getByRole('link').first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#hero')).toBeVisible();
});

