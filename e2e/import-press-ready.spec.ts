import { stripVTControlCharacters } from 'node:util';
import type { Browser } from '@playwright/test';
import { test, expect, pressImportOnce } from './browser';

declare global {
  interface Window { heldResume?: { calls: number; release: (outcome: 'resolve' | 'reject') => void } }
}

// Each worker presses an import button before its tests (browser.ts, importPressReady) and closes that page
// afterwards. The page must stay until the sound engine the press starts has run, or a refusal is reported.
test.describe('the import press before the tests', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'an import press starts no sound engine in Firefox');

  async function openHeld(browser: Browser) {
    const context = await browser.newContext();
    // Holds each resume until the test answers it; an answer to run passes it to the browser's own resume.
    await context.addInitScript(() => {
      const nativeResume = AudioContext.prototype.resume;
      const replies: ((outcome: 'resolve' | 'reject') => void)[] = [];
      window.heldResume = { calls: 0, release: outcome => { for (const reply of replies.splice(0)) reply(outcome); } };
      AudioContext.prototype.resume = function (this: AudioContext) {
        window.heldResume!.calls++;
        return new Promise<void>((resolve, reject) => replies.push(outcome => {
          if (outcome === 'resolve') nativeResume.call(this).then(resolve, reject);
          else reject(new DOMException('The audio output could not start', 'NotAllowedError'));
        }));
      };
    });
    return { context, page: await context.newPage() };
  }

  test('returns only after a late sound engine start has finished', async ({ browser, browserName }, info) => {
    const { context, page } = await openHeld(browser);
    try {
      const chooser = page.waitForEvent('filechooser');
      let settled: 'resolved' | 'rejected' | undefined;
      let released = false;
      let settledBeforeRelease: boolean | undefined;
      const press = pressImportOnce(page, browserName).then(
        () => { settled = 'resolved'; settledBeforeRelease = !released; },
        (error: unknown) => { settled = 'rejected'; settledBeforeRelease = !released; throw error; });
      await chooser;
      await expect.poll(() => page.evaluate(() => window.heldResume!.calls)).toBe(1);
      // The file chooser has opened and the start is still held: a press that does not wait returns here.
      await new Promise(resolve => setTimeout(resolve, 1000));
      const beforeRelease = { settled, reply: await page.evaluate(() => window.importPressAudio) };
      released = true;
      await page.evaluate(() => window.heldResume!.release('resolve'));
      await press;
      const afterReturn = await page.evaluate(() => ({ reply: window.importPressAudio, state: window.importPressContext?.state }));
      await info.attach('late-start', { body: JSON.stringify({ beforeRelease, settledBeforeRelease, afterReturn }, null, 2), contentType: 'application/json' });
      expect(beforeRelease, 'still waiting while the start is held').toEqual({ settled: undefined, reply: 'resume pending' });
      expect(settledBeforeRelease, 'returned only after the start was answered').toBe(false);
      expect(afterReturn, 'the engine runs when it returns').toEqual({ reply: 'resumed', state: 'running' });
    } finally {
      await context.close();
    }
  });

  test('fails, naming the refusal, when the sound engine refuses to start', async ({ browser, browserName }, info) => {
    const { context, page } = await openHeld(browser);
    try {
      const chooser = page.waitForEvent('filechooser');
      const started = Date.now();
      const press = pressImportOnce(page, browserName).then(() => undefined, (error: unknown) => error);
      await chooser;
      await expect.poll(() => page.evaluate(() => window.heldResume!.calls)).toBe(1);
      await page.evaluate(() => window.heldResume!.release('reject'));
      const error = await press;
      const elapsedMs = Date.now() - started;
      await info.attach('refused-start', { body: JSON.stringify({ elapsedMs, error: String(error) }, null, 2), contentType: 'application/json' });
      expect(error, 'the press reports the refusal').toBeInstanceOf(Error);
      // Playwright colours the received value in its message.
      const message = stripVTControlCharacters((error as Error).message);
      expect(message).toContain('the sound engine an import press starts did not run');
      expect(message).toContain('Received: "resume refused: NotAllowedError"');
    } finally {
      await context.close();
    }
  });
});
