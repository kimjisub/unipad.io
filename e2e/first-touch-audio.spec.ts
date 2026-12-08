import { resolve } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { test, expect, expectPads, stateTimeout } from './browser';
import { openBasicWith } from './basic-pack';
import { freezeClock, installAudioGate, notice } from './audio-gate';
import { pointerTouch } from './pointer-touch';
import { lit, point } from './touch';

// A pack opened without a tap (its address opened directly, a reload, a shared pack opening itself)
// has audio the browser has not started, and on phones a finger going down cannot start it. Headless
// browsers start audio without a tap, so the audio gate keeps it reading as not started until the app
// asks; the browser's own rule is checked on a real Android phone and the iOS simulator.

const mode = (page: Page, name: 'Auto' | 'Guide' | 'Step') => page.getByRole('button', { name: `Play mode: ${name}`, exact: true });
const starts = (page: Page) => page.evaluate(() => window.browserProbe.audio.starts.length);
const gateCalls = (page: Page) => page.evaluate(() => window.audioGate.calls);
const settle = (page: Page, outcome: 'resolve' | 'reject' | 'idle') => page.evaluate(o => window.audioGate.settle(o), outcome);
const titles = { preparing: 'Preparing audio', failed: 'Couldn’t start audio' };

async function expectNotice(page: Page, state: keyof typeof titles) {
  const dialog = notice(page);
  await expect(dialog.getByRole('heading')).toHaveText(titles[state]);
  await expect(dialog.getByRole('button')).toHaveText(state === 'preparing' ? ['Cancel'] : ['Dismiss', 'Try again']);
}

async function attachState(page: Page, info: TestInfo, name: string) {
  await info.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

test.describe('first touch on audio that never ran', () => {
  const preparing = 'Your first touch only prepares audio. It doesn’t play the pad.';
  const ready = 'Audio is ready. Lift all fingers, then tap again to play.';
  const readyLine = (page: Page) => page.getByRole('status').getByText(ready, { exact: true });
  const outputState = (page: Page) => page.evaluate(() => window.browserProbe.audio.outputState());

  /** Opens basic.uni from the file chooser, then reloads its address: the pack opens without a tap. */
  async function openUnstarted(page: Page, gateMode: 'real' | 'hold' | 'reject') {
    await installAudioGate(page);
    await page.clock.install();
    await openBasicWith(page, {});
    await expect(page).toHaveURL(/[?&]pack=/);
    await page.addInitScript(() => { window.audioGate.unstarted = true; window.audioGate.mode = 'idle'; });
    await page.reload();
    await expect(page.locator('[data-pad="0,0"]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded.length)).toBe(1);
    expect(await outputState(page), 'the reopened pack\'s audio has not started').toBe('suspended');
    await page.evaluate(m => { window.audioGate.mode = m; window.audioGate.calls = 0; }, gateMode);
    await freezeClock(page);
    const input = await pointerTouch(page);
    const finger = async (id: number) => {
      const contact = await point(page, '0,0', id);
      return { down: () => input('touchStart', [contact]), up: () => input('touchEnd', [contact]) };
    };
    return { finger };
  }

  test('the lift of the first touch asks for the audio, the line says so, and the next touch plays', async ({ page }, info) => {
    const { finger } = await openUnstarted(page, 'real');
    const before = await starts(page);
    const first = await finger(1);
    await first.down();
    await page.clock.runFor(100);
    expect(await outputState(page), 'a finger going down starts nothing').toBe('suspended');
    await first.up();
    await expect.poll(() => outputState(page), { timeout: stateTimeout }).toBe('running');
    await expect(readyLine(page)).toBeVisible();
    await attachState(page, info, 'first-touch-ready');
    await expect(notice(page)).toHaveCount(0);
    expect(await starts(page), 'the first touch plays nothing').toBe(before);
    for (const name of ['Auto', 'Guide', 'Step'] as const) await expect(mode(page, name)).toHaveAttribute('aria-pressed', 'false');
    const next = await finger(2);
    await next.down();
    await expect.poll(() => starts(page), { timeout: stateTimeout }).toBe(before + 1);
    await next.up();
  });

  test('a slow preparation shows the first-touch words at 0.3 s, then the ready line', async ({ page }, info) => {
    const { finger } = await openUnstarted(page, 'hold');
    const before = await starts(page);
    const first = await finger(1);
    await first.down();
    await page.clock.runFor(100);
    expect(await gateCalls(page), 'a finger going down asks for nothing').toBe(0);
    await first.up();
    expect(await gateCalls(page), 'its lift asks once').toBe(1);
    await page.clock.runFor(299);
    await expect(notice(page)).toHaveCount(0);
    await page.clock.runFor(1);
    await expectNotice(page, 'preparing');
    await expect(notice(page).getByText(preparing, { exact: true })).toBeVisible();
    await attachState(page, info, 'first-touch-preparing');
    expect(await settle(page, 'resolve')).toBe(1);
    await expect(notice(page)).toHaveCount(0);
    await expect(readyLine(page)).toBeVisible();
    expect(await starts(page)).toBe(before);
    const next = await finger(2);
    await next.down();
    await expect.poll(() => starts(page), { timeout: stateTimeout }).toBe(before + 1);
    await next.up();
    expect(await gateCalls(page)).toBe(1);
  });

  test('a quick preparation opens no dialog but still shows the ready line', async ({ page }) => {
    const { finger } = await openUnstarted(page, 'hold');
    const before = await starts(page);
    const first = await finger(1);
    await first.down();
    await first.up();
    await page.clock.runFor(299);
    await settle(page, 'resolve');
    await expect(readyLine(page)).toBeVisible();
    await page.clock.runFor(1000);
    await expect(notice(page)).toHaveCount(0);
    expect(await starts(page)).toBe(before);
  });

  test('a refused first touch offers Try again, which keeps the first-touch words', async ({ page }) => {
    const { finger } = await openUnstarted(page, 'reject');
    const before = await starts(page);
    const first = await finger(1);
    await first.down();
    await first.up();
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    await page.evaluate(() => { window.audioGate.mode = 'hold'; });
    await notice(page).getByRole('button', { name: 'Try again' }).dispatchEvent('click');
    // Not "Preparing audio again": a retried first touch still plays nothing when ready.
    await expect(notice(page).getByRole('heading')).toHaveText('Preparing audio');
    await expect(notice(page).getByText(preparing, { exact: true })).toBeVisible();
    await settle(page, 'resolve');
    await expect(notice(page)).toHaveCount(0);
    await expect(readyLine(page)).toBeVisible();
    expect(await starts(page)).toBe(before);
    expect(await gateCalls(page)).toBe(2);
  });
});

// Firefox lets a pack opened from the import button start its audio without another tap (the opening
// tap prepares nothing there), and the pack asks for it once its pads are drawn. On a slow phone a
// finger can land before that start has finished; the touch is not one to hold back, so it plays.
test.describe('Firefox: a first touch while a pack starts its audio', () => {
  test.skip(({ browserName }) => browserName !== 'firefox', 'other browsers start the audio inside the opening tap');
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

  test('two fingers down before the audio runs light their pads and sound once it runs', async ({ page }, info) => {
    await installAudioGate(page);
    await page.clock.install();
    await page.addInitScript(() => { window.audioGate.unstarted = true; window.audioGate.mode = 'hold'; });
    await page.goto('/play');
    // The page's date stands still from before the tap, so the time a tap's start may take never runs
    // out however slow the steps below; timers keep running.
    await page.clock.setFixedTime(await page.evaluate(() => Date.now()));
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import file', exact: true }).click();
    await (await chooser).setFiles(resolve('e2e/fixtures/multi-touch.uni'));
    await expectPads(page);
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded.length)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.audioGate.held), { message: 'the pack asks for its audio' }).toBe(1);
    const outputState = () => page.evaluate(() => window.browserProbe.audio.outputState());
    expect(await outputState(), 'the audio is still starting').toBe('suspended');

    const input = await pointerTouch(page);
    const fingers = [await point(page, '2,2', 1), await point(page, '5,5', 2)];
    await input('touchStart', fingers);
    await expect.poll(() => lit(page), { message: 'both pads light at once' }).toEqual(['2,2', '5,5']);
    await expect(page.getByRole('status').getByText('Audio is ready. Lift all fingers, then tap again to play.', { exact: true })).toHaveCount(0);
    expect(await gateCalls(page), 'the touch asks for nothing more').toBe(1);
    await attachState(page, info, 'touch-while-starting');

    expect(await settle(page, 'resolve')).toBe(1);
    await expect.poll(outputState, { timeout: stateTimeout }).toBe('running');
    await expect.poll(() => starts(page), { timeout: stateTimeout, message: 'both pads sound' }).toBe(2);
    await expect(notice(page)).toHaveCount(0);
    await input('touchEnd', fingers);
    await expect.poll(() => lit(page)).toEqual([]);
  });

  // Only a tap marks a pack as starting from it: the address of a reloaded page reopens its pack with
  // no tap, and Firefox holds that pack's start until one, so a first touch there still prepares it.
  test('a pack its address reopens holds a first touch while its start waits for a tap', async ({ page }) => {
    await installAudioGate(page);
    await page.clock.install();
    await openBasicWith(page, {});
    await expect(page).toHaveURL(/[?&]pack=/);
    await page.addInitScript(() => { window.audioGate.unstarted = true; window.audioGate.mode = 'hold'; });
    await page.reload();
    await expect(page.locator('[data-pad="0,0"]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded.length)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.audioGate.held), { message: 'the pack asks for its audio, which waits' }).toBe(1);
    await freezeClock(page);
    const before = await starts(page);

    const input = await pointerTouch(page);
    const finger = await point(page, '0,0', 1);
    await input('touchStart', [finger]);
    await page.clock.runFor(100);
    expect(await starts(page), 'the first touch plays nothing').toBe(before);
    expect(await lit(page), 'nor lights its pad').toEqual([]);
    await input('touchEnd', [finger]);
  });
});
