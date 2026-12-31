import { expect, type Page } from '@playwright/test';
import { pad } from './touch';

/**
 * Chromium gives a touch to a control up to half of its 32px adjustment area away, so a point the page
 * reports as background can still press the button beside it.
 */
const touchReach = 16;

/**
 * A point on the plain background left of the pads, beyond the reach of every pad and control. It is
 * beside the top row: on a portrait tablet the control panel fills the margin beside the middle rows.
 */
export async function marginPoint(page: Page, id: number) {
  const box = await pad(page, '0,0').boundingBox();
  if (!box) throw new Error('Missing pad');
  const point = { id, x: box.x - 20, y: box.y + box.height / 2 };
  const near = await page.evaluate(({ x, y, reach }) => [...document.querySelectorAll('[data-pad], button, a, input')]
    .filter(element => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return width > 0 && height > 0 && Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)) <= reach;
    })
    .map(element => element.getAttribute('data-pad') ?? element.getAttribute('aria-label') ?? element.textContent), { ...point, reach: touchReach });
  expect(near, 'pads and controls within reach of the background contact').toEqual([]);
  return point;
}
