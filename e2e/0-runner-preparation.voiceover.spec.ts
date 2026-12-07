import { voiceOver as guidepupVoiceOver } from '@guidepup/guidepup';
import type { VoiceOverPlaywright } from '@guidepup/playwright';
import { navigateVoiceOverToWebContent } from '@guidepup/playwright/lib/navigateVoiceOverToWebContent';
import { test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { stateTimeout } from './browser';
import { applicationIds, enterReaderPage, pageEntryDriver, prepareReader, ReaderPreparationError, type PreparationRecord } from './voiceover-entry';

/**
 * Runner preparation, before any measured VoiceOver test. A fresh hosted Mac pays for VoiceOver's
 * first start and for the browser's first accessibility tree once; this test pays for both here, in
 * the same worker and browser the first measured test then uses (the file name keeps it first: with
 * one worker Playwright runs files in alphabetical order, and the workflow summary checks it did).
 * It opens no app page and checks nothing of the app. A failure here is reported under its own name,
 * as runner preparation, and does not change any measured test's result.
 *
 * Its own limit, as it waits until the runner is ready: 60 s. A new VoiceOver start or entry
 * begins only within it, and each entry keeps the measured tests' 15 s entry limit (cut to what is
 * left). On fresh runners Guidepup's start once failed after 14.8 s and a first test's entry took
 * up to 19.7 s; 60 s holds a failed start, a second start and two or three full entries. The test's
 * 90 s timeout only cuts a command that hangs past that, so a failure still leaves its record.
 */
const dry = process.env.VOICEOVER_DRY === '1';
const preparationWorkMs = 60_000;

test.describe.configure({ retries: 0, timeout: 90_000 });

test('runner preparation: VoiceOver and this browser read a blank page', { tag: '@runner-preparation' }, async ({ page, browser, browserName }, info) => {
  // The first test of a new worker: this includes the browser's launch.
  const workerStartToPageReadyMs = Math.round(Date.now() - performance.timeOrigin);
  await page.goto('about:blank');
  await page.setContent('<title>Runner preparation</title><main><h1>Runner preparation</h1></main>');
  const browserKey = browserName as keyof typeof applicationIds;
  const voiceOver = guidepupVoiceOver as VoiceOverPlaywright;
  const record: { browser: string; browserVersion: string; dryRun: boolean; workerIndex: number; workerStartToPageReadyMs: number; preparation?: PreparationRecord } = {
    browser: browserName, browserVersion: browser.version(), dryRun: dry, workerIndex: info.workerIndex, workerStartToPageReadyMs,
  };
  try {
    record.preparation = await prepareReader({
      workMs: preparationWorkMs,
      entryTimeout: stateTimeout,
      // As voiceOverTest's fixture starts it for each measured test.
      start: async () => {
        if (dry) return;
        voiceOver.navigateToWebContent = ({ capture } = {}) => navigateVoiceOverToWebContent({ voiceOver, page, applicationId: applicationIds[browserKey], capture });
        await voiceOver.start({ capture: 'initial' });
      },
      stop: async () => { if (!dry) await voiceOver.stop(); },
      enter: timeout => enterReaderPage(dry
        // Without a screen reader: the same probe, focus and cleanup, read from the focused element.
        ? pageEntryDriver(page, { perform: async () => {}, navigateToWebContent: async () => {} } as unknown as VoiceOverPlaywright, browserKey, async () => {},
          () => page.evaluate(() => `${document.activeElement?.textContent ?? ''} button`))
        : pageEntryDriver(page, voiceOver, browserKey), { timeout }),
    });
  } catch (error) {
    if (error instanceof ReaderPreparationError) record.preparation = error.record;
    throw error;
  } finally {
    const body = JSON.stringify(record, null, 2);
    await writeFile(info.outputPath(`runner-preparation-${browserName}.json`), body);
    await info.attach('runner-preparation', { body, contentType: 'application/json' });
  }
});
