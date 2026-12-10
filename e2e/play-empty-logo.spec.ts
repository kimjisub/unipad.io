import type { Locator, Page } from '@playwright/test';
import { test, expect } from './browser';

// The empty pack list shows the logo file, whose "PAD" is drawn white. High contrast (Windows) paints the
// screen in the theme's own colours but cannot recolour a file, so in a light theme "PAD" would vanish into white.

const SITE_BACKGROUND = [22, 30, 43];

async function openEmptyList(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.goto('/play');
  await expect(page.getByRole('heading', { name: 'No UniPacks installed', exact: true })).toBeVisible();
  const logo = page.getByRole('main').getByRole('img', { name: 'UniPad', exact: true });
  await expect(logo).toBeVisible();
  await logo.evaluate((image: HTMLImageElement) => image.decode());
  return logo;
}

/** The logo's drawn area, inside any padding. */
async function logoBox(logo: Locator) {
  return logo.evaluate((image: HTMLImageElement) => {
    const box = image.getBoundingClientRect();
    const style = getComputedStyle(image);
    const [top, right, bottom, left] = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(parseFloat);
    return { content: { x: box.left + left, y: box.top + top, width: box.width - left - right, height: box.height - top - bottom } };
  });
}

/** Screen pixels of a rectangle, as [r, g, b] each. */
async function screenPixels(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async png => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    const pixels: number[][] = [];
    for (let i = 0; i < data.length; i += 4) pixels.push([data[i], data[i + 1], data[i + 2]]);
    return pixels;
  }, png);
}

const near = (pixel: number[], colour: number[]) => pixel.every((channel, i) => Math.abs(channel - colour[i]) <= 2);
const white = (pixel: number[]) => pixel.every(channel => channel >= 235);

for (const colorScheme of ['light', 'dark'] as const) {
  for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
    test(`in a ${colorScheme} high-contrast theme at ${size.width}x${size.height} the empty list's logo keeps the site background, so "PAD" shows`, async ({ page, browserName }, info) => {
      test.skip(browserName !== 'chromium', 'only Chromium emulates forced colours');
      await page.emulateMedia({ forcedColors: 'active', colorScheme });
      const logo = await openEmptyList(page, size);
      const { content } = await logoBox(logo);
      await info.attach('screen', { body: await page.screenshot(), contentType: 'image/png' });

      // "PAD" is the last third of the file: white letters on the site background.
      const pad = await screenPixels(page, { x: content.x + content.width * 0.7, y: content.y, width: content.width * 0.3, height: content.height });
      expect(pad.filter(white).length / pad.length, 'white letters').toBeGreaterThan(0.1);
      expect(pad.filter(pixel => near(pixel, SITE_BACKGROUND)).length / pad.length, 'site background around them').toBeGreaterThan(0.2);
    });
  }
}

for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
  test(`without high contrast at ${size.width}x${size.height} the empty list's logo has no box of its own`, async ({ page }, info) => {
    const logo = await openEmptyList(page, size);
    await info.attach('screen', { body: await page.screenshot(), contentType: 'image/png' });
    const style = await logo.evaluate((image: HTMLImageElement) => {
      const { backgroundColor, paddingTop, paddingRight, paddingBottom, paddingLeft, height } = getComputedStyle(image);
      return { backgroundColor, padding: [paddingTop, paddingRight, paddingBottom, paddingLeft], height };
    });
    expect(style).toEqual({ backgroundColor: 'rgba(0, 0, 0, 0)', padding: ['0px', '0px', '0px', '0px'], height: '28px' });
  });
}
