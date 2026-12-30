import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gridTargetIndex, isComposingKey, layoutColumns, listboxTargetIndex } from './listboxNavigation';

test('arrow keys step through the options and wrap around the ends', () => {
  assert.equal(listboxTargetIndex('ArrowDown', 0, 3), 1);
  assert.equal(listboxTargetIndex('ArrowDown', 2, 3), 0);
  assert.equal(listboxTargetIndex('ArrowUp', 2, 3), 1);
  assert.equal(listboxTargetIndex('ArrowUp', 0, 3), 2);
});

test('with no active option, down starts at the first option and up at the last', () => {
  assert.equal(listboxTargetIndex('ArrowDown', -1, 3), 0);
  assert.equal(listboxTargetIndex('ArrowUp', -1, 3), 2);
});

test('Home and End jump to the first and last option', () => {
  assert.equal(listboxTargetIndex('Home', 1, 3), 0);
  assert.equal(listboxTargetIndex('End', 1, 3), 2);
  assert.equal(listboxTargetIndex('End', -1, 3), 2);
});

test('other keys and empty lists do not move', () => {
  assert.equal(listboxTargetIndex('Enter', 1, 3), null);
  assert.equal(listboxTargetIndex(' ', 1, 3), null);
  assert.equal(listboxTargetIndex('Home', -1, 0), null);
});

test('a key is composing text when the browser flags it or sends the key code 229', () => {
  assert.equal(isComposingKey({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isComposingKey({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isComposingKey({ isComposing: false, keyCode: 13 }), false);
});

// Three rows of four, the last one short:  0 1 2 3 / 4 5 6 7 / 8 9
test('in a grid up and down move one visual row and wrap within the column', () => {
  assert.equal(gridTargetIndex('ArrowDown', 1, 10, 4), 5);
  assert.equal(gridTargetIndex('ArrowUp', 9, 10, 4), 5);
  assert.equal(gridTargetIndex('ArrowDown', 9, 10, 4), 1);
  assert.equal(gridTargetIndex('ArrowUp', 1, 10, 4), 9);
});

test('in a grid a short last row takes the selection to its last option', () => {
  assert.equal(gridTargetIndex('ArrowDown', 7, 10, 4), 9);
  assert.equal(gridTargetIndex('ArrowUp', 3, 10, 4), 9);
});

test('in a grid left and right move one option, across row ends too', () => {
  assert.equal(gridTargetIndex('ArrowRight', 3, 10, 4), 4);
  assert.equal(gridTargetIndex('ArrowLeft', 4, 10, 4), 3);
  assert.equal(gridTargetIndex('ArrowRight', 9, 10, 4), 0);
  assert.equal(gridTargetIndex('ArrowLeft', 0, 10, 4), 9);
});

test('one row of options stays put on up and down', () => {
  assert.equal(gridTargetIndex('ArrowDown', 1, 3, 3), 1);
  assert.equal(gridTargetIndex('ArrowUp', 1, 3, 3), 1);
});

test('one column is a plain list: up and down step and wrap, left and right do nothing', () => {
  assert.equal(gridTargetIndex('ArrowDown', 2, 3, 1), 0);
  assert.equal(gridTargetIndex('ArrowUp', 0, 3, 1), 2);
  assert.equal(gridTargetIndex('ArrowRight', 0, 3, 1), null);
  assert.equal(gridTargetIndex('ArrowLeft', 0, 3, 1), null);
});

test('Home, End, other keys and an empty grid do not move', () => {
  assert.equal(gridTargetIndex('Home', 5, 10, 4), null);
  assert.equal(gridTargetIndex('End', 5, 10, 4), null);
  assert.equal(gridTargetIndex('Enter', 5, 10, 4), null);
  assert.equal(gridTargetIndex('ArrowDown', -1, 0, 1), null);
});

test('columns are counted from where the options are laid out', () => {
  const at = (offsetLeft: number, offsetTop: number) => ({ offsetLeft, offsetTop });
  assert.equal(layoutColumns([at(0, 0), at(168, 0), at(336, 0), at(0, 240), at(168, 240)]), 3);
  assert.equal(layoutColumns([at(0, 0), at(0, 58), at(0, 116)]), 1);
  assert.equal(layoutColumns([at(0, 0), at(168, 0)]), 2);
  assert.equal(layoutColumns([]), 1);
});
