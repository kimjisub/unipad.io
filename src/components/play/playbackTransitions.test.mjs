import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';

const { MessageChannel } = globalThis;
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid/play' });
for (const name of ['window', 'document', 'HTMLElement']) globalThis[name] = dom.window[name];
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { renderHook, cleanup, act } = await import('@testing-library/react');
const require = createRequire(import.meta.url);
const { SILENT_WAV } = require('../../lib/unipack/testUtils.ts');
const stub = (path, exports) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const real = require('../../lib/unipack/index.ts');
// Keep the real parser, sound engine, runners and channels. Replace storage, analytics and MIDI I/O.
stub('../../lib/unipack/index.ts', { ...real,
  getSettings: async () => new Map(), setSetting: async () => {},
  MidiConnection: class {
    constructor() { midiConnections.push(this); this.released = false; this.connected = nextMidiConnected; }
    async connect(listener, options) { midiListener = listener; const gate = midiConnectGate; midiConnectGate = null; if (gate) await gate; options?.onStatusChange?.(this.getStatus()); return this.connected; }
    // A browser that already allowed MIDI: opening a pack reconnects as the connect button does.
    reconnectIfAllowed(listener, options) { return this.connect(listener, options); }
    getStatus() { return { connected: this.connected, requestedProfile: 'auto', resolvedProfile: this.connected ? 'launchpad_x' : 'none', inputName: this.connected ? 'Launchpad X' : null, outputName: this.connected ? 'Launchpad X' : null }; }
    release() { this.released = true; } sendPadLed(x, y, value) { midiLog.push(['pad', x, y, value]); } sendChainLed() {} sendFunctionKeyLed(index, value) { midiLog.push(['round', index, value]); } clearAllLeds() { midiLog.push(['clear']); }
  },
});
stub('../../lib/analytics/logAnalyticsEvent.ts', { logAnalyticsEvent() {} });
const { useUniPadEngine } = require('./useUniPadEngine.ts');
let midiLog, wakeRequests;
let now, nextId, timers, starts, hidden, midiListener, audio, audioContexts, sources, midiConnections, nextMidiConnected, midiConnectGate, audioStartsIdle;
const flush = async action => act(async () => { await action?.(); });
const tick = async ms => flush(() => {
  now += ms;
  if (audio?.state === 'running') audio.currentTime += ms / 1000;
  // A late browser tick dispatches each already-due callback once, without replaying newly queued timers.
  for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.run();
});
const visibility = async value => flush(() => {
  hidden = value;
  document.dispatchEvent(new window.Event('visibilitychange'));
});
beforeEach(() => {
  midiLog = []; wakeRequests = 0;
  delete navigator.wakeLock;
  now = 1000; nextId = 0; timers = new Map(); starts = []; hidden = false; audioContexts = []; audio = null; sources = []; midiConnections = []; nextMidiConnected = false; midiConnectGate = null; audioStartsIdle = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  mock.method(performance, 'now', () => now);
  const later = (run, ms = 0) => { const id = ++nextId; timers.set(id, { at: now + ms, run }); return id; };
  for (const target of [window, globalThis]) {
    mock.method(target, 'setTimeout', later);
    mock.method(target, 'clearTimeout', id => timers.delete(id));
  }
  window.requestAnimationFrame = globalThis.requestAnimationFrame = run => later(run, 0);
  // A port message is a later browser task, so it runs on the next tick like a due timer.
  globalThis.MessageChannel = class {
    port1 = { onmessage: null, close() {} };
    port2 = { postMessage: data => later(() => this.port1.onmessage?.({ data }), 0), close() {} };
  };
  window.cancelAnimationFrame = globalThis.cancelAnimationFrame = id => timers.delete(id);
  globalThis.AudioContext = class {
    state = 'running'; destination = {}; currentTime = 0;
    suspends = 0; resumes = 0; pendingResume = null;
    // A context created outside a tap: the browser leaves it suspended and resume() does not start it.
    idle = false;
    constructor() {
      audioContexts.push(this);
      if (audioStartsIdle) { this.state = 'suspended'; this.idle = true; }
    }
    async suspend() { this.suspends++; this.state = 'suspended'; }
    async resume() {
      this.resumes++;
      if (this.idle) return;
      if (this.pendingResume) await this.pendingResume;
      if (this.state !== 'closed') this.state = 'running';
    }
    createGain() { this.outputGain = { value: 1 }; return { gain: this.outputGain, connect() {} }; }
    async decodeAudioData() { return { duration: 0.1 }; }
    createBufferSource() {
      const source = { stopped: false, connect() {}, start() { starts.push(now); }, stop(at) { if (at === undefined) this.stopped = true; } };
      sources.push(source);
      return source;
    }
    close() { this.state = 'closed'; }
  };
});
afterEach(() => { cleanup(); mock.restoreAll(); delete globalThis.AudioContext; globalThis.MessageChannel = MessageChannel; });

async function mount({ autoPlay = 'd 10000\no 1 1\nf 1 1', led = 'o 1 1 a 5\nd 1000\nf 1 1\nd 1000\no 1 2 a 9', wormhole = false, ledName = '1 1 1', keySound, buttonY = 2, leds = { [ledName]: led } } = {}) {
  const zip = new JSZip();
  zip.file('info', `title=Transitions\nproducerName=Test\nbuttonX=2\nbuttonY=${buttonY}\nchain=3\nsquareButton=true`);
  zip.file('keySound', keySound ?? `1 1 1 a.wav${wormhole ? ' 1 2' : ''}\n1 1 2 a.wav\n2 1 1 a.wav\n3 1 1 a.wav`);
  zip.file('sounds/a.wav', SILENT_WAV);
  for (const [name, content] of Object.entries(leds)) zip.file(`keyLED/${name}`, content);
  zip.file('autoPlay', autoPlay);
  const data = await zip.generateAsync({ type: 'arraybuffer' });
  const view = renderHook(useUniPadEngine);
  await flush(() => view.result.current.loadUniPack(data));
  assert.equal(view.result.current.state.loaded, true);
  audio = audioContexts.at(-1);
  return { ...view, data };
}
const draw = () => tick(0);

test('returning to a paused autoplay does not start it', async () => {
  const { result } = await mount();
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(100);
  await flush(() => result.current.autoPlayPlayPause());
  await visibility(true); await tick(5000); await visibility(false); await tick(1);
  assert.equal(result.current.state.autoPlayPlaying, false);
  assert.equal(starts.length, 0);
});

for (const direction of ['next', 'prev']) test(`guide ${direction} moves the guide to the selected position`, async () => {
  const song = Array.from({ length: 60 }, (_, i) => `o 1 ${Math.floor(i / 5) % 2 + 1}\nf 1 ${Math.floor(i / 5) % 2 + 1}\nd 1000`).join('\n');
  const { result } = await mount({ autoPlay: song });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1);
  if (direction === 'prev') {
    // Seek ahead so the previous button must return to an earlier five-note group.
    await flush(() => result.current.autoPlayNext());
    await flush(() => result.current.autoPlayNext());
    await flush(() => result.current.autoPlayNext());
    await tick(1);
  }
  await flush(() => result.current[direction === 'next' ? 'autoPlayNext' : 'autoPlayPrev']());
  // A late tick after the seek restarts the song there; the next note's guide follows its 800 ms lead.
  await tick(201);
  await tick(200); await draw();
  assert.equal(result.current.state.padStates[0][1].guide, true);
  const guides = result.current.state.padStates[0].filter(p => p.guide);
  assert.ok(guides.length > 0, 'the new position needs a guide');
  assert.ok(guides.every(p => p.guideTargetWallTimeMs >= now - 800 && p.guideTargetWallTimeMs <= now + 800), 'the upcoming guide must keep its lead time at the new position');
});

for (const resume of ['button', 'mode']) test(`resuming guide via ${resume} retains the unpressed step at its original time`, async () => {
  const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 1000\no 2 1\nf 2 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(200); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true, 'the scanned step is offered until resume');
  await tick(2000);
  const resumedAt = now;
  await flush(() => resume === 'button' ? result.current.autoPlayPlayPause() : result.current.switchPlayMode('guidePlay'));
  await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true, 'the unpressed note is still owed');
  assert.equal(result.current.state.padStates[0][0].guideTargetWallTimeMs, resumedAt + 799);
  await tick(797); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, false);
  await tick(200); await draw();
  assert.equal(result.current.state.padStates[0][1].guide, true);
  assert.equal(result.current.state.padStates[0][1].guideTargetWallTimeMs, resumedAt + 1799);
});

for (const trailingDelay of ['', '\nd 100']) test(`the final overdue guide is visible before completion with trailing delay ${trailingDelay ? '100ms' : 'none'}`, async () => {
  const { result } = await mount({ autoPlay: `d 1000\no 1 1\nf 1 1${trailingDelay}` });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1);
  // The pause input wins the task race against an overdue sequencer callback.
  now += 1499;
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  await tick(2000);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  assert.equal(result.current.state.autoPlayEnabled, true, 'completion waits for the visible overdue hint');
  await tick(49); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await tick(1); await draw();
  assert.equal(result.current.state.autoPlayEnabled, false);
  assert.equal(result.current.state.padStates[0][0].guide, false);
  assert.equal(starts.length, 0);
});

test('a guide resumed and paused before its first tick keeps a performed chord member consumed', async () => {
  const { result } = await mount({ autoPlay: 'd 1000\no 1 1\no 1 2\nd 1000\no 2 1\nd 1000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(499);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  await flush(() => { result.current.padTouchOn(0, 1); result.current.padTouchOff(0, 1); });
  await tick(1); await draw();
  assert.deepEqual(result.current.state.padStates[0].map(p => p.guide), [true, false]);
  await flush(() => result.current.autoPlayPlayPause());
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  assert.deepEqual(result.current.state.padStates[0].map(p => p.guide), [true, false]);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  assert.deepEqual(result.current.state.padStates[0].map(p => p.guide), [true, false]);
});

for (const pressed of [false, true]) test(`guide paused after the first note ${pressed ? 'keeps the gap after the performed second note' : 'retains the unperformed second note'}`, async () => {
  const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 1000\no 2 1\nf 2 1\nd 1000\n' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(999); await tick(500);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][1].guide, true);
  if (pressed) {
    await flush(() => { result.current.padTouchOn(0, 1); result.current.padTouchOff(0, 1); });
    await tick(1); await draw();
  }
  await tick(2000);
  const resumedAt = now;
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  if (!pressed) {
    assert.equal(result.current.state.padStates[0][1].guideTargetWallTimeMs, resumedAt + 500);
    await tick(500); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, false);
  } else assert.equal(result.current.state.padStates[0][1].guide, false);
  await tick(200); await draw();
  assert.equal(result.current.state.padStates[1][0].guide, true);
  assert.equal(result.current.state.padStates[1][0].guideTargetWallTimeMs, resumedAt + (pressed ? 1000 : 1500));
  assert.equal(starts.length, pressed ? 1 : 0);
});

for (const resume of ['button', 'mode']) {
  const resumeGuide = result => flush(() => resume === 'button'
    ? result.current.autoPlayPlayPause() : result.current.switchPlayMode('guidePlay'));

  test(`resuming guide via ${resume} before a step tick preserves the remaining half-second`, async () => {
    const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 10000' });
    await flush(() => result.current.switchPlayMode('guidePlay'));
    // The first timer consumes one millisecond of the authored song clock.
    await tick(1); await tick(499); await draw();
    const target = result.current.state.padStates[0][0].guideTargetWallTimeMs;
    assert.equal(target - now, 500);
    await flush(() => result.current.autoPlayPlayPause());
    // Both inputs happen before the sequencer can scan a step.
    await resumeGuide(result);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][0].guide, true);
    assert.equal(result.current.state.padStates[0][0].guideTargetWallTimeMs, target);
    await tick(498); await draw();
    assert.equal(result.current.state.padStates[0][0].guide, true);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][0].guide, false);
  });

  test(`resuming guide via ${resume} after scanning only a chain keeps the remaining delay`, async () => {
    const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\no 1 2\nf 1 2\nd 10000' });
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(999); await tick(100); await draw();
    await flush(() => result.current.autoPlayPlayPause());
    await tick(200); await draw();
    assert.equal(result.current.state.chainStates.some(chain => chain.guide), true);
    await resumeGuide(result);
    await tick(1); await tick(199);
    await flush(() => result.current.setChain(1));
    await tick(1); await tick(1); await draw();
    const pad = result.current.state.padStates[0][1];
    assert.equal(pad.guide, true, 'finding another chain without scanning a pad must preserve song time');
    // Of the remaining 900 ms, 200 ms elapse before the chain prompt, then one tick draws the pad.
    const remainingMs = 699;
    assert.equal(pad.guideTargetWallTimeMs - now, remainingMs);
    await tick(remainingMs - 1); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, true);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, false);
  });

  test(`resuming guide via ${resume} after a chain-only scan keeps additional wait lines`, async () => {
    const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\nd 1000\no 1 2\nf 1 2\nd 10000' });
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(999); await tick(100); await draw();
    await flush(() => result.current.autoPlayPlayPause());
    await tick(200); await draw();
    await resumeGuide(result);
    await tick(1); await tick(199);
    await flush(() => result.current.setChain(1));
    await tick(900); await draw();
    assert.equal(result.current.state.autoPlayEnabled, true, 'the unconsumed wait must not end the song early');
    const pad = result.current.state.padStates[0][1];
    assert.equal(pad.guide, true);
    assert.equal(pad.guideTargetWallTimeMs - now, 800);
    await tick(799); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, true);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, false);
  });

  test(`resuming guide via ${resume} while awaiting a chain preserves the next note lead time`, async () => {
    const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\no 1 2\nf 1 2\nd 10000' });
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(999); await tick(200); await draw();
    const progress = result.current.state.autoPlayProgress;
    await flush(() => result.current.autoPlayPlayPause());
    await tick(200); await draw();
    assert.equal(result.current.state.autoPlayProgress, progress, 'waiting for a chain does not scan a step');
    await resumeGuide(result);
    await tick(1);
    await flush(() => result.current.setChain(1));
    await tick(1); await tick(1); await draw();
    const pad = result.current.state.padStates[0][1];
    assert.equal(pad.guide, true);
    assert.equal(pad.guideTargetWallTimeMs - now, 799);
    await tick(798); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, true);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, false);
  });
}


for (const resume of ['button', 'mode']) {
  const resumeGuide = result => flush(() => resume === 'button'
    ? result.current.autoPlayPlayPause() : result.current.switchPlayMode('guidePlay'));

  test(`resuming guide via ${resume} after a completed step keeps the delay before another chain`, async () => {
    const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 1000\nc 2\no 1 1\nf 1 1\nd 10000' });
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(1000); await tick(100);
    await flush(() => result.current.autoPlayPlayPause());
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, true);
    await flush(() => { result.current.padTouchOn(0, 1); result.current.padTouchOff(0, 1); });
    await tick(1); await draw();
    assert.equal(result.current.state.chainStates.some(chain => chain.guide), true);
    await tick(200);
    await resumeGuide(result);
    await tick(1); await tick(200);
    await flush(() => result.current.setChain(1));
    await tick(1); await tick(1); await draw();
    const pad = result.current.state.padStates[0][0];
    assert.equal(pad.guide, true, 'the unread delay must leave time to show the next chain pad');
    assert.equal(pad.guideTargetWallTimeMs - now, 798);
    await tick(797); await draw();
    assert.equal(result.current.state.padStates[0][0].guide, true);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][0].guide, false);
  });

  for (const firstTickMs of [1, 300, 1000]) test(`resuming guide via ${resume} after a long chain wait retains its full guide with a ${firstTickMs}ms first tick`, async () => {
    const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\no 1 2\nf 1 2\nd 10000' });
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(1000); await tick(200); await tick(1500);
    await flush(() => result.current.autoPlayPlayPause());
    await tick(200);
    await resumeGuide(result);
    await tick(firstTickMs);
    await flush(() => result.current.setChain(1));
    await tick(1); await tick(1); await draw();
    const pad = result.current.state.padStates[0][1];
    assert.equal(pad.guide, true, 'waiting for a chain must not consume its pad deadline');
    assert.equal(pad.guideTargetWallTimeMs - now, 798);
    await tick(797); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, true);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, false);
  });
}

for (const resume of ['button', 'mode']) test(`resuming guide via ${resume} restores the chain prompt until selection`, async () => {
  const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\no 1 2\nf 1 2\nd 10000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(1000); await tick(200); await draw();
  assert.equal(result.current.state.chainStates[9].guide, true);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(500); await draw();
  assert.equal(result.current.state.chainStates[9].guide, true, 'paused practice must keep the waiting chain visible');
  await flush(() => resume === 'button' ? result.current.autoPlayPlayPause() : result.current.switchPlayMode('guidePlay'));
  for (let i = 0; i < 5; i++) {
    await tick(500); await draw();
    assert.equal(result.current.state.chainStates[9].guide, true, 'the waiting chain must remain visible until selected');
  }
  await flush(() => result.current.setChain(1));
  await tick(1); await tick(1); await draw();
  assert.equal(result.current.state.chainStates[9].guide, false);
  assert.equal(result.current.state.padStates[0][1].guide, true);
  assert.equal(result.current.state.padStates[0][1].guideTargetWallTimeMs - now, 798);
});

for (const pauseMs of [100, 300]) test(`switching paused practice to autoplay keeps the delay after ${pauseMs}ms`, async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nf 1 1\nd 1000\nc 2\no 1 1\nf 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  // The initial timer is part of authored song time.
  await tick(1); await tick(pauseMs - 1);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(500);
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1000 - pauseMs - 1);
  assert.equal(starts.length, 0, 'autoplay must keep the unconsumed delay when step practice scanned no pads');
  await tick(1);
  assert.equal(starts.length, 1);
  assert.equal(result.current.state.chain, 1);
});

test('switching autoplay to guide skips earlier pads at the same song time', async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nc 2\no 1 2\nd 300\no 1 1\nf 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1);
  assert.equal(result.current.state.chain, 1);
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await draw();
  assert.equal(result.current.state.chainStates.some(chain => chain.guide), false, 'a consumed pad must never send the user back to an earlier chain');
  assert.equal(result.current.state.chain, 1);
});

for (const selected of [0, 2]) test(`a chain choice of ${selected} cancels the pending wormhole`, async () => {
  const { result } = await mount({ wormhole: true });
  await flush(() => result.current.padTouchOn(0, 0));
  await tick(50);
  await flush(() => result.current.setChain(selected));
  await tick(50);
  assert.equal(result.current.state.chain, selected);
});

test('leaving the player cancels its pending wormhole', async () => {
  const { result } = await mount({ wormhole: true });
  await flush(() => result.current.padTouchOn(0, 0));
  await flush(() => result.current.unload());
  await tick(100);
  assert.equal(result.current.state.chain, 0);
});

test('without a user chain choice a wormhole still changes chain after 100 ms', async () => {
  const { result } = await mount({ wormhole: true });
  await flush(() => result.current.padTouchOn(0, 0));
  await tick(99); assert.equal(result.current.state.chain, 0);
  await tick(1); assert.equal(result.current.state.chain, 1);
});

test('destroy prevents the sound engine from calling its chain observer later', async () => {
  const { result } = await mount({ wormhole: true });
  const changes = [];
  const sound = new real.SoundEngine(result.current.state.unipack, () => 0, c => changes.push(c));
  sound.soundOn(0, 0);
  sound.destroy();
  await tick(100);
  assert.deepEqual(changes, []);
});

test('a keyboard chain choice cancels the pending wormhole', async () => {
  const { result } = await mount({ wormhole: true });
  await flush(() => result.current.padTouchOn(0, 0));
  await flush(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F3' })));
  await tick(100);
  assert.equal(result.current.state.chain, 2);
});

test('overlapping wormholes without a user choice keep their original order', async () => {
  const { result } = await mount({ wormhole: true });
  const pack = result.current.state.unipack;
  pack.soundTable[0][0][1][0].wormhole = 2;
  await flush(() => result.current.padTouchOn(0, 0));
  await tick(50);
  await flush(() => result.current.padTouchOn(0, 1));
  await tick(50); assert.equal(result.current.state.chain, 1);
  await tick(50); assert.equal(result.current.state.chain, 2);
});

test('returning to paused guide practice does not restore its obsolete timed guide', async () => {
  const { result } = await mount({ autoPlay: 'd 500\no 1 1\nf 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(100); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await flush(() => result.current.autoPlayPlayPause()); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, false);
  await visibility(true); await tick(5000); await visibility(false); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, false);
  assert.equal(result.current.state.autoPlayPlaying, false);
});


test('a controller chain choice cancels the pending wormhole', async () => {
  const { result } = await mount({ wormhole: true });
  await flush(() => result.current.padTouchOn(0, 0));
  await flush(() => midiListener.onChainTouch(2));
  await tick(100);
  assert.equal(result.current.state.chain, 2);
});

test('a gesture while hidden does not resume suspended audio', async () => {
  await mount();
  await visibility(true);
  const resumes = audio.resumes;
  await flush(() => document.dispatchEvent(new window.Event('pointerdown')));
  assert.equal(audio.resumes, resumes);
  assert.equal(audio.state, 'suspended');
});


test('an obsolete resume cannot restart a new pack after unloading', async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(100);
  await visibility(true);
  let finishResume;
  const oldAudio = audio;
  oldAudio.pendingResume = new Promise(resolve => { finishResume = resolve; });
  await visibility(false);
  await flush(() => result.current.unload());
  await flush(finishResume); await tick(5000);
  assert.equal(oldAudio.state, 'closed');
  assert.equal(result.current.state.loaded, false);
  assert.equal(starts.length, 1);
});


test('an explicit autoplay chain cancels a pending wormhole without a second manual move', async () => {
  const { result } = await mount({ wormhole: true, autoPlay: 'o 1 1\nd 50\nc 3\nd 1000' });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1); assert.equal(result.current.state.chain, 0);
  assert.equal(starts.length, 1);
  await tick(50); assert.equal(result.current.state.chain, 2);
  await tick(51); assert.equal(result.current.state.chain, 2);
});

test('pause preserves the unplayed part of a delay', async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nd 1000\no 1 2\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1);
  await tick(500); assert.equal(starts.length, 1);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(3000);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(498); assert.equal(starts.length, 1);
  await tick(1); assert.equal(starts.length, 2);
});

for (const action of ['autoPlayPlayPause', 'autoPlayNext', 'autoPlayPrev', 'stop']) {
  test(`${action} ends endless light animations from every chain`, async () => {
    const { result } = await mount({ autoPlay: 'o 1 1\n' + 'f 1 2\n'.repeat(45) + 'c 2\nd 10000\no 1 2', ledName: '1 1 1 0', led: 'o 2 2 a 5\nd 10\nf 2 2\nd 10' });
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1); await tick(4); await draw();
    assert.notEqual(result.current.state.padStates[1][1].color, 'transparent');
    await flush(() => action === 'stop' ? result.current.switchPlayMode('autoPlay') : result.current[action]());
    for (let i = 0; i < 10; i++) { await tick(4); await draw(); assert.equal(result.current.state.padStates[1][1].color, 'transparent'); }
  });
}

test('natural autoplay end preserves a finite animation and its final lights', async () => {
  const { result } = await mount({ autoPlay: 't 1 1\nd 100\nf 1 2', led: 'o 2 2 a 5\nd 2000\no 2 1 a 9' });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(4); await tick(4); await draw();
  const lit = result.current.state.padStates[1][1].color;
  assert.notEqual(lit, 'transparent');
  await tick(100); await draw();
  assert.equal(result.current.state.autoPlayEnabled, false);
  assert.equal(result.current.state.padStates[1][1].color, lit);
  await tick(1900); await draw();
  assert.notEqual(result.current.state.padStates[1][0].color, 'transparent');
});

test('step practice waits for the last group and clears its guide after the press', async () => {
  const { result } = await mount({ autoPlay: 't 1 1' });
  await flush(() => result.current.switchPlayMode('stepPractice'));
  await tick(1); await draw();
  assert.equal(result.current.state.autoPlayEnabled, true);
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await flush(() => result.current.padTouchOn(0, 0, 'finger'));
  await tick(1); await draw();
  assert.equal(result.current.state.autoPlayEnabled, false);
  assert.equal(result.current.state.padStates[0][0].guide, false);
});

for (const direct of [false, true]) test(`opening another pack resets session options with direct replacement ${direct}`, async () => {
  const { result, data } = await mount();
  await flush(() => {
    result.current.switchPlayMode('stepPractice');
    result.current.toggleRecording();
    result.current.toggleProLightMode();
    result.current.toggleTraceLog();
    result.current.toggleHideUI();
    result.current.setWatermark(false);
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '1', code: 'Digit1' }));
  });
  const oldMidi = midiConnections.at(-1);
  const oldAudio = audio;
  await flush(() => { if (!direct) result.current.unload(); });
  await flush(() => result.current.loadUniPack(data));
  for (const key of ['autoPlayEnabled', 'autoPlayPlaying', 'autoPlayControlsVisible', 'practiceMode', 'recording', 'proLightMode', 'traceLog', 'hideUI']) assert.equal(result.current.state[key], false, key);
  assert.equal(result.current.state.watermark, false, 'the watermark keeps the last choice');
  assert.equal(oldMidi.released, true);
  assert.equal(oldAudio.state, 'closed');
  const count = starts.length;
  await flush(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '1', code: 'Digit1' })));
  assert.equal(starts.length, count + 1, 'the old held keyboard key must not suppress the new press');
});

for (const second of ['screen', 'keyboard', 'midi']) for (const releaseFirst of ['first', 'second']) test(`each player input releases its own sound and lights (${second}, ${releaseFirst} first)`, async () => {
  const { result } = await mount({ keySound: '1 1 1 a.wav 0', ledName: '1 1 1 0', led: 'o 2 2 a 5\nd 1000' });
  await flush(() => result.current.setFeedbackLight(true));
  await flush(() => result.current.padTouchOn(0, 0, 'first'));
  await tick(4);
  const secondInput = down => second === 'screen'
    ? result.current[down ? 'padTouchOn' : 'padTouchOff'](0, 0, 'second')
    : second === 'midi' ? midiListener.onPadTouch(0, 0, down)
    : window.dispatchEvent(new window.KeyboardEvent(down ? 'keydown' : 'keyup', { key: '1', code: 'Digit1' }));
  await flush(() => secondInput(true));
  await tick(4); await draw();
  await flush(() => releaseFirst === 'first' ? result.current.padTouchOff(0, 0, 'first') : secondInput(false));
  await tick(4); await draw();
  assert.equal(sources.at(-1).stopped, releaseFirst === 'second');
  assert.equal(result.current.state.padStates[0][0].pressedIsWinning, true);
  assert.equal(result.current.state.padStates[1][1].color === 'transparent', releaseFirst === 'second');
  assert.equal(result.current.state.padStates[0][0].pressed, true);
  await flush(() => releaseFirst === 'first' ? secondInput(false) : result.current.padTouchOff(0, 0, 'first'));
  await tick(4); await draw();
  assert.equal(sources.at(-1).stopped, true);
  assert.equal(result.current.state.padStates[1][1].color, 'transparent');
  assert.equal(result.current.state.padStates[0][0].pressed, false);
});

for (const playerAt of [0, 500]) test(`player and autoplay own independent sound and lights (player at ${playerAt})`, async () => {
  const { result } = await mount({ keySound: '1 1 1 a.wav 0', ledName: '1 1 1 0', led: 'o 2 2 a 5\nd 1000', autoPlay: 'd 300\no 1 1\nd 700\nf 1 1\nd 1000' });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1);
  if (playerAt === 0) await flush(() => result.current.padTouchOn(0, 0, 'finger'));
  await tick(300); await tick(4);
  if (playerAt === 500) {
    await tick(196); await flush(() => result.current.padTouchOn(0, 0, 'finger'));
    await tick(4); await tick(496);
  } else {
    await tick(196); await flush(() => result.current.padTouchOff(0, 0, 'finger'));
    await tick(4); await draw();
    assert.equal(sources[1].stopped, false, 'player release must preserve autoplay sound');
    assert.notEqual(result.current.state.padStates[1][1].color, 'transparent');
    await tick(496);
  }
  await tick(4); await draw();
  const player = sources[playerAt === 0 ? 0 : 1];
  const auto = sources[playerAt === 0 ? 1 : 0];
  assert.equal(auto.stopped, true);
  if (playerAt === 500) {
    assert.equal(player.stopped, false);
    assert.notEqual(result.current.state.padStates[1][1].color, 'transparent');
    await flush(() => result.current.padTouchOff(0, 0, 'finger'));
    await tick(4); await draw();
    assert.equal(player.stopped, true);
  }
});

test('repeated autoplay presses across chains leave no unreachable endless sound', async () => {
  const { result } = await mount({ keySound: '1 1 1 a.wav 0\n2 1 1 a.wav', autoPlay: 'o 1 1\nc 2\no 1 1\nd 500\nf 1 1\nd 1000' });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1);
  assert.equal(sources[0].stopped, false);
  await tick(500);
  assert.equal(sources[0].stopped, true, 'off must release the earlier chain\'s endless sound');
});


test('late MIDI connection status from the previous pack cannot replace the new connection', async () => {
  let finishOld;
  midiConnectGate = new Promise(resolve => { finishOld = resolve; });
  const { result, data } = await mount();
  nextMidiConnected = true;
  await flush(() => result.current.loadUniPack(data));
  assert.equal(result.current.state.midiConnected, true);
  await flush(finishOld);
  assert.equal(result.current.state.midiConnected, true);
  assert.equal(result.current.state.midiInputName, 'Launchpad X');
});

test('seeking while paused starts the remaining clock at the new position', async () => {
  const song = 'o 1 1\nf 1 1\nd 1000\n'.repeat(20);
  const { result } = await mount({ autoPlay: song });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(100);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1000);
  await flush(() => result.current.autoPlayNext());
  await tick(2000);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1);
  await tick(998); assert.equal(starts.length, 1);
  await tick(1); assert.equal(starts.length, 2);
});

test('pad lights commit even while the browser delays animation frames', async () => {
  const frames = new Map();
  window.requestAnimationFrame = run => { const id = ++nextId; frames.set(id, run); return id; };
  window.cancelAnimationFrame = id => frames.delete(id);
  const { result } = await mount({ led: 'o 1 2 a 5\nd 1000\nf 1 2' });
  await flush(() => result.current.padTouchOn(0, 0));
  await tick(4);
  assert.notEqual(result.current.state.padStates[0][1].color, 'transparent', 'a due light must not wait for a later animation-frame callback');
});

test('a due light commits before React waits for another browser task', async () => {
  const { result } = await mount({ led: 'o 1 2 a 5\nd 1000\nf 1 2' });
  await flush(() => result.current.padTouchOn(0, 0));
  await act(async () => {
    now += 4;
    audio.currentTime += 0.004;
    for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.run();
    // Keep React's deferred work queued while the engine's light microtask runs. A visible
    // light must commit there, rather than depend on a later scheduler task getting CPU time.
    await new Promise(queueMicrotask);
    assert.notEqual(result.current.state.padStates[0][1].color, 'transparent');
  });
});

test('pad-only light commits keep an unchanged chain snapshot while real chain changes still publish', async () => {
  const { result } = await mount({ led: 'o 1 2 a 5\nd 1000\nf 1 2' });
  const chains = result.current.state.chainStates;
  await flush(() => result.current.padTouchOn(0, 0));
  await tick(4);
  assert.strictEqual(result.current.state.chainStates, chains, 'unchanged chains must not force chain bars into a pad light commit');
  await flush(() => result.current.setChain(1));
  assert.notStrictEqual(result.current.state.chainStates, chains);
  assert.equal(result.current.state.chain, 1);
  assert.notEqual(result.current.state.chainStates[9].color, chains[9].color);
});


test('visibility mutes output before a slow sequencer pause callback', async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nf 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1);
  assert.equal(starts.length, 1);
  let value = audio.outputGain.value;
  assert.ok(value > 0);
  let mutedAt = null;
  Object.defineProperty(audio.outputGain, 'value', {
    get: () => value,
    set: next => { value = next; if (next === 0) mutedAt = now; },
  });
  const suspend = real.AutoPlayRunner.prototype.setSuspended;
  mock.method(real.AutoPlayRunner.prototype, 'setSuspended', function (hidden, ...args) {
    if (hidden) {
      now += 80;
      if (audio.state === 'running') audio.currentTime += 0.08;
    }
    suspend.call(this, hidden, ...args);
  });
  const hiddenAt = now;
  await visibility(true);
  assert.notEqual(mutedAt, null);
  assert.ok(mutedAt - hiddenAt < 50, 'a slow runner must not hold up the output mute request');
  assert.equal(value, 0);
});

test('hiding ends its task once output is muted and clears the lights in the next task', async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await draw();
  assert.notEqual(result.current.state.padStates[0][0].color, 'transparent');
  assert.ok(audio.outputGain.value > 0);
  // Firefox applies the mute only after the hide task, React commits included, has finished.
  await visibility(true);
  assert.equal(audio.outputGain.value, 0);
  assert.ok(sources.every(source => source.stopped));
  assert.notEqual(result.current.state.padStates[0][0].color, 'transparent', 'the hide task must not redraw the pads');
  await draw();
  assert.ok(result.current.state.padStates.flat().every(p => !p.pressed && !p.guide && p.color === 'transparent'));
  assert.equal(result.current.state.autoPlayPlaying, false);
});

test('a return before the cleanup task clears the old lights before restoring playback', async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await draw();
  await visibility(true); await visibility(false);
  assert.ok(result.current.state.padStates.flat().every(p => p.color === 'transparent'));
  assert.equal(result.current.state.autoPlayPlaying, false);
  const lit = starts.length;
  await draw(); await tick(10000);
  assert.equal(starts.length, lit, 'the pending cleanup must not run twice or restart the song');
});

test('leaving the page clears the controller lights in the hide task', async () => {
  nextMidiConnected = true;
  const { result } = await mount({ autoPlay: 'o 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await draw();
  midiLog.length = 0;
  // Navigation sends both in one task, and the page runs no task after it.
  await flush(() => {
    hidden = true;
    document.dispatchEvent(new window.Event('visibilitychange'));
    window.dispatchEvent(new window.Event('pagehide'));
  });
  assert.ok(midiLog.some(event => event[0] === 'clear'), 'the controller is cleared before the page goes away');
});

test('a key held while hiding is released without a redraw in the hide task', async () => {
  const { result } = await mount();
  await flush(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '1', code: 'Digit1' }))); await draw();
  assert.equal(result.current.state.padStates[0][0].pressed, true);
  await visibility(true);
  assert.equal(audio.outputGain.value, 0);
  assert.equal(result.current.state.padStates[0][0].pressed, true, 'the hide task must not redraw the released key');
  await draw();
  assert.equal(result.current.state.padStates[0][0].pressed, false);
});

for (const restore of ['dialog', 'gesture', 'play']) test(`a ${restore} before the cleanup task clears the old lights first`, async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await draw();
  assert.notEqual(result.current.state.padStates[0][0].color, 'transparent');
  await flush(() => restore === 'dialog' ? result.current.setKeyboardBlocked(true) : window.dispatchEvent(new window.Event('blur')));
  if (restore === 'dialog') await flush(() => result.current.setKeyboardBlocked(false));
  if (restore === 'gesture') await flush(() => document.dispatchEvent(new window.Event('pointerdown')));
  if (restore === 'play') {
    await flush(() => result.current.autoPlayPlayPause());
    await draw();
    assert.equal(result.current.state.autoPlayPlaying, true, 'the old cleanup must not stop the new Play');
    return;
  }
  assert.ok(result.current.state.padStates.flat().every(p => p.color === 'transparent'));
});

for (const selected of ['autoPlay', 'guidePlay', 'stepPractice']) {
 for (const interruption of ['hidden', 'blur', 'dialog', 'audio', 'pagehide']) {
  for (const hiddenFor of [1000, 10000]) test(`manual interruption ${interruption} preserves ${selected} after ${hiddenFor} ms`, async () => {
    const { result } = await mount({ autoPlay: 'on 1 1\nd 2000\non 1 2\nd 2000', keySound: '1 1 1 a.wav 0\n1 1 2 a.wav 0' });
    await flush(() => result.current.switchPlayMode(selected)); await tick(100); await draw();
    const progress = result.current.state.autoPlayProgress;
    await flush(() => {
      if (interruption === 'hidden') { hidden = true; document.dispatchEvent(new window.Event('visibilitychange')); }
      if (interruption === 'blur' || interruption === 'pagehide') window.dispatchEvent(new window.Event(interruption));
      if (interruption === 'dialog') result.current.setKeyboardBlocked(true);
      if (interruption === 'audio') { audio.state = 'interrupted'; audio.onstatechange?.(); }
    });
    await tick(hiddenFor);
    await visibility(false);
    await flush(() => result.current.setKeyboardBlocked(false)); await draw();
    assert.equal(result.current.state.autoPlayPlaying, false, 'return waits for explicit play');
    assert.equal(result.current.playMode, selected, 'selected practice mode survives');
    assert.equal(result.current.state.autoPlayProgress, progress);
    assert.ok(sources.every(source => source.stopped), 'interruption stops even finite sources');
    assert.ok(result.current.state.padStates.flat().every(p => !p.pressed && !p.guide && p.color === 'transparent'));
    const count = starts.length;
    await tick(10000); assert.equal(starts.length, count);
    await flush(() => document.dispatchEvent(new window.Event('pointerdown')));
    await tick(10000); assert.equal(starts.length, count, 'a generic gesture must not resume the song');
    await flush(() => result.current.autoPlayPlayPause());
    assert.equal(result.current.playMode, selected);
    assert.equal(result.current.state.autoPlayProgress, progress, 'resumption never seeks or replays a press');
  });
 }
}

for (const loop of [1, 0]) test(`lighting discard clears loop ${loop} and queued lights while audio proceeds`, async () => {
  const { result } = await mount({ autoPlay: 'on 1 1\nd 20000\noff 1 1', ledName: `1 1 1 ${loop}` });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(4); await draw();
  assert.notEqual(result.current.state.padStates[0][0].color, 'transparent');
  await flush(() => result.current.toggleLed()); await draw();
  assert.equal(result.current.state.autoPlayPlaying, true);
  assert.equal(sources[0].stopped, false);
  await flush(() => result.current.padTouchOn(0, 0));
  await tick(10000); await flush(() => result.current.toggleLed()); await tick(4); await draw();
  assert.equal(result.current.state.padStates[0][1].color, 'transparent', 'old delayed light never returns');
  await flush(() => result.current.padTouchOn(0, 0)); await tick(4); await draw();
  assert.notEqual(result.current.state.padStates[0][0].color, 'transparent', 'new input can light again');
});


for (const refusal of ['reject', 'not running']) test(`manual Play after ${refusal} requires another Play request`, async () => {
  const { result } = await mount({ autoPlay: 'touch 1 1\nd 2000\ntouch 1 2' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await tick(500);
  const progress = result.current.state.autoPlayProgress;
  await visibility(true); await tick(1000);
  const resume = audio.resume.bind(audio);
  audio.resume = async () => { if (refusal === 'reject') throw new Error('denied'); };
  await visibility(false);
  await flush(() => result.current.autoPlayPlayPause()); await tick(10000);
  assert.equal(result.current.state.autoPlayPlaying, false);
  assert.equal(result.current.state.autoPlayProgress, progress);
  assert.deepEqual(result.current.audioStart, { phase: 'failed', retry: false, visible: true, intent: { kind: 'resume' } });
  audio.resume = resume;
  await flush(() => { audio.state = 'running'; audio.onstatechange?.(); });
  await tick(10000); assert.equal(starts.length, 1, 'permission alone must not satisfy the failed request');
  // The failure notice holds the player: only its Try again asks again.
  await flush(() => result.current.autoPlayPlayPause()); await tick(10000);
  assert.equal(starts.length, 1, 'Play behind the notice must not start');
  await flush(() => result.current.retryAudioStart());
  assert.equal(result.current.audioStart, null);
  await tick(1498); assert.equal(starts.length, 1);
  await tick(1); assert.equal(starts.length, 2);
});

test('pads beside the audio start indicator light at once but sound neither then nor after Try again', async () => {
  const { result } = await mount({ autoPlay: 'touch 1 1\nd 2000\ntouch 1 2' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await tick(500);
  await visibility(true); await tick(1000);
  const resume = audio.resume.bind(audio);
  audio.resume = async () => { throw new Error('denied'); };
  await visibility(false);
  await flush(() => result.current.autoPlayPlayPause()); await tick(10000);
  assert.equal(result.current.audioStart?.visible, true);
  const before = starts.length;
  await flush(() => result.current.padTouchOn(0, 0, 'pointer-9', 'mouse')); await draw();
  assert.equal(result.current.state.padStates[0][0].pressed, true, 'the pad lights at once');
  await flush(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '1', code: 'Digit1' }))); await draw();
  assert.equal(starts.length, before, 'no sound beside the indicator');
  audio.resume = resume;
  await flush(() => result.current.retryAudioStart());
  assert.equal(result.current.audioStart, null);
  await tick(1);
  assert.equal(starts.length, before, 'the presses made beside it never sound later');
  await flush(() => { result.current.padTouchOff(0, 0, 'pointer-9'); result.current.pointerEnd('pointer-9', true); });
  await flush(() => window.dispatchEvent(new window.KeyboardEvent('keyup', { key: '1', code: 'Digit1' })));
  await flush(() => result.current.padTouchOn(0, 0, 'pointer-10', 'mouse'));
  assert.equal(starts.length, before + 1, 'a new press plays');
});

test('a pending manual Play cannot survive another interruption or pack replacement', async () => {
  const { result, data } = await mount({ autoPlay: 'touch 1 1\nd 2000\ntouch 1 2' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1);
  await visibility(true); await visibility(false);
  let finish; audio.pendingResume = new Promise(resolve => { finish = resolve; });
  let pending;
  await flush(() => { pending = result.current.autoPlayPlayPause(); });
  await visibility(true); await visibility(false);
  await flush(() => result.current.loadUniPack(data));
  await flush(finish); await pending; await tick(10000);
  assert.equal(starts.length, 1);
  assert.equal(result.current.state.autoPlayEnabled, false);
});

test('manual resumption preserves remaining wait, releases all inputs and never repeats past presses', async () => {
  const { result } = await mount({ autoPlay: 'on 1 1\nd 2000\non 1 2\nd 2000', keySound: '1 1 1 a.wav 0\n1 1 2 a.wav 0' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await tick(500);
  await flush(() => result.current.padTouchOn(0, 1, 'finger'));
  await visibility(true); await tick(1000); await visibility(true); await tick(10000); await visibility(false);
  await flush(() => result.current.autoPlayPlayPause()); await tick(1498);
  assert.equal(starts.length, 2);
  await tick(1); assert.equal(starts.length, 3);
  assert.equal(result.current.state.padStates[0][0].pressed, false);
  assert.equal(result.current.state.padStates[0][1].pressed, true);
});

test('interruption cancels pending chain moves and rejects hidden input', async () => {
  const { result } = await mount({ wormhole: true });
  await flush(() => result.current.padTouchOn(0, 0, 'finger')); await tick(50);
  await visibility(true);
  await flush(() => result.current.padTouchOn(0, 0, 'late')); await tick(10000);
  await visibility(false); await tick(10000);
  assert.equal(starts.length, 1); assert.equal(result.current.state.chain, 0);
});

test('opening a menu inside the player does not interrupt autoplay', async () => {
  const { result } = await mount({ autoPlay: 'touch 1 1\nd 2000\ntouch 1 2' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1);
  await flush(() => result.current.setMidiUiContext({ optionPanelOpen: true }));
  assert.equal(result.current.state.autoPlayPlaying, true);
  await tick(2000); assert.equal(starts.length, 2);
});


// A hand press made on each input the way the browser delivers it: a key reaches the document first.
const handPress = {
  screen: (result, down) => down ? result.current.padTouchOn(0, 0, 'finger') : result.current.padTouchOff(0, 0, 'finger'),
  keyboard: (_result, down) => document.body.dispatchEvent(new window.KeyboardEvent(down ? 'keydown' : 'keyup', { key: '1', code: 'Digit1', bubbles: true })),
  launchpad: (_result, down) => midiListener.onPadTouch(0, 0, down),
};
const interruptions = {
  hidden: { leave: () => visibility(true), back: () => visibility(false) },
  blur: { leave: () => flush(() => window.dispatchEvent(new window.Event('blur'))), back: () => flush(() => window.dispatchEvent(new window.Event('focus'))) },
};

for (const selected of ['autoPlay', 'guidePlay', 'stepPractice']) for (const [interruption, { leave, back }] of Object.entries(interruptions)) {
  for (const [input, press] of Object.entries(handPress)) test(`a ${input} press while ${selected} waits after ${interruption} sounds and lights without moving the song`, async () => {
    const { result } = await mount({ autoPlay: 'd 2000\no 1 2\nf 1 2\nd 2000\no 2 1\nf 2 1\nd 2000' });
    await flush(() => result.current.switchPlayMode(selected)); await tick(1); await tick(500); await draw();
    const progress = result.current.state.autoPlayProgress;
    await leave(); await tick(1000); await back(); await draw();
    const count = starts.length;
    await flush(() => press(result, true)); await tick(4); await draw();
    assert.equal(starts.length, count + 1, 'the hand press sounds');
    assert.equal(result.current.state.padStates[0][0].pressed, true, 'the press shows on the pad');
    assert.notEqual(result.current.state.padStates[0][0].color, 'transparent', 'the pack lights the pad');
    await flush(() => press(result, false)); await tick(5000); await draw();
    assert.equal(starts.length, count + 1, 'the song keeps waiting');
    assert.equal(result.current.state.autoPlayPlaying, false, 'a hand press does not start the song');
    assert.equal(result.current.playMode, selected);
    assert.equal(result.current.state.autoPlayProgress, progress, 'a hand press does not move the song');
    assert.ok(result.current.state.padStates.flat().every(p => !p.guide), 'a hand press does not bring a guide back');
    if (selected !== 'autoPlay') return;
    await flush(() => result.current.autoPlayPlayPause());
    assert.equal(result.current.state.autoPlayProgress, progress);
    await tick(1498); assert.equal(starts.length, count + 1, 'Play continues the wait it stopped in');
    await tick(1); assert.equal(starts.length, count + 2);
  });
}

for (const [input, press] of Object.entries(handPress)) test(`a ${input} press on the owed step while step practice waits does not complete it`, async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nd 1000\no 1 2\nd 1000' });
  await flush(() => result.current.switchPlayMode('stepPractice')); await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await visibility(true); await tick(1000); await visibility(false); await draw();
  const count = starts.length;
  await flush(() => press(result, true)); await tick(1); await flush(() => press(result, false));
  await tick(1000); await draw();
  assert.equal(starts.length, count + 1, 'the hand press sounds');
  assert.ok(result.current.state.padStates.flat().every(p => !p.guide), 'the guide stays off until Play');
  await flush(() => result.current.autoPlayPlayPause()); await tick(1); await draw();
  assert.deepEqual(result.current.state.padStates[0].map(p => p.guide), [true, false], 'Play still owes the same step');
});

const optionPanel = (result, open) => flush(() => result.current.setMidiUiContext({ optionPanelOpen: open }));

for (const input of ['keyboard', 'launchpad']) test(`opening the options lets go of a pad held on the ${input}, which stays let go until released`, async () => {
  const { result } = await mount({ autoPlay: 'on 1 2\nd 2000\non 2 1\nd 2000', keySound: '1 1 1 a.wav 0\n1 1 2 a.wav 0\n1 2 1 a.wav 0' });
  const press = handPress[input];
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][1].pressed, true);
  const autoPlaySound = sources.at(-1);
  await flush(() => press(result, true)); await draw();
  const held = sources.at(-1);
  assert.equal(result.current.state.padStates[0][0].pressed, true);
  await optionPanel(result, true); await draw();
  assert.equal(held.stopped, true, 'the held sound stops when the options open');
  assert.equal(result.current.state.padStates[0][0].pressed, false, 'its press light goes off');
  assert.equal(autoPlaySound.stopped, false, 'what autoplay holds keeps sounding');
  assert.equal(result.current.state.padStates[0][1].pressed, true, 'what autoplay holds stays pressed');
  const count = starts.length;
  await flush(() => press(result, false)); await flush(() => press(result, true)); await draw();
  assert.equal(starts.length, count, 'a pad pressed while the options are open does not play');
  assert.equal(result.current.state.padStates[0][0].pressed, false);
  await flush(() => press(result, false));
  assert.equal(result.current.state.autoPlayPlaying, true, 'the options do not stop autoplay');
  await tick(2000); assert.equal(starts.length, count + 1, 'autoplay goes on behind the options');
  await optionPanel(result, false);
  await flush(() => press(result, true)); await draw();
  assert.equal(starts.length, count + 2, 'a press after the options close plays');
  assert.equal(result.current.state.padStates[0][0].pressed, true);
});

test('while the options are open the keyboard plays no pad or chain, and Space still switches autoplay', async () => {
  const { result } = await mount();
  const key = (type, init) => flush(() => document.body.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, ...init })));
  await optionPanel(result, true);
  await key('keydown', { key: '1', code: 'Digit1' }); await key('keyup', { key: '1', code: 'Digit1' });
  await key('keydown', { key: 'F2', code: 'F2' }); await tick(10); await draw();
  assert.equal(starts.length, 0, 'a pad key does not play behind the options');
  assert.equal(result.current.state.chain, 0, 'a chain key does not switch the chain behind the options');
  await key('keydown', { key: ' ', code: 'Space' });
  assert.equal(result.current.state.autoPlayEnabled, true, 'Space works as before');
  await key('keydown', { key: ' ', code: 'Space' });
  await optionPanel(result, false);
  await key('keydown', { key: 'F2', code: 'F2' }); await tick(10);
  assert.equal(result.current.state.chain, 1, 'chain keys work again once the options close');
});

test('a new manual press restores audio after interruption without starting a song', async () => {
  const { result } = await mount();
  await flush(() => result.current.padTouchOn(0, 0, 'finger')); await tick(4);
  await flush(() => window.dispatchEvent(new window.Event('blur')));
  await flush(() => { audio.state = 'running'; audio.onstatechange?.(); });
  await flush(() => document.dispatchEvent(new window.Event('pointerdown')));
  await flush(() => result.current.padTouchOn(0, 0, 'new-finger'));
  assert.ok(audio.outputGain.value > 0);
  assert.equal(starts.length, 2);
  assert.equal(result.current.state.autoPlayEnabled, false);
});


for (const selected of ['autoPlay', 'guidePlay']) test(`pausing the final wait preserves its remaining time in ${selected}`, async () => {
  const { result } = await mount({ autoPlay: 'touch 1 1\nd 2000' });
  await flush(() => result.current.switchPlayMode(selected)); await tick(1); await tick(499);
  await flush(() => result.current.autoPlayPlayPause()); await tick(10000);
  assert.equal(result.current.state.autoPlayEnabled, true, 'a paused final wait cannot end');
  await flush(() => result.current.autoPlayPlayPause()); await tick(1499);
  assert.equal(result.current.state.autoPlayEnabled, true);
  await tick(1); assert.equal(result.current.state.autoPlayEnabled, false);
});


test('a pack opened while already hidden waits until it is visible', async () => {
  hidden = true;
  const { result } = await mount();
  await visibility(false); await tick(1);
  window.dispatchEvent(new window.Event('focus'));
  document.dispatchEvent(new window.Event('pointerdown'));
  await tick(1);
  await flush(() => result.current.padTouchOn(0, 0, 'finger'));
  await tick(10); await draw();
  assert.notEqual(result.current.state.padStates[0][0].color, 'transparent', 'pad light must show after returning');
});

test('a visible pack starts fresh lights', async () => {
  const { result } = await mount();
  await flush(() => result.current.padTouchOn(0, 0, 'finger'));
  await tick(10); await draw();
  assert.notEqual(result.current.state.padStates[0][0].color, 'transparent');
});

test('step practice entered by pausing guide play ends after the last step', async () => {
  const { result } = await mount({ autoPlay: 'o 1 1\nf 1 1\nd 1000\no 2 1\nf 2 1' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(100);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(5); await draw();
  const guided = [];
  for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) if (result.current.state.padStates[x][y].guide) guided.push([x, y]);
  for (const [x, y] of guided) { await flush(() => result.current.padTouchOn(x, y, 'finger')); await tick(5); await flush(() => result.current.padTouchOff(x, y, 'finger')); }
  await tick(5000); await draw();
  assert.deepEqual(guided.length > 0, true, 'a guided pad expected');
  assert.equal(result.current.state.autoPlayEnabled, false, 'runner must end after the last step');
});

test('manual play keeps the screen awake after returning to the tab', async () => {
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => { wakeRequests++; return { release: async () => {} }; } } });
  const { result } = await mount();
  await tick(1);
  const before = wakeRequests;
  await visibility(true); await tick(1000); await visibility(false); await tick(1);
  document.dispatchEvent(new window.Event('pointerdown'));
  await tick(5);
  await flush(() => result.current.padTouchOn(0, 0, 'finger'));
  await tick(5);
  assert.ok(wakeRequests > before, `screen wake lock re-requested after return (requests ${before} -> ${wakeRequests})`);
});

for (const interruption of ['blur', 'dialog']) test(`the current chain light returns after ${interruption}`, async () => {
  nextMidiConnected = true;
  const { result } = await mount(); await tick(10);
  midiLog.length = 0;
  await flush(() => {
    if (interruption === 'blur') window.dispatchEvent(new window.Event('blur'));
    else result.current.setKeyboardBlocked(true);
  }); await tick(1);
  await flush(() => {
    if (interruption === 'blur') window.dispatchEvent(new window.Event('focus'));
    else result.current.setKeyboardBlocked(false);
  }); await tick(5);
  const lastClear = midiLog.findLastIndex(event => event[0] === 'clear');
  assert.ok(lastClear >= 0, 'interruption clears the device');
  assert.ok(midiLog.slice(lastClear + 1).some(event => event[0] === 'round' && event[1] === 8 && event[2] > 0), 'the selected chain is sent back to the device');
  assert.equal(result.current.state.autoPlayEnabled, false);
});


test('one Play resumes autoplay that was paused before interruption', async () => {
  const { result } = await mount({ autoPlay: 'touch 1 1\nd 2000\ntouch 1 2' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1); await tick(499);
  await flush(() => result.current.autoPlayPlayPause());
  await visibility(true); await tick(1000); await visibility(false);
  await flush(() => result.current.autoPlayPlayPause());
  assert.equal(result.current.state.autoPlayPlaying, true);
  await tick(1499); assert.equal(starts.length, 1);
  await tick(1); assert.equal(starts.length, 2);
});

for (const selected of ['guidePlay', 'stepPractice']) test(`manual resume restores a waiting chain guide in ${selected}`, async () => {
  nextMidiConnected = true;
  const { result } = await mount({ autoPlay: 'c 2\ntouch 1 1\nd 2000' });
  await flush(() => result.current.switchPlayMode(selected)); await tick(1); await draw();
  assert.equal(result.current.state.chainStates[9].guide, true);
  await flush(() => window.dispatchEvent(new window.Event('blur'))); await draw();
  assert.equal(result.current.state.chainStates[9].guide, false);
  await flush(() => window.dispatchEvent(new window.Event('focus'))); await draw();
  assert.equal(result.current.state.chainStates[9].guide, false, 'focus alone does not restore an old guide');
  midiLog.length = 0;
  await flush(() => result.current.autoPlayPlayPause()); await draw();
  assert.equal(result.current.state.chainStates[9].guide, true);
  assert.ok(midiLog.some(event => event[0] === 'round' && event[1] === 9 && event[2] > 0));
});


test('a mode request awaiting audio can start after the previous song ends', async () => {
  const { result } = await mount({ autoPlay: 'touch 1 1\nd 100' });
  await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1);
  let finish; audio.pendingResume = new Promise(resolve => { finish = resolve; }); audio.state = 'suspended';
  let pending; await flush(() => { pending = result.current.switchPlayMode('guidePlay'); });
  await tick(99); assert.equal(result.current.state.autoPlayEnabled, false);
  await flush(finish); await flush(() => pending);
  assert.equal(result.current.state.autoPlayEnabled, true);
  assert.equal(result.current.playMode, 'guidePlay');
});

for (const hiddenFor of [1000, 10000]) test(`manual guide resume restores only the unprocessed note after ${hiddenFor} ms`, async () => {
  const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 2000' });
  const startedAt = now;
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(499); await draw();
  assert.equal(result.current.state.padStates[0][0].guideTargetWallTimeMs, startedAt + 1000);
  await visibility(true); await tick(hiddenFor); await visibility(false); await draw();
  assert.ok(result.current.state.padStates.flat().every(pad => !pad.guide));
  await flush(() => result.current.autoPlayPlayPause());
  const resumedAt = now;
  await tick(1); await draw();
  const guides = result.current.state.padStates.flat().filter(pad => pad.guide);
  assert.equal(guides.length, 1, 'only the next unprocessed note is restored');
  assert.equal(result.current.state.padStates[0][0].guideTargetWallTimeMs, resumedAt + 500);
  await tick(498); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, false);
  await tick(200); await draw();
  assert.equal(result.current.state.padStates[0][1].guide, true);
  assert.equal(result.current.state.padStates[0][0].guide, false, 'the completed note must not return');
  assert.equal(starts.length, 0, 'a guide never replays a past press');
});

test('manual guide resume after a chain-only step scan preserves every remaining wait', async () => {
  const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\nd 1000\no 1 2\nf 1 2\nd 2000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(999); await tick(100); await draw();
  await flush(() => result.current.autoPlayPlayPause());
  await tick(200); await draw();
  assert.equal(result.current.state.chainStates.some(chain => chain.guide), true);
  await visibility(true); await tick(10000); await visibility(false); await draw();
  assert.ok(result.current.state.padStates.flat().every(pad => !pad.guide));
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(199);
  await flush(() => result.current.setChain(1));
  await tick(900); await draw();
  assert.equal(result.current.state.autoPlayEnabled, true);
  const pad = result.current.state.padStates[0][1];
  assert.equal(pad.guide, true);
  assert.equal(pad.guideTargetWallTimeMs - now, 800, 'the unread wait is not skipped when leaving step practice');
  await tick(799); await draw();
  assert.equal(result.current.state.padStates[0][1].guide, true);
  await tick(1); await draw();
  assert.equal(result.current.state.padStates[0][1].guide, false);
});

function deferScreenWakeLocks() {
  const requests = [];
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const lock = { released: false, async release() { this.released = true; }, addEventListener() {} };
    requests.push({ lock, resolve: () => resolve(lock) });
    return promise;
  } } });
  return requests;
}

for (const interruption of ['hidden', 'blur']) for (const playFirst of [true, false]) {
  test(`screen wake protection survives ${interruption} return when ${playFirst ? 'Play' : 'the lock reply'} arrives first`, async () => {
    const requests = deferScreenWakeLocks();
    const { result } = await mount();
    await flush(() => requests[0].resolve());
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1);
    if (interruption === 'hidden') await visibility(true);
    else await flush(() => window.dispatchEvent(new window.Event('blur')));
    assert.equal(requests[0].lock.released, true);
    if (interruption === 'hidden') await visibility(false);
    else await flush(() => window.dispatchEvent(new window.Event('focus')));
    assert.equal(requests.length, 2, 'return starts one pending request');
    if (!playFirst) await flush(() => requests[1].resolve());
    await flush(() => result.current.autoPlayPlayPause());
    if (playFirst) await flush(() => requests[1].resolve());
    assert.equal(result.current.state.autoPlayPlaying, true);
    assert.equal(requests.filter(request => !request.lock.released).length, 1, 'playing keeps one live screen lock');
    await flush(() => document.dispatchEvent(new window.Event('pointerdown')));
    assert.equal(requests.length, 2, 'gestures reuse the accepted lock');
  });
}

test('quick mode changes reuse the pending screen lock', async () => {
  const requests = deferScreenWakeLocks();
  const { result } = await mount();
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await flush(() => requests[0].resolve());
  assert.equal(result.current.playMode, 'guidePlay');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].lock.released, false);
});

for (const obsolete of ['hidden', 'dialog', 'unloaded', 'unmounted']) test(`a pending screen lock is released while ${obsolete}`, async () => {
  const requests = deferScreenWakeLocks();
  const view = await mount();
  if (obsolete === 'hidden') await visibility(true);
  if (obsolete === 'dialog') await flush(() => view.result.current.setKeyboardBlocked(true));
  if (obsolete === 'unloaded') await flush(() => view.result.current.unload());
  if (obsolete === 'unmounted') view.unmount();
  await flush(() => requests[0].resolve());
  assert.equal(requests[0].lock.released, true);
});

test('a new pack requests its screen lock without waiting for the previous pack reply', async () => {
  const requests = deferScreenWakeLocks();
  const { result, data } = await mount();
  await flush(() => result.current.loadUniPack(data));
  assert.equal(requests.length, 2);
  await flush(() => requests[1].resolve());
  await flush(() => requests[0].resolve());
  assert.equal(requests[0].lock.released, true);
  assert.equal(requests[1].lock.released, false);
});

for (const resume of [false, true]) test(`an unrelated task cannot separate a due note from its light${resume ? ' after resuming' : ''}`, async () => {
  const writes = [];
  const processEvent = real.LedRunner.prototype.processEvent;
  mock.method(real.LedRunner.prototype, 'processEvent', function (event, state) {
    if (event.type === 'on' && event.y === 1) writes.push(now);
    return processEvent.call(this, event, state);
  });
  const { result } = await mount({
    autoPlay: 'o 1 1\nf 1 1\nd 1500\no 1 2\nf 1 2\nd 10000',
    led: resume ? 'o 1 2 a 9' : 'o 1 1 a 5\nd 1500\nf 1 1\no 1 2 a 9',
    ledName: resume ? '1 1 2' : '1 1 1',
  });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1); await tick(4);
  if (resume) {
    await visibility(true); await tick(5000); await visibility(false);
    await flush(() => result.current.autoPlayPlayPause());
  }
  const due = starts[0] + 1500 + (resume ? 5000 : 0);
  // Dispatch due timers in deadline order. A separate ready task takes 200 ms immediately after
  // the task which plays note two, before any later timer task can begin.
  await flush(() => {
    audio.currentTime += (due - now) / 1000; now = due;
    for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at > now || !timers.delete(id)) continue;
      timer.run();
      if (starts.length === 2 && writes.length === 0) { now += 200; audio.currentTime += 0.2; }
    }
  });
  assert.equal(starts[1], due, 'the second note is due before the unrelated task');
  assert.equal(writes.length, 1);
  assert.ok(writes[0] - starts[1] < 50, `light was separated from its note by ${writes[0] - starts[1]} ms`);
});


for (const via of ['mode', 'button']) {
  test(`playing guide switched to autoplay via ${via}${via === 'button' ? ' before a step tick' : ''} keeps the remaining delay`, async () => {
    const { result } = await mount({ autoPlay: 'o 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 10000' });
    const songStartedAt = now;
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(99);
    if (via === 'button') await flush(() => result.current.autoPlayPlayPause());
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1); await draw();
    assert.equal(starts.length, 0, 'the second note must not play immediately after switching modes');
    // Include the initial timer in the authored 1000 ms delay.
    await tick(898);
    assert.equal(starts.length, 0);
    await tick(1);
    assert.equal(starts.length, 1);
    assert.equal(starts[0], songStartedAt + 1000);
  });

  test(`playing autoplay switched to guide via ${via} keeps the next pad deadline`, async () => {
    const { result } = await mount({ autoPlay: 'o 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 10000' });
    const songStartedAt = now;
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1); await tick(99);
    if (via === 'button') await flush(() => result.current.autoPlayPlayPause());
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(100); await draw();
    assert.equal(result.current.state.padStates[0][0].guide, false, 'the consumed pad must not be guided again');
    const pad = result.current.state.padStates[0][1];
    assert.equal(pad.guide, true, 'the upcoming pad needs its remaining lead time');
    assert.equal(pad.guideTargetWallTimeMs, songStartedAt + 1000);
    await tick(798); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, true);
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][1].guide, false);
    assert.equal(starts.length, 1, 'guide mode must not start another sound');
  });
}

for (const pause of ['button', 'mode']) test(`pausing at a chain prompt via ${pause} keeps the requested chain visible`, async () => {
  const { result } = await mount({ autoPlay: 'd 1000\nc 2\no 1 2\nf 1 2\nd 10000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(200); await draw();
  assert.equal(result.current.state.chainStates[9].guide, true);
  await flush(() => pause === 'button' ? result.current.autoPlayPlayPause() : result.current.switchPlayMode('stepPractice'));
  await tick(1); await tick(2000); await draw();
  assert.equal(result.current.state.autoPlayPlaying, false);
  assert.equal(result.current.state.chainStates[9].guide, true, 'the chain prompt must survive paused step practice');
  await flush(() => result.current.setChain(1));
  await tick(1); await draw();
  assert.equal(result.current.state.chainStates[9].guide, false);
  assert.equal(result.current.state.padStates[0][1].guide, true);
});

test('paused chain redraw does not resurrect a consumed timed pad', async () => {
  const { result } = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\nc 2\no 1 2\nf 1 2\nd 10000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await tick(500); await draw();
  assert.equal(result.current.state.padStates[0][0].guide, true);
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  await flush(() => { result.current.padTouchOn(0, 0); result.current.padTouchOff(0, 0); });
  await tick(1); await tick(1); await draw();
  assert.equal(result.current.state.chainStates[9].guide, true);
  assert.equal(result.current.state.padStates[0][0].guide, false, 'a completed step must not reappear alongside the next chain');
});


for (const via of ['mode', 'button']) test(`leaving a timed chain wait for autoplay via ${via} keeps all note gaps`, async () => {
  const { result } = await mount({ autoPlay: 'd 1000\nc 2\no 1 1\nf 1 1\nd 500\no 1 1\nf 1 1\nd 500\no 1 1\nf 1 1\nd 10000' });
  await flush(() => result.current.switchPlayMode('guidePlay'));
  // Enter the chain gate at song time 200 ms, retaining exactly 800 ms.
  await tick(1); await tick(199); await draw();
  assert.equal(result.current.state.chainStates[9].guide, true);
  await tick(5000);
  if (via === 'button') {
    await flush(() => result.current.autoPlayPlayPause());
    await tick(300); // Let paused step practice scan the chain before choosing another mode.
  }
  const switchedAt = now;
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1); await draw();
  assert.deepEqual(starts, [], 'waiting for a chain must not create overdue notes');
  await tick(798);
  assert.deepEqual(starts, []);
  await tick(1);
  assert.deepEqual(starts.map(at => at - switchedAt), [800]);
  await tick(499);
  assert.equal(starts.length, 1);
  await tick(1);
  await tick(500);
  assert.deepEqual(starts.map(at => at - switchedAt), [800, 1300, 1800]);
});

// Each pad lights only itself while sounding. The guide light has a higher priority than pack
// lights, so a pad showing its own light color also proves that no practice guide is left on it.
const ownLights = pads => Object.fromEntries(pads.map(([x, y]) => [`1 ${x} ${y}`, `o ${x} ${y} a 5\nd 20000`]));

const stepThenAutoPack = {
  buttonY: 3, autoPlay: 'o 1 1\nd 5000\no 1 2\nd 5000\no 1 3\nd 5000',
  keySound: '1 1 1 a.wav\n1 1 2 a.wav\n1 1 3 a.wav', leds: ownLights([[1, 1], [1, 2], [1, 3]]),
};

/** Presses the first step, then picks autoplay 300 ms after the second pad is shown. */
async function replayShownStep(result) {
  const row = () => result.current.state.padStates[0];
  await flush(() => result.current.switchPlayMode('stepPractice'));
  await tick(1); await draw();
  assert.equal(row()[0].guide, true);
  await flush(() => { result.current.padTouchOn(0, 0, 'finger'); result.current.padTouchOff(0, 0, 'finger'); });
  await tick(1); await draw();
  assert.equal(row()[1].guide, true);
  const guideColor = row()[1].color;
  assert.equal(starts.length, 1);
  await tick(300);
  // The replayed note belongs to the switch; the next 1 ms timer requests its sound.
  const soundedAt = now;
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(1); await draw();
  assert.equal(starts.length, 2, 'the shown second note sounds at once');
  assert.equal(starts[1] - soundedAt, 1);
  assert.equal(row()[1].guide, false);
  assert.notEqual(row()[1].color, 'transparent', 'the replayed note lights its pad');
  assert.notEqual(row()[1].color, guideColor, 'the practice guide light is gone');
  return soundedAt;
}

for (const [via, pausedMs] of [['mode', 0], ['button', 0], ['button', 3000]]) {
  test(`guide after replaying a shown step note via ${via}${pausedMs ? ` after a ${pausedMs}ms pause` : ''} guides only the following note`, async () => {
    const { result } = await mount(stepThenAutoPack);
    const row = () => result.current.state.padStates[0];
    const soundedAt = await replayShownStep(result);
    await tick(1000);
    if (via === 'button') {
      await flush(() => result.current.autoPlayPlayPause());
      assert.equal(result.current.state.autoPlayPlaying, false, 'the play button pauses autoplay');
      assert.equal(result.current.playMode, 'autoPlay');
      await tick(pausedMs);
    }
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await draw();
    assert.ok(row().every(pad => !pad.guide), 'no guide appears right after switching');
    const target = soundedAt + 5000 + pausedMs;
    while (now < target - 800 - 100) {
      await tick(100); await draw();
      assert.ok(row().every(pad => !pad.guide), `no guide before the third note's lead time (at ${now - soundedAt} ms)`);
    }
    await tick(target - 800 - now); await draw();
    assert.equal(row()[1].guide, false, 'the sounded second note is never guided again');
    assert.equal(row()[2].guide, true, 'the third note is guided next');
    assert.equal(row()[2].guideTargetWallTimeMs, target);
    await tick(799); await draw();
    assert.equal(row()[2].guide, true);
    await tick(1); await draw();
    assert.equal(row()[2].guide, false);
    assert.equal(row()[1].guide, false);
    assert.equal(starts.length, 2, 'guide mode never sounds a note');
  });
}

for (const resume of ['button', 'mode']) test(`pausing guide right after a replayed step note via ${resume} retains the unpressed following note`, async () => {
  const { result } = await mount(stepThenAutoPack);
  const row = () => result.current.state.padStates[0];
  await replayShownStep(result);
  await tick(1000);
  await flush(() => result.current.switchPlayMode('guidePlay'));
  await tick(1); await draw();
  assert.ok(row().every(pad => !pad.guide));
  const remainingMs = starts[1] - 1 + 5000 - now;
  // Pausing guide play is step practice, which offers the next group at once.
  await flush(() => resume === 'button' ? result.current.autoPlayPlayPause() : result.current.switchPlayMode('stepPractice'));
  await tick(1); await draw();
  assert.deepEqual(row().map(pad => pad.guide), [false, false, true], 'the paused practice offers the third note, not the sounded second');
  await tick(3000); await draw();
  assert.deepEqual(row().map(pad => pad.guide), [false, false, true]);
  // The offered third note is still owed at its remaining song time.
  const resumedAt = now;
  await flush(() => resume === 'button' ? result.current.autoPlayPlayPause() : result.current.switchPlayMode('guidePlay'));
  await tick(1); await draw();
  assert.equal(result.current.playMode, 'guidePlay');
  assert.equal(result.current.state.autoPlayPlaying, true);
  await tick(remainingMs - 801); await draw();
  assert.equal(row()[2].guide, true, 'the third note receives its timed guide');
  assert.equal(row()[2].guideTargetWallTimeMs, resumedAt + remainingMs);
  assert.equal(row()[1].guide, false, 'the sounded second note is never guided again');
  await tick(799); await draw();
  assert.equal(row()[2].guide, true);
  await tick(1); await draw();
  assert.equal(row()[2].guide, false);
  await tick(4999); await draw();
  assert.equal(result.current.state.autoPlayEnabled, true);
  await tick(1); await draw();
  assert.equal(result.current.state.autoPlayEnabled, false);
  assert.ok(row().every(pad => !pad.guide));
  assert.equal(starts.length, 2, 'guide mode never sounds a note');
});

for (const finalGroup of [false, true]) for (const hiddenFor of [1000, 10000]) {
  test(`autoplay after returning to partial step practice sounds only the unpressed pad after ${hiddenFor} ms, final=${finalGroup}`, async () => {
    const { result } = await mount({
      autoPlay: `o 1 1\nd 1000\no 1 2\no 2 1${finalGroup ? '' : '\nd 1000\no 2 2\nd 1000'}`,
      keySound: '1 1 1 a.wav\n1 1 2 a.wav\n1 2 1 a.wav\n1 2 2 a.wav', leds: ownLights([[1, 1], [1, 2], [2, 1], [2, 2]]),
    });
    const pad = (x, y) => result.current.state.padStates[x][y];
    await flush(() => result.current.switchPlayMode('stepPractice'));
    await tick(1); await draw();
    await flush(() => { result.current.padTouchOn(0, 0, 'finger'); result.current.padTouchOff(0, 0, 'finger'); });
    await tick(1); await draw();
    assert.equal(pad(0, 1).guide, true);
    assert.equal(pad(1, 0).guide, true);
    await flush(() => { result.current.padTouchOn(0, 1, 'finger'); result.current.padTouchOff(0, 1, 'finger'); });
    await tick(1); await draw();
    assert.equal(pad(0, 1).guide, false);
    assert.equal(pad(1, 0).guide, true);
    assert.equal(starts.length, 2);
    await visibility(true); await tick(hiddenFor); await visibility(false); await draw();
    assert.ok(result.current.state.padStates.flat().every(p => !p.guide && p.color === 'transparent'));
    await flush(() => result.current.autoPlayPlayPause());
    await tick(1); await draw();
    assert.equal(result.current.playMode, 'stepPractice');
    assert.deepEqual(result.current.state.padStates.flat().map(p => p.guide), [false, false, true, false],
      'the return guides only the unpressed pad of the same group');
    const guideColor = pad(1, 0).color;
    assert.equal(starts.length, 2);
    const switchedAt = now;
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1); await draw();
    assert.equal(starts.length, 3, 'the unpressed pad sounds once at once');
    assert.equal(starts[2] - switchedAt, 1);
    assert.equal(pad(1, 0).guide, false);
    assert.notEqual(pad(1, 0).color, 'transparent', 'the replayed pad lights with its sound');
    assert.notEqual(pad(1, 0).color, guideColor);
    assert.equal(pad(0, 0).color, 'transparent', 'the earlier group does not sound again');
    assert.equal(pad(0, 1).color, 'transparent', 'the pressed pad does not sound again');
    if (finalGroup) {
      assert.equal(result.current.state.autoPlayEnabled, false, 'the last group ends after sounding');
    } else {
      // The replayed group belongs to the switch, so the written 1000 ms gap counts from there.
      await tick(switchedAt + 999 - now); assert.equal(starts.length, 3);
      await tick(1); await draw();
      assert.deepEqual(starts.slice(2).map(at => at - switchedAt), [1, 1000]);
      assert.notEqual(pad(1, 1).color, 'transparent');
      assert.equal(pad(0, 0).color, 'transparent');
      assert.equal(pad(0, 1).color, 'transparent');
    }
  });
}

for (const action of ['off', 'pause']) {
  test(`autoplay ${action} preserves the player's endless sound and light`, async () => {
    const { result } = await mount({
      autoPlay: 'd 10000\no 2 2', keySound: '1 1 1 a.wav 0',
      leds: { '1 1 1 0': 'o 1 2 FF0000\nd 500\nf 1 2\nd 500' },
    });
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1);
    await flush(() => result.current.padTouchOn(0, 0, 'finger'));
    await tick(1); await draw();
    assert.equal(result.current.state.padStates[0][1].color, 'rgba(255,0,0,1.00)');
    assert.equal(sources.at(-1).stopped, false);
    await flush(() => action === 'off' ? result.current.switchPlayMode('autoPlay') : result.current.autoPlayPlayPause());
    await tick(1); await draw();
    assert.equal(sources.at(-1).stopped, false);
    assert.equal(result.current.state.padStates[0][1].color, 'rgba(255,0,0,1.00)');
    await tick(1000); await draw();
    assert.equal(result.current.state.padStates[0][1].color, 'rgba(255,0,0,1.00)', 'the next loop still runs');
    await flush(() => result.current.padTouchOff(0, 0, 'finger'));
    await tick(4); await draw();
    assert.equal(sources.at(-1).stopped, true);
    assert.equal(result.current.state.padStates[0][1].color, 'transparent');
  });

  test(`autoplay ${action} stops a loop it replaced while the player still holds the pad`, async () => {
    const { result } = await mount({ autoPlay: 'd 100\no 1 1\nd 10000\nf 1 1', keySound: '1 1 1 a.wav 0' });
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1);
    await flush(() => result.current.padTouchOn(0, 0, 'finger'));
    await tick(100);
    assert.deepEqual(sources.map(s => s.stopped), [true, false]);
    await flush(() => action === 'off' ? result.current.switchPlayMode('autoPlay') : result.current.autoPlayPlayPause());
    assert.deepEqual(sources.map(s => s.stopped), [true, true]);
    await flush(() => result.current.padTouchOff(0, 0, 'finger'));
    assert.deepEqual(sources.map(s => s.stopped), [true, true]);
  });

  test(`autoplay ${action} does not cancel a pending manual wormhole`, async () => {
    const { result } = await mount({ wormhole: true });
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(1);
    await flush(() => result.current.padTouchOn(0, 0, 'finger'));
    await tick(50);
    await flush(() => action === 'off' ? result.current.switchPlayMode('autoPlay') : result.current.autoPlayPlayPause());
    await tick(49);
    assert.equal(result.current.state.chain, 0);
    await tick(1);
    assert.equal(result.current.state.chain, 1);
  });
}

for (const action of ['off', 'pause', 'next', 'previous']) for (const finished of [false, true]) {
  test(`autoplay ${action} clears ${finished ? 'finished' : 'running finite'} lights and preserves player lights`, async () => {
    const { result } = await mount({
      autoPlay: 't 1 1\nd 10000\nt 2 2',
      leds: {
        '1 1 1': `o 1 2 FF0000\no * 10 FF0000${finished ? '' : '\nd 5000\no 2 2 FF0000\no * 11 FF0000'}`,
        '1 2 1 0': 'o 2 1 00FF00\no * 2 00FF00\nd 1000',
      },
    });
    await flush(() => { result.current.setWatermark(false); result.current.toggleProLightMode(); });
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await tick(4); await tick(4);
    await flush(() => result.current.padTouchOn(1, 0, 'finger'));
    // Finished animations have already left the runner's late-input history after one second.
    await tick(1200); await draw();
    const state = () => result.current.state;
    assert.equal(state().padStates[0][1].color, 'rgba(255,0,0,1.00)');
    assert.equal(state().chainStates[9].color, 'rgba(255,0,0,1.00)');
    await flush(() => {
      if (action === 'off') result.current.switchPlayMode('autoPlay');
      else result.current[{ pause: 'autoPlayPlayPause', next: 'autoPlayNext', previous: 'autoPlayPrev' }[action]]();
    });
    await draw();
    assert.equal(state().padStates[0][1].color, 'transparent');
    assert.equal(state().chainStates[9].color, 'transparent');
    assert.equal(state().padStates[1][0].color, 'rgba(0,255,0,1.00)');
    assert.equal(state().chainStates[1].color, 'rgba(0,255,0,1.00)');
    // Freeze the sequencer after a seek, then let any uncancelled finite LED event become due.
    if (action === 'next' || action === 'previous') await flush(() => result.current.autoPlayPlayPause());
    await tick(5004); await draw();
    assert.equal(state().padStates[1][1].color, 'transparent');
    assert.equal(state().chainStates[10].color, 'transparent');
    assert.equal(state().padStates[1][0].color, 'rgba(0,255,0,1.00)');
  });
}

test('a constant-on endless light remains player-owned after autoplay pauses', async () => {
  const { result } = await mount({
    autoPlay: 'd 10000\no 2 2', keySound: '1 1 1 a.wav 0',
    leds: { '1 1 1 0': 'o 1 2 FF0000\nd 1000' },
  });
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(4);
  await flush(() => result.current.padTouchOn(0, 0, 'finger'));
  await tick(4); await draw();
  assert.equal(result.current.state.padStates[0][1].color, 'rgba(255,0,0,1.00)');
  await flush(() => result.current.autoPlayPlayPause());
  await tick(4); await draw();
  assert.equal(result.current.state.padStates[0][1].color, 'rgba(255,0,0,1.00)');
  await tick(1004); await draw();
  assert.equal(result.current.state.padStates[0][1].color, 'rgba(255,0,0,1.00)');
  await flush(() => result.current.padTouchOff(0, 0, 'finger'));
  await tick(4); await draw();
  assert.equal(result.current.state.padStates[0][1].color, 'transparent');
});

/** Mode, guides and new sounds right after one Play, from guide paused at 301 ms or step practice chosen directly. */
async function afterOnePlay(entry, interrupted) {
  const view = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 10000' });
  const { result } = view;
  await flush(() => result.current.switchPlayMode(entry === 'paused guide' ? 'guidePlay' : 'stepPractice'));
  await tick(1); await tick(300);
  if (entry === 'paused guide') { await flush(() => result.current.autoPlayPlayPause()); await tick(1); await draw(); }
  if (interrupted) { await visibility(true); await tick(1); await visibility(false); await tick(1); }
  const before = starts.length;
  await flush(() => result.current.autoPlayPlayPause());
  await tick(1); await draw();
  const { practiceMode, stepPractice, autoPlayPlaying, padStates } = result.current.state;
  view.unmount();
  return { practiceMode, stepPractice, autoPlayPlaying, guides: padStates.map(row => row.map(p => p.guide)), sounds: starts.length - before };
}

test('one Play after a paused guide resumes the guide with or without a hidden tab', async () => {
  const uninterrupted = await afterOnePlay('paused guide', false);
  assert.deepEqual(await afterOnePlay('paused guide', true), uninterrupted);
  assert.deepEqual([uninterrupted.autoPlayPlaying, uninterrupted.stepPractice, uninterrupted.sounds], [true, false, 0]);
});

test('one Play after a hidden tab returns to step practice chosen directly, unlike Play without one', async () => {
  const uninterrupted = await afterOnePlay('step practice', false);
  const interrupted = await afterOnePlay('step practice', true);
  assert.deepEqual([uninterrupted.autoPlayPlaying, uninterrupted.stepPractice], [true, false], 'Play starts the guide');
  assert.deepEqual([interrupted.autoPlayPlaying, interrupted.stepPractice], [false, true], 'the step choice survives');
  assert.deepEqual([uninterrupted.sounds, interrupted.sounds], [0, 0]);
});

test('a mode switch refused by the audio output keeps one Play resuming the paused guide after a hidden tab', async () => {
  const run = async interrupted => {
    const view = await mount({ autoPlay: 'd 1000\no 1 1\nf 1 1\nd 1000\no 1 2\nf 1 2\nd 10000' });
    const { result } = view;
    await flush(() => result.current.switchPlayMode('guidePlay'));
    await tick(1); await tick(300);
    await flush(() => result.current.autoPlayPlayPause()); await tick(1); await draw();
    const resume = audio.resume;
    audio.state = 'suspended';
    audio.resume = async () => { throw new Error('denied'); };
    await flush(() => result.current.switchPlayMode('autoPlay')); await tick(1);
    const refused = [result.current.state.autoPlayPlaying, result.current.state.stepPractice];
    audio.resume = resume; audio.state = 'running';
    if (interrupted) { await visibility(true); await tick(1); await visibility(false); await tick(1); }
    // Dismissing the failure notice leaves the paused guide where it stopped.
    await flush(() => result.current.cancelAudioStart());
    const before = starts.length;
    await flush(() => result.current.autoPlayPlayPause()); await tick(1); await draw();
    const { autoPlayPlaying, stepPractice } = result.current.state;
    view.unmount();
    return { refused, autoPlayPlaying, stepPractice, sounds: starts.length - before };
  };
  const uninterrupted = await run(false);
  assert.deepEqual(uninterrupted.refused, [false, true], 'the refused switch leaves step practice');
  assert.deepEqual(await run(true), uninterrupted);
  assert.deepEqual([uninterrupted.autoPlayPlaying, uninterrupted.stepPractice, uninterrupted.sounds], [true, false, 0]);
});

// A pack opened without a tap (its address opened directly, a reload, a shared pack opening itself)
// has audio that has never run. A first touch on its pads only prepares the audio, on its lift.
/** Opens the pack with audio the browser did not start; from then on the player's lift may start it. */
async function mountUnstarted(options) {
  audioStartsIdle = true;
  try {
    const view = await mount(options);
    assert.equal(audio.state, 'suspended');
    audio.idle = false;
    return view;
  } finally {
    audioStartsIdle = false;
  }
}
const touchDown = (result, x, y, pointer, type = 'touch') => flush(() => result.current.padTouchOn(x, y, `pointer-${pointer}`, type));
const touchUp = (result, x, y, pointer, lifted = true) => flush(() => {
  result.current.padTouchOff(x, y, `pointer-${pointer}`);
  result.current.pointerEnd(`pointer-${pointer}`, lifted);
});

test('a first touch on audio that never ran only prepares it, and the next new touch plays once', async () => {
  const { result } = await mountUnstarted();
  await flush(() => result.current.toggleTraceLog());
  const resumes = audio.resumes;
  await touchDown(result, 0, 0, 1); await draw();
  assert.equal(starts.length, 0, 'the first touch plays nothing');
  assert.equal(result.current.state.padStates[0][0].pressed, false, 'nor lights the pad');
  assert.equal(audio.resumes, resumes, 'the finger going down does not ask for the audio');
  await touchUp(result, 0, 0, 1);
  assert.equal(audio.resumes, resumes + 1, 'its lift asks once');
  await tick(10000); await draw();
  assert.equal(audio.state, 'running');
  assert.equal(result.current.audioStart, null);
  assert.equal(starts.length, 0, 'the prepared audio starts nothing by itself');
  assert.equal(result.current.state.autoPlayEnabled, false);
  assert.deepEqual(result.current.state.traceLogSequence[0], [], 'the held-back touch is not traced');
  await touchDown(result, 0, 0, 2); await draw();
  assert.equal(starts.length, 1, 'the next new touch plays');
  assert.equal(result.current.state.padStates[0][0].pressed, true);
  await touchUp(result, 0, 0, 2); await tick(10000);
  assert.equal(starts.length, 1);
  assert.equal(audio.resumes, resumes + 1, 'one preparation for the first touch');
});

test('fingers down with the first touch stay held back, even sliding, until every one is lifted', async () => {
  const { result } = await mountUnstarted();
  let finish; audio.pendingResume = new Promise(resolve => { finish = resolve; });
  await touchDown(result, 0, 0, 1);
  await touchDown(result, 0, 1, 2, 'pen');
  await touchUp(result, 0, 0, 1);
  const resumes = audio.resumes;
  // While the audio is prepared: another finger, a repeated tap and a slide neither play nor ask again.
  await touchDown(result, 1, 0, 3);
  await touchUp(result, 1, 0, 3);
  await flush(() => { result.current.padTouchOff(0, 1, 'pointer-2'); result.current.padTouchOn(1, 1, 'pointer-2', 'pen'); });
  assert.equal(audio.resumes, resumes, 'one request for the whole touch');
  await flush(finish); await tick(1); await draw();
  assert.equal(result.current.audioStart, null);
  assert.equal(starts.length, 0);
  // Prepared, but a held-back finger is still down: new touches wait for it to lift.
  await touchDown(result, 0, 0, 4); await draw();
  assert.equal(starts.length, 0);
  assert.equal(result.current.state.padStates.flat().some(pad => pad.pressed), false);
  await touchUp(result, 0, 0, 4);
  await touchUp(result, 1, 1, 2);
  await touchDown(result, 0, 0, 5); await draw();
  assert.equal(starts.length, 1, 'after all fingers lifted, a new touch plays once');
});

test('a mouse press on audio that never ran plays as before', async () => {
  const { result } = await mountUnstarted();
  await touchDown(result, 0, 0, 1, 'mouse');
  assert.equal(starts.length, 1);
  await touchUp(result, 0, 0, 1);
  assert.equal(result.current.audioStart, null);
});

for (const stop of ['lost focus', 'hidden page']) test(`a touch after ${stop} stopped audio that ran plays as before`, async () => {
  const { result } = await mount();
  await touchDown(result, 0, 0, 1);
  assert.equal(starts.length, 1, 'running audio: the touch plays');
  await touchUp(result, 0, 0, 1);
  if (stop === 'lost focus') await flush(() => window.dispatchEvent(new window.Event('blur')));
  else { await visibility(true); await tick(1); audio.resume = async () => {}; await visibility(false); }
  await tick(1);
  assert.equal(audio.state, 'suspended');
  await touchDown(result, 0, 0, 2);
  assert.equal(starts.length, 2, 'the touch is not held back');
  assert.equal(result.current.audioStart, null);
});

test('a held-back touch that is cancelled instead of lifted asks for nothing', async () => {
  const { result } = await mountUnstarted();
  const resumes = audio.resumes;
  await touchDown(result, 0, 0, 1);
  await touchUp(result, 0, 0, 1, false);
  await tick(10000);
  assert.equal(audio.resumes, resumes);
  assert.equal(result.current.audioStart, null);
  assert.equal(starts.length, 0);
  // The next touch is a first touch again.
  await touchDown(result, 0, 0, 2);
  assert.equal(starts.length, 0);
  await touchUp(result, 0, 0, 2);
  assert.equal(audio.resumes, resumes + 1, 'its lift asks');
  await tick(10000);
  assert.equal(result.current.audioStart, null);
});

test('a refused first-touch preparation offers Try again, whose success still plays nothing', async () => {
  const { result } = await mountUnstarted();
  const resume = audio.resume.bind(audio);
  audio.resume = async () => { throw new Error('denied'); };
  await touchDown(result, 0, 0, 1);
  await touchUp(result, 0, 0, 1);
  await tick(1);
  assert.deepEqual(result.current.audioStart, { phase: 'failed', retry: false, visible: true, intent: { kind: 'touch' } });
  // A late permission alone starts nothing, and a touch beside the indicator plays nothing.
  audio.resume = resume;
  await touchDown(result, 0, 0, 2); await touchUp(result, 0, 0, 2);
  assert.equal(starts.length, 0);
  const resumes = audio.resumes;
  await flush(() => result.current.retryAudioStart());
  await flush(() => result.current.retryAudioStart());
  await tick(1);
  assert.equal(result.current.audioStart, null);
  assert.equal(audio.resumes, resumes + 1, 'one Try again, one preparation');
  assert.equal(starts.length, 0);
  await touchDown(result, 0, 0, 3);
  assert.equal(starts.length, 1);
});

test('a play mode asked for while a first touch is prepared replaces it and starts once', async () => {
  const { result } = await mountUnstarted({ autoPlay: 'touch 1 1\nd 10000' });
  let finish; audio.pendingResume = new Promise(resolve => { finish = resolve; });
  await touchDown(result, 0, 1, 1);
  await touchUp(result, 0, 1, 1);
  assert.equal(result.current.audioStart?.intent.kind, 'touch');
  await flush(() => result.current.switchPlayMode('autoPlay'));
  assert.equal(result.current.audioStart?.intent.kind, 'mode');
  await flush(finish); await tick(1); await tick(1);
  assert.equal(result.current.playMode, 'autoPlay');
  assert.equal(starts.length, 1, 'autoplay presses its first pad once; the touch never played');
});

test('a hidden page drops a first touch being prepared, and its late success starts nothing', async () => {
  const { result } = await mountUnstarted();
  let finish; audio.pendingResume = new Promise(resolve => { finish = resolve; });
  await touchDown(result, 0, 0, 1);
  await touchUp(result, 0, 0, 1);
  await visibility(true); await visibility(false);
  await flush(finish); await tick(10000);
  assert.equal(result.current.audioStart, null);
  assert.equal(starts.length, 0);
});

test('a finger held back when the pack is replaced plays and releases nothing in the new pack', async () => {
  const { result, data } = await mountUnstarted();
  await touchDown(result, 0, 0, 1);
  await flush(() => result.current.loadUniPack(data));
  // The new pack, started by its opening, plays a new touch on the same pad while the old finger stays.
  await touchDown(result, 0, 0, 2); await draw();
  assert.equal(starts.length, 1);
  const resumes = audio.resumes;
  await touchUp(result, 0, 0, 1);
  await tick(1); await draw();
  assert.equal(audio.resumes, resumes, 'the old touch asks nothing of the new pack');
  assert.equal(result.current.state.padStates[0][0].pressed, true, 'nor releases the pad the new touch holds');
  assert.equal(starts.length, 1);
});

const fingerDown = type => {
  const event = new window.Event('pointerdown');
  Object.defineProperty(event, 'pointerType', { value: type });
  return event;
};

test('on audio that never ran, a finger going down anywhere does not ask for the audio; its lift does', async () => {
  await mountUnstarted();
  const resumes = audio.resumes;
  await flush(() => { document.dispatchEvent(fingerDown('touch')); document.dispatchEvent(fingerDown('pen')); });
  assert.equal(audio.resumes, resumes);
  await flush(() => document.dispatchEvent(new window.Event('touchend')));
  assert.ok(audio.resumes > resumes);
});

// Android Chrome lets a page whose audio ran resume it as a finger goes down; waiting for the lift
// would queue that press's sound on stopped output until then.
test('on audio that ran and stopped, a finger going down asks for the audio at once', async () => {
  const { result } = await mount();
  await touchDown(result, 0, 0, 1);
  await touchUp(result, 0, 0, 1);
  await flush(() => { audio.state = 'suspended'; audio.onstatechange?.(); });
  const resumes = audio.resumes;
  await flush(() => document.dispatchEvent(fingerDown('touch')));
  assert.ok(audio.resumes > resumes, 'the touch going down asks');
  await tick(1);
  assert.equal(audio.state, 'running');
  await touchDown(result, 0, 0, 2);
  assert.equal(starts.length, 2, 'and the touch plays as it goes down');
});