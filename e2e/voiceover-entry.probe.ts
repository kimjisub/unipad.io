import { test, expect } from '@playwright/test';
import type { VoiceOverPlaywright } from '@guidepup/playwright';
import { enterReaderPage, pageEntryDriver } from './voiceover-entry';

test('the page probe accepts trusted input with a paused clock without reaching app gestures', async ({ page, browserName }) => {
  await page.setContent('<main><button>App button</button></main>');
  await page.evaluate(() => {
    const state = { trusted: 0, appGestures: 0, appFocus: 0 };
    Object.assign(window, { probeCheck: state });
    window.addEventListener('pointerdown', event => { if (event.isTrusted) state.trusted++; }, true);
    window.addEventListener('focus', () => { state.appFocus++; });
    for (const type of ['pointerdown', 'mousedown', 'click']) {
      document.addEventListener(type, () => { state.appGestures++; }, true);
    }
  });
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000);
  // Only speech is mocked: the real browser receives the real probe's pointer input and cleanup.
  const reader = {
    perform: async () => { await page.evaluate(() => window.dispatchEvent(new Event('focus'))); }, keyboardCommands: { moveCursorToKeyboardFocus: {} },
    itemText: () => page.evaluate(() => document.activeElement?.textContent ?? ''),
  } as unknown as VoiceOverPlaywright;
  const driver = pageEntryDriver(page, reader, browserName, async () => {});
  const result = await enterReaderPage(driver, { timeout: 15_000 });
  expect(result.status).toBe('entered');
  const state = await page.evaluate(() => (window as unknown as { probeCheck: { trusted: number; appGestures: number; appFocus: number } }).probeCheck);
  expect(state.trusted).toBe(1);
  expect(state.appFocus, 'ordinary window focus events remain observable').toBeGreaterThanOrEqual(2);
  expect(state.appGestures, 'setup pointer input must not reach app gestures').toBe(0);
  expect(await page.locator('[id^="reader-entry-"]').count()).toBe(0);
  await page.getByRole('button', { name: 'App button' }).click({ force: true });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const after = await page.evaluate(() => (window as unknown as { probeCheck: { appGestures: number; appFocus: number } }).probeCheck);
  expect(after.appGestures, 'app input is restored after entry cleanup').toBe(3);
  expect(after.appFocus).toBeGreaterThan(0);
});
