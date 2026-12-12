import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { basicTone, openBasicWith } from './basic-pack';
import { test, expect, expectPads } from './browser';
import { pad } from './touch';

// Which sounds a pack loads is decided by reading each file before decoding it, under limits shared
// with the Android and iOS apps. What did not load is told once, by cause, with each file on request.

/** 8-bit mono PCM whose samples, and so its last byte, all equal `mark`. */
function wave(rate: number, frames: number, mark: number): Uint8Array {
  const b = Buffer.alloc(44 + frames, mark);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write('data', 36);
  b.writeUInt32LE(frames, 40);
  return b;
}

// Fault injection: a browser refuses the decode of a file ending in DECODE_FAILS as it refuses a codec
// it lacks, and of one ending in OUT_OF_MEMORY as an allocation that failed. Real low memory is not
// produced here.
const DECODE_FAILS = 0xd1;
const OUT_OF_MEMORY = 0xd2;
async function injectDecodeFailures(page: Page) {
  await page.addInitScript(([decodeFails, outOfMemory]) => {
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = function (this: AudioContext, data: ArrayBuffer, ...rest: unknown[]) {
      const last = new Uint8Array(data).at(-1);
      if (last === decodeFails) return Promise.reject(new DOMException('Unable to decode audio data', 'EncodingError'));
      if (last === outOfMemory) return Promise.reject(new RangeError('Array buffer allocation failed'));
      return Reflect.apply(decode, this, [data, ...rest]);
    } as typeof decode;
  }, [DECODE_FAILS, OUT_OF_MEMORY]);
}

/** One file for each cause, on the first four pads of the first column; the fifth pad's tone plays. */
const everyCause = async () => ({
  keySound: '1 1 1 long.wav\n1 2 1 broken.wav\n1 3 1 refused.wav\n1 4 1 large.wav\n1 5 1 tone.wav\n',
  // Ten minutes and one second, a frame count read from the data itself.
  'sounds/long.wav': wave(8000, 601 * 8000, 0x80),
  'sounds/broken.wav': 'not audio',
  'sounds/refused.wav': wave(8000, 800, DECODE_FAILS),
  'sounds/large.wav': wave(8000, 800, OUT_OF_MEMORY),
  'sounds/tone.wav': await basicTone(),
});

const status = (page: Page) => page.getByRole('button', { name: "4 sounds didn't load", exact: true });
const details = (page: Page) => page.getByRole('dialog', { name: "4 sounds didn't load", exact: true });

async function captureProblem(page: Page, info: import('@playwright/test').TestInfo, name: string) {
  await info.attach(name, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  const measured = await page.locator('[role="dialog"], [role="alertdialog"]').evaluateAll(panels => panels.map(panel => ({
    title: panel.getAttribute('aria-label'), paragraphs: panel.querySelectorAll('p').length,
    headings: [...panel.querySelectorAll('h2,h3')].map(node => node.textContent),
    controls: [...panel.querySelectorAll('button,a')].map(node => ({ text: node.textContent, name: node.getAttribute('aria-label'), height: node.getBoundingClientRect().height })),
    overflow: panel.scrollWidth > panel.clientWidth,
  })));
  for (const panel of measured) {
    expect(panel.paragraphs).toBe(0);
    expect(panel.overflow).toBe(false);
    for (const control of panel.controls) expect(control.height).toBeGreaterThanOrEqual(44);
  }
  await info.attach(`${name}-measurements`, { body: JSON.stringify(measured), contentType: 'application/json' });
}

test('some sounds fail: the remaining pads play with one status and grouped file names', async ({ page }, info) => {
  await injectDecodeFailures(page);
  const workers: string[] = [];
  const inPlace: string[] = [];
  page.on('worker', worker => workers.push(worker.url()));
  page.on('console', message => { if (message.text().includes('Reading sound files on the page')) inPlace.push(message.text()); });
  await openBasicWith(page, await everyCause(), ['keyLED', 'autoPlay']);
  await expect(status(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await info.attach('partial-status', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  expect(workers.length, 'the files were read on a worker').toBe(1);
  expect(inPlace).toEqual([]);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
  for (const silent of ['0,0', '1,0', '2,0', '3,0']) {
    await pad(page, silent).click();
  }
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(0);
  await pad(page, '4,0').click();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
  await status(page).click();
  await expect(details(page).locator('h3')).toHaveText([
    'Too long or too large · 1', "Can't be read · 1", "Can't be played · 1", 'Not enough memory · 1',
  ]);
  await expect(details(page).getByRole('listitem')).toHaveText(['long.wav', 'broken.wav', 'refused.wav', 'large.wav']);
  await captureProblem(page, info, 'partial-details');
  // The list traps focus, blocks pad shortcuts, and returns to the same persistent status.
  await page.keyboard.press('Tab');
  await expect(details(page).getByRole('button', { name: 'Back', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(details(page).getByRole('button', { name: 'Try again', exact: true })).toBeFocused();
  await page.keyboard.press('KeyQ');
  expect(await page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
  await page.keyboard.press('Escape');
  await expect(details(page)).toHaveCount(0);
  await expect(status(page)).toBeFocused();
  const openMenu = page.getByRole('button', { name: 'Open menu', exact: true });
  await expect(openMenu).toHaveAccessibleDescription("4 sounds didn't load");
  await openMenu.click();
  const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
  await menu.getByRole('button', { name: /4 sounds didn't load/ }).click();
  await expect(details(page)).toBeVisible();
  await details(page).getByRole('button', { name: 'Try again', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Try again', exact: true });
  await expect(confirmation).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(details(page)).toBeVisible();
  await details(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Load again', exact: true }).click();
  await expect(details(page)).toHaveCount(0);
  await expect(status(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1, 0.1]);
});

for (const locale of ['ko', 'en']) for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
  test(`${locale} ${viewport.width}: sound problems stay reachable and all-failed packs offer only retry and list`, async ({ page, baseURL }, info) => {
    await page.setViewportSize(viewport);
    await page.context().addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    await injectDecodeFailures(page);
    const ko = locale === 'ko';
    let failedOpens = 0;
    page.on('console', message => { if (message.text().includes('Failed to load UniPack')) failedOpens++; });
    const title = ko ? '소리 4개 준비 실패' : "4 sounds didn't load";
    await openBasicWith(page, await everyCause(), ['keyLED', 'autoPlay']);
    await page.getByRole('button', { name: title, exact: true }).click();
    const list = page.getByRole('dialog', { name: title, exact: true });
    await expect(list.getByRole('listitem')).toHaveText(['long.wav', 'broken.wav', 'refused.wav', 'large.wav']);
    if (ko) await expect(list.locator('h3')).toHaveText(['너무 길거나 큰 소리 · 1', '읽을 수 없는 파일 · 1', '재생할 수 없는 소리 · 1', '기기 메모리 부족 · 1']);
    await captureProblem(page, info, `${locale}-${viewport.width}-partial-details`);
    await list.getByRole('listitem').last().scrollIntoViewIfNeeded();
    await expect(list.getByRole('listitem').last()).toBeVisible();
    await captureProblem(page, info, `${locale}-${viewport.width}-partial-details-bottom`);
    await list.getByRole('button', { name: ko ? '다시 시도' : 'Try again', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: ko ? '다시 시도' : 'Try again', exact: true });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole('button')).toHaveText(ko ? ['취소', '다시 준비'] : ['Cancel', 'Load again']);
    for (const control of await confirmation.getByRole('button').all()) {
      expect((await control.boundingBox())!.height, 'confirmation labels fit on one line').toBeLessThan(60);
    }
    await captureProblem(page, info, `${locale}-${viewport.width}-retry-confirmation`);
    await page.keyboard.press('Tab');
    await expect(confirmation.getByRole('button', { name: ko ? '취소' : 'Cancel', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(list).toBeVisible();
    await list.getByRole('button', { name: ko ? '뒤로' : 'Back', exact: true }).click();
    await expect(list).toHaveCount(0);
    await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
    await page.reload();
    await expectPads(page);
    await page.locator('input[data-unipack-import]').setInputFiles(await (async () => {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(readFileSync(resolve('e2e/fixtures/basic.uni')));
      zip.file('sounds/tone.wav', 'not audio');
      return { name: 'failed.uni', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
    })());
    const failed = page.getByRole('alertdialog', { name: ko ? '이 팩의 소리를 열 수 없어요' : "Can't open this pack's sounds", exact: true });
    await expect(failed).toBeVisible();
    await expect(failed.getByRole('button')).toHaveText(ko ? ['다시 시도', '팩 목록'] : ['Try again', 'Pack list']);
    await expect(failed).not.toContainText('tone.wav');
    await expect(page.locator('[data-pad]')).toHaveCount(0);
    await captureProblem(page, info, `${locale}-${viewport.width}-all-failed`);
    await expect.poll(() => failedOpens).toBe(1);
    await failed.getByRole('button', { name: ko ? '다시 시도' : 'Try again', exact: true }).click();
    await expect.poll(() => failedOpens).toBe(2);
    await expect(failed).toBeVisible();
    await expect(page.locator('[data-pad]')).toHaveCount(0);
    await failed.getByRole('button', { name: ko ? '팩 목록' : 'Pack list', exact: true }).click();
    await expect(failed).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has('pack')).toBe(false);
    await expect(page.getByRole('listbox')).toBeVisible();
  });
}

test('a pack of lights only opens without a sound problem indicator', async ({ page }) => {
  await openBasicWith(page, { keySound: '' }, ['autoPlay']);
  await expect(page.getByRole('button', { name: /sounds didn't load/ })).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('an imported archive is released during decoding and freshly read for saving', async ({ page }) => {
  await page.addInitScript(() => {
    const read = File.prototype.arrayBuffer;
    const reads: ArrayBuffer[] = [];
    let checked = false;
    Object.assign(window, { importArchiveProbe: { reads, get checked() { return checked; } } });
    File.prototype.arrayBuffer = async function () {
      const bytes = await Reflect.apply(read, this, []);
      reads.push(bytes);
      return bytes;
    };
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = function (...args) {
      if (reads.length > 0) {
        if (reads.length !== 1 || reads[0].byteLength !== 0) throw new Error('Import archive retained during decoding');
        checked = true;
      }
      return Reflect.apply(decode, this, args);
    };
  });
  await openBasicWith(page, {});
  await expect(page).toHaveURL(/pack=/);
  expect(await page.evaluate(() => {
    const probe = (window as unknown as { importArchiveProbe: { reads: ArrayBuffer[]; checked: boolean } }).importArchiveProbe;
    return { checked: probe.checked, lengths: probe.reads.map(bytes => bytes.byteLength) };
  })).toEqual({ checked: true, lengths: [0, expect.any(Number)] });
  await page.reload();
  await expectPads(page);
});

test('an unreadable import source keeps playing and can be imported again', async ({ page }) => {
  await page.addInitScript(() => {
    const read = File.prototype.arrayBuffer;
    // The first file read twice disappears on its second read (for saving); other reads are untouched.
    const reads = new WeakMap<File, number>();
    let failed = false;
    File.prototype.arrayBuffer = function (this: File) {
      const count = (reads.get(this) ?? 0) + 1;
      reads.set(this, count);
      if (count === 2 && !failed) {
        failed = true;
        return Promise.reject(new DOMException('Source file disappeared', 'NotReadableError'));
      }
      return Reflect.apply(read, this, []);
    };
  });
  await openBasicWith(page, {});
  await expect(page.getByText('Could not install that pack', { exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/pack=/);
  await pad(page, '0,0').hover();
  await page.mouse.down();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
  await page.mouse.up();
  await page.locator('input[data-unipack-import]').setInputFiles('e2e/fixtures/basic.uni');
  await expect(page).toHaveURL(/pack=/);
  await page.reload();
  await expectPads(page);
});

for (const saveResult of ['fails', 'succeeds'] as const) test(`a retry waits for the imported source to be saved when saving ${saveResult}`, async ({ page }, info) => {
  await page.addInitScript(saveResult => {
    const read = File.prototype.arrayBuffer;
    const reads = new WeakMap<File, number>();
    Object.assign(window, { settleSourceSave: undefined });
    File.prototype.arrayBuffer = function () {
      const count = (reads.get(this) ?? 0) + 1;
      reads.set(this, count);
      if (count === 2) return new Promise<ArrayBuffer>((resolve, reject) => {
        Object.assign(window, { settleSourceSave: () => {
          if (saveResult === 'fails') reject(new DOMException('Source file disappeared', 'NotReadableError'));
          else resolve(Reflect.apply(read, this, []));
        } });
      });
      return Reflect.apply(read, this, []);
    };
  }, saveResult);
  await openBasicWith(page, { keySound: '1 1 1 tone.wav\n1 2 1 broken.wav', 'sounds/broken.wav': 'not audio' });
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { settleSourceSave: unknown }).settleSourceSave)).toBe('function');
  await page.getByRole('button', { name: "1 sound didn't load", exact: true }).click();
  const list = page.getByRole('dialog', { name: "1 sound didn't load", exact: true });
  const retry = list.getByRole('button', { name: 'Try again', exact: true });
  await info.attach('saving-source-retry', { body: await page.screenshot(), contentType: 'image/png' });
  await expect(retry).toBeDisabled();
  await page.evaluate(() => (window as unknown as { settleSourceSave: () => void }).settleSourceSave());
  if (saveResult === 'succeeds') {
    await expect(retry).toBeEnabled();
    await retry.click();
    await page.getByRole('button', { name: 'Load again', exact: true }).click();
    await expectPads(page);
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1, 0.1]);
    return;
  }
  await expect(page.getByText('Could not install that pack', { exact: true })).toBeVisible();
  await expect(retry).toBeDisabled();
  await info.attach('failed-source-retry', { body: await page.screenshot(), contentType: 'image/png' });
  await list.getByRole('button', { name: 'Back', exact: true }).click();
  await expectPads(page);
  await pad(page, '0,0').click();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
});

for (const locale of ['en', 'ko']) {
  for (const width of [390, 844]) test(`${locale} ${width}: unread-lines guide opens separately and keeps the pack playable`, async ({ page, context, baseURL }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 390 });
    await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    await openBasicWith(page, { keySound: '1 1 1 tone.wav\n1 x 1 missing.wav' });
    await expect(page).toHaveURL(/\/play\?pack=/);
    const playerUrl = page.url();
    await page.locator('[data-pack-problems]').click();
    const dialog = page.getByRole('dialog', { name: locale === 'ko' ? '읽지 못한 줄 1' : '1 line not read', exact: true });
    await captureProblem(page, info, 'before-guide');
    await dialog.getByRole('link', { name: locale === 'ko' ? '유니팩 만드는 법' : 'How to make a UniPack', exact: true }).click();
    await captureProblem(page, info, 'after-guide');
    await expect(page).toHaveURL(playerUrl);
    await expectPads(page);
    await expect.poll(() => context.pages().length).toBe(2);
    const guide = context.pages().find(opened => opened !== page)!;
    await expect(guide).toHaveURL(new URL('/docs/unipack/key-sound', baseURL).href);
    expect(await guide.evaluate(() => window.opener === null)).toBe(true);
    await guide.close();
    await dialog.getByRole('button', { name: locale === 'ko' ? '뒤로' : 'Back', exact: true }).click();
    // At phone width the portrait overlay covers the pads, so use the same landscape
    // player to confirm the already-loaded sound still starts without reimporting.
    await page.setViewportSize({ width: 844, height: 390 });
    await pad(page, '0,0').click();
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
  });

  test(`${locale}: keyboard scrolls unread lines and keeps focus inside the list`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.context().addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    await openBasicWith(page, { keySound: '1 1 1 tone.wav\n' + Array.from({ length: 80 }, (_, i) => `1 x 1 missing${i}.wav`).join('\n') });
    const status = page.locator('[data-pack-problems]');
    await status.click();
    const title = locale === 'ko' ? '읽지 못한 줄 80' : '80 lines not read';
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    const scroll = dialog.locator('div.overflow-y-auto');
    await info.attach(`${locale}-long-list-before-scroll`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: locale === 'ko' ? '뒤로' : 'Back', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(scroll).toBeFocused();
    const waitForScrollToSettle = async () => {
      let previous: number | undefined;
      await expect.poll(async () => {
        const current = await scroll.evaluate(node => node.scrollTop);
        const settled = current === previous;
        previous = current;
        return settled;
      }).toBe(true);
    };
    // Observe each native keyboard scroll before releasing the key: an immediate
    // keyup can arrive before Chromium has started scrolling the focused region.
    await page.keyboard.down('PageDown');
    try {
      await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    } finally {
      await page.keyboard.up('PageDown');
    }
    // Chromium can ignore End while the preceding smooth scroll is ending.
    await waitForScrollToSettle();
    await page.keyboard.down('End');
    try {
      await expect.poll(() => scroll.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(2);
    } finally {
      await page.keyboard.up('End');
    }
    await info.attach(`${locale}-long-list-bottom`, { body: await page.screenshot(), contentType: 'image/png' });
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(status).toBeFocused();
  });
}
