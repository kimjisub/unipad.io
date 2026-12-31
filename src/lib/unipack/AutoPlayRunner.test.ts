import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { AutoPlayRunner } from './AutoPlayRunner';
import { parseUniPack } from './parser';
import { NO_WORMHOLE, UniPackData } from './types';
import { INFO_2X2_2CHAIN, ManualClock, SILENT_WAV, packZip } from './testUtils';

type Mode = 'autoPlay' | 'guidePlay' | 'stepPractice';

/**
 * Runs a pack's autoPlay in one of the play screen's modes with a player who presses every guided
 * pad and every guided chain button the pack has. Chain changes are clamped like the engine's
 * setChain, and a pressed pad's wormhole moves the chain 100 ms later like SoundEngine.soundOn.
 */
function play(pack: UniPackData, mode: Mode, clock: ManualClock, maxTicks = 2000) {
  let chain = 0;
  let ended = false;
  const guidedChains: number[] = [];
  const pending: (() => void)[] = [];
  const later: { at: number; run: () => void }[] = [];
  const setChain = (c: number) => { chain = Math.max(0, Math.min(c, pack.info.chain - 1)); };
  const touch = (x: number, y: number) => {
    const sound = pack.soundTable[chain]?.[x]?.[y]?.[0];
    if (sound && sound.wormhole !== NO_WORMHOLE) later.push({ at: clock.now + 100, run: () => setChain(sound.wormhole) });
  };

  const runner = new AutoPlayRunner(pack, {
    onStart: () => {},
    onPadTouchOn: touch,
    onPadTouchOff: () => {},
    onChainChange: setChain,
    onGuidePadOn: (x, y) => pending.push(() => {
      if (mode === 'stepPractice') runner.stepPadPressed(x, y);
      touch(x, y);
    }),
    onGuidePadOff: () => {},
    onGuideLedUpdate: () => {},
    onGuideChainOn: (c) => {
      guidedChains.push(c);
      if (c >= 0 && c < pack.info.chain) pending.push(() => setChain(c));
    },
    onRemoveGuide: () => {},
    onProgressUpdate: () => {},
    onEnd: () => { ended = true; },
  }, () => chain, setChain, () => {}, () => {});

  runner.practiceGuide = mode !== 'autoPlay';
  runner.stepMode = mode === 'stepPractice';
  runner.playmode = mode !== 'stepPractice';
  runner.launch();
  for (let i = 0; i < maxTicks && !ended; i++) {
    clock.tick(5);
    for (const action of pending.splice(0)) action();
    for (const due of later.filter((l) => l.at <= clock.now)) {
      later.splice(later.indexOf(due), 1);
      due.run();
    }
  }
  return { ended, chain, guidedChains };
}

describe('AutoPlayRunner', () => {
  let clock: ManualClock;

  beforeEach(() => {
    clock = new ManualClock();
    clock.install();
  });

  afterEach(() => {
    clock.uninstall();
  });

  for (const gap of [0, 1, 2, 3]) for (const trailing of [false, true]) test(`first guide on another chain is visible at the deadline boundary gap=${gap}, trailing=${trailing}`, async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n2 1 2 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: `d 1000\non 1 1\nc 2\nd ${gap}\non 1 2${trailing ? '\nd 500\non 1 1' : ''}`,
    }));
    let chain = 0, ended = 0;
    const screen = new Set<string>(), targets: number[] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() { ended++; }, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideLedUpdate() {}, onGuideChainOn() {},
      onGuidePadOn(x, y, target) { screen.add(`${x},${y}`); targets.push(target); },
      onGuidePadOff(x, y) { screen.delete(`${x},${y}`); }, onRemoveGuide() { screen.clear(); },
    }, () => chain, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.launch(); clock.tick(1); clock.tick(199); clock.tick(800); clock.tick(1); clock.tick(300);
    chain = 1; clock.tick(1); clock.tick(1);
    assert.equal(screen.has('0,1'), true, 'the first cue must survive its enabling tick');
    assert.equal(ended, 0);
    // Choosing at 2302 resumes the song 800 ms before the next note, whichever tick first saw it.
    const deadline = 2302 + 800;
    clock.tick(deadline - 1 - clock.now);
    assert.equal(screen.has('0,1'), true, 'the cue remains visible until its deadline');
    clock.tick(1);
    assert.equal(screen.has('0,1'), false);
    if (trailing) assert.equal(targets.at(-1), deadline + 500, 'the following input keeps its written gap');
    else assert.equal(ended, 1);
    runner.stop();
  });

  for (const late of [false, true]) test(`guide retains a final cross-chain note until it can be displayed, late=${late}`, async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n2 1 2 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'd 1000\non 1 1\nc 2\non 1 2',
    }));
    let chain = 0, ended = 0;
    const screen = new Set<string>(), chains: number[] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() { ended++; }, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideLedUpdate() {},
      onGuideChainOn(c) { chains.push(c); }, onGuidePadOn(x, y) { screen.add(`${x},${y}`); },
      onGuidePadOff(x, y) { screen.delete(`${x},${y}`); }, onRemoveGuide() { screen.clear(); },
    }, () => chain, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.launch(); clock.tick(1);
    if (late) clock.tick(1200);
    else { clock.tick(199); clock.tick(800); }
    assert.equal(ended, 0, 'an unshown final note still belongs to the song');
    clock.tick(50); clock.tick(1);
    assert.deepEqual(chains, [1]); assert.equal(runner.active, true);
    chain = 1; clock.tick(1); clock.tick(1);
    assert.deepEqual([...screen], ['0,1'], 'the final note needs an observable guide after choosing its chain');
    assert.equal(ended, 0);
    // The final note keeps the usual 800 ms lead from the choice a tick ago, even when a late
    // tick first saw it only once it was due.
    clock.tick(798); assert.equal(ended, 0);
    clock.tick(1); assert.equal(ended, 1);
    runner.stop();
  });

  for (const gap of [1, 40]) for (const guide of [false, true]) {
    test(`leaving a rewound step on another chain preserves a performed later member, gap=${gap}, guide=${guide}`, async () => {
      const pack = await parseUniPack(await packZip({
        info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n1 1 2 a.wav\n2 1 2 a.wav', 'sounds/a.wav': SILENT_WAV,
        autoPlay: `on 1 1\nd ${gap}\non 1 2\nd ${100 - gap}\nc 2\nd 100\non 1 2\nd 1000`,
      }));
      let chain = 0;
      const shown: string[] = [], notes: string[] = [];
      const runner = new AutoPlayRunner(pack, {
        onStart() {}, onEnd() {}, onProgressUpdate() {}, onGuideChainOn() {}, onPadTouchOff() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {},
        onChainChange(c) { chain = c; }, onPadTouchOn(x, y) { notes.push(`${x},${y}`); },
        onGuidePadOn(x, y) { shown.push(`${x},${y}`); },
      }, () => chain, () => {}, () => {}, () => {});
      runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false; runner.launch(); clock.tick(1);
      runner.stepPadPressed(0, 1); clock.tick(1); chain = 1; clock.tick(100);
      shown.length = 0; runner.play(guide); clock.tick(1); chain = 0; clock.tick(1); clock.tick(1);
      assert.deepEqual(guide ? shown : notes, ['0,0'], 'the performed member stays consumed even beyond rewound progress');
      if (guide) {
        clock.tick(50); clock.tick(1); chain = 1; clock.tick(1); clock.tick(1);
        assert.equal(shown.at(-1), '0,1', 'a later input at the same coordinate on another chain is still owed');
      } else {
        clock.tick(200);
        assert.deepEqual(notes, ['0,0', '0,1']);
      }
      runner.stop();
    });
  }

  for (const [firstGap, secondGap] of [[40, 20], [20, 40], [49, 1], [0, 50]]) {
    for (const pressedY of [0, 1]) test(`chain return retains the authored step boundary ${firstGap}+${secondGap}, pressed=${pressedY}`, async () => {
      const pack = await parseUniPack(await packZip({
        info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
        autoPlay: `on 1 1\nd ${firstGap}\non 1 2\nd ${secondGap}\non 2 1\nd 1000`,
      }));
      let chain = 0;
      const screen = new Set<string>();
      const runner = new AutoPlayRunner(pack, {
        onStart() {}, onEnd() {}, onProgressUpdate() {}, onGuideChainOn() {}, onChainChange() {},
        onPadTouchOn() {}, onPadTouchOff() {}, onGuideLedUpdate() {},
        onGuidePadOn(x, y) { screen.add(`${x},${y}`); },
        onGuidePadOff(x, y) { screen.delete(`${x},${y}`); }, onRemoveGuide() { screen.clear(); },
      }, () => chain, () => {}, () => {}, () => {});
      runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false;
      runner.launch(); clock.tick(1);
      assert.deepEqual([...screen], ['0,0', '0,1']);
      runner.stepPadPressed(0, pressedY); clock.tick(1);
      chain = 1; clock.tick(1); clock.tick(300); chain = 0; clock.tick(1);
      assert.deepEqual([...screen], [`0,${1 - pressedY}`], 'the next group must stay beyond the original 50 ms boundary');
      runner.stepPadPressed(0, 1 - pressedY); clock.tick(1);
      assert.deepEqual([...screen], ['1,0']);
      runner.stop();
    });
  }

  test('guide keeps source-chain notes until their deadlines before requesting the next chain', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav 1 2\n1 1 2 a.wav\n2 2 1 a.wav',
      'sounds/a.wav': SILENT_WAV,
      autoPlay: 'd 1000\non 1 1\nd 1\ntouch 1 2\nd 199\ntouch 2 1\nd 1000',
    }));
    let chain = 0;
    const screen = new Set<string>();
    const chains: number[] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideLedUpdate() {},
      onGuideChainOn(c) { chains.push(c); }, onGuidePadOn(x, y) { screen.add(`${x},${y}`); },
      onGuidePadOff(x, y) { screen.delete(`${x},${y}`); }, onRemoveGuide() { screen.clear(); },
    }, () => chain, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.launch(); clock.tick(1); clock.tick(219);
    assert.deepEqual([...screen], ['0,0', '0,1']);
    clock.tick(180);
    assert.deepEqual([...screen], ['0,0', '0,1'], 'lookahead for a later chain must not discard current notes');
    assert.deepEqual(chains, []);
    clock.tick(600); assert.deepEqual([...screen], ['0,1']);
    clock.tick(1); clock.tick(1); assert.deepEqual(chains, [1]);
    chain = 1; clock.tick(1); clock.tick(1);
    assert.deepEqual([...screen], ['1,0']);
    runner.stop();
  });

  for (const pressedY of [0, 1]) for (const resume of [false, true]) {
    test(`step chain return preserves a performed group member y=${pressedY}, resume=${resume}`, async () => {
      const pack = await parseUniPack(await packZip({
        info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav 1 2\n1 1 2 a.wav\n2 2 1 a.wav',
        'sounds/a.wav': SILENT_WAV,
        autoPlay: 'on 1 1\noff 1 1\nd 1\non 1 2\noff 1 2\nd 199\non 2 1\nd 1000',
      }));
      let chain = 0;
      const screen = new Set<string>();
      const notes: string[] = [];
      const runner = new AutoPlayRunner(pack, {
        onStart() {}, onEnd() {}, onProgressUpdate() {}, onGuideChainOn() {},
        onChainChange(c) { chain = c; }, onPadTouchOff() {}, onGuideLedUpdate() {},
        onPadTouchOn(x, y) { notes.push(`${x},${y}`); },
        onGuidePadOn(x, y) { screen.add(`${x},${y}`); },
        onGuidePadOff(x, y) { screen.delete(`${x},${y}`); }, onRemoveGuide() { screen.clear(); },
      }, () => chain, () => {}, () => {}, () => {});
      runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false;
      runner.launch(); clock.tick(1);
      runner.stepPadPressed(0, pressedY); clock.tick(1);
      assert.deepEqual([...screen], [`0,${1 - pressedY}`]);
      // The first pad's manual wormhole can fire before the other chord member is played.
      clock.tick(99); chain = 1; clock.tick(1); clock.tick(300);
      chain = 0; clock.tick(1);
      assert.deepEqual([...screen], [`0,${1 - pressedY}`], 'only the unplayed member is guided again');
      if (resume) {
        runner.play(false); clock.tick(1); clock.tick(1); clock.tick(200);
        assert.deepEqual(notes, [`0,${1 - pressedY}`, '1,0'], 'timed playback must not repeat a performed member');
      } else {
        runner.stepPadPressed(0, 1 - pressedY); clock.tick(1);
        chain = 1; clock.tick(1);
        assert.deepEqual([...screen], ['1,0'], 'a completed group must not be rewound by the next chain change');
      }
      runner.stop();
    });
  }

  for (const pauseMs of [500, 1500]) for (const pressed of [false, true]) {
    test(`guide resume at song time ${pauseMs} preserves ${pressed ? 'the gap after a pressed note' : 'an unpressed note'}`, async () => {
      const pack = await parseUniPack(await packZip({
        info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n1 1 2 a.wav\n1 2 1 a.wav', 'sounds/a.wav': SILENT_WAV,
        autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 1000\no 2 1\nf 2 1\nd 1000\n',
      }));
      const guides: [number, number, number][] = [];
      const screen = new Set<string>();
      const sounds: number[] = [];
      const runner = new AutoPlayRunner(pack, {
        onStart() {}, onEnd() { screen.clear(); }, onProgressUpdate() {}, onChainChange() {}, onGuideChainOn() {},
        onPadTouchOn() { sounds.push(clock.now); }, onPadTouchOff() {},
        onGuidePadOn(x, y, at) { guides.push([x, y, at]); screen.add(`${x},${y}`); },
        onGuidePadOff(x, y) { screen.delete(`${x},${y}`); }, onGuideLedUpdate() {}, onRemoveGuide() { screen.clear(); },
      }, () => 0, () => {}, () => {}, () => {});
      runner.practiceGuide = true;
      const startedAt = clock.now;
      runner.launch();
      clock.tick(1);
      // Pause before servicing a late timer too: an overdue, unprocessed note is still owed.
      clock.now = startedAt + pauseMs;
      runner.pause(); runner.stepMode = true;
      clock.tick(0);
      assert.deepEqual([...screen], ['0,0']);
      if (pressed) { runner.stepPadPressed(0, 0); clock.tick(0); }
      clock.tick(2000);
      const resumedAt = clock.now;
      guides.length = 0;
      runner.play(true);
      clock.tick(0);
      if (pressed) {
        assert.ok(guides.every(([x, y]) => x !== 0 || y !== 0), 'a pressed note must stay consumed');
      } else {
        assert.equal(screen.has('0,0'), true, 'an overdue note must actually be visible, not just emit an on/off pair');
        if (pauseMs < 1000) assert.deepEqual(guides[0], [0, 0, resumedAt + 500]);
        else {
          clock.tick(50);
          assert.equal(screen.has('0,0'), false, 'the immediate overdue hint clears without moving the song clock');
        }
      }
      const secondAt = resumedAt + (pressed ? 1000 : 2000 - pauseMs);
      for (let i = 0; i < 30; i++) clock.tick(100);
      assert.ok(guides.some(([x, y, at]) => x === 0 && y === 1 && at === secondAt), 'the next note keeps its expected deadline');
      assert.ok(guides.some(([x, y, at]) => x === 1 && y === 0 && at === secondAt + 1000));
      assert.deepEqual(sounds, [], 'timed guidance never presses a sounding pad');
      clock.tick(2000);
      assert.equal(runner.active, false);
      assert.equal(screen.size, 0);
    });
  }

  for (const pressed of [false, true]) {
    test(`a delayed first guide tick preserves the frozen song time, pressed=${pressed}`, async () => {
      const pack = await parseUniPack(await packZip({
        info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
        autoPlay: 'd 1000\no 1 1\nf 1 1\nd 60\no 1 2\nf 1 2\nd 60\no 2 1\nf 2 1\nd 1000',
      }));
      const screen = new Map<string, number>();
      const leds = new Map<string, number>();
      const runner = new AutoPlayRunner(pack, {
        onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideChainOn() {},
        onGuidePadOn(x, y, at) { screen.set(`${x},${y}`, at); },
        onGuidePadOff(x, y) { screen.delete(`${x},${y}`); },
        onGuideLedUpdate(x, y, velocity) { leds.set(`${x},${y}`, velocity); }, onRemoveGuide() { screen.clear(); leds.clear(); },
      }, () => 0, () => {}, () => {}, () => {});
      runner.practiceGuide = true;
      runner.launch(); clock.tick(1); clock.tick(949);
      runner.pause(); runner.stepMode = true; clock.tick(0);
      if (pressed) runner.stepPadPressed(0, 0);
      clock.tick(1000);
      runner.play(true);
      clock.tick(200);
      const firstTickAt = clock.now;
      const remaining = pressed ? 60 : 110;
      assert.equal(screen.get('0,1'), firstTickAt + remaining, 'render time cannot consume the gap to the next unshown note');
      assert.equal(screen.get('1,0'), firstTickAt + remaining + 60, 'later notes keep their authored spacing');
      assert.ok(leds.get('0,1')! > 0, 'the next unshown guide reaches the device');
      if (pressed) assert.equal(screen.has('0,0'), false, 'the performed step stays consumed');
      clock.tick(remaining - 1);
      assert.equal(screen.has('0,1'), true);
      clock.tick(1);
      assert.equal(screen.has('0,1'), false);
      assert.equal(screen.has('1,0'), true);
      runner.stop();
    });
  }

  test('pausing before a late tick still displays overdue notes beyond the shown step group', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'd 1000\no 1 1\nf 1 1\nd 60\no 1 2\nf 1 2\nd 60\no 2 1\nf 2 1\nd 1000',
    }));
    const screen = new Map<string, number>();
    const leds = new Map<string, number>();
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideChainOn() {},
      onGuidePadOn(x, y, at) { screen.set(`${x},${y}`, at); },
      onGuidePadOff(x, y) { screen.delete(`${x},${y}`); },
      onGuideLedUpdate(x, y, velocity) { leds.set(`${x},${y}`, velocity); }, onRemoveGuide() { screen.clear(); leds.clear(); },
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true;
    runner.launch(); clock.tick(1);
    clock.now += 1099;
    runner.pause(); runner.stepMode = true; clock.tick(0);
    assert.deepEqual([...screen.keys()], ['0,0'], 'only the first group was offered while paused');
    clock.tick(1000);
    runner.play(true); clock.tick(200);
    const firstTickAt = clock.now;
    assert.deepEqual([...screen], [['0,0', firstTickAt + 50], ['0,1', firstTickAt + 50], ['1,0', firstTickAt + 20]]);
    assert.equal(leds.get('0,0'), 21);
    assert.equal(leds.get('0,1'), 21, 'an overdue unshown note lights hardware immediately');
    clock.tick(20);
    assert.equal(screen.has('1,0'), false, 'a future note retains its authored deadline');
    clock.tick(29);
    assert.equal(screen.has('0,1'), true);
    clock.tick(1);
    assert.equal(screen.size, 0);
    assert.equal(leds.get('0,1'), 0);
    runner.stop();
  });

  test('an overdue restored hint lights hardware immediately between brightness updates', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000',
    }));
    const leds: [number, number][] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideChainOn() {},
      onGuidePadOn() {}, onGuidePadOff() {}, onRemoveGuide() {},
      onGuideLedUpdate(_x, _y, velocity) { leds.push([clock.now, velocity]); },
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true;
    runner.launch();
    clock.tick(1); clock.tick(998);
    clock.now += 2;
    runner.pause(); runner.stepMode = true; clock.tick(0);
    leds.length = 0;
    const resumedAt = clock.now;
    runner.play(true); clock.tick(0);
    assert.deepEqual(leds.filter(([, velocity]) => velocity > 0), [[resumedAt, 21]]);
    // A delayed next tick must not turn this into an off-only hardware hint.
    clock.tick(50);
    assert.deepEqual(leds.at(-1), [resumedAt + 50, 0]);
    runner.stop();
  });

  test('resuming a timed guide redraws it after clearing the paused screen', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay: 'd 1000\no 1 1\nf 1 1\nd 10000',
    }));
    const screen = new Map<string, number>();
    const leds = new Map<string, number>();
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideChainOn() {},
      onGuidePadOn: (x, y, at) => { screen.set(`${x},${y}`, at); },
      onGuidePadOff: (x, y) => { screen.delete(`${x},${y}`); },
      onGuideLedUpdate: (x, y, velocity) => { leds.set(`${x},${y}`, velocity); },
      onRemoveGuide: () => { screen.clear(); },
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true;
    const noteAt = performance.now() + 1000;
    runner.launch();
    clock.tick(1); clock.tick(200);
    assert.equal(screen.get('0,0'), noteAt);
    runner.pause();
    screen.clear();
    clock.tick(2000);
    runner.play();
    clock.tick(1);
    assert.equal(screen.get('0,0'), noteAt + 2000, 'screen and hardware retain the same shifted deadline');
    assert.ok(leds.get('0,0')! > 0);
    clock.tick(797);
    assert.equal(screen.get('0,0'), noteAt + 2000);
    clock.tick(1);
    assert.equal(screen.has('0,0'), false);
    assert.equal(leds.get('0,0'), 0);
    runner.stop();
  });

  test('a guide launched after auto-mapping replaced the script follows the new script', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n1 2 2 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay: 'o 1 1\nd 1000',
    }));
    const mapped = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n1 2 2 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay: 'd 500\no 2 2\nd 1000',
    }));
    const guides: [string, number][] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideChainOn() {},
      onGuidePadOn: (x, y, at) => { guides.push([`${x},${y}`, at]); },
      onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {},
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true;
    runner.launch();
    clock.tick(1);
    assert.deepEqual(guides.map(([pad]) => pad), ['0,0']);
    runner.stop();

    pack.autoPlay = mapped.autoPlay;
    guides.length = 0;
    const noteAt = performance.now() + 500;
    runner.launch();
    clock.tick(1);
    assert.deepEqual(guides, [['1,1', noteAt]]);
    runner.stop();
  });

  test('step resume distinguishes consumed pads from chain-only scans and rewound groups', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\no 1 2\nf 1 2\nd 1000\nc 1\no 2 1\nd 10000',
    }));
    let chain = 0;
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {},
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {}, onGuideChainOn() {},
    }, () => chain, () => {}, () => {}, () => {});
    runner.practiceGuide = true;
    runner.launch();
    clock.tick(1); clock.tick(1000); clock.tick(100);
    runner.pause();
    const pausedProgress = runner.progress;
    runner.stepMode = true;
    clock.tick(200);
    assert.equal(runner.hasScannedStepPads, false, 'a chain prompt has not consumed any pad');
    assert.equal(runner.leaveStepPractice(), false);
    assert.equal(runner.progress, pausedProgress, 'chain-only lines must be restored for timed playback');
    runner.stepMode = true;
    clock.tick(1);
    chain = 1;
    clock.tick(1);
    assert.equal(runner.hasScannedStepPads, true);
    chain = 0;
    clock.tick(1);
    assert.equal(runner.hasScannedStepPads, false, 'rewinding the only pad group leaves no consumed pads');
    chain = 1;
    clock.tick(1);
    runner.stepPadPressed(0, 1);
    clock.tick(1);
    assert.equal(runner.hasScannedStepPads, true, 'a completed group still counts while awaiting the next chain');
    const scannedProgress = runner.progress;
    assert.equal(runner.leaveStepPractice(), true);
    assert.equal(runner.progress, scannedProgress - 2, 'keep consumed pads, but restore the delay and chain-only scan before the next pad');
    assert.equal(runner.hasScannedStepPads, false);
    runner.stop();
  });

  for (const gap of [0, 1, 300, 5000]) {
    for (const finalGroup of [false, true]) {
      test(`autoplay retains unpressed step pads after ${gap}ms, final=${finalGroup}`, async () => {
        const pack = await parseUniPack(await packZip({
          info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
          autoPlay: `d 1000\no 1 1\nf 1 1${finalGroup ? '' : '\nd 500\no 1 2\nf 1 2\nd 1000'}`,
        }));
        const notes: [number, number][] = [];
        const runner = new AutoPlayRunner(pack, {
          onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOff() {},
          onPadTouchOn: (_x, y, at) => { notes.push([y, at]); },
          onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {}, onGuideChainOn() {},
        }, () => 0, () => {}, () => {}, () => {});
        runner.practiceGuide = true; runner.launch(); clock.tick(1); clock.tick(100);
        runner.pause(); runner.stepMode = true;
        if (gap) clock.tick(gap);
        const resumedAt = clock.now;
        runner.play(false); clock.tick(1);
        const firstAt = gap ? resumedAt : 2000;
        if (!gap) clock.tick(firstAt - clock.now);
        assert.deepEqual(notes, [[0, firstAt]], 'the shown unpressed note plays immediately; an unshown note keeps its delay');
        if (!finalGroup) {
          clock.tick(firstAt + 499 - clock.now); assert.equal(notes.length, 1);
          clock.tick(1); assert.deepEqual(notes, [[0, firstAt], [1, firstAt + 500]]);
        } else assert.equal(runner.active, false, 'the last group sounds before ending');
        runner.stop();
      });
    }
  }

  for (const queuedPress of [false, true]) test(`autoplay skips completed groups and pressed members, queued=${queuedPress}`, async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'o 2 1\nf 2 1\nd 500\no 1 1\no 1 2\nf 1 1\nf 1 2',
    }));
    const notes: string[] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOff() {},
      onPadTouchOn: (x, y) => { notes.push(`${x},${y}`); },
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {}, onGuideChainOn() {},
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false; runner.launch();
    clock.tick(1); runner.stepPadPressed(1, 0); clock.tick(1);
    runner.stepPadPressed(0, 0);
    if (!queuedPress) clock.tick(300);
    runner.play(false); clock.tick(1);
    assert.deepEqual(notes, ['0,1'], 'only the unpressed member of the last group sounds');
    assert.equal(runner.active, false);
    runner.stop();
  });

  for (const pressedBeforeSwitch of [false, true]) test(`autoplay distinguishes queued presses on different chains, prior press=${pressedBeforeSwitch}`, async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'o 1 1\no 1 2\nf 1 1\nf 1 2',
    }));
    let chain = 0;
    const notes: number[][] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onPadTouchOff() {},
      onChainChange: c => { chain = c; },
      onPadTouchOn: (x, y) => { notes.push([x, y]); },
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {}, onGuideChainOn() {},
    }, () => chain, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false; runner.launch();
    clock.tick(1);
    if (pressedBeforeSwitch) runner.stepPadPressed(0, 0);
    chain = 1;
    runner.stepPadPressed(0, 1);
    runner.play(false); clock.tick(1);
    assert.deepEqual(notes, pressedBeforeSwitch ? [[0, 1]] : [[0, 0], [0, 1]],
      'only a press on the guided chain completes that pad, even before the next timer tick');
    assert.equal(runner.active, false);
    runner.stop();
  });

  /** Step practice on chain 1 showing (1,1), with (1,2) owed next; `guides` holds the pads lit now. */
  const stepOnFirstPad = async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n2 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'o 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2',
    }));
    const guides = new Set<string>();
    const state = { chain: 0, guides };
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {},
      onGuidePadOn: (x, y) => { guides.add(`${x},${y}`); },
      onGuidePadOff: (x, y) => { guides.delete(`${x},${y}`); },
      onRemoveGuide: () => { guides.clear(); },
      onGuideLedUpdate() {}, onGuideChainOn() {},
    }, () => state.chain, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false; runner.launch();
    clock.tick(1);
    assert.deepEqual([...guides], ['0,0']);
    return { runner, state };
  };

  test('step practice keeps the guided pad after the same pad is pressed and handled on another chain', async () => {
    const { runner, state } = await stepOnFirstPad();
    state.chain = 1;
    runner.stepPadPressed(0, 0);
    clock.tick(1);
    state.chain = 0;
    clock.tick(1);
    assert.deepEqual([...state.guides], ['0,0'], 'the pad of the guided chain is still owed');
    runner.stepPadPressed(0, 0);
    clock.tick(1);
    assert.deepEqual([...state.guides], ['0,1'], 'the same pad on the guided chain completes the step');
    runner.stop();
  });

  test('step practice keeps a press on another chain wrong when the guided chain returns before the next tick', async () => {
    const { runner, state } = await stepOnFirstPad();
    state.chain = 1;
    runner.stepPadPressed(0, 0);
    state.chain = 0;
    clock.tick(1);
    assert.deepEqual([...state.guides], ['0,0']);
    runner.stop();
  });

  test('step practice counts a press on the guided chain when the chain changes before the next tick', async () => {
    const { runner, state } = await stepOnFirstPad();
    runner.stepPadPressed(0, 0);
    state.chain = 1;
    clock.tick(1);
    state.chain = 0;
    clock.tick(1);
    assert.deepEqual([...state.guides], ['0,1']);
    runner.stop();
  });

  const partialGroup = 'o 1 1\nf 1 1\nd 10\no 1 2\nf 1 2\nd 20\no 2 1\nf 2 1\nd 500\no 2 2\nf 2 2';

  test('partial step replay retains short written gaps and skips a pressed middle pad', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay: partialGroup,
    }));
    const notes: [number, number, number][] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOff() {},
      onPadTouchOn: (x, y, at) => { notes.push([x, y, at]); },
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {}, onGuideChainOn() {},
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false; runner.launch();
    clock.tick(1); runner.stepPadPressed(0, 1); clock.tick(300);
    const firstAt = clock.now;
    runner.play(false); clock.tick(1);
    assert.deepEqual(notes, [[0, 0, firstAt]]);
    clock.tick(5); runner.pause(); clock.tick(100); runner.play(false); clock.tick(0);
    clock.tick(firstAt + 129 - clock.now); assert.equal(notes.length, 1);
    clock.tick(1); assert.deepEqual(notes.at(-1), [1, 0, firstAt + 130]);
    clock.tick(499); assert.equal(notes.length, 2);
    clock.tick(1); assert.deepEqual(notes.at(-1), [1, 1, firstAt + 630]);
    runner.stop();
  });

  test('returning to step practice right after a partial replay keeps every note for the next playthrough', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay: partialGroup,
    }));
    const notes: string[] = [];
    const guides: [number, number][] = [];
    let ended = 0;
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOff() {},
      onEnd: () => { ended++; },
      onPadTouchOn: (x, y) => { notes.push(`${x},${y}`); },
      onGuidePadOn: (x, y) => { guides.push([x, y]); },
      onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {}, onGuideChainOn() {},
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false; runner.launch();
    clock.tick(1); runner.stepPadPressed(0, 1); clock.tick(300);
    runner.play(false); clock.tick(1); clock.tick(2);
    // Back to step practice inside the 10 ms gap, before autoplay reaches the pressed pad's lines.
    runner.pause(); runner.practiceGuide = true; runner.stepMode = true;
    for (let i = 0; i < 40 && ended === 0; i++) {
      clock.tick(5);
      for (const [x, y] of guides.splice(0)) runner.stepPadPressed(x, y);
    }
    assert.equal(ended, 1);

    notes.length = 0;
    runner.practiceGuide = false; runner.stepMode = false; runner.playmode = true; runner.launch();
    clock.tick(1); clock.tick(2000);
    assert.deepEqual(notes, ['0,0', '0,1', '1,0', '1,1'], 'a pad pressed in an earlier playthrough sounds again');
    runner.stop();
  });

  test('a late resume before a pressed pad keeps the next sounding note at its written time', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay: partialGroup,
    }));
    const notes: [number, number, number][] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOff() {},
      onPadTouchOn: (x, y, at) => { notes.push([x, y, at]); },
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {}, onGuideChainOn() {},
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true; runner.stepMode = true; runner.playmode = false; runner.launch();
    clock.tick(1); runner.stepPadPressed(0, 1); clock.tick(300);
    const firstAt = clock.now;
    runner.play(false); clock.tick(1); clock.tick(2);
    runner.pause(); clock.tick(100);
    const resumedAt = clock.now;
    runner.play(false); clock.tick(300);
    while (notes.length < 3 && clock.scheduled) clock.tick(1);
    // Song time froze 3 ms in; the pressed pad at 10 ms is skipped, so the late tick waits for (1,0)
    // at 30 ms like a pack without that pad, which the late tick has already passed.
    assert.deepEqual(notes, [[0, 0, firstAt], [1, 0, resumedAt + 300], [1, 1, resumedAt + 800]]);
    runner.stop();
  });

  test('resync ignores earlier notes even when they share the resumed song time', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'o 1 1\nc 2\no 1 2\nd 1000\no 2 1\nd 10000',
    }));
    const chains: number[] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {},
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onRemoveGuide() {},
      onGuideChainOn: c => { chains.push(c); },
    }, () => 1, () => {}, () => {}, () => {});
    runner.practiceGuide = true;
    runner.launch();
    runner.progressOffset(2);
    clock.tick(1);
    assert.deepEqual(chains, [], 'a consumed note must not ask to return to its old chain');
    assert.ok(runner.progress > 2, 'the note at the resumed position must advance');
    runner.stop();
  });

  test('late ticks report the scheduled press and release times', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'o 1 1\nf 1 1\nd 10\no 1 1\nd 10\nf 1 1\nd 100',
    }));
    const events: [string, number][] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {},
      onPadTouchOn: (_x, _y, at) => { events.push(['on', at]); },
      onPadTouchOff: (_x, _y, at) => { events.push(['off', at]); },
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onGuideChainOn() {}, onRemoveGuide() {},
    }, () => 0, () => {}, () => {}, () => {});
    runner.launch();
    clock.tick(0);
    clock.tick(25);
    assert.deepEqual(events, [['on', 1000], ['off', 1000], ['on', 1010], ['off', 1020]]);
    runner.stop();
  });

  for (const waits of [[0], [1], [2000], [1, 1999]]) {
    for (const onlyWait of [false, true]) test(`final wait ${waits.join('+')} ms with only waits ${onlyWait}`, async () => {
      const pack = await parseUniPack(await packZip({
        info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV,
        autoPlay: [...(onlyWait ? [] : ['touch 1 1']), ...waits.map(ms => `d ${ms}`)].join('\n'),
      }));
      const ends: number[] = [];
      const runner = new AutoPlayRunner(pack, {
        onStart() {}, onEnd() { ends.push(clock.now); }, onProgressUpdate() {}, onChainChange() {},
        onPadTouchOn() {}, onPadTouchOff() {}, onGuidePadOn() {}, onGuidePadOff() {},
        onGuideLedUpdate() {}, onGuideChainOn() {}, onRemoveGuide() {},
      }, () => 0, () => {}, () => {}, () => {});
      runner.launch(); clock.tick(0);
      const duration = waits.reduce((a, b) => a + b, 0);
      if (duration > 0) {
        assert.equal(runner.active, true, 'the final wait is still active');
        clock.tick(duration - 1);
        assert.deepEqual(ends, []);
        runner.pause(); clock.tick(10000);
        assert.equal(runner.active, true, 'paused final wait must not finish');
        runner.play(); clock.tick(1);
      }
      assert.deepEqual(ends, [1000 + duration + (duration > 0 ? 10000 : 0)]);
      clock.tick(5000); assert.equal(ends.length, 1);
      runner.stop();
    });
  }

  for (const suspend of [false, true]) test(`normal timer ends a 2000 ms trailing wait exactly once with suspension ${suspend}`, async () => {
    const pack = await parseUniPack(await packZip({ info: INFO_2X2_2CHAIN, keySound: '', autoPlay: 'touch 1 1\nd 2000' }));
    const events: string[] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() { events.push('end'); }, onProgressUpdate() {}, onChainChange() {},
      onPadTouchOn() { events.push('on'); }, onPadTouchOff() { events.push('off'); },
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onGuideChainOn() {}, onRemoveGuide() {},
    }, () => 0, () => {}, () => {}, () => {});
    runner.launch(); clock.tick(1);
    assert.deepEqual(events, ['on', 'off']);
    if (suspend) {
      clock.tick(499); runner.setSuspended(true); clock.tick(3000);
      assert.equal(runner.active, true); runner.setSuspended(false); clock.tick(1499);
    } else clock.tick(1998);
    assert.equal(runner.active, true); assert.deepEqual(events, ['on', 'off']);
    clock.tick(1); assert.equal(runner.active, false); assert.deepEqual(events, ['on', 'off', 'end']);
    clock.tick(10000); assert.equal(events.filter(e => e === 'end').length, 1);
  });

  // Starting autoplay re-renders the play screen before the first timer runs, so the first note can
  // play hundreds of milliseconds after the start was requested.
  const twoNotes = async () => parseUniPack(await packZip({
    info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n1 1 2 a.wav', 'sounds/a.wav': SILENT_WAV,
    autoPlay: 'o 1 1\nf 1 1\nd 1500\no 1 2\nf 1 2\nd 100',
  }));
  const noteTimes = (pack: UniPackData) => {
    const presses: { playedAt: number; pressedAt: number }[] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOff() {},
      onPadTouchOn: (_x, _y, pressedAt) => { presses.push({ playedAt: clock.now, pressedAt }); },
      onGuidePadOn() {}, onGuidePadOff() {}, onGuideLedUpdate() {}, onGuideChainOn() {}, onRemoveGuide() {},
    }, () => 0, () => {}, () => {}, () => {});
    return { runner, presses };
  };

  test('the song clock starts when the first note plays, not when a late first tick was requested', async () => {
    const { runner, presses } = noteTimes(await twoNotes());
    runner.launch();
    clock.tick(300);
    while (presses.length < 2 && clock.scheduled) clock.tick(1);

    assert.deepEqual(presses, [{ playedAt: 1300, pressedAt: 1300 }, { playedAt: 2800, pressedAt: 2800 }]);
    runner.stop();
  });

  test('a seek before the first tick keeps its song position when the clock starts', async () => {
    const { runner, presses } = noteTimes(await twoNotes());
    runner.launch();
    runner.progressOffset(3);
    clock.tick(300);

    assert.deepEqual(presses, [{ playedAt: 1300, pressedAt: 1300 }]);
    runner.stop();
  });

  test('a launch while hidden starts the song clock on the first visible tick', async () => {
    const { runner, presses } = noteTimes(await twoNotes());
    runner.setSuspended(true);
    runner.launch();
    clock.tick(2000);
    runner.setSuspended(false);
    clock.tick(300);
    while (presses.length < 2 && clock.scheduled) clock.tick(1);

    assert.deepEqual(presses, [{ playedAt: 3300, pressedAt: 3300 }, { playedAt: 4800, pressedAt: 4800 }]);
    runner.stop();
  });

  test('resuming from a pause starts the song clock when the next note plays', async () => {
    const { runner, presses } = noteTimes(await twoNotes());
    runner.launch();
    runner.pause();
    clock.tick(1);
    clock.tick(10);
    runner.play();
    clock.tick(300);
    while (presses.length < 2 && clock.scheduled) clock.tick(1);

    assert.deepEqual(presses, [{ playedAt: 1311, pressedAt: 1311 }, { playedAt: 2811, pressedAt: 2811 }]);
    runner.stop();
  });

  test('a short pause during a wait preserves the remaining delay', async () => {
    const { runner, presses } = noteTimes(await twoNotes());
    runner.launch();
    clock.tick(1);
    clock.tick(499);
    runner.pause();
    clock.tick(100);
    runner.play();
    clock.tick(300);
    while (presses.length < 2 && clock.scheduled) clock.tick(1);

    assert.deepEqual(presses, [{ playedAt: 1001, pressedAt: 1000 }, { playedAt: 2600, pressedAt: 2600 }]);
    runner.stop();
  });

  test('hiding while paused excludes hidden time exactly once when playback resumes', async () => {
    const { runner, presses } = noteTimes(await twoNotes());
    runner.launch();
    clock.tick(1);
    clock.tick(499);
    runner.pause();
    clock.tick(100);
    runner.setSuspended(true);
    clock.tick(5000);
    runner.setSuspended(false);
    clock.tick(100);
    runner.play();
    clock.tick(300);
    while (presses.length < 2 && clock.scheduled) clock.tick(1);

    assert.deepEqual(presses, [{ playedAt: 1001, pressedAt: 1000 }, { playedAt: 7700, pressedAt: 7700 }]);
    runner.stop();
  });

  // The line after a note is often a release or the first of several waits, due well before the next
  // note; resuming before that line must not hold the song back as if the next note were due.
  const pausedPlay = async (autoPlay: string, pauses: { atNote: number; afterMs: number; forMs: number }[]) => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n1 1 2 a.wav\n1 2 1 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay,
    }));
    const { runner, presses } = noteTimes(pack);
    runner.launch();
    clock.tick(1);
    for (const { atNote, afterMs, forMs } of pauses) {
      while (presses.length < atNote && clock.scheduled) clock.tick(1);
      clock.tick(afterMs);
      runner.pause();
      clock.tick(forMs);
      runner.play();
      clock.tick(300);
    }
    while (presses.length < 3 && clock.scheduled) clock.tick(1);
    runner.stop();
    return presses.map((p) => p.playedAt);
  };
  const releasedNotes = 'o 1 1\nd 100\nf 1 1\nd 1400\no 1 2\nd 100\nf 1 2\nd 1400\no 2 1\nd 100';

  test('a short pause before a release keeps the next note at its written time', async () => {
    assert.deepEqual(await pausedPlay(releasedNotes, [{ atNote: 1, afterMs: 49, forMs: 30 }]), [1001, 2530, 4030]);
  });

  test('a pause right after a later note keeps the note after it at its written time', async () => {
    assert.deepEqual(await pausedPlay(releasedNotes, [{ atNote: 2, afterMs: 0, forMs: 100 }]), [1001, 2500, 4100]);
  });

  test('a short pause in the first of two waits keeps the next note at its written time', async () => {
    const splitWait = 'o 1 1\nd 500\nd 1000\no 1 2\nd 1500\no 2 1\nd 100';
    assert.deepEqual(await pausedPlay(splitWait, [{ atNote: 1, afterMs: 399, forMs: 30 }]), [1001, 2530, 4030]);
  });

  test('a guide shown before a pause keeps its remaining lead when a late tick resumes the song', async () => {
    const pack = await parseUniPack(await packZip({
      info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n1 1 2 a.wav\n1 2 1 a.wav', 'sounds/a.wav': SILENT_WAV,
      autoPlay: 'o 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 300\no 2 1\nf 2 1\nd 100',
    }));
    const guideOff: [number, number, number][] = [];
    const runner = new AutoPlayRunner(pack, {
      onStart() {}, onEnd() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {},
      onGuidePadOn() {}, onGuideLedUpdate() {}, onGuideChainOn() {}, onRemoveGuide() {},
      onGuidePadOff: (x, y) => { guideOff.push([x, y, clock.now]); },
    }, () => 0, () => {}, () => {}, () => {});
    runner.practiceGuide = true;
    runner.launch();
    for (let i = 0; i < 901; i++) clock.tick(1);
    runner.pause();
    clock.tick(200);
    runner.play();
    clock.tick(300);
    while (guideOff.length < 3 && clock.scheduled) clock.tick(1);

    // Pausing freezes song time at 900. The late resume tick reaches the second note after its
    // remaining 100 ms, then keeps the written 300 ms gap to the third note.
    assert.deepEqual(guideOff, [[0, 0, 1001], [0, 1, 2401], [1, 0, 2701]]);
    runner.stop();
  });

  test('a seek while playing starts the song clock when the note it seeks to plays', async () => {
    const { runner, presses } = noteTimes(await twoNotes());
    runner.launch();
    clock.tick(1);
    runner.progressOffset(-3);
    clock.tick(300);
    while (presses.length < 3 && clock.scheduled) clock.tick(1);

    assert.deepEqual(presses, [
      { playedAt: 1001, pressedAt: 1000 },
      { playedAt: 1301, pressedAt: 1301 },
      { playedAt: 2801, pressedAt: 2801 },
    ]);
    runner.stop();
  });

  describe('timed guide across a chain change', () => {
    const INFO_8X8_2CHAIN = 'title=Test\nproducerName=Tester\nbuttonX=8\nbuttonY=8\nchain=2\nsquareButton=true';
    // An action runs after its tick, the next tick acts on it, and a mode change takes one more.
    const TOLERANCE_MS = 3;

    interface Cue { pad: string; on: number; target: number; off: number | null }
    type Action = (runner: AutoPlayRunner, choose: (chain: number) => void) => void;

    /** Plays `autoPlay` in timed guidance on 1 ms ticks. Times are milliseconds since launch and
     *  `actions` run right after the tick of their time. The screen is what the listener left lit. */
    async function guide(autoPlay: string, actions: Record<number, Action>, untilMs = 9000) {
      const pack = await parseUniPack(await packZip({
        info: INFO_8X8_2CHAIN, keySound: '1 1 1 a.wav', 'sounds/a.wav': SILENT_WAV, autoPlay,
      }));
      const startedAt = clock.now;
      const at = () => clock.now - startedAt;
      let chain = 0;
      let endedAt: number | null = null;
      const cues: Cue[] = [];
      const prompts: { chain: number; at: number }[] = [];
      // Going out and lighting again in the same tick is a redraw, not a new cue.
      const lit = (pad: string) => cues.findLast((cue) => cue.pad === pad && (cue.off === null || cue.off === at()));
      const runner = new AutoPlayRunner(pack, {
        onStart() {}, onProgressUpdate() {}, onChainChange() {}, onPadTouchOn() {}, onPadTouchOff() {}, onGuideLedUpdate() {},
        onGuidePadOn(x, y, target) {
          const pad = `${x + 1},${y + 1}`;
          const cue = lit(pad);
          if (cue) { cue.off = null; cue.target = target - startedAt; }
          else cues.push({ pad, on: at(), target: target - startedAt, off: null });
        },
        onGuidePadOff(x, y) { const cue = lit(`${x + 1},${y + 1}`); if (cue) cue.off = at(); },
        onRemoveGuide() { for (const cue of cues) cue.off ??= at(); },
        onGuideChainOn(c) { prompts.push({ chain: c + 1, at: at() }); },
        onEnd() { endedAt = at(); },
      }, () => chain, () => {}, () => {}, () => {});
      const choose = (c: number) => { chain = c - 1; };
      runner.practiceGuide = true;
      runner.launch();
      for (let t = 1; t <= untilMs && endedAt === null; t++) {
        clock.tick(1);
        actions[t]?.(runner, choose);
      }
      runner.stop();
      return { cues, prompts, endedAt, cuesOf: (pad: string) => cues.filter((cue) => cue.pad === pad) };
    }

    const near = (actual: number | null | undefined, expected: number, what: string) => {
      assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) <= TOLERANCE_MS,
        `${what}: expected about ${expected} ms, got ${actual}`);
    };
    const chooseAt = (ms: number, chain: number): Record<number, Action> => ({ [ms]: (_runner, choose) => choose(chain) });
    const basic = 'd 2000\non 1 1\nd 300\nchain 2\non 2 2\nd 2000';

    test('the last cue before a chain change stays until its deadline and the next chain keeps its usual lead', async () => {
      const { cuesOf, prompts, endedAt } = await guide(basic, chooseAt(3000, 2));
      const [first, ...again] = cuesOf('1,1');
      near(first.on, 1200, 'row 1 column 1 lights');
      near(first.off, 2000, 'row 1 column 1 goes out');
      assert.deepEqual(again, [], 'row 1 column 1 is not lit again');
      assert.deepEqual(prompts.map((p) => p.chain), [2]);
      assert.ok(prompts[0].at >= 2000, `the chain prompt waits for the shown cue (${prompts[0].at} ms)`);
      const [next] = cuesOf('2,2');
      assert.ok(next.on >= 3000, `row 2 column 2 lights after the choice (${next.on} ms)`);
      near(next.target, 3800, 'row 2 column 2 deadline');
      near(endedAt, 5800, 'practice ends');
    });

    for (const gap of [0, 1, 2, 3, 799, 800]) test(`a next-chain note ${gap} ms after the shown cue keeps its usual lead`, async () => {
      const { cuesOf, prompts, endedAt } = await guide(`d 2000\non 1 1\nd ${gap}\nchain 2\non 2 2`, chooseAt(3000, 2));
      near(cuesOf('1,1')[0].off, 2000, 'row 1 column 1 goes out');
      assert.deepEqual(prompts.map((p) => p.chain), [2]);
      assert.ok(prompts[0].at >= 2000, `the chain prompt waits for the shown cue (${prompts[0].at} ms)`);
      const next = cuesOf('2,2');
      assert.equal(next.length, 1, 'practice must not end without guiding the next note');
      near(next[0].target, 3800, 'row 2 column 2 deadline');
      assert.ok(endedAt !== null && endedAt >= next[0].target, `practice ends after the last cue (${endedAt} ms)`);
    });

    test('a next-chain note beyond the lookahead waits for the chain after the shown cue as before', async () => {
      const { cuesOf, prompts } = await guide('d 2000\non 1 1\nd 801\nchain 2\non 2 2', chooseAt(3000, 2));
      near(cuesOf('1,1')[0].off, 2000, 'row 1 column 1 goes out');
      near(prompts[0]?.at, 2001, 'chain prompt');
      near(cuesOf('2,2')[0].target, 3800, 'row 2 column 2 deadline');
    });

    test('several shown cues and a return to the first chain keep every deadline and lead', async () => {
      const { cuesOf, prompts } = await guide(
        'd 2000\non 1 1\nd 100\non 1 2\nd 100\nchain 2\non 2 2\nd 100\nchain 1\non 1 1',
        { ...chooseAt(3000, 2), ...chooseAt(5000, 1) },
      );
      near(cuesOf('1,1')[0].off, 2000, 'row 1 column 1 goes out');
      near(cuesOf('1,2')[0].off, 2100, 'row 1 column 2 goes out');
      const second = cuesOf('2,2')[0];
      near(second.target, 3800, 'row 2 column 2 deadline');
      near(second.off, 3800, 'row 2 column 2 goes out');
      assert.deepEqual(prompts.map((p) => p.chain), [2, 1]);
      assert.ok(prompts[1].at >= second.target, `the second prompt waits for row 2 column 2 (${prompts[1].at} ms)`);
      const last = cuesOf('1,1');
      assert.equal(last.length, 2);
      near(last[1].target, 5800, 'last row 1 column 1 deadline');
    });

    test('the same pad on the next chain is guided again after the choice', async () => {
      const { cuesOf } = await guide('d 2000\non 1 1\nd 300\nchain 2\non 1 1', chooseAt(3000, 2));
      const [first, second] = cuesOf('1,1');
      near(first.off, 2000, 'first cue goes out');
      assert.ok(second && second.on >= 3000, `the second cue lights after the choice (${second?.on} ms)`);
      near(second.target, 3800, 'second cue deadline');
      near(second.off, 3800, 'second cue goes out');
    });

    test('choosing the next chain before the wait shows both cues without a prompt', async () => {
      const { cuesOf, prompts } = await guide(basic, chooseAt(1700, 2));
      assert.deepEqual(prompts, []);
      const next = cuesOf('2,2')[0];
      near(next.on, 1700, 'row 2 column 2 lights');
      near(next.target, 2300, 'row 2 column 2 keeps its written deadline');
      near(cuesOf('1,1')[0].off, 2000, 'row 1 column 1 goes out');
    });

    test('a pause while the shown cue finishes keeps the next chain lead', async () => {
      // The chain is chosen once its prompt is shown. At 3000 ms it would beat the prompt.
      const { cuesOf, prompts } = await guide(basic, {
        1600: (runner) => runner.pause(),
        2600: (runner) => runner.play(),
        ...chooseAt(3500, 2),
      });
      near(cuesOf('1,1')[0].off, 3000, 'row 1 column 1 goes out');
      assert.ok(prompts[0].at < 3500, `the chain prompt comes first (${prompts[0].at} ms)`);
      near(cuesOf('2,2')[0].target, 3500 + 800, 'row 2 column 2 deadline');
    });

    test('hiding the page right after the choice does not light the previous chain again', async () => {
      const { cuesOf } = await guide(basic, {
        ...chooseAt(3000, 2),
        3100: (runner) => { runner.setSuspended(true); runner.clearGuideOutput(); },
        3600: (runner) => { runner.setSuspended(false); runner.restoreGuideOutput(); },
      });
      assert.equal(cuesOf('1,1').length, 1, 'row 1 column 1 is not lit again');
      const next = cuesOf('2,2');
      assert.ok(next.some((cue) => cue.off === null || cue.off > 3600), 'row 2 column 2 is guided after the return');
      near(next.at(-1)?.target, 3800 + 500, 'row 2 column 2 keeps its remaining lead');
    });

    test('hiding the page while the shown cue finishes keeps the next chain lead', async () => {
      // The redraw on return lights row 1 column 1 again on its own chain before the prompt.
      const { cuesOf, prompts } = await guide(basic, {
        1900: (runner) => { runner.setSuspended(true); runner.clearGuideOutput(); },
        2400: (runner) => { runner.setSuspended(false); runner.restoreGuideOutput(); },
        ...chooseAt(3500, 2),
      });
      assert.ok(prompts[0].at < 3500, `the chain prompt comes first (${prompts[0].at} ms)`);
      const next = cuesOf('2,2');
      assert.equal(next.length, 1, 'row 2 column 2 is guided once');
      near(next[0].target, 3500 + 800, 'row 2 column 2 deadline');
    });

    for (const [name, actions] of [
      ['a seek', { 2500: (runner) => runner.progressOffset(-1) }],
      ['a mode change', { 2500: (runner) => runner.play(false), 2501: (runner) => runner.play(true) }],
    ] as [string, Record<number, Action>][]) test(`${name} during the wait continues from where the song stopped`, async () => {
      // The song position kept for the next chain belongs to the shown cue and ends with its wait.
      const { cuesOf, prompts } = await guide(basic, { ...actions, ...chooseAt(3000, 2) });
      assert.equal(prompts.at(-1)?.chain, 2);
      near(cuesOf('2,2').at(-1)?.target, 3000 + 300, `row 2 column 2 deadline after ${name}`);
    });
  });

  // The second chain is reached only through the wormhole of pad (1, 1) on the first.
  const wormholePack = async (wormhole: string) => parseUniPack(await packZip({
    info: INFO_2X2_2CHAIN,
    keySound: `1 1 1 a.wav 1 ${wormhole}\n2 1 1 a.wav`,
    'sounds/a.wav': SILENT_WAV,
    autoPlay: 'o 1 1\nf 1 1\nd 1000\no 1 1\nf 1 1',
  }));

  for (const wormhole of ['2', '3', '40']) {
    for (const mode of ['autoPlay', 'guidePlay', 'stepPractice'] as const) {
      test(`${mode} plays to the end through a wormhole of ${wormhole} on a two-chain pack`, async () => {
        const result = play(await wormholePack(wormhole), mode, clock);

        assert.equal(result.ended, true, `still waiting; guided chains ${JSON.stringify(result.guidedChains)}`);
        assert.equal(result.chain, 1);
        assert.ok(result.guidedChains.every((c) => c === 1), JSON.stringify(result.guidedChains));
      });
    }
  }
});
