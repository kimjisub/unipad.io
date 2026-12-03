import { randomUUID } from 'node:crypto';
import { macOSActivateId, MacOSKeyCodes } from '@guidepup/guidepup';
import type { VoiceOverPlaywright } from '@guidepup/playwright';
import type { Page, TestInfo } from '@playwright/test';

export interface EntryDriver {
  prepare(): Promise<string>;
  focus(remaining: number): Promise<void>;
  move(remaining: number): Promise<void>;
  read(): Promise<string>;
  cleanup(): Promise<void>;
}

export interface EntryRecord {
  status: 'entered' | 'failed';
  elapsedMs: number;
  prepareMs?: number;
  observations: { elapsedMs: number; item: string }[];
  error?: string;
  cleanupError?: string;
}

export class ReaderEntryError extends Error {
  constructor(public record: EntryRecord, cause: unknown) {
    super('VoiceOver did not confirm its cursor inside this page', { cause });
    this.name = 'ReaderEntryError';
  }
}

/** Re-send only the cursor synchronization, never the application assertions or the whole test. */
export async function enterReaderPage(driver: EntryDriver, { timeout, now = Date.now, wait = () => new Promise<void>(resolve => setTimeout(resolve, 250)) }: {
  timeout: number; now?: () => number; wait?: () => Promise<void>;
}): Promise<EntryRecord> {
  const start = now();
  const record: EntryRecord = { status: 'failed', elapsedMs: 0, observations: [] };
  let failure: unknown;
  try {
    const marker = await driver.prepare();
    record.prepareMs = now() - start;
    // Confirm the prepared page within its existing state limit. Native Chromium entry keeps
    // Guidepup's original search limits and the test's unchanged overall deadline.
    const ready = now();
    while (now() - ready < timeout) {
      await driver.focus(Math.max(1, timeout - (now() - ready)));
      await driver.move(Math.max(1, timeout - (now() - ready)));
      const item = await driver.read();
      record.observations.push({ elapsedMs: now() - start, item });
      if (item.includes(marker) && now() - ready < timeout) {
        record.status = 'entered';
        break;
      }
      await wait();
    }
    if (record.status !== 'entered') throw new Error(`Page probe was not read within ${timeout} ms`);
  } catch (error) {
    failure = error;
    record.error = String(error);
  } finally {
    try {
      await driver.cleanup();
    } catch (error) {
      record.cleanupError = String(error);
      failure ??= error;
      record.status = 'failed';
    }
    record.elapsedMs = now() - start;
  }
  if (failure) throw new ReaderEntryError(record, failure);
  return record;
}

// The IDs used by the locked @guidepup/playwright browser fixtures.
const applicationIds = { chromium: 'com.google.chrome.for.testing', webkit: 'org.webkit.Playwright', firefox: 'org.mozilla.nightlyunofficial' };

/** A temporary focus target proves this page's accessibility tree is reachable, independent of app copy. */
export function pageEntryDriver(page: Page, voiceOver: VoiceOverPlaywright, browser: keyof typeof applicationIds, activateApplication = macOSActivateId): EntryDriver {
  const id = `reader-entry-${randomUUID()}`;
  const marker = `Reader entry ${id.slice(-8)}`;
  return {
    async prepare() {
      if (browser === 'chromium') {
        // Chrome can keep native keyboard focus in its toolbar despite DOM focus or CDP clicks.
        // Keep the established native web-content entry, then prove this specific page was reached.
        await voiceOver.navigateToWebContent();
      } else {
        // WebKit and Firefox can synchronize directly, avoiding the generic Item Chooser search.
        await activateApplication(applicationIds[browser]);
        await page.bringToFront();
        await voiceOver.perform({ keyCode: MacOSKeyCodes.Escape }, { capture: false });
      }
      await page.evaluate(({ id, marker }) => {
        const probe = document.createElement('button');
        probe.id = id;
        probe.textContent = marker;
        probe.tabIndex = -1;
        probe.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
        document.body.prepend(probe);
      }, { id, marker });
      return marker;
    },
    async focus(remaining) { await page.locator(`[id="${id}"]`).focus({ timeout: remaining }); },
    async move(remaining) {
      // Guidepup 0.40 counts total attempts here: zero skips the command entirely.
      await voiceOver.perform(voiceOver.keyboardCommands.moveCursorToKeyboardFocus, { capture: true, retries: 1, timeout: remaining });
    },
    read: () => voiceOver.itemText(),
    async cleanup() { await page.evaluate(id => document.getElementById(id)?.remove(), id); },
  };
}

/** Entry success alone never turns an application failure into a preparation failure. */
export function readerFailurePhase(entered: boolean, entryStarted: boolean) {
  return entered ? 'app-check' : entryStarted ? 'reader-entry' : 'page-setup';
}

export async function recordReaderEntry(enter: () => Promise<void>, info: TestInfo) {
  info.annotations.push({ type: 'reader-entry-started' });
  await enter();
  info.annotations.push({ type: 'reader-entered' });
}

export async function attachReaderAttempt(info: TestInfo, dryRun: boolean) {
  const entered = info.annotations.some(a => a.type === 'reader-entered');
  const started = info.annotations.some(a => a.type === 'reader-entry-started');
  await info.attach('reader-attempt', {
    body: JSON.stringify({
      dryRun, retry: info.retry, status: info.status, durationMs: info.duration,
      phase: readerFailurePhase(entered, started), entered,
      errors: info.errors.map(error => error.message),
    }, null, 2),
    contentType: 'application/json',
  });
}
