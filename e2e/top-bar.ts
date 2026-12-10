import { expect, type Page } from '@playwright/test';

/** The logo's drawn rectangle (the file keeps its proportions inside the image box) against the bar's other items. */
export async function logoLayout(page: Page) {
  const bar = page.locator('nav#navigation');
  const logo = bar.getByRole('link', { name: 'UniPad', exact: true }).getByRole('img');
  await expect(logo).toBeVisible();
  await logo.evaluate((image: HTMLImageElement) => image.decode());
  return logo.evaluate((image: HTMLImageElement) => {
    const box = image.getBoundingClientRect();
    const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
    const drawn = { width: image.naturalWidth * scale, height: image.naturalHeight * scale };
    const controls = [...image.closest('nav')!.querySelectorAll('button')].filter(button => button.getBoundingClientRect().width > 0);
    const hit = document.elementFromPoint(box.left + drawn.width / 2, box.top + box.height / 2);
    return {
      src: new URL(image.currentSrc).pathname,
      naturalRatio: image.naturalWidth / image.naturalHeight,
      drawn,
      left: box.left,
      right: box.left + drawn.width,
      firstControlLeft: Math.min(...controls.map(button => button.getBoundingClientRect().left)),
      viewportWidth: document.documentElement.clientWidth,
      pressable: !!hit && image.closest('a')!.contains(hit),
    };
  });
}
