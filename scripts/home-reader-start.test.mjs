import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmHomeReaderStart } from '../e2e/home-reader-start.ts';

function reader(initial, { name = 'Skip to content', missed = 0, outside = false } = {}) {
  let time = 0;
  let item = initial;
  const calls = { focus: 0, captures: [], clicks: 0 };
  const page = {
    locator(selector) {
      assert.equal(selector, 'a[href="#main-content"]');
      return {
        async focus({ timeout }) { assert.ok(timeout > 0 && timeout <= 15_000); calls.focus++; },
        async click() { calls.clicks++; throw new Error('The start link must not be activated'); },
      };
    },
  };
  const options = {
    timeout: 15_000,
    now: () => time,
    wait: async ms => { time += ms; },
    async capture(remaining) {
      assert.equal(calls.focus, calls.captures.length + 1, 'focus alone cannot prove the reader cursor');
      calls.captures.push(remaining);
      if (!outside && calls.captures.length > missed) item = `${name} link`;
      return item;
    },
  };
  return { page, options, calls, name };
}

for (const initial of ['No app needed · choose a pack next', 'group', 'App Store link', 'Home web content']) {
  test(`confirms the start link after resetting a cursor initially on ${initial}`, async () => {
    const { page, options, calls, name } = reader(initial);
    const result = await confirmHomeReaderStart(page, name, options);
    assert.equal(result.status, 'entered');
    assert.deepEqual(result.observations.map(o => o.item), ['Skip to content link']);
    assert.equal(calls.focus, 1);
    assert.deepEqual(calls.captures, [15_000]);
    assert.equal(calls.clicks, 0);
  });
}

test('a missed synchronization is observed, then confirmed within the same state deadline', async () => {
  const { page, options, calls, name } = reader('group', { missed: 1 });
  const result = await confirmHomeReaderStart(page, name, options);
  assert.deepEqual(result.observations.map(o => o.item), ['group', 'Skip to content link']);
  assert.deepEqual(calls.captures, [15_000, 14_750]);
});

test('the Korean start link is confirmed by its localized name and link role', async () => {
  const { page, options, name } = reader('group', { name: '본문으로 건너뛰기' });
  const result = await confirmHomeReaderStart(page, name, options);
  assert.deepEqual(result.observations.map(o => o.item), ['본문으로 건너뛰기 link']);
});

for (const initial of ['group', 'App Store link', 'Skip to content navigation']) {
  test(`a cursor remaining on ${initial} fails before the walk and retains its evidence`, async () => {
    const { page, options, calls, name } = reader(initial, { outside: true });
    let walked = false;
    await assert.rejects(async () => {
      await confirmHomeReaderStart(page, name, options);
      walked = true;
    }, error => {
      assert.equal(error.record.status, 'failed');
      assert.equal(error.record.elapsedMs, 15_000);
      assert.ok(error.record.observations.every(o => o.item === initial));
      return true;
    });
    assert.equal(walked, false);
    assert.equal(calls.captures.at(-1), 250);
  });
}

test('a native cursor command failure is preserved and prevents the walk', async () => {
  const { page, options, name } = reader('group');
  const failure = new Error('native synchronization failed');
  options.capture = async () => { throw failure; };
  await assert.rejects(confirmHomeReaderStart(page, name, options), error => error.cause === failure);
});
