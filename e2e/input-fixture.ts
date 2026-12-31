import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import { expect, expectPads, stateTimeout } from './browser';

export interface InputEventRecord {
  type: string; pointerType: string; pointerId: number; buttons: number; trusted: boolean;
  clientX: number; clientY: number; time: number; target: string | null; hitPad: string | null;
  hitBounds: { x: number; y: number; width: number; height: number } | null;
}
declare global { interface Window { inputBoundaryEvents: InputEventRecord[] } }

// Reuse the original fixture tone, with a distinct duration for every pad and chain.
// soundPad limits the fixture to that pad on the first chain when only one sound is needed.
// No keyLED scripts: each held pad has the existing press overlay until release.
export const duration = (rows: number, cols: number, position: string, chain = 1) => {
  const [row, col] = position.split(',').map(Number);
  return (100 + (chain - 1) * rows * cols + row * cols + col) / 1000;
};

const observedPages = new WeakSet<Page>();

export async function loadInputPack(page: Page, rows = 8, cols = 8, square = true, soundPad?: string) {
  const original = await JSZip.loadAsync(await readFile('e2e/fixtures/multi-touch.uni'));
  const tone = await original.file('sounds/tone.wav')!.async('nodebuffer');
  const zip = new JSZip();
  const date = new Date('2020-01-01T00:00:00Z');
  zip.file('info', `title=Input Boundary Test Pack\nproducerName=UniPad Tests\nbuttonX=${rows}\nbuttonY=${cols}\nchain=2\nsquareButton=${square}\n`, { date });
  const mappings: string[] = [];
  for (let chain = 1; chain <= 2; chain++) {
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        if (soundPad && (chain !== 1 || `${row},${col}` !== soundPad)) continue;
        const index = (chain - 1) * rows * cols + row * cols + col;
        const count = Math.round((100 + index) * 44100 / 1000);
        const wav = Buffer.alloc(44 + count * 2);
        tone.copy(wav, 0, 0, 44);
        wav.writeUInt32LE(wav.length - 8, 4);
        wav.writeUInt32LE(count * 2, 40);
        for (let sample = 0; sample < count; sample++) {
          wav.writeInt16LE(tone.readInt16LE(44 + (sample % 4410) * 2), 44 + sample * 2);
        }
        zip.file(`sounds/${index}.wav`, wav, { date });
        mappings.push(`${chain} ${row + 1} ${col + 1} ${index}.wav 0`);
      }
    }
  }
  zip.file('keySound', `${mappings.join('\n')}\n`, { date });
  if (!observedPages.has(page)) {
    observedPages.add(page);
    await page.addInitScript(() => {
      window.inputBoundaryEvents = [];
      for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture']) {
        document.addEventListener(type, event => {
          const e = event as PointerEvent;
          const target = e.target instanceof Element ? e.target.closest('[data-pad], button') : null;
          const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-pad]');
          const rect = hit?.getBoundingClientRect();
          window.inputBoundaryEvents.push({ type, pointerType: e.pointerType, pointerId: e.pointerId,
            buttons: e.buttons, trusted: e.isTrusted,
            clientX: e.clientX, clientY: e.clientY, time: performance.now(),
            hitPad: hit?.getAttribute('data-pad') ?? null,
            hitBounds: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
            // A button named by its text must not read as background.
            target: target?.getAttribute('data-pad') ?? target?.getAttribute('aria-label') ?? target?.textContent ?? null });
        }, true);
      }
    });
  }
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles({
    name: 'input-boundaries.uni', mimeType: 'application/zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
  });
  await expectPads(page, rows * cols);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded.length), { timeout: stateTimeout }).toBe(soundPad ? 1 : rows * cols * 2);
  await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: stateTimeout });
  // Disabling Firefox's content sandbox adds a native warning bar after the window's initial sizing.
  // Reapply the content viewport once the page is ready so that bar has room outside it. Otherwise
  // Juggler scrolls the browser's own stack between edge presses and can deliver coordinates 48px off.
  if (page.context().browser()?.browserType().name() === 'firefox') {
    const viewport = page.viewportSize();
    if (viewport) await page.setViewportSize(viewport);
  }
}
