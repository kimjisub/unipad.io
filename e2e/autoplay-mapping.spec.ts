import { storedPackSummaries, expectSavedPackCount } from './saved-packs';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import { test, expect, expectPads, stateTimeout } from './browser';
import { toastDurationMs } from '../src/components/play/toastDuration';
import { expectClosingConfirmationReleasesPointer, expectConfirmationKeyboard, holdConfirmationExits, observeConfirmationKeys, waitForConfirmationEntrance } from './confirm-dialog';

test('auto mapping confirmation contains keyboard focus and restores its opener', async ({ page }, info) => {
  await observeConfirmationKeys(page);
  const imported = await importBasicPack(page);
  await openMenu(page);
  await autoMapping(page).focus();
  await page.keyboard.press('Enter');
  const starts = await page.evaluate(() => window.browserProbe.audio.starts.length);
  await expectConfirmationKeyboard(page, page.getByRole('alertdialog', { name: 'Confirm auto mapping', exact: true }), info);
  await expect(autoMapping(page)).toBeFocused();
  expect(await storedPack(page)).toEqual([imported]);
  expect(await page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(starts);
});

test('a closed auto mapping releases its menu even when its fade-out is held', async ({ page }, info) => {
  await holdConfirmationExits(page);
  const imported = await importBasicPack(page);
  await openMenu(page);
  await autoMapping(page).click();
  await waitForConfirmationEntrance(page.getByRole('alertdialog', { name: 'Confirm auto mapping', exact: true }));
  await page.keyboard.press('Escape');
  await expectClosingConfirmationReleasesPointer(page, 'Confirm auto mapping', page.getByRole('button', { name: 'Close menu', exact: true }), info);
  await expect(menu(page)).toHaveCount(0);
  expect(await storedPack(page)).toEqual([imported]);
});

// basic.uni plays its 100 ms tone on pads (0,0), (1,0), (0,0) with 3.2 s between them. Auto mapping
// starts 1 s in and waits one tone length between presses, each press followed by its release.
const ORIGINAL = [
  { type: 'delay', delay: 1000 },
  { type: 'on', x: 0, y: 0, currChain: 0, num: 0 }, { type: 'delay', delay: 200 }, { type: 'off', x: 0, y: 0, currChain: 0 },
  { type: 'delay', delay: 3000 },
  { type: 'on', x: 1, y: 0, currChain: 0, num: 0 }, { type: 'delay', delay: 200 }, { type: 'off', x: 1, y: 0, currChain: 0 },
  { type: 'delay', delay: 3000 },
  { type: 'on', x: 0, y: 0, currChain: 0, num: 1 }, { type: 'delay', delay: 200 }, { type: 'off', x: 0, y: 0, currChain: 0 },
];
const MAPPED = [
  { type: 'delay', delay: 1000 },
  { type: 'on', x: 0, y: 0, currChain: 0, num: 0 }, { type: 'off', x: 0, y: 0, currChain: 0 },
  { type: 'delay', delay: 100 },
  { type: 'on', x: 1, y: 0, currChain: 0, num: 0 }, { type: 'off', x: 1, y: 0, currChain: 0 },
  { type: 'delay', delay: 100 },
  { type: 'on', x: 0, y: 0, currChain: 0, num: 1 }, { type: 'off', x: 0, y: 0, currChain: 0 },
];

// Each test here imports a pack, then maps, restores or plays it across two to four reopenings: 13-16
// clicks, reloads and pad waits. With eight browsers on a busy Mac each of those took 1-2.5 s in the
// traces, with no single wait standing out, and the longest flows reached 34-37 s.
test.beforeEach(async ({}, info) => {
  info.setTimeout(Math.max(info.timeout, 60_000));
});

for (const originalIsCurrent of [false, true]) test(`legacy saved original adopts song-time timing without losing the mapping, originalIsCurrent=${originalIsCurrent}`, async ({ page }, info) => {
  const zip = await JSZip.loadAsync(await readFile(resolve('e2e/fixtures/basic.uni')));
  zip.file('info', (await zip.file('info')!.async('string')).replace('chain=1', 'chain=2'));
  zip.file('keySound', '1 1 1 tone.wav 1 2\n1 1 2 tone.wav\n2 1 2 tone.wav');
  zip.file('autoPlay', 'on 1 1\nd 1\ntouch 1 2\nd 199');
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles({ name: 'saved-timing.uni', mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expectPads(page); await expectSavedPackCount(page, 1);
  const imported = (await storedPack(page))[0];
  const first = { type: 'on', x: 0, y: 0, currChain: 0, num: 0 };
  const second = { type: 'on', x: 0, y: 1, currChain: 1, num: 0 };
  const release = { type: 'off', x: 0, y: 1, currChain: 1 };
  const legacy = [first, { type: 'chain', c: 1 }, { type: 'delay', delay: 1 }, second, release, { type: 'delay', delay: 199 }];
  const original = [first, { type: 'delay', delay: 1 }, { ...second, currChain: 0 }, { ...release, currChain: 0 }, { type: 'delay', delay: 99 }, { type: 'chain', c: 1, fromSound: true }, { type: 'delay', delay: 100 }];
  const custom = [{ type: 'delay', delay: 700 }, second, release];
  const saved = originalIsCurrent ? { current: legacy, backup: custom } : { current: custom, backup: legacy };
  await page.evaluate(saved => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('unipad'); open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('unipackMetadata', 'readwrite'), store = tx.objectStore('unipackMetadata');
      const request = store.getAll(); request.onsuccess = () => store.put({ ...request.result[0], autoPlay: saved });
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), saved);
  await reopenPack(page);
  expect(await storedPack(page)).toEqual([{ ...imported, autoPlay: saved }]);
  await openMenu(page); await restore(page).click();
  await confirm(page, 'Confirm restoring the AutoPlay', 'Restore', 'Previous autoplay restored');
  expect(await storedPack(page)).toEqual([{ ...imported, autoPlay: {
    current: originalIsCurrent ? custom : original, backup: originalIsCurrent ? original : custom, timingVersion: 1,
  } }]);
  await info.attach('legacy-original-restored', { body: await page.screenshot(), contentType: 'image/png' });
  await reopenPack(page); await openMenu(page); await restore(page).click();
  await confirm(page, 'Confirm restoring the AutoPlay', 'Restore', 'Previous autoplay restored');
  expect(await storedPack(page)).toEqual([{ ...imported, autoPlay: {
    current: originalIsCurrent ? original : custom, backup: originalIsCurrent ? custom : original, timingVersion: 1,
  } }]);
});

interface StoredPack { zipSha256: string; autoPlay?: { current: unknown[]; backup: unknown[]; timingVersion?: 1 } }

/** The one stored pack: a digest of its archive, taken in the page, and the autoPlay stored beside it. */
async function storedPack(page: Page): Promise<StoredPack[]> {
  return (await storedPackSummaries(page)).map(({ zipSha256, autoPlay }) => ({ zipSha256, ...(autoPlay ? { autoPlay } : {}) }));
}

async function importBasicPack(page: Page): Promise<StoredPack> {
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles(resolve('e2e/fixtures/basic.uni'));
  await expectPads(page);
  await expectSavedPackCount(page, 1);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
  return (await storedPack(page))[0];
}

const menu = (page: Page) => page.getByRole('dialog', { name: 'Menu', exact: true });
const autoMapping = (page: Page) => menu(page).getByRole('button', { name: 'Auto Mapping', exact: true });
const restore = (page: Page) => menu(page).getByRole('button', { name: /^Restore previous AutoPlay/ });
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });

async function openMenu(page: Page) {
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await expect(menu(page)).toBeVisible();
}

async function confirm(page: Page, dialogName: string, action: string, message: string) {
  const dialog = page.getByRole('alertdialog', { name: dialogName, exact: true });
  await expect(dialog).toBeVisible();
  // Retain a visible toast even if the click response or dialog exit arrives later. Arm this before
  // clicking. The notice comes after the app decodes, fits and saves; on a busy Mac that work alone took
  // up to 5 s in page tasks, the whole default wait, so it gets the time of a saved state.
  const notice = await page.evaluateHandle(message => {
    const observation = { visible: false, disconnect: () => observer.disconnect() };
    const observer = new MutationObserver(() => {
      observation.visible = Array.from(document.querySelectorAll('*')).some(element => {
        if (element.textContent !== message || getComputedStyle(element).visibility !== 'visible') return false;
        if (Array.from(element.children).some(child => child.textContent === message)) return false;
        if (!element.checkVisibility()) return false;
        const { width, height } = element.getBoundingClientRect();
        return width > 0 && height > 0;
      });
      if (observation.visible) observer.disconnect();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    return observation;
  }, message);
  try {
    await dialog.getByRole('button', { name: action, exact: true }).click();
    await expect.poll(() => notice.evaluate(observation => observation.visible), {
      message: `completion notice was not visible: ${message}`, timeout: stateTimeout,
    }).toBe(true);
    await expect(dialog).toHaveCount(0);
  } finally {
    // Preserve the action's failure if it already closed or crashed the page.
    await notice.evaluate(observation => observation.disconnect()).catch(() => undefined);
    await notice.dispose().catch(() => undefined);
  }
}

async function mapAndSave(page: Page, imported: StoredPack) {
  await autoMapping(page).click();
  await confirm(page, 'Confirm auto mapping', 'Fit', 'Autoplay fitted');
  expect(await storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: MAPPED, backup: ORIGINAL, timingVersion: 1 } }]);
  await expect(restore(page)).toBeEnabled();
}

async function reopenPack(page: Page) {
  await page.reload();
  await expectPads(page);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
}

/** Plays autoPlay from the start and waits for its three presses; the archive's takes over 7 s. */
async function expectMappedTiming(page: Page) {
  const before = await page.evaluate(() => window.browserProbe.audio.starts.length);
  await page.getByRole('button', { name: 'Play mode: Auto', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.browserProbe.audio.starts.length)) - before, { timeout: 6500 }).toBe(3);
}

test('Undo on the finished notice swaps the autoPlay back at once, and Undo again swaps it forward', async ({ page }, testInfo) => {
  const imported = await importBasicPack(page);
  await openMenu(page);
  await mapAndSave(page, imported);
  await testInfo.attach('fitted-with-undo', { body: await page.screenshot(), contentType: 'image/png' });

  // Undo takes back what was just done, so it does not ask first.
  await undo(page).click();
  await expect(page.getByText('Previous autoplay restored', { exact: true })).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect.poll(() => storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: ORIGINAL, backup: MAPPED, timingVersion: 1 } }]);
  await testInfo.attach('restored-with-undo', { body: await page.screenshot(), contentType: 'image/png' });

  await undo(page).click();
  await expect.poll(() => storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: MAPPED, backup: ORIGINAL, timingVersion: 1 } }]);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(restore(page)).toBeEnabled();
});

test('closing the menu takes the Undo notice with it, and the menu row still restores', async ({ page }) => {
  const imported = await importBasicPack(page);
  await openMenu(page);
  await mapAndSave(page, imported);
  await expect(undo(page)).toBeVisible();
  // Pads play again once the menu closes, so the button must not stay over them.
  await menu(page).getByRole('button', { name: 'Close menu', exact: true }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(undo(page)).toHaveCount(0);
  await expect(page.getByText('Autoplay fitted', { exact: true })).toHaveCount(0);
  await openMenu(page);
  await expect(undo(page)).toHaveCount(0);
  await restore(page).click();
  await confirm(page, 'Confirm restoring the AutoPlay', 'Restore', 'Previous autoplay restored');
  expect(await storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: ORIGINAL, backup: MAPPED, timingVersion: 1 } }]);
});

test('a fit that finishes after the menu closed is reported without Undo', async ({ page }, testInfo) => {
  const imported = await importBasicPack(page);
  // Keep the autoPlay write open until released, as a big pack or slow storage would.
  await page.evaluate(() => {
    const held = window as unknown as { holdAutoPlaySave: boolean };
    held.holdAutoPlaySave = true;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key);
      if ((value as { autoPlay?: unknown }).autoPlay) {
        const spin = () => { if (held.holdAutoPlaySave) this.count().onsuccess = spin; };
        request.addEventListener('success', spin);
      }
      return request;
    };
  });
  await openMenu(page);
  await autoMapping(page).click();
  const dialog = page.getByRole('alertdialog', { name: 'Confirm auto mapping', exact: true });
  await dialog.getByRole('button', { name: 'Fit', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await menu(page).getByRole('button', { name: 'Close menu', exact: true }).click();
  await expect(menu(page)).toHaveCount(0);
  await page.evaluate(() => { (window as unknown as { holdAutoPlaySave: boolean }).holdAutoPlaySave = false; });
  // Pads play once the menu is closed, so no button may come up over them. The notice and its
  // button are read in one look, as a later look could miss a button that already timed out with it.
  await expect.poll(() => page.getByRole('status').evaluateAll(regions => regions.map(region => region.textContent))).toContain('Autoplay fitted');
  await expect(page.getByText('Autoplay fitted', { exact: true })).toBeVisible();
  await testInfo.attach('fitted-after-close', { body: await page.screenshot(), contentType: 'image/png' });
  expect(await storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: MAPPED, backup: ORIGINAL, timingVersion: 1 } }]);
});

test('Undo leaves while a confirmation is open over the menu', async ({ page }) => {
  const imported = await importBasicPack(page);
  await openMenu(page);
  // Note in the page's own time when the Undo button comes and when it goes, so a slow run cannot
  // pass on the notice simply timing out: only the open question may take the button away early.
  const undoLife = await page.evaluateHandle(() => {
    const life = { shownAt: NaN, goneAt: NaN, disconnect: () => observer.disconnect() };
    const present = () => Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Undo');
    const observer = new MutationObserver(() => {
      const now = performance.now();
      if (Number.isNaN(life.shownAt)) {
        if (present()) life.shownAt = now;
      } else if (!present()) {
        life.goneAt = now;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    return life;
  });
  try {
    await mapAndSave(page, imported);
    await expect(undo(page)).toBeVisible();
    await restore(page).click();
    const question = page.getByRole('alertdialog', { name: 'Confirm restoring the AutoPlay', exact: true });
    await expect(question).toBeVisible();
    // The question asks about the autoPlay as it is; nothing may change it underneath.
    await expect(undo(page)).toHaveCount(0);
    const { shownAt, goneAt } = await undoLife.evaluate(({ shownAt, goneAt }) => ({ shownAt, goneAt }));
    // The notice keeps its button for its whole duration; one that left sooner was taken by the
    // question. The margin covers the render between the notice's timer starting and the button
    // appearing, so a button that timed out does not count as taken away.
    expect(goneAt - shownAt, 'Undo left too late to tell the open question took it away').toBeLessThan(toastDurationMs('Autoplay fitted', true) - 500);
    expect(await storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: MAPPED, backup: ORIGINAL, timingVersion: 1 } }]);
    await expect(question).toBeVisible();
  } finally {
    await undoLife.evaluate(life => life.disconnect()).catch(() => undefined);
    await undoLife.dispose().catch(() => undefined);
  }
});

test('an Undo that cannot be saved reports it in one line and keeps both autoPlays', async ({ page }, testInfo) => {
  const imported = await importBasicPack(page);
  await openMenu(page);
  await mapAndSave(page, imported);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key);
      if ((value as { autoPlay?: unknown }).autoPlay) request.addEventListener('success', () => this.transaction.abort());
      return request;
    };
  });
  await undo(page).click();
  await expect(page.getByText('Couldn’t restore autoplay', { exact: true })).toBeVisible();
  await testInfo.attach('restore-failed', { body: await page.screenshot(), contentType: 'image/png' });
  await expect(undo(page)).toHaveCount(0);
  expect(await storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: MAPPED, backup: ORIGINAL, timingVersion: 1 } }]);
  await expect(restore(page)).toBeEnabled();
});

// Each lifecycle starts with a fresh pack instead of sharing cancellation, playback and restore's budget.
test('cancelling auto mapping leaves the archive and stored autoPlay untouched', async ({ page }, testInfo) => {
  const imported = await importBasicPack(page);
  await openMenu(page);
  // With nothing to restore the menu has no restore row at all.
  await expect(autoMapping(page)).toBeVisible();
  await expect(restore(page)).toHaveCount(0);
  await testInfo.attach('menu-without-backup', { body: await page.screenshot(), contentType: 'image/png' });

  await autoMapping(page).click();
  const question = page.getByRole('alertdialog', { name: 'Confirm auto mapping', exact: true });
  // One question and its two buttons, no explanation under it.
  await expect(question.locator('p')).toHaveText('Fit autoplay to sound lengths?');
  await expect(question).toHaveText('Fit autoplay to sound lengths?CancelFit');
  await testInfo.attach('confirm-auto-mapping', { body: await page.screenshot(), contentType: 'image/png' });
  await question.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(question).toHaveCount(0);
  expect(await storedPack(page)).toEqual([imported]);
  await expect(restore(page)).toHaveCount(0);
  // Cancelling must also leave the next mapping usable.
  await mapAndSave(page, imported);
});

test('auto mapping saves its result beside the untouched archive and plays it after a reload', async ({ page }, testInfo) => {
  const imported = await importBasicPack(page);
  await openMenu(page);
  await mapAndSave(page, imported);
  await testInfo.attach('auto-mapping-saved', { body: await page.screenshot(), contentType: 'image/png' });

  await reopenPack(page);
  await expectMappedTiming(page);
  expect(await storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: MAPPED, backup: ORIGINAL, timingVersion: 1 } }]);
});

test('restoring autoPlay after a reload swaps the saved mapping and backup without changing the archive', async ({ page }) => {
  const imported = await importBasicPack(page);
  await openMenu(page);
  await mapAndSave(page, imported);
  await reopenPack(page);
  await openMenu(page);
  await expect(restore(page)).toBeEnabled();
  await restore(page).click();
  const question = page.getByRole('alertdialog', { name: 'Confirm restoring the AutoPlay', exact: true });
  await expect(question).toHaveText('Restore previous autoplay?CancelRestore');
  await confirm(page, 'Confirm restoring the AutoPlay', 'Restore', 'Previous autoplay restored');
  expect(await storedPack(page)).toEqual([{ zipSha256: imported.zipSha256, autoPlay: { current: ORIGINAL, backup: MAPPED, timingVersion: 1 } }]);
  // Restoring swaps the two, so the mapped autoPlay can be brought back.
  await expect(restore(page)).toBeEnabled();
});

test('a failed save keeps the stored autoPlay and does not report success', async ({ page }, testInfo) => {
  const imported = await importBasicPack(page);
  // Full storage aborts the write transaction after its requests were accepted.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key);
      if ((value as { autoPlay?: unknown }).autoPlay) request.addEventListener('success', () => this.transaction.abort());
      return request;
    };
  });
  await openMenu(page);
  await autoMapping(page).click();
  await confirm(page, 'Confirm auto mapping', 'Fit', 'Couldn’t fit autoplay');
  await testInfo.attach('auto-mapping-failed', { body: await page.screenshot(), contentType: 'image/png' });
  await expect(page.getByText('Autoplay fitted')).toHaveCount(0);
  // A failure has nothing to undo.
  await expect(undo(page)).toHaveCount(0);
  expect(await storedPack(page)).toEqual([imported]);
  await expect(restore(page)).toHaveCount(0);
  await expect(autoMapping(page)).toBeEnabled();
});

test('auto mapping saves and reopens a wormhole at its press-relative song time', async ({ page }, info) => {
  const zip = await JSZip.loadAsync(await readFile(resolve('e2e/fixtures/basic.uni')));
  zip.file('info', (await zip.file('info')!.async('string')).replace('chain=1', 'chain=2'));
  const originalWav = await zip.file('sounds/tone.wav')!.async('nodebuffer');
  const samples = originalWav.subarray(44);
  const wav = Buffer.concat([originalWav.subarray(0, 44), ...Array.from({ length: 5 }, () => samples)]);
  wav.writeUInt32LE(wav.length - 8, 4); wav.writeUInt32LE(wav.length - 44, 40);
  zip.file('sounds/tone.wav', wav);
  zip.file('keySound', '1 1 1 tone.wav 1 2\n2 1 2 tone.wav');
  zip.file('autoPlay', 'd 1000\ntouch 1 1\nd 500\ntouch 1 2');
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles({ name: 'mapped-wormhole.uni', mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expectPads(page); await expectSavedPackCount(page, 1);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.5]);
  const imported = (await storedPack(page))[0];
  await openMenu(page); await autoMapping(page).click();
  await confirm(page, 'Confirm auto mapping', 'Fit', 'Autoplay fitted');
  const saved = (await storedPack(page))[0];
  expect(saved.zipSha256).toBe(imported.zipSha256);
  const timeline = (elements: unknown[]) => {
    let time = 0;
    return (elements as { type: string; delay?: number; c?: number }[]).flatMap(e => {
      if (e.type === 'delay') { time += e.delay!; return []; }
      return [{ time, ...e }];
    });
  };
  expect(timeline(saved.autoPlay!.current).filter(e => e.type === 'chain')).toEqual([{ time: 1100, type: 'chain', c: 1, fromSound: true }]);
  expect(timeline(saved.autoPlay!.current).filter(e => e.type === 'on').map(e => e.time)).toEqual([1000, 1500]);
  await info.attach('mapped-wormhole-saved', { body: await page.screenshot(), contentType: 'image/png' });
  await page.reload(); await expectPads(page);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.5]);
  expect(await storedPack(page)).toEqual([saved]);
  await openMenu(page); await restore(page).click();
  await confirm(page, 'Confirm restoring the AutoPlay', 'Restore', 'Previous autoplay restored');
  expect((await storedPack(page))[0].autoPlay).toEqual({ current: saved.autoPlay!.backup, backup: saved.autoPlay!.current, timingVersion: 1 });
});

for (const length of [50, 800]) test(`mapped wormhole playback uses the actual chain after saving and reopening a ${length} ms sound`, async ({ page }, info) => {
  const zip = await JSZip.loadAsync(await readFile(resolve('e2e/fixtures/basic.uni')));
  zip.file('info', (await zip.file('info')!.async('string')).replace('chain=1', 'chain=2'));
  const original = await zip.file('sounds/tone.wav')!.async('nodebuffer');
  const wav = (ms: number) => {
    const data = original.subarray(44);
    const size = Math.round(data.length * ms / 100);
    const buffer = Buffer.alloc(44 + size); original.copy(buffer, 0, 0, 44);
    for (let i = 0; i < size; i++) buffer[44 + i] = data[i % data.length];
    buffer.writeUInt32LE(buffer.length - 8, 4); buffer.writeUInt32LE(size, 40);
    return buffer;
  };
  zip.file('sounds/a.wav', wav(length)); zip.file('sounds/b.wav', wav(500));
  zip.remove('sounds/tone.wav');
  zip.file('keySound', '1 1 1 a.wav 1 2\n2 1 2 b.wav');
  zip.file('autoPlay', 'd 1000\ntouch 1 1\nd 500\ntouch 1 2\nd 500\ntouch 1 2');
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles({ name: 'mapped-boundary.uni', mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expectPads(page); await expectSavedPackCount(page, 1);
  const imported = (await storedPack(page))[0];
  await openMenu(page); await autoMapping(page).click();
  await confirm(page, 'Confirm auto mapping', 'Fit', 'Autoplay fitted');
  const saved = (await storedPack(page))[0];
  expect(saved.zipSha256).toBe(imported.zipSha256);
  let time = 0;
  const timeline = (saved.autoPlay!.current as { type: string; delay?: number; currChain?: number; num?: number; c?: number }[]).flatMap(e => {
    if (e.type === 'delay') { time += e.delay!; return []; } return [{ time, ...e }];
  });
  await page.reload(); await expectPads(page);
  expect(await storedPack(page)).toEqual([saved]);
  const before = await page.evaluate(() => window.browserProbe.audio.starts.length);
  await page.getByRole('button', { name: 'Play mode: Auto', exact: true }).click();
  await expect.poll(() => page.evaluate(before => window.browserProbe.audio.starts.length - before, before)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Play mode: Auto', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await info.attach('mapped-boundary-replayed', { body: await page.screenshot(), contentType: 'image/png' });
  await info.attach('mapped-boundary-events', { body: JSON.stringify({ timeline, audio: await page.evaluate(before => window.browserProbe.audio.starts.slice(before), before) }, null, 2), contentType: 'application/json' });
  expect(timeline.filter(e => e.type === 'on').map(e => [e.time, e.currChain, e.num])).toEqual([
    [1000, 0, 0], [1000 + length, length < 100 ? 0 : 1, 0], [1500 + length, 1, length < 100 ? 0 : 1],
  ]);
  expect(timeline.filter(e => e.type === 'chain').map(e => [e.time, e.c])).toEqual([[1100, 1]]);
  await expect.poll(() => page.evaluate(before => window.browserProbe.audio.starts.slice(before).map(s => s.duration), before), { timeout: 6500 })
    .toEqual(length < 100 ? [0.05, 0.5] : [0.8, 0.5, 0.5]);

});

test('mapping preserves consecutive explicit tail selections after saving and reopening', async ({ page }, info) => {
  const zip = await JSZip.loadAsync(await readFile(resolve('e2e/fixtures/basic.uni')));
  zip.file('info', (await zip.file('info')!.async('string')).replace('chain=1', 'chain=3'));
  zip.file('keySound', '1 1 1 tone.wav 1 2');
  zip.file('autoPlay', 'd 1000\ntouch 1 1\nd 50\nc 2\nc 3');
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles({ name: 'explicit-tail.uni', mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expectPads(page); await expectSavedPackCount(page, 1);
  const imported = (await storedPack(page))[0];
  await openMenu(page); await autoMapping(page).click();
  await confirm(page, 'Confirm auto mapping', 'Fit', 'Autoplay fitted');
  const saved = (await storedPack(page))[0];
  expect(saved.zipSha256).toBe(imported.zipSha256);
  expect(saved.autoPlay!.current.filter(e => (e as { type: string }).type === 'chain')).toEqual([{ type: 'chain', c: 1, fromSound: false }, { type: 'chain', c: 2, fromSound: false }]);
  await page.reload(); await expectPads(page);
  expect(await storedPack(page)).toEqual([saved]);
  await page.getByRole('button', { name: 'Play mode: Auto', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
  await info.attach('explicit-tail-replayed', { body: await page.screenshot(), contentType: 'image/png' });
});

// Each length runs two tests, each on a fresh pack: one maps a saved mapping again and plays it, the
// other restores the original and maps that again. As one test they needed three mappings, four
// reopenings and a playback, more than one test's time limit holds on a busy machine.
for (const length of [300, 500]) {
  const importRemapPack = async (page: Page) => {
    const zip = await JSZip.loadAsync(await readFile(resolve('e2e/fixtures/basic.uni')));
    zip.file('info', (await zip.file('info')!.async('string')).replace('chain=1', 'chain=2'));
    const original = await zip.file('sounds/tone.wav')!.async('nodebuffer');
    const wav = (ms: number) => {
      const size = Math.round((original.length - 44) * ms / 100);
      const result = Buffer.alloc(44 + size); original.copy(result, 0, 0, 44);
      for (let i = 0; i < size; i++) result[44 + i] = original[44 + i % (original.length - 44)];
      result.writeUInt32LE(result.length - 8, 4); result.writeUInt32LE(size, 40);
      return result;
    };
    zip.remove('sounds/tone.wav');
    zip.file('sounds/a.wav', wav(length)); zip.file('sounds/b.wav', wav(300));
    zip.file('keySound', '1 1 1 a.wav 1 2\n1 1 2 b.wav\n2 1 2 b.wav');
    zip.file('autoPlay', length === 300 ? 'touch 1 1\nd 50\ntouch 1 2\nc 2' : 'd 1000\ntouch 1 1\nd 50\nc 2\nd 450\ntouch 1 2');
    await page.goto('/play');
    await page.locator('input[data-unipack-import]').setInputFiles({ name: 'remap-selection.uni', mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
    await expectPads(page); await expectSavedPackCount(page, 1);
  };
  const map = async (page: Page) => {
    await openMenu(page); await autoMapping(page).click();
    await confirm(page, 'Confirm auto mapping', 'Fit', 'Autoplay fitted');
    return (await storedPack(page))[0];
  };

  test(`a saved mapping keeps its authored selections on remapping a ${length} ms sound after reopening and plays them`, async ({ page }, info) => {
    await importRemapPack(page);
    const first = await map(page);
    await page.reload(); await expectPads(page);
    const second = await map(page);
    await info.attach('reopened-remapping-arrays', { body: JSON.stringify({ first, second }, null, 2), contentType: 'application/json' });
    expect(second).toEqual({ zipSha256: first.zipSha256, autoPlay: { current: first.autoPlay!.current, backup: first.autoPlay!.current, timingVersion: 1 } });
    // AutoPlay plays only the current mapping, the same one a restored original maps to again below.
    await page.reload(); await expectPads(page);
    const before = await page.evaluate(() => window.browserProbe.audio.starts.length);
    await page.getByRole('button', { name: 'Play mode: Auto', exact: true }).click();
    await expect.poll(() => page.evaluate(before => window.browserProbe.audio.starts.length - before, before)).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Play mode: Auto', exact: true })).toHaveAttribute('aria-pressed', 'false');
    const audio = await page.evaluate(before => window.browserProbe.audio.starts.slice(before), before);
    await info.attach('remapped-playback', { body: JSON.stringify({ second, audio }, null, 2), contentType: 'application/json' });
    await info.attach('remapped-screen', { body: await page.screenshot(), contentType: 'image/png' });
    expect(audio.map(s => s.duration)).toEqual([length / 1000, 0.3]);
  });

  test(`saved and restored authored selections stay stable on remapping a ${length} ms sound`, async ({ page }, info) => {
    await importRemapPack(page);
    const first = await map(page);
    // The persisted original remains usable when it is restored on either side of the swap.
    await page.reload(); await expectPads(page); await openMenu(page); await restore(page).click();
    await confirm(page, 'Confirm restoring the AutoPlay', 'Restore', 'Previous autoplay restored');
    expect((await storedPack(page))[0]).toEqual({ zipSha256: first.zipSha256, autoPlay: { current: first.autoPlay!.backup, backup: first.autoPlay!.current, timingVersion: 1 } });
    await page.reload(); await expectPads(page);
    const restored = await map(page);
    await info.attach('restored-remapping-arrays', { body: JSON.stringify({ first, restored }, null, 2), contentType: 'application/json' });
    await info.attach('restored-remapping-screen', { body: await page.screenshot(), contentType: 'image/png' });
    expect(restored).toEqual(first);
  });
}

test('a sound that cannot be read keeps signed waits in order through mapping, saving and reopening', async ({ page }, info) => {
  const zip = await JSZip.loadAsync(await readFile(resolve('e2e/fixtures/basic.uni')));
  zip.file('info', (await zip.file('info')!.async('string')).replace('chain=1', 'chain=2'));
  zip.file('sounds/a.wav', 'not audio');
  zip.file('keySound', '1 1 1 a.wav 1 2\n2 1 2 tone.wav');
  zip.file('autoPlay', 'touch 1 1\nd 150\nd -100\ntouch 1 2');
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles({ name: 'signed-waits.uni', mimeType: 'application/octet-stream', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expectPads(page); await expectSavedPackCount(page, 1);
  const imported = (await storedPack(page))[0];
  const play = async () => {
    const before = await page.evaluate(() => window.browserProbe.audio.starts.length);
    const auto = page.getByRole('button', { name: 'Play mode: Auto', exact: true });
    await auto.click();
    await expect.poll(() => page.evaluate(before => window.browserProbe.audio.starts.length - before, before)).toBeGreaterThan(0);
    await expect(auto).toHaveAttribute('aria-pressed', 'false');
    return page.evaluate(before => window.browserProbe.audio.starts.slice(before).map(s => s.duration), before);
  };
  expect(await play()).toEqual([0.1]);
  await openMenu(page); await autoMapping(page).click();
  await confirm(page, 'Confirm auto mapping', 'Fit', 'Autoplay fitted');
  const saved = (await storedPack(page))[0];
  expect(saved.zipSha256).toBe(imported.zipSha256);
  await info.attach('signed-waits-mapped', { body: await page.screenshot(), contentType: 'image/png' });
  await page.reload(); await expectPads(page);
  expect(await storedPack(page)).toEqual([saved]);
  const audio = await play();
  await info.attach('signed-waits-replayed', { body: await page.screenshot(), contentType: 'image/png' });
  await info.attach('signed-waits-events', { body: JSON.stringify({ saved, audio }, null, 2), contentType: 'application/json' });
  expect(audio).toEqual([0.1]);
});
