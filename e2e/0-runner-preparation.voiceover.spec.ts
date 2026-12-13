import type { VoiceOverPlaywright } from '@guidepup/playwright';
import { writeFile } from 'node:fs/promises';
import { stateTimeout } from './browser';
import { applicationIds, enterReaderPage, pageEntryDriver, prepareReader, ReaderPreparationError, type PreparationRecord } from './voiceover-entry';
import type { SessionEvent } from './voiceover-session';
import { bindVoiceOver, idleReaderTest, voiceOverTest } from './voiceover-test';

/**
 * Runner preparation, before any measured VoiceOver test. A fresh hosted Mac pays for VoiceOver's
 * first start and for the browser's first accessibility tree once; this test pays for both here, in
 * the same worker and browser the first measured test then uses (the file name keeps it first: with
 * one worker Playwright runs files in alphabetical order, and the workflow summary checks it did).
 * It opens no app page and checks nothing of the app. A failure here is reported under its own name,
 * as runner preparation, and does not change any measured test's result. The VoiceOver it starts is
 * the worker's own (`./voiceover-session.ts`): it keeps running for the measured tests that follow;
 * where each test moves it out of the browser before its page closes (Firefox), it is moved here too.
 *
 * Its own limit, as it waits until the runner is ready: 60 s. A new VoiceOver start or entry
 * begins only within it, and each entry keeps the measured tests' 15 s entry limit (cut to what is
 * left). On fresh runners Guidepup's start once failed after 14.8 s and a first test's entry took
 * up to 19.7 s; 60 s holds a failed start, a second start and two or three full entries. The test's
 * 90 s timeout only cuts a command that hangs past that, so a failure still leaves its record.
 */
const dry = process.env.VOICEOVER_DRY === '1';
const preparationWorkMs = 60_000;
const test = dry ? idleReaderTest : voiceOverTest;

test.describe.configure({ retries: 0, timeout: 90_000 });

test('runner preparation: VoiceOver and this browser read a blank page', { tag: '@runner-preparation' }, async ({ page, browser, browserName, readerSession, readerParkEachTest }, info) => {
  // The first test of a new worker: this includes the browser's launch.
  const workerStartToPageReadyMs = Math.round(Date.now() - performance.timeOrigin);
  await page.goto('about:blank');
  await page.setContent('<title>Runner preparation</title><main><h1>Runner preparation</h1></main>');
  const browserKey = browserName as keyof typeof applicationIds;
  const record: { browser: string; browserVersion: string; dryRun: boolean; workerIndex: number; workerStartToPageReadyMs: number; preparation?: PreparationRecord; session?: SessionEvent[] } = {
    browser: browserName, browserVersion: browser.version(), dryRun: dry, workerIndex: info.workerIndex, workerStartToPageReadyMs,
  };
  let failed = false;
  try {
    record.preparation = await prepareReader({
      workMs: preparationWorkMs,
      entryTimeout: stateTimeout,
      // The worker's VoiceOver, which the measured tests then use as it is.
      start: async () => { await readerSession.open(); },
      enter: timeout => enterReaderPage(dry
        // Without a screen reader: the same probe, focus and cleanup, read from the focused element.
        ? pageEntryDriver(page, { perform: async () => {}, navigateToWebContent: async () => {} } as unknown as VoiceOverPlaywright, browserKey, async () => {},
          () => page.evaluate(() => `${document.activeElement?.textContent ?? ''} button`))
        // Bound to this page as each measured test's `voiceOver` fixture binds it.
        : pageEntryDriver(page, bindVoiceOver(page, browserKey), browserKey), { timeout }),
    });
  } catch (error) {
    failed = true;
    if (error instanceof ReaderPreparationError) record.preparation = error.record;
    throw error;
  } finally {
    // Where each test moves VoiceOver out of the browser before its page closes, so does this one.
    // A failed move fails preparation; after an earlier failure it stays in the record, which keeps
    // that earlier failure as the reported one.
    let parkFailure: unknown;
    if (readerParkEachTest) {
      try { await readerSession.park(); } catch (error) { parkFailure = error; }
    }
    record.session = readerSession.events;
    const body = JSON.stringify(record, null, 2);
    await writeFile(info.outputPath(`runner-preparation-${browserName}.json`), body);
    await info.attach('runner-preparation', { body, contentType: 'application/json' });
    if (parkFailure && !failed) throw parkFailure;
  }
});
