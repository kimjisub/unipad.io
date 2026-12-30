import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createThemePreviews } from './themePreviews.ts';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** Reads wait until the test ends them; `log` keeps the order of reads and releases. */
function previewsWithHeldReads() {
  const log = [];
  const held = new Map();
  const previews = createThemePreviews({
    read: id => { log.push(`read ${id}`); return new Promise((resolve, reject) => held.set(id, { resolve, reject })); },
    release: theme => log.push(`release ${theme.of}`),
  });
  const finish = async id => { held.get(id).resolve({ of: id }); await settle(); };
  const fail = async id => { held.get(id).reject(new Error('not an archive')); await settle(); };
  return { previews, log, finish, fail, shown: () => [...previews.getSnapshot()].map(([id, theme]) => [id, theme?.of ?? null]) };
}

test('theme archives are read one at a time, and closing lets go of every one', async () => {
  const { previews, log, finish, shown } = previewsWithHeldReads();
  previews.show(['a', 'b']);
  await settle();
  assert.deepEqual(log, ['read a']);
  await finish('a');
  assert.deepEqual(log, ['read a', 'read b']);
  await finish('b');
  assert.deepEqual(shown(), [['a', 'a'], ['b', 'b']]);
  previews.show([]);
  assert.deepEqual(shown(), []);
  assert.deepEqual(log.slice(2), ['release a', 'release b']);
});

test('a read that ends after closing is let go, and nothing more is read', async () => {
  const { previews, log, finish, shown } = previewsWithHeldReads();
  previews.show(['a', 'b']);
  previews.show([]);
  await finish('a');
  assert.deepEqual(log, ['read a', 'release a']);
  assert.deepEqual(shown(), []);
});

test('a deleted theme alone is let go; applying or adding one reads only what is new', async () => {
  const { previews, log, finish, shown } = previewsWithHeldReads();
  previews.show(['a', 'b']);
  await finish('a');
  await finish('b');
  log.length = 0;
  previews.show(['a', 'b']);
  previews.show(['b', 'c']);
  await finish('c');
  assert.deepEqual(log, ['release a', 'read c']);
  assert.deepEqual(shown(), [['b', 'b'], ['c', 'c']]);
});

test('a theme that cannot be read is marked so and the next one is still read', async () => {
  const { previews, log, finish, fail, shown } = previewsWithHeldReads();
  previews.show(['broken', 'b']);
  await fail('broken');
  await finish('b');
  assert.deepEqual(shown(), [['broken', null], ['b', 'b']]);
  previews.show([]);
  assert.deepEqual(log, ['read broken', 'read b', 'release b']);
});

test('closing and opening again during a read keeps that read', async () => {
  const { previews, log, finish, shown } = previewsWithHeldReads();
  previews.show(['a']);
  previews.show([]);
  previews.show(['a']);
  await finish('a');
  assert.deepEqual(log, ['read a']);
  assert.deepEqual(shown(), [['a', 'a']]);
});
