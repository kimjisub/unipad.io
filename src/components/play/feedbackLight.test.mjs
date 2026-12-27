import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterEach, mock, test } from 'node:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid/play', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement']) globalThis[name] = dom.window[name];
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.requestAnimationFrame = globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
window.cancelAnimationFrame = globalThis.cancelAnimationFrame = clearTimeout;
const { renderHook, cleanup, act, waitFor } = await import('@testing-library/react');
const require = createRequire(import.meta.url);
const stub = (path, exports) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
let storage, writes, read;
const real = require('../../lib/unipack/index.ts');
// Run the real parser, runners, channels and hook. Only device I/O and storage are replaced.
stub('../../lib/unipack/index.ts', { ...real,
  getSettings: async keys => new Map(await Promise.all(keys.map(async key => [key, await read(key).catch(() => null)]))),
  setSetting: async (key, value) => { writes.push([key, value]); storage.set(key, value); },
  SoundEngine: class {
    context = { state: 'running' };
    async setSuspended(suspended) { this.context.state = suspended ? 'suspended' : 'running'; }
    async load() { return { usedFiles: 0, loadedFiles: 0, failures: [], reservedCost: 0n }; }
    setVolume() {} soundPushToNum() {} nextSoundReady() { return false; } soundOn() {} soundOff() {} stopAll() {} destroy() {} resume() {}
  },
  MidiConnection: class {
    async connect() { return false; }
    // A browser that already allowed MIDI: opening a pack reconnects as the connect button does.
    reconnectIfAllowed(listener, options) { return this.connect(listener, options); }
    getStatus() { return { connected: false, requestedProfile: 'auto', resolvedProfile: 'none', inputName: null, outputName: null }; }
    release() {} sendPadLed() {} sendChainLed() {} sendFunctionKeyLed() {} clearAllLeds() {}
  },
});
stub('../../lib/analytics/logAnalyticsEvent.ts', { logAnalyticsEvent() {} });
const { useUniPadEngine } = require('./useUniPadEngine.ts');
afterEach(() => { cleanup(); mock.restoreAll(); });

// Only playback time is controlled; parsing, React updates and pad rendering stay real.
// A slow render must not finish the song before the test makes its in-play choice.
function playbackClock() {
  let now = 1000, nextId = 0;
  const pending = new Map();
  mock.method(performance, 'now', () => now);
  mock.method(window, 'setTimeout', callback => {
    const id = ++nextId;
    pending.set(id, callback);
    return id;
  });
  mock.method(window, 'clearTimeout', id => pending.delete(id));
  return async ms => flush(() => {
    now += ms;
    const ready = [...pending.values()];
    pending.clear();
    for (const callback of ready) callback();
  });
}
const flush = async action => act(async () => { await action?.(); await new Promise(resolve => setTimeout(resolve, 5)); });

async function pack(keyLedExist, autoPlay = 'd 10000\no 1 1\nf 1 1\n'.repeat(20)) {
  const zip = await JSZip.loadAsync(readFileSync(new URL('../../../e2e/fixtures/basic.uni', import.meta.url)));
  zip.file('autoPlay', autoPlay);
  if (!keyLedExist) zip.remove('keyLED');
  return zip.generateAsync({ type: 'arraybuffer' });
}
async function mount(saved = null) {
  storage = new Map(saved === null ? [] : [['feedbackLight', saved]]); writes = [];
  read = async key => storage.get(key) ?? null;
  return renderHook(useUniPadEngine).result;
}
async function open(result, leds, autoPlay) {
  const data = await pack(leds, autoPlay);
  await flush(() => result.current.loadUniPack(data));
  assert.equal(result.current.state.loaded, true);
}
async function expectFeedback(result, enabled) {
  assert.equal(result.current.state.feedbackLight, enabled);
  await flush(() => result.current.padTouchOn(2, 2));
  await waitFor(() => assert.equal(result.current.state.padStates[2][2].pressedIsWinning, enabled));
  await flush(() => result.current.padTouchOff(2, 2));
}

// A pack opens, and each auto-play ends, with the pack's own rule: the light is off when the pack
// has its own lights. A choice lasts until then and is never saved, so an old saved one is ignored.
for (const leds of [true, false]) for (const saved of [null, 'true', 'false']) {
  test(`feedback choices are not saved and exit returns to the pack rule: LEDs ${leds}, saved ${saved}`, async () => {
    const result = await mount(saved);
    await open(result, leds);
    await expectFeedback(result, !leds);
    for (const mode of ['autoPlay', 'guidePlay', 'stepPractice']) {
      await flush(() => result.current.switchPlayMode(mode));
      await expectFeedback(result, !leds);
      await flush(() => result.current.toggleFeedbackLight());
      await expectFeedback(result, leds);
      await flush(() => result.current.switchPlayMode(mode));
      await expectFeedback(result, !leds);
    }
    assert.deepEqual(writes, []);
  });
  test(`mode changes and pause keep a choice until the mode ends: LEDs ${leds}, saved ${saved}`, async () => {
    const result = await mount(saved);
    await open(result, leds);
    for (const mode of ['autoPlay', 'guidePlay', 'stepPractice', 'autoPlay']) {
      await flush(() => result.current.switchPlayMode(mode));
      await expectFeedback(result, !leds);
    }
    await flush(() => result.current.toggleFeedbackLight());
    await flush(() => result.current.autoPlayPlayPause());
    await expectFeedback(result, leds); // pause is not exit
    await flush(() => result.current.autoPlayPlayPause());
    await expectFeedback(result, !leds); // restart keeps its temporary behaviour
    await flush(() => result.current.switchPlayMode('autoPlay'));
    await expectFeedback(result, !leds);
    assert.deepEqual(writes, []);
  });
  test(`natural end returns to the pack rule: LEDs ${leds}, saved ${saved}`, async () => {
    const tick = playbackClock();
    const result = await mount(saved);
    await open(result, leds, 'd 20\no 1 1\nf 1 1\n');
    await flush(() => result.current.switchPlayMode('autoPlay'));
    assert.equal(result.current.playMode, 'autoPlay');
    await tick(0); // Start the real runner's song clock.
    await tick(20);
    await waitFor(() => assert.equal(result.current.playMode, 'none'));
    await expectFeedback(result, !leds);
    assert.deepEqual(writes, []);
  });
}

test('packs keep their own rule in either order, even after a choice in the previous pack', async () => {
  const result = await mount();
  for (const leds of [true, false, true]) {
    await flush(() => result.current.unload());
    await open(result, leds);
    await expectFeedback(result, !leds);
    await flush(() => result.current.toggleFeedbackLight());
    await expectFeedback(result, leds);
  }
  assert.deepEqual(writes, []);
  assert.equal(storage.has('feedbackLight'), false);
});

test('natural completion replaces the choice made while playing with the pack rule', async () => {
  const tick = playbackClock();
  const result = await mount('true');
  await open(result, true, 'd 100\no 1 1\nf 1 1\n');
  await flush(() => result.current.switchPlayMode('autoPlay'));
  await tick(0);
  assert.equal(result.current.playMode, 'autoPlay');
  await flush(() => result.current.toggleFeedbackLight());
  await expectFeedback(result, true);
  assert.equal(result.current.playMode, 'autoPlay');
  await tick(99);
  assert.equal(result.current.playMode, 'autoPlay');
  await expectFeedback(result, true);
  await tick(1);
  await waitFor(() => assert.equal(result.current.playMode, 'none'));
  await expectFeedback(result, false);
  assert.deepEqual(writes, []);
});
