import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { test, expect } from './browser';
import { expectHeldPadPlays, observeFormatBuffers, openFormatPack, sha256 } from './sound-format-probe';

/**
 * Opus in an MP4 container, mono and 5.1: two-second 48 kHz sines from the shared corpus (see the README in
 * that folder). The corpus admits them, so every engine must decode them in the player's own context and
 * play them. The corpus's short-table variants of these files, whose time table was cut on purpose, are not
 * covered here. Engines trim the stream differently (Chromium and Firefox keep 96,336 frames at 48 kHz,
 * WebKit keeps exactly 96,000), so the length is checked to about one Opus packet.
 */
const corpus = 'src/lib/unipack/__fixtures__/audio-safety';
/** Opus in an Ogg container (A-07): a half-second stereo sine, generated as fixtures/README.md describes. */
const cases = [
  ['M4A', `${corpus}/libopus-48000-1.m4a`, 1, 'two seconds', 2],
  ['M4A', `${corpus}/libopus-48000-6.m4a`, 6, 'two seconds', 2],
  ['Ogg', 'e2e/fixtures/tone-opus.ogg', 2, 'half a second', 0.5],
] as const;
// The player's output rate (src/lib/unipack/audioOutput.ts); decoding resamples to it.
const playerSampleRate = 44100;

for (const [container, path, channels, length, seconds] of cases) {
  test(`Opus in ${container} with ${channels} channel${channels > 1 ? 's' : ''} decodes to ${length} and plays`, async ({ page, browser }, info) => {
    await observeFormatBuffers(page);
    const file = basename(path);
    const bytes = await readFile(path);
    const encodedSha256 = sha256(bytes);
    const [decoded] = await openFormatPack(page, { keySound: `1 1 1 ${file} 0\n`, [`sounds/${file}`]: bytes }, 1);
    expect(decoded.encodedSha256).toBe(encodedSha256);
    expect(decoded.channels).toBe(channels);
    expect(decoded.sampleRate).toBe(playerSampleRate);
    expect(decoded.duration).toBeGreaterThan(seconds - 0.02);
    expect(decoded.duration).toBeLessThan(seconds + 0.03);
    await expectHeldPadPlays(page, '0,0', encodedSha256, async ({ started, playingRms }) => {
      await info.attach(`opus-${container.toLowerCase()}-audio`, {
        body: JSON.stringify({ file, decoded, started, playingRms, browser: info.project.name, browserVersion: browser.version() }),
        contentType: 'application/json',
      });
    });
  });
}
