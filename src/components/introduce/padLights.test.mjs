import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GRID, PadLights, REST_AFTER_PRESS, STILL_TIME, WAVE_LIFE } from './padLights.ts';

const TICK = 10;
const lit = (frame) => frame.shades.flatMap((shade, i) => (shade >= 0 ? [i] : []));
const playing = () => Object.assign(new PadLights(), { playing: true });

/** The approved pattern written out on its own: pad -> shade at time `t`, with one press a second. */
function approved(t) {
  const presses = [[5, 2, 0], [2, 5, 0], [4, 3, 0], [3, 6, 0], [5, 5, 1], [2, 2, 1], [4, 4, 1], [3, 1, 1]];
  const [row0, col0, palette] = presses[Math.floor(t / 1000) % presses.length];
  const shades = Array(64).fill(-1);
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
    const ring = Math.round(Math.hypot(row - row0, col - col0));
    const age = (t % 1000) - ring * 130;
    if (ring > 3 || age < 0 || age >= 400) continue;
    shades[row * 8 + col] = Math.min(4, Math.floor((age / 400) * 4) + (ring > 1 ? 1 : 0) + (ring ? 1 : 0));
  }
  return { shades, palette, tap: t % 1000 < 320 ? { row: row0, col: col0, progress: (t % 1000) / 320 } : null };
}

test('the lights follow the approved pattern for two whole rounds', () => {
  const lights = playing();
  for (let t = STILL_TIME; t < 16_000; t += TICK) {
    assert.deepEqual(lights.frame(), approved(t), `at ${t} ms`);
    lights.advance(TICK);
  }
});

test('every pad goes dark before the next automatic press', () => {
  const lights = playing();
  let press = '';
  let dark = 0;
  let presses = 0;
  for (let t = STILL_TIME; t < 10_000; t += TICK) {
    const frame = lights.frame();
    const now = frame.tap ? `${frame.tap.row},${frame.tap.col}` : press;
    if (press && now !== press) {
      assert.ok(dark >= 200, `only ${dark} ms dark before ${now}`);
      presses++;
    }
    press = now;
    dark = lit(frame).length ? 0 : dark + TICK;
    lights.advance(TICK);
  }
  assert.equal(presses, 8);
});

test("a visitor's press replaces the light, spreads alike, and the pattern returns after a pause", () => {
  const lights = playing();
  lights.pressPad(0, 7);
  assert.deepEqual(lit(lights.frame()), [7], 'nothing of the automatic light is left');
  const reference = new PadLights();
  reference.pressPad(0, 7);
  let elapsed = 0;
  for (; elapsed < WAVE_LIFE; elapsed += TICK) {
    const frame = lights.frame();
    assert.deepEqual(frame, reference.frame());
    for (const i of lit(frame)) assert.ok(Math.round(Math.hypot(Math.floor(i / GRID), (i % GRID) - 7)) <= 3);
    lights.advance(TICK);
    reference.advance(TICK);
  }
  for (; elapsed < WAVE_LIFE + REST_AFTER_PRESS; elapsed += TICK) {
    assert.deepEqual(lit(lights.frame()), [], `dark ${elapsed} ms after the press`);
    lights.advance(TICK);
  }
  assert.ok(lights.frame().tap, 'the automatic lights are back');
});

test('quick presses never light two places at once', () => {
  const lights = playing();
  for (const [row, col] of [[0, 0], [7, 7], [0, 7]]) {
    lights.pressPad(row, col);
    for (let elapsed = 0; elapsed < 300; elapsed += TICK) {
      for (const i of lit(lights.frame())) {
        assert.ok(Math.round(Math.hypot(Math.floor(i / GRID) - row, (i % GRID) - col)) <= 3);
      }
      lights.advance(TICK);
    }
  }
});

test('while stopped the picture stands still, but a press still lights once', () => {
  const lights = new PadLights();
  const still = lights.frame();
  assert.ok(lit(still).length > 0, 'the still picture shows lit pads');
  lights.advance(5_000);
  assert.deepEqual(lights.frame(), still);
  assert.equal(lights.moving, false);

  lights.pressPad(3, 3);
  assert.equal(lights.moving, true);
  lights.advance(WAVE_LIFE);
  assert.equal(lights.moving, false);
  assert.deepEqual(lit(lights.frame()), []);
});
