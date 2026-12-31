import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import { expect, expectPads } from './browser';

export const BASIC_PACK = 'e2e/fixtures/basic.uni';

/** basic.uni's 100 ms 440 Hz PCM tone (sounds/tone.wav). */
export async function basicTone(): Promise<Uint8Array> {
  return (await JSZip.loadAsync(await readFile(BASIC_PACK))).file('sounds/tone.wav')!.async('uint8array');
}

/** A tone of `seconds` at `hz`, as 16-bit mono PCM. */
export function longTone(seconds = 8, hz = 220) {
  const samples = 44100 * seconds;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(4000 * Math.sin(i * 2 * Math.PI * hz / 44100)), 44 + i * 2);
  return wav;
}

/** Opens basic.uni on /play with `remove` taken out and `files` written over it, once its pads are drawn. */
export async function openBasicWith(page: Page, files: Record<string, string | Uint8Array>, remove: string[] = []) {
  const zip = await JSZip.loadAsync(await readFile(BASIC_PACK));
  const date = new Date('2020-01-01T00:00:00Z');
  for (const path of remove) zip.remove(path);
  for (const [path, content] of Object.entries(files)) zip.file(path, content, { date });
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles({
    name: 'pack.uni', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  await expectPads(page);
}

/** basic.uni with its only sound replaced by bytes that are no audio file, as a file to choose. */
export async function undecodablePack() {
  const zip = await JSZip.loadAsync(await readFile(BASIC_PACK));
  zip.file('sounds/tone.wav', 'not audio');
  return { name: 'pack.uni', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

/** Presses basic.uni's first pad once and releases it. Requires a fresh page with no earlier audio starts. */
export async function playFirstPad(page: Page) {
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
  await page.locator('[data-pad="0,0"]').hover();
  await page.mouse.down();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.stops)).toEqual([1]);
}
