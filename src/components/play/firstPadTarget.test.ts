import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstPadWithSound, padHasReadySound, type SoundTable } from './firstPadTarget';

const ready = { audioBuffer: {} };
const failed = { audioBuffer: null };

/** One chain of a `size`×`size` grid; `sounds` maps "x,y" to that pad's sounds. */
function chainOf(size: number, sounds: Record<string, { audioBuffer: unknown }[]>): SoundTable[number] {
  return Array.from({ length: size }, (_, x) => Array.from({ length: size }, (_, y) => sounds[`${x},${y}`] ?? null));
}

test('a pad sounds only when the sound its next press plays decoded', () => {
  const table: SoundTable = [chainOf(2, { '0,0': [ready, failed], '0,1': [failed], '1,0': [], '1,1': [failed, ready] })];
  assert.equal(padHasReadySound(table, 0, 0, 0), true);
  assert.equal(padHasReadySound(table, 0, 0, 1), false, 'every sound failed to decode');
  assert.equal(padHasReadySound(table, 0, 1, 1), false, 'the first press plays the sound that failed');
  assert.equal(padHasReadySound(table, 0, 1, 0), false, 'no sound');
  assert.equal(padHasReadySound([chainOf(2, {})], 0, 1, 1), false, 'no entry');
  assert.equal(padHasReadySound(table, 1, 0, 0), false, 'no such chain');
});

test('the guide picks the sounding pad nearest the centre of the grid', () => {
  const table: SoundTable = [chainOf(8, { '0,0': [ready], '3,4': [ready], '7,7': [ready] })];
  assert.deepEqual(firstPadWithSound(table, 0, 8, 8), { x: 3, y: 4 });
});

test('a pad whose next sound failed is never picked, even when a later one decoded', () => {
  const table: SoundTable = [chainOf(8, { '3,3': [failed, ready], '0,7': [ready] })];
  assert.deepEqual(firstPadWithSound(table, 0, 8, 8), { x: 0, y: 7 });
});

test('a pad whose sounds all failed is never picked', () => {
  const table: SoundTable = [chainOf(8, { '3,3': [failed], '0,7': [ready] })];
  assert.deepEqual(firstPadWithSound(table, 0, 8, 8), { x: 0, y: 7 });
});

test('a chain without a sounding pad has no target, while another chain does', () => {
  const table: SoundTable = [chainOf(8, {}), chainOf(8, { '2,2': [ready] })];
  assert.equal(firstPadWithSound(table, 0, 8, 8), null);
  assert.deepEqual(firstPadWithSound(table, 1, 8, 8), { x: 2, y: 2 });
});
