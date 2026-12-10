import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { LAUNCHPAD_ARGB } from './colors';
import { LedRunner } from './LedRunner';
import { ManualClock, parseWithLeds, playInWorker, recordingListener } from './testUtils';

const RED = LAUNCHPAD_ARGB[5];

describe('LedRunner', () => {
  let clock: ManualClock;

  beforeEach(() => {
    clock = new ManualClock();
    clock.install();
  });

  afterEach(() => {
    clock.uninstall();
  });

  async function startRunner(leds: Record<string, string>) {
    const pack = await parseWithLeds(leds);
    const { listener, outputs } = recordingListener();
    let chain = 0;
    const chainChanges: number[] = [];
    const runner = new LedRunner(pack, listener, () => chain, (c) => {
      chainChanges.push(c);
      chain = c;
    });
    runner.launch();
    return {
      runner,
      /** The next tick adopts the animation and plays every step due since the press. */
      press: (x: number, y: number) => {
        runner.eventOn(x, y);
        clock.tick(4);
        clock.tick(4);
      },
      outputs,
      chainChanges,
      setChain: (c: number) => { chain = c; },
    };
  }

  test('plays an animation once and outputs nothing after it ends', async () => {
    const { outputs, press } = await startRunner({ '1 1 1': 'o 1 1 a 5\nd 10\nf 1 1' });

    press(0, 0);
    assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5]]);

    clock.tick(10);
    assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5], ['padOff', 0, 0]]);

    for (let i = 0; i < 20; i++) clock.tick(4);
    assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5], ['padOff', 0, 0]]);
  });

  test('clearing an input cancels queued lights even while suspended', async () => {
    const { runner, outputs } = await startRunner({ '1 1 1': 'd 100\no 1 2 a 5\no * 2 a 5' });
    runner.setSuspended(true);
    runner.eventOn(0, 0, undefined, 'autoplay');
    runner.clearInput('autoplay');
    clock.tick(1000);
    runner.setSuspended(false);
    clock.tick(1000);
    assert.deepEqual(outputs, []);
  });

  test('clearing the previous input preserves lights replaced by a player on the same origin', async () => {
    const { runner, outputs, setChain } = await startRunner({ '1 1 1 0': 'o 1 2 a 5\no * 2 a 5\nd 1000' });
    runner.eventOn(0, 0, undefined, 'autoplay');
    clock.tick(4);
    runner.eventOn(0, 0, undefined, 'finger');
    clock.tick(4);
    const before = outputs.length;
    setChain(1);
    runner.clearInput('autoplay');
    assert.equal(outputs.length, before);
    clock.tick(1000);
    assert.deepEqual(outputs.slice(before), [['padOn', 0, 1, RED, 5], ['chainOn', 1, RED, 5]]);
    runner.clearInput('finger');
    assert.deepEqual(outputs.slice(-2), [['padOff', 0, 1], ['chainOff', 1]]);
    const cleared = outputs.length;
    clock.tick(1000);
    assert.equal(outputs.length, cleared);
  });

  test('plays every repeat of an animation whose pass takes time', async () => {
    const { outputs, press } = await startRunner({ '1 1 1 3': 'o 1 1 a 5\nd 10\nf 1 1\nd 10' });

    press(0, 0);
    for (let i = 0; i < 20; i++) clock.tick(4);
    const pass = [['padOn', 0, 0, RED, 5], ['padOff', 0, 0]];
    assert.deepEqual(outputs, [...pass, ...pass, ...pass]);
  });

  test('plays every repeat of an animation whose pass takes time when one late tick covers them all', async () => {
    const { outputs, press } = await startRunner({ '1 1 1 3': 'o 1 1 a 5\nd 10\nf 1 1\nd 10' });

    press(0, 0);
    clock.tick(100);
    const pass = [['padOn', 0, 0, RED, 5], ['padOff', 0, 0]];
    assert.deepEqual(outputs, [...pass, ...pass, ...pass]);
  });

  test('skips pad events outside the grid and keeps playing the rest', async () => {
    const { outputs, press } = await startRunner({
      '1 1 1': 'o 3 1 a 5\no 1 3 a 5\no 1 0 a 5\no -1 1 a 5\no 9 9 a 5\no 1 1 a 5\nd 10\nf 3 1\nf 1 0\nf 1 1',
    });

    press(0, 0);
    clock.tick(10);
    assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5], ['padOff', 0, 0]]);
  });

  test('zero columns light round buttons and invalid zero coordinates stay dark', async () => {
    const { outputs, press } = await startRunner({
      '1 1 1': 'on 0 1 a 5\no 0 32 a 5\no 8 0 a 5\no 0 0 a 5\no 0 37 a 5\nd 40\noff 0 1\nf 0 32\nf 8 0\nf 0 0\nf 0 37',
    });
    press(0, 0);
    assert.deepEqual(outputs, [['chainOn', 0, RED, 5], ['chainOn', 31, RED, 5]]);
    clock.tick(40);
    assert.deepEqual(outputs, [
      ['chainOn', 0, RED, 5], ['chainOn', 31, RED, 5], ['chainOff', 0], ['chainOff', 31],
    ]);
  });

  test('turns a looping animation off on release and stays dark', async () => {
    const { runner, outputs, press } = await startRunner({ '1 1 1 0': 'o 1 1 a 5\nd 10\nf 1 1\nd 10' });

    press(0, 0);
    runner.eventOff(0, 0);
    clock.tick(4);
    assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5], ['padOff', 0, 0]]);

    for (let i = 0; i < 20; i++) clock.tick(4);
    assert.equal(outputs.length, 2);
  });

  for (const change of ['selection', 'script'] as const) {
    test(`release ends endless pad and round lights after a ${change} chain change`, async () => {
      const { runner, outputs, press, setChain } = await startRunner({
        '1 1 1 0': `o 1 2 a 5\no * 2 a 5\n${change === 'script' ? 'c 2\n' : ''}d 1000`,
      });
      press(0, 0);
      if (change === 'selection') setChain(1);
      runner.eventOff(0, 0);
      clock.tick(4);
      assert.deepEqual(outputs, [
        ['padOn', 0, 1, RED, 5], ['chainOn', 1, RED, 5],
        ['padOff', 0, 1], ['chainOff', 1],
      ]);
      clock.tick(2000);
      assert.equal(outputs.length, 4, 'released animation must not relight');
    });
  }

  describe('an endless animation that outruns one tick', () => {
    // Two passes of this strobe fit in one 4 ms tick, more than the per-tick budget allows.
    const STROBE = { '1 1 1 0': 'f 1 1\nd 1\no 1 1 a 5\nd 1' };

    test('keeps playing in order and goes dark on release', async () => {
      const { runner, outputs, press } = await startRunner(STROBE);

      press(0, 0);
      for (let i = 0; i < 50; i++) clock.tick(4);
      runner.eventOff(0, 0);
      clock.tick(4);

      assert.ok(outputs.length > 20, `strobe played ${outputs.length} changes in 200 ms`);
      outputs.forEach((output, i) => assert.equal(output[0], i % 2 === 0 ? 'padOn' : 'padOff', `change ${i}`));
      assert.equal(outputs.at(-1)?.[0], 'padOff');
    });

    test('goes dark on stop', async () => {
      const { runner, outputs, press } = await startRunner(STROBE);

      press(0, 0);
      for (let i = 0; i < 50; i++) clock.tick(4);
      runner.stop();

      assert.equal(outputs.at(-1)?.[0], 'padOff');
    });

    test('keeps playing across a chain switch and goes dark on release back on its chain', async () => {
      const { runner, outputs, press, setChain } = await startRunner(STROBE);

      press(0, 0);
      setChain(1);
      for (let i = 0; i < 50; i++) clock.tick(4);
      const played = outputs.length;
      for (let i = 0; i < 10; i++) clock.tick(4);
      setChain(0);
      runner.eventOff(0, 0);
      clock.tick(4);

      assert.ok(outputs.length > played, 'strobe froze after the chain switch');
      assert.equal(outputs.at(-1)?.[0], 'padOff');
    });
  });

  // A background tab throttles setTimeout to about once a second, so one tick sees a long backlog.
  test('a looping animation survives a late tick without replaying the backlog and goes dark on release', async () => {
    const { runner, outputs, press } = await startRunner({ '1 1 1 0': 'o 1 1 a 5\nd 10\nf 1 1\nd 10' });

    press(0, 0);
    const beforeStall = outputs.length;
    clock.tick(1000);
    assert.ok(outputs.length - beforeStall <= 5, `the late tick replayed ${outputs.length - beforeStall} changes`);

    const afterStall = outputs.length;
    for (let i = 0; i < 20; i++) clock.tick(4);
    assert.ok(outputs.length > afterStall, 'the loop stopped after the late tick');

    runner.eventOff(0, 0);
    clock.tick(4);
    assert.equal(outputs.at(-1)?.[0], 'padOff');
  });

  test('stop turns lit LEDs off and schedules no further tick', async () => {
    const { runner, outputs, press } = await startRunner({ '1 1 1 0': 'o 1 1 a 5\no * 2 a 5\nd 1000' });

    press(0, 0);
    runner.stop();

    assert.deepEqual(outputs, [
      ['padOn', 0, 0, RED, 5],
      ['chainOn', 1, RED, 5],
      ['padOff', 0, 0],
      ['chainOff', 1],
    ]);
    assert.equal(clock.scheduled, false);
  });

  test('a press while stopped is dropped, and a press after launch plays again', async () => {
    const { runner, outputs, press } = await startRunner({ '1 1 1': 'o 1 1 a 5\nd 10\nf 1 1' });

    runner.stop();
    runner.eventOn(0, 0);
    runner.launch();
    for (let i = 0; i < 5; i++) clock.tick(4);
    assert.deepEqual(outputs, []);

    press(0, 0);
    assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5]]);
  });

  test('an empty keyLed file outputs nothing and does not stall the loop', async () => {
    const { outputs, press } = await startRunner({ '1 1 1': '' });

    press(0, 0);
    clock.tick(4);

    assert.deepEqual(outputs, []);
    assert.equal(clock.scheduled, true);
  });

  // A tick that never returns freezes the page and this process with it, so the tests below run in a worker
  // that is terminated after a deadline.
  describe('endless animations that never push time forward', () => {
    test('an empty endless keyLed file does not hang a tick', async () => {
      assert.deepEqual(await playInWorker({ '1 1 1 0': '' }), []);
    });

    test('an endless keyLed file without delays does not hang a tick', async () => {
      const outputs = await playInWorker({ '1 1 1 0': 'o 1 1 a 5\nf 1 1' });
      assert.ok(outputs.length > 0);
    });
  });

  describe('repeated animations whose pass takes no time', () => {
    test('a keyLed file repeated 2147483647 times without delays does not hang a tick and ends dark', async () => {
      assert.deepEqual(await playInWorker({ '1 1 1 2147483647': 'o 1 1 a 5\nf 1 1' }), [['padOn', 0, 0, RED, 5], ['padOff', 0, 0]]);
    });

    test('a keyLed file repeated 2147483647 times with only zero delays ends lit when its pass ends lit', async () => {
      assert.deepEqual(await playInWorker({ '1 1 1 2147483647': 'f 1 1\nd 0\no 1 1 a 5' }), [['padOn', 0, 0, RED, 5]]);
    });

    test('a keyLed file repeated 2147483647 times whose delays go back in time does not hang a tick', async () => {
      assert.deepEqual(await playInWorker({ '1 1 1 2147483647': 'o 1 1 a 5\nd -1' }), [['padOn', 0, 0, RED, 5]]);
    });

    test('a keyLed file repeated 2147483647 times whose delays sum to zero ends after its first pass from the press time', async () => {
      assert.deepEqual(await playInWorker({ '1 1 1 2147483647': 'o 1 1 a 5\nd 4\nf 1 1\nd -4' }), [
        ['padOn', 0, 0, RED, 5], ['padOff', 0, 0],
      ]);
    });
  });

  describe('chain switching', () => {
    test('a chain event in an animation switches the chain', async () => {
      const { press, chainChanges } = await startRunner({ '1 1 1': 'c 2' });

      press(0, 0);

      assert.deepEqual(chainChanges, [1]);
    });

    test('a light-only press keeps the chain, even when its chain event comes later', async () => {
      const { runner, chainChanges, outputs } = await startRunner({ '1 1 1': 'o 1 1 a 5\nc 2\nd 100\nc 2' });

      runner.eventOn(0, 0, undefined, '', { lightOnly: true });
      clock.tick(4);
      clock.tick(4);
      clock.tick(200);

      assert.deepEqual(chainChanges, []);
      assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5]]);
    });

    test('a light-only press leaves the pad on its next animation, as its sound is left on its next sound', async () => {
      const { runner, press, outputs } = await startRunner({
        '1 1 1 1 a': 'o 1 1 a 5\nd 10\nf 1 1',
        '1 1 1 1 b': 'o 2 2 a 5\nd 10\nf 2 2',
      });

      runner.eventOn(0, 0, undefined, '', { lightOnly: true });
      clock.tick(4);
      clock.tick(4);
      clock.tick(20);
      outputs.length = 0;

      press(0, 0);
      clock.tick(20);
      press(0, 0);
      clock.tick(20);

      assert.deepEqual(outputs, [['padOn', 0, 0, RED, 5], ['padOff', 0, 0], ['padOn', 1, 1, RED, 5], ['padOff', 1, 1]]);
    });

    test('a pad plays the animation of the current chain', async () => {
      const { press, outputs, setChain } = await startRunner({
        '1 1 1': 'o 1 1 a 5',
        '2 1 1': 'o 2 2 a 5',
      });

      setChain(1);
      press(0, 0);

      assert.deepEqual(outputs, [['padOn', 1, 1, RED, 5]]);
    });
  });
});
