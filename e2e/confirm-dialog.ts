import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from './browser';

export async function observeConfirmationKeys(page: Page) {
  // Install before the app's capture listener so stopped events can still be observed.
  await page.addInitScript(() => {
    const keys: KeyboardEvent[] = [];
    Object.assign(window, { confirmationKeys: keys });
    window.addEventListener('keydown', event => {
      keys.push(event);
    }, true);
  });
}

/**
 * Holds the native exit without completing its lifecycle. Transparent exits reproduce an invisible
 * layer; visible exits keep the original frames to check that painted controls cannot click through.
 * Clocks and the app stay real; `window.heldConfirmationExits` counts the holds.
 */
export async function holdConfirmationExits(page: Page, { transparent = true } = {}) {
  await page.addInitScript(({ transparent }) => {
    let held = 0;
    Object.defineProperty(window, 'heldConfirmationExits', { get: () => held });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<typeof animate>) {
      const animation = animate.apply(this, args);
      const frames = (animation.effect as KeyframeEffect | null)?.getKeyframes();
      if (frames?.at(-1)?.opacity === '0' && this.querySelector(':scope > [role="alertdialog"]')) {
        held++;
        queueMicrotask(() => {
          animation.pause();
          if (transparent) (animation.effect as KeyframeEffect).setKeyframes([{ opacity: 0 }, { opacity: 0 }]);
        });
      }
      return animation;
    };
  }, { transparent });
}

/** Exercises the shared confirmation through native keys, including both ends of the tab order. */
export async function expectConfirmationKeyboard(page: Page, dialog: Locator, info: TestInfo) {
  await expect(dialog).toBeVisible();
  await page.keyboard.press('/');
  await info.attach('confirmation-after-slash', { body: await page.screenshot(), contentType: 'image/png' });
  const slash = await page.evaluate(() => (Reflect.get(window, 'confirmationKeys') as KeyboardEvent[]).map(event => ({ key: event.key, prevented: event.defaultPrevented })));
  await info.attach('confirmation-search-default', { body: JSON.stringify(slash), contentType: 'application/json' });
  expect(slash).toContainEqual({ key: '/', prevented: true });
  await expect(dialog.getByRole('button').last()).toBeFocused();
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press(key);
      expect(await dialog.evaluate(element => element.contains(document.activeElement)), `${key} stays in the confirmation`).toBe(true);
    }
  }
  for (const key of ['ArrowDown', 'ArrowUp', '/', 'Control+k', 'Meta+k', 'q', 'Delete']) {
    await page.keyboard.press(key);
    await expect(dialog.getByRole('button').last()).toBeFocused();
  }
  // A title/backdrop can leave a key targeted outside the dialog. Neither window nor row
  // shortcuts may receive it; the bubbling observer below must remain silent.
  const escaped = await page.evaluate(() => {
    const received: string[] = [];
    const record = (event: KeyboardEvent) => received.push(event.key);
    window.addEventListener('keydown', record);
    for (const key of ['ArrowDown', '/', 'q', 'Delete']) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    window.removeEventListener('keydown', record);
    return received;
  });
  expect(escaped).toEqual([]);
  // Clicking non-focusable dialog text can leave the next event targeted at the body.
  // Synthetic events measure cancellation without actually refreshing, printing or zooming.
  await dialog.locator('p').first().click();
  await expect(page.locator('body')).toBeFocused();
  const browserDefaults = await page.evaluate(() => {
    const received: string[] = [];
    const record = (event: KeyboardEvent) => received.push(event.key);
    window.addEventListener('keydown', record);
    const shortcuts = [
      { key: 'r', ctrlKey: true }, { key: 'F5' }, { key: '=', ctrlKey: true },
      { key: '-', ctrlKey: true }, { key: 'c', ctrlKey: true },
      { key: 'c', metaKey: true }, { key: 'p', ctrlKey: true },
    ];
    const allowed = shortcuts.map(shortcut => document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { ...shortcut, bubbles: true, cancelable: true })));
    window.removeEventListener('keydown', record);
    return { allowed, received };
  });
  await info.attach('confirmation-browser-defaults', { body: JSON.stringify(browserDefaults), contentType: 'application/json' });
  expect(browserDefaults).toEqual({ allowed: Array(7).fill(true), received: [] });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
}

/** Close from the fully opened state so Motion can use the native fade-out the probe holds. */
export async function waitForConfirmationEntrance(dialog: Locator) {
  await expect.poll(() => dialog.evaluate(element => {
    const layer = element.parentElement!;
    return getComputedStyle(layer).opacity === '1'
      && layer.getAnimations().every(animation => animation.playState === 'finished');
  })).toBe(true);
}

/** A real pointer must reach the covered control while the closed layer remains mounted. */
export async function expectClosingConfirmationReleasesPointer(page: Page, label: string, target: Locator, info: TestInfo, { screenshot = false } = {}) {
  const closed = page.locator(`[role="alertdialog"][aria-label="${label}"]`);
  await expect(page.getByRole('alertdialog', { name: label, exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'heldConfirmationExits')),
    { message: 'the native confirmation fade-out must actually be held' }).toBeGreaterThan(0);
  await expect(closed).toHaveCount(1);
  try {
    // Input release is independent of the covered control's entrance animation and click deadline.
    await expect(closed.locator('..')).toHaveCSS('opacity', '0');
    await expect(closed.locator('..')).toHaveCSS('pointer-events', 'none');
    const samples = await target.evaluate(async element => {
      const samples = [];
      const clicks: { at: number; trusted: boolean; x: number; y: number }[] = [];
      Object.assign(window, { confirmationPointerClicks: clicks });
      element.addEventListener('click', event => clicks.push({
        at: performance.now(), trusted: event.isTrusted,
        x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY,
      }), { once: true });
      for (let frame = 0; frame < 3; frame++) {
        if (frame) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const rect = element.getBoundingClientRect();
        const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        const hit = document.elementFromPoint(point.x, point.y);
        samples.push({
          at: performance.now(), rect: rect.toJSON(), point,
          targetHit: hit !== null && (hit === element || element.contains(hit)),
          hit: hit?.outerHTML.slice(0, 300),
          transform: getComputedStyle(element.closest('[role="alertdialog"]') ?? element).transform,
        });
      }
      return samples;
    });
    await info.attach('covered-control-before-click', { body: JSON.stringify(samples), contentType: 'application/json' });
    const last = samples[samples.length - 1];
    expect(last.targetHit, 'the actual click point reaches the covered control').toBe(true);
    await test.step('Click the observed covered control', async () => {
      await page.mouse.click(last.point.x, last.point.y);
    }, { timeout: 2000 });
    const clicks = await page.evaluate(() => Reflect.get(window, 'confirmationPointerClicks'));
    await info.attach('covered-control-click-completed', { body: JSON.stringify(clicks), contentType: 'application/json' });
    expect(clicks).toEqual([expect.objectContaining({ trusted: true })]);
    await expect(closed).toHaveCount(1);
  } finally {
    await info.attach('closed-confirmation-pointer-state', {
      body: JSON.stringify(await closed.evaluateAll(dialogs => {
        const dialog = dialogs[0];
        return dialog ? {
          layerHidden: dialog.parentElement!.getAttribute('aria-hidden'),
          pointerEvents: getComputedStyle(dialog.parentElement!).pointerEvents,
          opacity: getComputedStyle(dialog.parentElement!).opacity,
          inert: (dialog as HTMLElement).inert,
          heldExits: Reflect.get(window, 'heldConfirmationExits'),
        } : { layer: 'absent', heldExits: Reflect.get(window, 'heldConfirmationExits') };
      })), contentType: 'application/json',
    });
    if (screenshot) await info.attach('closed-confirmation-after-click', { body: await page.screenshot(), contentType: 'image/png' });
  }
}
