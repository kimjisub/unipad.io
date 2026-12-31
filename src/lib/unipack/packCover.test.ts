import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeCover, encodeCover, packCover } from './packCover';
import type { LedEvent, Sound, UniPackData } from './types';

const info = { title: '', producerName: '', buttonX: 8, buttonY: 8, chain: 1, squareButton: true, website: null };
const empty = <T>() => Array.from({ length: 8 }, () => Array.from({ length: 8 }, (): T[] | null => null));
const on = (x: number, y: number, color: number): LedEvent => ({ type: 'on', x, y, color, velocity: 0 });
const pack = (ledEvents: LedEvent[] | null, sounds: [number, number][] = []) => {
  const lights = empty<{ ledEvents: LedEvent[]; loop: number; num: number }>();
  if (ledEvents) lights[0][0] = [{ ledEvents, loop: 1, num: 0 }];
  const soundRows = empty<Sound>();
  for (const [x, y] of sounds) soundRows[x][y] = [{ file: 'a.wav', audioBuffer: null, loop: 0, wormhole: -1, num: 0 }];
  return { info, ledAnimationTable: ledEvents ? [lights] : null, soundTable: [soundRows] } as Pick<UniPackData, 'info' | 'ledAnimationTable' | 'soundTable'>;
};

test('a cover survives being stored as text, and broken text only loses its broken pads', () => {
  const pads = [{ row: 0, column: 7, color: 'ff8f00' }, { row: 11, column: 3, color: '00b8d4' }];
  assert.deepEqual(decodeCover(encodeCover(pads)), pads);
  assert.deepEqual(decodeCover(`${encodeCover(pads)}!!nothex12`), pads);
  assert.deepEqual(decodeCover(undefined), []);
});

test('the symmetric moment is chosen over a scattered one, with pads turned off left out', () => {
  const scattered = Array.from({ length: 20 }, (_, i) => on((i * 5) % 8, (i * 3 + (i >> 3)) % 8, 0xff000100 + i * 4096));
  const clear = scattered.map((event) => ({ type: 'off' as const, x: (event as { x: number }).x, y: (event as { y: number }).y }));
  const cross = Array.from({ length: 8 }, (_, i) => [on(i, 3, 0xffff8f00), on(i, 4, 0xffff8f00), on(3, i, 0xff00b8d4), on(4, i, 0xff00b8d4)]).flat();
  const cover = decodeCover(packCover(pack([...scattered, { type: 'delay', delay: 50 }, ...clear, ...cross, { type: 'delay', delay: 50 }])));
  assert.equal(cover.length, 28);
  assert.deepEqual([...new Set(cover.map(({ color }) => color))].sort(), ['00b8d4', 'ff8f00']);
});

test('a pattern in the middle is chosen over an equally symmetric one in a corner', () => {
  const square = (from: number) => Array.from({ length: 16 }, (_, i) => on(from + (i >> 2), from + (i % 4), i % 2 ? 0xffff8f00 : 0xff00b8d4));
  const clear = square(0).map((event) => ({ type: 'off' as const, x: (event as { x: number }).x, y: (event as { y: number }).y }));
  const cover = decodeCover(packCover(pack([...square(0), { type: 'delay', delay: 50 }, ...clear, ...square(2), { type: 'delay', delay: 50 }])));
  assert.deepEqual([Math.min(...cover.map(({ row }) => row)), Math.max(...cover.map(({ row }) => row))], [2, 5]);
});

test('lights outside the board and fully transparent colours are not pads of the cover', () => {
  const row = Array.from({ length: 12 }, (_, i) => on(i >> 3, i % 8, 0xff2196f3));
  const cover = decodeCover(packCover(pack([...row, on(-1, 3, 0xffffffff), on(9, 9, 0xffffffff), on(7, 7, 0), { type: 'delay', delay: 1 }])));
  assert.equal(cover.length, 12);
});

test('a pack without a light pattern shows the pads that hold sounds', () => {
  assert.deepEqual(decodeCover(packCover(pack(null, [[0, 1], [7, 7]]))).map(({ row, column }) => [row, column]), [[0, 1], [7, 7]]);
  assert.equal(packCover(pack(null)), '');
});
