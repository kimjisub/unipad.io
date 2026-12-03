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
    while (now() - start < timeout) {
      await driver.focus(Math.max(1, timeout - (now() - start)));
      await driver.move(Math.max(1, timeout - (now() - start)));
      const item = await driver.read();
      record.observations.push({ elapsedMs: now() - start, item });
      if (item.includes(marker) && now() - start < timeout) {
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
      await page.evaluate(({ id, marker }) => {
        const probe = document.createElement('button') as HTMLButtonElement & { releaseEntryEvents?: () => void };
        probe.id = id;
        probe.textContent = marker;
        probe.tabIndex = -1;
        probe.style.cssText = 'position:fixed;left:0;top:0;width:4px;height:4px;padding:0;border:0;overflow:hidden;opacity:0;z-index:2147483647';
        // Probe pointer input must not reach app gesture listeners. The guard exists only
        // while this probe is present and never prevents the browser's own focus action.
        const events = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'];
        const keepSetupInput = (event: Event) => {
          if (event.target === probe) event.stopImmediatePropagation();
        };
        for (const type of events) window.addEventListener(type, keepSetupInput, true);
        probe.releaseEntryEvents = () => {
          for (const type of events) window.removeEventListener(type, keepSetupInput, true);
        };
        document.body.prepend(probe);
      }, { id, marker });
      await activateApplication(applicationIds[browser]);
      await page.bringToFront();
      await voiceOver.perform({ keyCode: MacOSKeyCodes.Escape }, { capture: false });
      return marker;
    },
    async focus(remaining) {
      // DOM focus can leave Chrome's native keyboard focus in its toolbar. A real pointer action
      // enters the content view; force skips animation-frame stability waits while the page clock is paused.
      await page.locator(`[id="${id}"]`).click({ force: true, timeout: remaining });
    },
    async move(remaining) {
      // Guidepup 0.40 counts total attempts here: zero skips the command entirely.
      await voiceOver.perform(voiceOver.keyboardCommands.moveCursorToKeyboardFocus, { capture: true, retries: 1, timeout: remaining });
    },
    read: () => voiceOver.itemText(),
    async cleanup() {
      await page.evaluate(id => {
        const probe = document.getElementById(id) as (HTMLElement & { releaseEntryEvents?: () => void }) | null;
        probe?.releaseEntryEvents?.();
        probe?.remove();
      }, id);
    },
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
