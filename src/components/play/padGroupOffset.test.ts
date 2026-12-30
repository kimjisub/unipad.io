import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BESIDE_MIN_WIDTH, besidePadsWidth, fitPadUnit, menuSideWidth, padGroupOffsetX } from './padGroupOffset';

const INSET = 8;
const STRIP = 122;

// Mirrors PlayPage: the stage spans from the menu strip to the right inset, and one unit
// fits the pads plus every visible chain column into it.
function layout(screenWidth: number, screenHeight: number, leftChain: boolean, rightChain: boolean) {
  const stageLeft = INSET + STRIP;
  const stageWidth = screenWidth - stageLeft - INSET;
  const columns = 8 + (leftChain ? 1 : 0) + (rightChain ? 1 : 0);
  const unit = Math.floor(Math.min(stageWidth / columns, (screenHeight - 2 * INSET) / 8));
  const metrics = {
    screenWidth,
    stageLeft,
    stageWidth,
    padWidth: unit * 8,
    leftChainWidth: leftChain ? unit : 0,
    rightChainWidth: rightChain ? unit : 0,
  };
  const offset = padGroupOffsetX(metrics);
  const padLeft = stageLeft + offset + metrics.leftChainWidth;
  return { ...metrics, offset, padCentre: padLeft + metrics.padWidth / 2 };
}

function assertInsideStage(l: ReturnType<typeof layout>) {
  assert.ok(l.offset >= 0, 'left chain column runs under the menu strip');
  assert.ok(l.offset + l.leftChainWidth + l.padWidth + l.rightChainWidth <= l.stageWidth,
    'right chain column runs past the screen edge');
}

const landscape: [string, number, number][] = [
  ['20.5:9 phone (2460x1080)', 915, 402],
  ['iPhone landscape', 844, 390],
  ['16:9 laptop', 1280, 720],
  ['16:9 desktop', 1920, 1080],
];

for (const [name, w, h] of landscape) {
  test(`pad grid sits on the screen centre: ${name}`, () => {
    for (const rightChain of [false, true]) {
      const l = layout(w, h, false, rightChain);
      assert.ok(Math.abs(l.padCentre - w / 2) <= 0.5, `off by ${l.padCentre - w / 2}px`);
      assertInsideStage(l);
    }
  });
}

test('a narrow window shifts the pads only enough to clear the menu strip', () => {
  const l = layout(600, 402, false, true);
  assert.ok(l.padCentre > 300);
  assert.equal(l.offset, 0);
  assertInsideStage(l);
});

test('the pads move left when centring would push the right chain column off screen', () => {
  const offset = padGroupOffsetX({
    screenWidth: 1000, stageLeft: 130, stageWidth: 862, padWidth: 800, leftChainWidth: 0, rightChainWidth: 62,
  });
  assert.equal(offset, 0);
  assert.equal(padGroupOffsetX({
    screenWidth: 1000, stageLeft: 30, stageWidth: 962, padWidth: 800, leftChainWidth: 0, rightChainWidth: 100,
  }), 62);
});

test('a left chain column stays clear of the menu strip', () => {
  const l = layout(640, 402, true, true);
  assert.equal(l.offset, 0);
  assertInsideStage(l);
});

test('a pad cell is a whole number of pixels that fits the box', () => {
  assert.equal(fitPadUnit(1264, 704, 10, 8), 88);
  assert.equal(fitPadUnit(684, 1164, 10, 8), 68);
  assert.equal(fitPadUnit(0, 704, 10, 8), 0);
  assert.equal(fitPadUnit(5, 5, 10, 8), 1);
});

test('the audio start indicator takes the free column right of the pads, never reaching them', () => {
  // A landscape phone (667 x 375): the pads end at 507, so 160 px stay free; the indicator keeps 16 px from the edge and 8 px from the pads.
  assert.equal(besidePadsWidth({ screenWidth: 667, padGroupRight: 507, padGroupTop: 8, reservedTop: 40 }), 136);
  // A desktop window: the wide column is all the indicator's.
  assert.equal(besidePadsWidth({ screenWidth: 1280, padGroupRight: 1026, padGroupTop: 8, reservedTop: 40 }), 230);
});

test('an upright tablet gives the indicator the space above the pads when it is tall enough', () => {
  // 768 x 1024: the pads fill the width, but 180 px stay free above them.
  assert.equal(besidePadsWidth({ screenWidth: 768, padGroupRight: 760, padGroupTop: 184, reservedTop: 40 }), 736);
  // Too little room above as well: only the narrow column remains, and nothing is drawn over the pads.
  const narrow = besidePadsWidth({ screenWidth: 768, padGroupRight: 700, padGroupTop: 60, reservedTop: 40 });
  assert.equal(narrow, 44);
  assert.ok(narrow < BESIDE_MIN_WIDTH);
  assert.equal(besidePadsWidth({ screenWidth: 400, padGroupRight: 420, padGroupTop: 8, reservedTop: 40 }), 0);
});

test('with doubled text the indicator needs a column twice as wide before it stays beside the pads', () => {
  // 136 px holds it at 16 px text, not at 32 px; the 180 px above an upright tablet's pads still does.
  assert.equal(besidePadsWidth({ screenWidth: 667, padGroupRight: 507, padGroupTop: 8, reservedTop: 40, rem: 32 }), 136);
  assert.equal(besidePadsWidth({ screenWidth: 768, padGroupRight: 700, padGroupTop: 184, reservedTop: 40, rem: 32 }), 736);
  assert.equal(besidePadsWidth({ screenWidth: 768, padGroupRight: 700, padGroupTop: 120, reservedTop: 40, rem: 32 }), 44);
  assert.equal(besidePadsWidth({ screenWidth: 768, padGroupRight: 700, padGroupTop: 120, reservedTop: 40 }), 736);
});

test('the open menu keeps the pads their size where its columns fit beside them, and shrinks them only where they do not', () => {
  const open = (screenWidth: number, screenHeight: number, rem = 16) => {
    const side = menuSideWidth(screenWidth, rem);
    const unit = fitPadUnit(screenWidth - 2 * side, screenHeight - 2 * INSET, 9, 8);
    const left = side + padGroupOffsetX({ screenWidth, stageLeft: side, stageWidth: screenWidth - 2 * side, padWidth: unit * 8, leftChainWidth: 0, rightChainWidth: unit });
    return { side, unit, left, right: screenWidth - left - unit * 9 };
  };
  for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 720], [874, 402], [740, 332]]) {
    const { side, unit, left, right } = open(width, height);
    assert.equal(unit, layout(width, height, false, true).padWidth / 8, `${width}x${height}: pad size`);
    assert.ok(left >= side && right >= side && side >= 160, `${width}x${height}: columns ${left} and ${right}`);
  }
  for (const [width, height, rem] of [[1024, 700, 16], [820, 1180, 16], [874, 402, 32], [740, 332, 32]]) {
    const { side, unit, left, right } = open(width, height, rem);
    assert.ok(unit < layout(width, height, false, true).padWidth / 8 && unit * 8 >= width * 0.3, `${width}x${height}: pads ${unit * 8}px`);
    assert.ok(left >= side && right >= side, `${width}x${height}: columns ${left} and ${right}`);
  }
});
