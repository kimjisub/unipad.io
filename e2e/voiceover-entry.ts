import { randomUUID } from 'node:crypto';
import type { VoiceOverPlaywright } from '@guidepup/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { capturePageProbe, type ProbeStep } from './voiceover-probe-process';
import { hostedEntryDiagnostics, type EntryDiagnostics, type ProcessSnapshot } from './voiceover-diagnostics';
import { describeError } from './voiceover-session';

export interface EntryDriver {
  prepare(): Promise<string>;
  focus(remaining: number): Promise<void>;
  move(remaining: number): Promise<void>;
  read(): Promise<string>;
  /** What the last cursor capture spent on each of its steps, when the driver records them. */
  steps?(): ProbeStep[] | undefined;
  cleanup(): Promise<void>;
  diagnostics?: EntryDiagnostics;
}

export interface EntryRecord {
  status: 'entered' | 'failed';
  elapsedMs: number;
  prepareMs?: number;
  observations: { elapsedMs: number; item: string; steps?: ProbeStep[] }[];
  error?: string;
  /** The steps the failing capture reached: which one its deadline cut, or where it failed. */
  failedSteps?: ProbeStep[];
  cleanupError?: string;
  failedPhase?: 'prepare' | 'cursor';
  diagnostics?: {
    beforePreparation?: ProcessSnapshot | { error: string };
    onFailure?: ProcessSnapshot | { error: string };
    noteErrors?: string[];
  };
}

export class ReaderEntryError extends Error {
  constructor(public record: EntryRecord, cause: unknown) {
    super('VoiceOver did not confirm its cursor inside this page', { cause });
    this.name = 'ReaderEntryError';
  }
}

/** Re-send only the cursor synchronization, never the application assertions or the whole test. */
export async function enterReaderPage(driver: EntryDriver, { timeout, now = Date.now, wait = ms => new Promise<void>(resolve => setTimeout(resolve, ms)) }: {
  timeout: number; now?: () => number; wait?: (ms: number) => Promise<void>;
}): Promise<EntryRecord> {
  const start = now();
  const record: EntryRecord = { status: 'failed', elapsedMs: 0, observations: [] };
  let failure: unknown;
  let prepared = false;
  const snapshot = async () => {
    try { return await driver.diagnostics!.snapshot(); }
    catch (error) { return { error: describeError(error) }; }
  };
  const note = (phase: 'prepare' | 'cursor', event: 'begin' | 'end' | 'failed') => {
    if (!driver.diagnostics) return;
    record.diagnostics ??= {};
    try { driver.diagnostics.note({ phase, event, elapsedMs: now() - start }); }
    catch (error) { (record.diagnostics.noteErrors ??= []).push(describeError(error)); }
  };
  try {
    note('prepare', 'begin');
    if (driver.diagnostics) record.diagnostics!.beforePreparation = await snapshot();
    const marker = await driver.prepare();
    record.prepareMs = now() - start;
    prepared = true;
    note('prepare', 'end');
    // Confirm the prepared page within its existing state limit. Native Chromium entry keeps
    // Guidepup's original search limits and the test's unchanged overall deadline.
    const ready = now();
    const remaining = () => {
      const ms = timeout - (now() - ready);
      if (ms <= 0) throw new Error(`Page probe was not read within ${timeout} ms`);
      return ms;
    };
    while (now() - ready < timeout) {
      await driver.focus(remaining());
      await driver.move(remaining());
      const item = await driver.read();
      const steps = driver.steps?.();
      record.observations.push({ elapsedMs: now() - start, item, ...steps && { steps } });
      if (item.includes(marker) && now() - ready < timeout) {
        record.status = 'entered';
        break;
      }
      await wait(Math.min(250, remaining()));
    }
    if (record.status !== 'entered') throw new Error(`Page probe was not read within ${timeout} ms`);
  } catch (error) {
    failure = error;
    record.error = describeError(error);
    record.failedPhase = prepared ? 'cursor' : 'prepare';
    if (!prepared) record.prepareMs = now() - start;
    note(record.failedPhase, 'failed');
    // Snapshot before page/reader cleanup changes the process state. Diagnostic failures do not
    // replace the original native failure, and every OS query has its own fixed 1-second bound.
    if (driver.diagnostics) record.diagnostics!.onFailure = await snapshot();
    const steps = (error as { steps?: unknown })?.steps;
    if (Array.isArray(steps)) record.failedSteps = steps;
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

export interface PreparationRecord {
  status: 'ready' | 'failed';
  /** The preparation's own waiting limit, apart from every measured test's limits. */
  workMs: number;
  /** Each Guidepup start, as the measured tests' fixture calls it. */
  voiceOverStarts: { ms: number; error?: string }[];
  /** Each entry into the blank page, each within the measured tests' own entry limit. */
  entries: EntryRecord[];
  elapsedMs: number;
  error?: string;
}

export class ReaderPreparationError extends Error {
  constructor(public record: PreparationRecord, cause: unknown) {
    super('Runner preparation: VoiceOver did not read a blank page in this browser', { cause });
    this.name = 'ReaderPreparationError';
  }
}

/**
 * Waits, within its own limit, until VoiceOver starts and reads a blank page in this browser, so a
 * fresh runner's first start is not paid inside the first measured test's limits. Every entry
 * attempt keeps the measured tests' entry limit: it is ready only when an entry would pass there.
 * VoiceOver is left running for the measured tests of this worker, which quits it when it ends.
 */
export async function prepareReader({ start, enter, workMs, entryTimeout, now = Date.now, wait = ms => new Promise<void>(resolve => setTimeout(resolve, ms)) }: {
  start(): Promise<void>; enter(timeout: number): Promise<EntryRecord>;
  workMs: number; entryTimeout: number; now?: () => number; wait?: (ms: number) => Promise<void>;
}): Promise<PreparationRecord> {
  const begin = now();
  const deadline = begin + workMs;
  const record: PreparationRecord = { status: 'failed', workMs, voiceOverStarts: [], entries: [], elapsedMs: 0 };
  let started = false;
  let failure: unknown;
  try {
    while (!started) {
      const attempt = now();
      try {
        await start();
        started = true;
        record.voiceOverStarts.push({ ms: now() - attempt });
      } catch (error) {
        record.voiceOverStarts.push({ ms: now() - attempt, error: String(error) });
        if (now() >= deadline) throw error;
        await wait(Math.min(250, deadline - now()));
      }
    }
    for (;;) {
      const remaining = deadline - now();
      if (remaining <= 0) throw new Error(`VoiceOver did not read the blank page within ${workMs} ms`);
      try {
        record.entries.push(await enter(Math.min(entryTimeout, remaining)));
        record.status = 'ready';
        break;
      } catch (error) {
        record.entries.push(error instanceof ReaderEntryError ? error.record : { status: 'failed', elapsedMs: 0, observations: [], error: String(error) });
        if (now() >= deadline) throw error;
        await wait(Math.min(250, deadline - now()));
      }
    }
  } catch (error) {
    failure = error;
    record.error = String(error);
  } finally {
    record.elapsedMs = now() - begin;
  }
  if (failure) throw new ReaderPreparationError(record, failure);
  return record;
}

// The IDs used by the locked @guidepup/playwright browser fixtures.
export const applicationIds = { chromium: 'com.google.chrome.for.testing', webkit: 'org.webkit.Playwright', firefox: 'org.mozilla.nightlyunofficial' };

/** A temporary focus target proves this page's accessibility tree is reachable, independent of app copy. */
export function pageEntryDriver(page: Page, voiceOver: VoiceOverPlaywright, browser: keyof typeof applicationIds, activateApplication = async (id: string) => (await import('@guidepup/guidepup')).macOSActivateId(id),
  captureProbe: (remaining: number) => Promise<string | { item: string; steps: ProbeStep[] }> = capturePageProbe): EntryDriver {
  const id = `reader-entry-${randomUUID()}`;
  const marker = `Reader entry ${id.slice(-8)}`;
  let item = '';
  let steps: ProbeStep[] | undefined;
  return {
    diagnostics: hostedEntryDiagnostics(),
    async prepare() {
      if (browser !== 'webkit') {
        // Chrome can keep native keyboard focus in its toolbar despite DOM focus or CDP clicks. So can
        // Firefox for a page opened while VoiceOver already runs: on hosted Macs its cursor stayed on
        // "Browser tabs toolbar item palette" for the whole entry limit in every such test of a run.
        // Keep the established native web-content entry, then prove this specific page was reached.
        await voiceOver.navigateToWebContent();
      } else {
        // WebKit can synchronize directly, avoiding the generic Item Chooser search.
        await activateApplication(applicationIds[browser]);
        await page.bringToFront();
        const { MacOSKeyCodes } = await import('@guidepup/guidepup');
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
      // Guidepup does not pass the command timeout to its internal item/speech collectors.
      // Isolate that queue so a deadline kills and reaps collectors and native subprocesses.
      const captured = await captureProbe(remaining);
      ({ item, steps } = typeof captured === 'string' ? { item: captured, steps: undefined } : captured);
    },
    read: async () => item,
    steps: () => steps,
    async cleanup() { await page.evaluate(id => document.getElementById(id)?.remove(), id); },
  };
}

/**
 * Entry success alone never turns an application failure into a preparation failure, and a reader
 * that did not start is told apart from a page that could not be set up.
 */
export function readerFailurePhase(entered: boolean, entryStarted: boolean, start?: { requested: boolean; started: boolean }) {
  if (entered) return 'app-check';
  if (entryStarted) return 'reader-entry';
  return start?.requested && !start.started ? 'reader-start' : 'page-setup';
}

export async function recordReaderEntry(enter: () => Promise<void>, info: TestInfo) {
  info.annotations.push({ type: 'reader-entry-started' });
  await enter();
  info.annotations.push({ type: 'reader-entered' });
}

export async function attachReaderObservation(info: TestInfo, dryRun: boolean) {
  const entered = info.annotations.some(a => a.type === 'reader-entered');
  const started = info.annotations.some(a => a.type === 'reader-entry-started');
  const start = {
    requested: info.annotations.some(a => a.type === 'reader-start-requested'),
    started: info.annotations.some(a => a.type === 'reader-started'),
  };
  await info.attach('reader-observation', {
    body: JSON.stringify({
      // afterEach precedes fixture teardown. Only the runner knows the final verdict.
      stage: 'afterEach-before-fixture-teardown',
      finalResult: 'Playwright JSON: spec.id = testId, test.projectName = project, result.retry = retry; final status, duration, errors',
      dryRun, testId: info.testId, project: info.project.name, retry: info.retry,
      phase: readerFailurePhase(entered, started, start), entered,
    }, null, 2),
    contentType: 'application/json',
  });
}
