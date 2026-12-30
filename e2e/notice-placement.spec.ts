import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, expectSavedPlaybackPack } from './browser';
import { openBasicWith } from './basic-pack';
import { connectStore, startEachPageOnSocket } from './database';
import { seedSavedPacks } from './saved-packs';
import { toastDurationMs } from '../src/components/play/toastDuration';

const packInput = 'input[data-unipack-import]';
const fixture = path.resolve('e2e/fixtures/basic.uni');
const invalidMessage = 'This is not a UniPack (.zip, .uni) file.';
const playMessages = (locale: string) => JSON.parse(readFileSync(path.resolve(`src/i18n/messages/${locale}.json`), 'utf8')).play;
const invalidFile = { name: 'notes.zip', mimeType: 'application/zip', buffer: Buffer.from('not an archive') };

async function showInvalidImportNotice(page: Page) {
  await page.locator(packInput).setInputFiles(invalidFile);
  const notice = page.getByText(invalidMessage, { exact: true });
  await expect(notice).toBeVisible();
  return notice;
}

// Observe each painted frame, including the first entrance frame and immediate removal.
async function observeHintOverlap(page: Page) {
  await page.addInitScript(() => {
    const probe = { frames: 0, overlaps: [] as number[] };
    Object.assign(window, { noticeHintProbe: probe });
    const sample = () => {
      const notice = document.querySelector('[role="status"] > .fixed');
      if (notice) {
        probe.frames++;
        for (const key of document.querySelectorAll('kbd')) {
          if (key.textContent !== '/') continue;
          const hint = key.parentElement!.parentElement!;
          if (getComputedStyle(hint).visibility === 'hidden') continue;
          const a = notice.getBoundingClientRect(), b = hint.getBoundingClientRect();
          const area = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
            * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          if (area > 0) probe.overlaps.push(area);
        }
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

for (const locale of ['en', 'ko']) for (const viewport of [
  { width: 1440, height: 900 }, { width: 874, height: 402 }, { width: 402, height: 874 },
]) for (const screen of ['main', 'store']) {
  test(`${locale} ${viewport.width}x${viewport.height} ${screen}: a long download notice hides only the shortcut hints`, async ({ page, context, baseURL }, info) => {
    const t = playMessages(locale);
    await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    await page.setViewportSize(viewport);
    await observeHintOverlap(page);
    await startEachPageOnSocket(context);
    const item = { code: 'notice-long', title: 'Martin Garrix ft. Dua Lipa - _Scared_To_Be_Lonely (Beau Collins Remix)', producerName: 'Browser Tests', url: 'https://unipack.unipad.io/store/notice-long.zip', downloadCount: 1 };
    // Hold only the notice expiry for static layout captures; state-transition tests use real timers.
    await page.addInitScript(({ duration, url }) => {
      let armed = false;
      Object.assign(window, { holdNoticeForGeometry: () => { armed = true; } });
      const schedule = window.setTimeout;
      window.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (armed && delay === duration) { armed = false; return schedule(callback, 60_000, ...args); }
        return schedule(callback, delay, ...args);
      }) as typeof window.setTimeout;
      // Keep the pending transfer alive instead of triggering the real five-second idle deadline.
      const fetch = window.fetch;
      window.fetch = async (input, init) => {
        if (String(input) !== url) return fetch(input, init);
        let transfer: ReturnType<typeof setInterval>;
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(16));
            transfer = setInterval(() => controller.enqueue(new Uint8Array(16)), 250);
            init?.signal?.addEventListener('abort', () => {
              clearInterval(transfer);
              controller.error(new DOMException('Canceled', 'AbortError'));
            }, { once: true });
          },
          cancel() { clearInterval(transfer); },
        }), { headers: { 'Content-Type': 'application/zip', 'Content-Length': '1000000' } });
      };
    }, { duration: toastDurationMs(t.toast.downloadingPack.replace('{title}', item.title)), url: item.url });
    const items = Object.fromEntries([item, ...Array.from({ length: 14 }, (_, i) => ({ ...item, code: `notice-extra-${i}`, title: `ZZ Test Pack ${i}`, downloadCount: 0 }))].map(pack => [pack.code, pack]));
    await connectStore(context, 15, items);
    await page.goto('/play?no_analytics=1');
    await seedSavedPacks(page, Array.from({ length: 14 }, (_, i) => ({ id: `notice-saved-${i}`, title: `Browser Test Pack ${i}`, producerName: 'UniPad Tests', addedAt: i + 1 })));
    await page.goto('/play?code=notice-long&no_analytics=1');
    await page.evaluate(() => Reflect.get(window, 'holdNoticeForGeometry')());
    await page.getByRole('alertdialog').getByRole('button', { name: t.common.install, exact: true }).click();
    await expect(page.getByRole('alertdialog', { includeHidden: true })).toHaveCount(0);
    if (screen === 'store') await page.getByRole('button', { name: t.main.store }).click();
    const scope = screen === 'store' ? page.getByRole('dialog', { name: t.store.ariaLabel, exact: true }) : page.locator('body');
    const hint = scope.getByText(t[screen].keyHintSearch, { exact: true }).first().locator('../..');
    const notice = page.locator('[role="status"] > .fixed');
    await expect(notice).toContainText('_Scared_To_Be_Lonely');
    await expect(notice).toHaveCSS('opacity', '1');
    if (screen === 'store') await expect(scope.locator(':scope > div').last()).toHaveCSS('transform', 'none');
    await expect(scope.getByRole('option').last()).toHaveCSS('transform', 'none');
    // Measure once the layout has held still for several frames, so entrance motion and
    // smooth scrolling elsewhere on the screen do not show up as a layout difference.
    const measurements = await page.evaluate(async () => {
      const rect = (element: Element) => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      const measure = () => ({
        notice: [...document.querySelectorAll('[role="status"] > .fixed')].map(rect),
        inputs: [...document.querySelectorAll('input')].map(rect),
        rows: [...document.querySelectorAll('[role="option"]')].map(rect),
        buttons: [...document.querySelectorAll('button')].map(rect),
        scroll: [...document.querySelectorAll('.overflow-y-auto')].map(e => ({ top: e.scrollTop, height: e.scrollHeight, visibleHeight: e.clientHeight, end: e.scrollHeight - e.clientHeight })),
        hints: [...document.querySelectorAll('kbd')].filter(e => e.textContent === '/').map(e => ({ ...rect(e.parentElement!.parentElement!), visibility: getComputedStyle(e).visibility })),
      });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      let last = JSON.stringify(measure()), still = 0;
      for (let i = 0; i < 300 && still < 5; i++) {
        await frame();
        const next = JSON.stringify(measure());
        still = next === last ? still + 1 : 0;
        last = next;
      }
      return { ...JSON.parse(last), stillFrames: still };
    });
    await info.attach('long-notice-screen', { body: await page.screenshot(), contentType: 'image/png' });
    await info.attach('long-notice-geometry', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
    await expect(hint).toHaveCSS('visibility', 'hidden', { timeout: 500 });
    for (const key of ['/', 'Control+k', 'Meta+k']) {
      await scope.getByRole('textbox').evaluate(input => (input as HTMLElement).blur());
      await page.keyboard.press(key);
      await expect(scope.getByRole('textbox')).toBeFocused();
    }
    const probe = await page.evaluate(() => {
      const p = Reflect.get(window, 'noticeHintProbe');
      return { frames: p.frames, overlaps: p.overlaps };
    });
    expect(probe.frames).toBeGreaterThan(0);
    expect(probe.overlaps).toEqual([]);
  });
}

test('shortcut hints follow consecutive notices and restore after immediate removal', async ({ page }, info) => {
  await observeHintOverlap(page);
  await page.goto('/play?no_analytics=1');
  await seedSavedPacks(page, [{ id: 'notice-saved', title: 'Browser Test Pack', producerName: 'UniPad Tests', addedAt: 1 }]);
  await page.reload();
  const hint = page.getByText(playMessages('en').main.keyHintSearch, { exact: true }).locator('../..');
  await expect(hint).toBeVisible();
  await expect(page.getByRole('option').first()).toHaveCSS('transform', 'none');
  const originalBox = await hint.boundingBox();
  const layout = () => page.evaluate(() => ({
    boxes: [...document.querySelectorAll('input, button, [role="option"], [role="listbox"]')].map(element => {
      const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }),
    scroll: [...document.querySelectorAll('.overflow-y-auto')].map(element => element.scrollTop),
  }));
  const originalLayout = await layout();
  const status = page.getByRole('status');
  await showInvalidImportNotice(page);
  await expect(hint).toHaveCSS('visibility', 'hidden');
  await page.locator(packInput).setInputFiles({ ...invalidFile, name: 'another.zip' });
  await expect(status).toHaveText(invalidMessage);
  await expect(hint).toHaveCSS('visibility', 'hidden');
  expect(await layout()).toEqual(originalLayout);
  await info.attach('consecutive-notices', { body: await page.screenshot(), contentType: 'image/png' });
  await expect(status).toBeEmpty();
  await expect(page.locator('[role="status"] > .fixed')).toHaveCount(0);
  await expect(hint).toBeVisible();
  expect(await hint.boundingBox()).toEqual(originalBox);
  expect(await layout()).toEqual(originalLayout);
  // A new notice after complete removal hides the same row again without moving it.
  await showInvalidImportNotice(page);
  await expect(hint).toHaveCSS('visibility', 'hidden');
  await expect(status).toBeEmpty();
  await expect(hint).toBeVisible();
  expect(await layout()).toEqual(originalLayout);
  expect(await page.evaluate(() => Reflect.get(window, 'noticeHintProbe').overlaps)).toEqual([]);
});

async function expectCentered(page: Page, notice: ReturnType<Page['getByText']>) {
  const width = page.viewportSize()!.width;
  // Poll through the entrance animation; its scale keeps the centre where it is. Subpixel
  // layout may leave the centre up to a pixel away; the broken placement was ~100 px off.
  await expect.poll(async () => {
    const box = await notice.boundingBox();
    if (!box) return null;
    return {
      centred: Math.abs(box.x + box.width / 2 - width / 2) <= 1,
      inside: box.x >= 0 && box.x + box.width <= width,
    };
  }).toEqual({ centred: true, inside: true });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 1366 }, { width: 844, height: 390 }]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('the bottom notice is centred on the main screen', async ({ page }) => {
      await page.goto('/play');
      await expectCentered(page, await showInvalidImportNotice(page));
    });

    test('the bottom notice is centred over a playing pack', async ({ page }) => {
      await page.goto('/play');
      await page.locator(packInput).setInputFiles(fixture);
      await expectSavedPlaybackPack(page);
      await expectCentered(page, await showInvalidImportNotice(page));
    });
  });
}

// The menu's columns stand beside the pads; a notice raised from the menu (here: MIDI unsupported)
// stays between them, over the pads, so every control of the menu stays visible and pressable.
for (const locale of ['en', 'ko']) for (const viewport of [{ width: 820, height: 1180 }, { width: 844, height: 390 }]) {
  test(`${locale} ${viewport.width}x${viewport.height}: a notice raised from the menu leaves the menu's controls uncovered`, async ({ page, baseURL }, info) => {
    const t = playMessages(locale);
    await page.setViewportSize(viewport);
    await page.context().addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    await page.goto('/play');
    await page.evaluate(() => {
      delete (navigator as Partial<Navigator>).requestMIDIAccess;
      delete (Navigator.prototype as Partial<Navigator>).requestMIDIAccess;
      window.browserProbe.midi.supported = false;
    });
    await page.locator(packInput).setInputFiles(fixture);
    await expectSavedPlaybackPack(page);

    await page.getByRole('button', { name: t.control.openMenu, exact: true }).click();
    const menu = page.getByRole('dialog', { name: t.menu.ariaLabel, exact: true });
    await menu.getByRole('button', { name: t.menu.midiConnect, exact: true }).click();
    const notice = page.getByText(t.toast.midiUnsupported, { exact: true });
    await expect(notice).toBeVisible();
    const quit = menu.getByRole('button', { name: t.menu.quit, exact: true });

    await expect.poll(async () => {
      const box = await notice.locator('..').boundingBox();
      if (!box) return null;
      const columns = await Promise.all(['left', 'right'].map(side => menu.locator(`[data-menu-column=${side}]`).boundingBox()));
      const [left, right] = [columns[0]!.x + columns[0]!.width, columns[1]!.x];
      const controls = await menu.locator('button, input, a').evaluateAll(elements => elements.map(e => e.getBoundingClientRect().toJSON()));
      return {
        controls: controls.length > 10,
        covered: controls.filter(c => box.x < c.right && box.x + box.width > c.left && box.y < c.bottom && box.y + box.height > c.top).length,
        clearOfMenu: box.x >= left && box.x + box.width <= right,
        centredBetweenColumns: Math.abs(box.x + box.width / 2 - (left + right) / 2) <= 1,
      };
    }).toEqual({ controls: true, covered: 0, clearOfMenu: true, centredBetweenColumns: true });
    await info.attach('notice-beside-menu', { body: await page.screenshot(), contentType: 'image/png' });
    await quit.click({ position: { x: 34, y: 20 }, trial: true });
  });
}

// The pads show the traces are gone; clearing them raises no notice.
test('clearing all traces raises no notice', async ({ page }) => {
  await page.goto('/play');
  await page.locator(packInput).setInputFiles(fixture);
  await expectSavedPlaybackPack(page);
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
  await menu.getByRole('button', { name: 'Clear all traces', exact: true }).click();
  // Sample the notice region for a second instead of a retrying assertion, which would pass
  // once a 2 s notice had come and gone.
  const notices = page.getByRole('status');
  await expect(notices).toHaveCount(1);
  for (let sample = 0; sample < 10; sample++) {
    expect((await notices.textContent())?.trim()).toBe('');
    await page.waitForTimeout(100);
  }
  await expect(menu).toBeVisible();
});

// The notice has nothing to press: while it is shown, the pads under it still play.
const everyPadSounds = Array.from({ length: 64 }, (_, i) => `1 ${Math.floor(i / 8) + 1} ${(i % 8) + 1} tone.wav 0`).join('\n');
for (const viewport of [{ width: 1280, height: 800 }, { width: 844, height: 390 }]) {
  test(`${viewport.width}x${viewport.height}: a pad under the bottom notice still plays`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openBasicWith(page, { keySound: everyPadSounds });
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
    const notice = await showInvalidImportNotice(page);

    // The middle of the overlap between the notice and a pad it covers, once the entrance settles.
    let point: { x: number; y: number } | null = null;
    await expect.poll(async () => {
      const box = await notice.boundingBox();
      point = !box ? null : await page.evaluate(box => {
        for (const pad of document.querySelectorAll('[data-pad]')) {
          const rect = pad.getBoundingClientRect();
          const left = Math.max(rect.left, box.x), right = Math.min(rect.right, box.x + box.width);
          const top = Math.max(rect.top, box.y), bottom = Math.min(rect.bottom, box.y + box.height);
          if (right - left >= 4 && bottom - top >= 4) return { x: (left + right) / 2, y: (top + bottom) / 2 };
        }
        return null;
      }, box);
      return point;
    }, { message: 'the notice covers a pad at this size' }).not.toBeNull();

    await page.mouse.move(point!.x, point!.y);
    await page.mouse.down();
    await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
    await page.mouse.up();
    await expect(notice).toBeVisible();
  });
}
