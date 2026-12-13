import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmHomeReaderStart } from '../e2e/home-reader-start.ts';

// DOM focus deliberately has no effect. Only reader commands can move this cursor.
function reader(initial, { name = 'Skip to content', top = [`${name} link`], stuck = false, fail, cost = {} } = {}) {
  let time = 0;
  let item = initial;
  let index = -1;
  const calls = [];
  const options = {
    timeout: 15_000,
    now: () => time,
    wait: async ms => { time += ms; },
    async move(remaining, command) {
      assert.ok(remaining > 0 && remaining <= 15_000);
      calls.push({ command, remaining });
      time += cost[command] ?? 0;
      if (fail === command) throw new Error(`native ${command} failed`);
      if (!stuck) {
        if (command === 'top') index = 0;
        else if (command === 'interact' && /(?:navigation|group|web content)$/.test(item)) index++;
        else if (command === 'next') index++;
        // 'focus' leaves the cursor in place, just as on Chromium in the hosted failure.
        if (index >= 0) item = top[index] ?? 'end of page';
      }
      return item;
    },
  };
  return { options, calls, name };
}

for (const initial of ['No app needed · choose a pack next', 'group', 'Open web player link', 'Home web content']) {
  test(`moves the reader itself from ${initial} to the first link`, async () => {
    const { options, calls, name } = reader(initial);
    const result = await confirmHomeReaderStart(name, options);
    assert.equal(result.status, 'entered');
    assert.deepEqual(result.observations.map(o => o.item), ['Skip to content link']);
    assert.deepEqual(calls, [{ command: 'top', remaining: 15_000 }]);
  });
}

for (const name of ['Skip to content', '본문으로 건너뛰기']) {
  test(`enters the parent navigation to confirm ${name} as a link`, async () => {
    const { options, calls } = reader('Open web player link', { name, top: [`${name} navigation`, `${name} link`] });
    const result = await confirmHomeReaderStart(name, options);
    assert.equal(result.status, 'entered');
    assert.deepEqual(result.observations.map(o => o.item), [`${name} navigation`, `${name} link`]);
    assert.deepEqual(calls.map(c => c.command), ['top', 'interact']);
    assert.deepEqual(calls.map(c => c.remaining), [15_000, 14_750]);
  });
}

test('enters web content and a nested group without resetting to their parent', async () => {
  const { options, calls, name } = reader('group', { top: ['Home web content', 'group', 'Skip to content link'] });
  const result = await confirmHomeReaderStart(name, options);
  assert.equal(result.status, 'entered');
  assert.deepEqual(calls.map(c => c.command), ['top', 'interact', 'interact']);
});

test('steps forward from a page-top text item to confirm the first link', async () => {
  const { options, calls, name } = reader('group', { top: ['Home', 'Skip to content link'] });
  const result = await confirmHomeReaderStart(name, options);
  assert.equal(result.status, 'entered');
  assert.deepEqual(calls.map(c => c.command), ['top', 'next']);
});

for (const initial of ['group', 'Open web player link', 'Skip to content navigation']) {
  test(`a reader remaining on ${initial} fails before walking and retains its evidence`, async () => {
    const { options, calls, name } = reader(initial, { stuck: true });
    let walked = false;
    await assert.rejects(async () => {
      await confirmHomeReaderStart(name, options);
      walked = true;
    }, error => {
      assert.equal(error.record.status, 'failed');
      assert.equal(error.record.elapsedMs, 15_000);
      assert.ok(error.record.observations.every(o => o.item === initial));
      return true;
    });
    assert.equal(walked, false);
    assert.equal(calls.at(-1).remaining, 250);
  });
}

for (const command of ['top', 'interact', 'next']) {
  test(`a native ${command} failure is preserved and prevents the walk`, async () => {
    const top = command === 'interact' ? ['Skip to content navigation'] : ['Home'];
    const { options, name } = reader('group', { fail: command, top });
    await assert.rejects(confirmHomeReaderStart(name, options), error => {
      assert.equal(error.record.status, 'failed');
      assert.equal(error.cause.message, `native ${command} failed`);
      return true;
    });
  });
}

for (const top of [
  ['Skip to content navigation', 'Skip to content link'],
  ['Home web content', 'group', 'Skip to content link'],
  ['Home web content', 'Home', 'Skip to content link'],
]) {
  test(`one historical slow move still leaves room for ${top.length} cursor reads`, async () => {
    const { options, calls, name } = reader('Open web player link', {
      top, cost: { top: 8_608, interact: 500, next: 500 },
    });
    const result = await confirmHomeReaderStart(name, options);
    assert.equal(result.status, 'entered');
    assert.ok(result.elapsedMs <= 10_108);
    assert.deepEqual(result.moves.map(m => m.command), calls.map(c => c.command));
    assert.deepEqual(result.moves.map(m => m.durationMs), [8_608, ...top.slice(1).map(() => 500)]);
  });
}

for (const absent of ['missing value', '', '  ']) {
  for (const name of ['Skip to content', '본문으로 건너뛰기']) {
    test(`reads the cursor again after ${JSON.stringify(absent)} instead of skipping ${name}`, async t => {
      let time = 0;
      let position = 'navigation';
      let pending = 2;
      const calls = [];
      const result = await confirmHomeReaderStart(name, {
        timeout: 15_000, now: () => time, wait: async ms => { time += ms; },
        async move(remaining, command) {
          assert.ok(remaining > 0 && remaining <= 15_000);
          calls.push(command);
          if (command === 'top') { position = 'navigation'; return `${name} navigation`; }
          if (command === 'interact' && position === 'navigation') position = 'first';
          // The first native cursor read is absent after entering the skip navigation in the
          // hosted trace. Sending Next then reaches its second link, not the first one.
          else if (command === 'next') position = position === 'first' ? 'second' : 'main-navigation';
          else if (command === 'interact') position = 'main-link';
          if (position === 'first') return pending-- > 0 ? absent : `${name} link`;
          return position === 'second' ? 'Go to navigation link'
            : position === 'main-navigation' ? 'Main navigation navigation' : 'UniPad link';
        },
      });
      assert.equal(result.status, 'entered');
      assert.deepEqual(calls, ['top', 'interact', 'read', 'read']);
      assert.deepEqual(result.observations.map(o => o.item), [`${name} navigation`, absent, absent, `${name} link`]);
      t.diagnostic(`cursor unavailable twice: ${calls.join(' -> ')}; entered in ${result.elapsedMs} ms`);
    });
  }
}

test('a cursor that stays unavailable fails at the original deadline without another key command', async () => {
  let time = 0;
  const calls = [];
  await assert.rejects(confirmHomeReaderStart('Skip to content', {
    timeout: 15_000, now: () => time, wait: async ms => { time += ms; },
    async move(_remaining, command) {
      calls.push(command);
      return command === 'top' ? 'Skip to content navigation' : 'missing value';
    },
  }), error => {
    assert.equal(error.record.elapsedMs, 15_000);
    assert.equal(error.record.status, 'failed');
    assert.equal(error.record.observations.length, 60);
    return true;
  });
  assert.deepEqual(calls.slice(0, 2), ['top', 'interact']);
  assert.ok(calls.slice(2).every(c => c === 'read'));
});
