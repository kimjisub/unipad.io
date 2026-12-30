import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid/play', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'KeyboardEvent']) globalThis[name] = dom.window[name];
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.requestAnimationFrame = globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
window.cancelAnimationFrame = globalThis.cancelAnimationFrame = clearTimeout;
const { renderHook, cleanup, act } = await import('@testing-library/react');
const require = createRequire(import.meta.url);
const stub = (path, exports) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
// Reading an archive and decoding its audio each wait, in call order, on the steps a test holds.
// A step left unheld runs at once.
let held = { parse: [], decode: [], theme: [] };
let started = { led: 0, wake: 0, midi: 0 };
// What the next sound load reports; every used sound loaded unless a test says otherwise.
let soundReport = null;
let onParsingProgress = () => {};
const analytics = [];
const releasedThemes = [];
const runners = [];
const loadedPacks = [];
Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
  started.wake++; return { release: async () => {}, addEventListener() {} };
} } });
const step = async (kind, run) => {
  const waiting = held[kind].shift();
  if (waiting) { waiting.entered.resolve(); await waiting.promise; }
  return run();
};
const real = require('../../lib/unipack/index.ts');
stub('../../lib/unipack/index.ts', { ...real,
  parseUniPack: (bytes, progress) => step('parse', () => real.parseUniPack(bytes, phase => { onParsingProgress(bytes); progress?.(phase); })),
  LedRunner: class extends real.LedRunner {
    constructor(...args) { super(...args); runners.push(this); }
    launch(...args) { started.led++; return super.launch(...args); }
  },
  loadThemeFromZip: theme => step('theme', () => { if (theme instanceof Error) throw theme; return theme; }),
  releaseThemeUrls: theme => releasedThemes.push(theme),
  getSettings: async () => new Map(),
  setSetting: async () => {},
  SoundEngine: class {
    constructor(pack) { loadedPacks.push(pack); }
    context = { state: 'running' };
    async setSuspended(suspended) { this.context.state = suspended ? 'suspended' : 'running'; }
    load() { return step('decode', () => soundReport ?? { usedFiles: 2, loadedFiles: 2, failures: [], reservedCost: 0n }); }
    setVolume() {} soundPushToNum() {} nextSoundReady() { return false; } soundOn() {} soundOff() {} stopAll() {} destroy() {} resume() {} cancelPendingChainChanges() {}
  },
  MidiConnection: class {
    async connect() { started.midi++; return false; }
    // A browser that already allowed MIDI: opening a pack reconnects as the connect button does.
    reconnectIfAllowed(listener, options) { return this.connect(listener, options); }
    getStatus() { return { connected: false, requestedProfile: 'auto', resolvedProfile: 'none', inputName: null, outputName: null }; }
    release() {} sendPadLed() {} sendChainLed() {} sendFunctionKeyLed() {} clearAllLeds() {}
  },
});
stub('../../lib/analytics/logAnalyticsEvent.ts', { logAnalyticsEvent: (name, params) => analytics.push([name, params?.result]) });
const { useUniPadEngine } = require('./useUniPadEngine.ts');
afterEach(() => { cleanup(); for (const runner of runners.splice(0)) runner.stop(); held = { parse: [], decode: [], theme: [] }; started = { led: 0, wake: 0, midi: 0 }; releasedThemes.length = 0; soundReport = null; analytics.length = 0; loadedPacks.length = 0; onParsingProgress = () => {}; });
const flush = async action => act(async () => { await action?.(); await new Promise(resolve => setTimeout(resolve, 5)); });
const deferred = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve: () => resolve() }; };
const hold = kind => {
  const waiting = { ...deferred(), entered: deferred() };
  held[kind].push(waiting);
  return waiting;
};

async function pack(keyLedExist) {
  const zip = await JSZip.loadAsync(readFileSync(new URL('../../../e2e/fixtures/basic.uni', import.meta.url)));
  if (!keyLedExist) zip.remove('keyLED');
  return zip.generateAsync({ type: 'arraybuffer' });
}
const pressedPads = result => result.current.state.padStates.flat().filter(pad => pad.pressed).length;
const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code.slice(-1).toLowerCase() }));

for (const originalIsCurrent of [false, true]) test(`an unversioned saved mapping retains custom work and refreshes its original snapshot, originalIsCurrent=${originalIsCurrent}`, async () => {
  const zip = await JSZip.loadAsync(readFileSync(new URL('../../../e2e/fixtures/basic.uni', import.meta.url)));
  zip.file('info', (await zip.file('info').async('string')).replace('chain=1', 'chain=2'));
  zip.file('keySound', '1 1 1 tone.wav 1 2\n1 1 2 tone.wav\n2 1 2 tone.wav');
  zip.file('autoPlay', 'on 1 1\nd 1\ntouch 1 2\nd 199');
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  const original = (await real.parseUniPack(bytes)).autoPlay.elements;
  // Exact pre-song-time storage shape: the original snapshot switches immediately.
  const legacy = [
    { type: 'on', x: 0, y: 0, currChain: 0, num: 0 }, { type: 'chain', c: 1 }, { type: 'delay', delay: 1 },
    { type: 'on', x: 0, y: 1, currChain: 1, num: 0 }, { type: 'off', x: 0, y: 1, currChain: 1 }, { type: 'delay', delay: 199 },
  ];
  const custom = [{ type: 'delay', delay: 700 }, { type: 'on', x: 0, y: 1, currChain: 1, num: 0 }, { type: 'off', x: 0, y: 1, currChain: 1 }];
  const saved = originalIsCurrent ? { current: legacy, backup: custom } : { current: custom, backup: legacy };
  const untouched = structuredClone(saved);
  const { result } = renderHook(useUniPadEngine);
  await flush(async () => result.current.loadUniPack(bytes, saved, { releaseArchive: true }));
  assert.equal(bytes.byteLength, 0);
  assert.deepEqual(result.current.state.unipack.autoPlay.elements, originalIsCurrent ? original : custom);
  const savedOriginal = original.map(e => e.type === 'chain' ? { ...e, fromSound: true } : e);
  const writes = [];
  await flush(async () => assert.equal(await result.current.restoreAutoPlay(async value => writes.push(value)), 'saved'));
  assert.deepEqual(result.current.state.unipack.autoPlay.elements, originalIsCurrent ? custom : savedOriginal);
  assert.deepEqual(writes[0], { current: originalIsCurrent ? custom : savedOriginal, backup: originalIsCurrent ? savedOriginal : custom, timingVersion: 1 });
  assert.deepEqual(saved, untouched, 'loading must not rewrite the saved record or the custom arrays');
});

test('a saved archive stays readable through parsing and is discarded before sound loading', async () => {
  const { result } = renderHook(useUniPadEngine);
  const bytes = await pack(true);
  const reading = hold('parse');
  const decoding = hold('decode');
  let loading;
  await flush(() => {
    loading = result.current.loadUniPack(bytes, undefined, { releaseArchive: true });
    return reading.entered.promise;
  });
  let parsingObserved = false;
  onParsingProgress = archive => { parsingObserved = true; assert.ok(archive.byteLength > 0, 'parsing still needs the archive'); };
  await flush(() => { reading.resolve(); return decoding.entered.promise; });
  try {
    assert.ok(parsingObserved, 'the archive was checked during parsing');
    assert.equal(bytes.byteLength, 0, 'sound loading no longer needs the saved archive');
    const parsed = loadedPacks.at(-1);
    assert.ok(parsed.soundFiles.size > 0);
    assert.ok([...parsed.soundFiles.values()].every(sound => sound.byteLength > 0), 'extracted sounds own their bytes');
  } finally { await flush(() => { decoding.resolve(); return loading; }); }
  assert.equal(await loading, true);
});

test('a failed saved archive can be discarded and retried with a fresh storage read', async () => {
  const { result } = renderHook(useUniPadEngine);
  const damaged = new Uint8Array([1, 2, 3]).buffer;
  let opened;
  await flush(async () => { opened = await result.current.loadUniPack(damaged, undefined, { releaseArchive: true }); });
  assert.equal(opened, false);
  assert.equal(damaged.byteLength, 0);
  const fresh = await pack(true);
  await flush(async () => { opened = await result.current.loadUniPack(fresh, undefined, { releaseArchive: true }); });
  assert.equal(opened, true);
});

test('imported archives remain readable for saving after success or parsing failure', async () => {
  const { result } = renderHook(useUniPadEngine);
  for (const bytes of [await pack(true), new Uint8Array([1, 2, 3]).buffer]) {
    const original = Buffer.from(bytes).toString('hex');
    await flush(() => result.current.loadUniPack(bytes));
    assert.equal(Buffer.from(bytes).toString('hex'), original);
  }
});

test('saved packs still open when buffer transfer is unavailable', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transfer');
  Object.defineProperty(ArrayBuffer.prototype, 'transfer', { configurable: true, value: undefined });
  t.after(() => Object.defineProperty(ArrayBuffer.prototype, 'transfer', descriptor));
  const { result } = renderHook(useUniPadEngine);
  const bytes = await pack(true);
  let opened;
  await flush(async () => { opened = await result.current.loadUniPack(bytes, undefined, { releaseArchive: true }); });
  assert.equal(opened, true);
  assert.ok(bytes.byteLength > 0, 'unsupported browsers keep their previous buffer lifetime');
});

test('a load replaced by a later one leaves the later pack playing from the keyboard', async () => {
  const { result } = renderHook(useUniPadEngine);
  const [first, second] = await Promise.all([pack(true), pack(false)]);
  const decoding = hold('decode');
  let firstLoad, secondLoad;
  await flush(() => { firstLoad = result.current.loadUniPack(first, undefined, { releaseArchive: true }); return decoding.entered.promise; });
  const reading = hold('parse');
  await flush(() => { secondLoad = result.current.loadUniPack(second); return reading.entered.promise; });
  // The replaced load finishes while the later one still reads its archive, as when a pack is
  // opened twice in quick succession.
  await flush(() => { decoding.resolve(); return firstLoad; });
  await flush(() => { reading.resolve(); return secondLoad; });

  // The replaced load tells its caller the player is not its own, so the caller leaves it alone.
  assert.equal(await firstLoad, null);
  assert.equal(await secondLoad, true);
  assert.equal(first.byteLength, 0);
  assert.ok(second.byteLength > 0, 'a replacing import still owns its archive');
  assert.equal(result.current.state.loaded, true);
  assert.equal(result.current.state.unipack.keyLedExist, false);
  await flush(() => key('keydown', 'KeyQ'));
  assert.equal(pressedPads(result), 1);
  await flush(() => key('keyup', 'KeyQ'));
  assert.equal(pressedPads(result), 0);
});

test('quitting while a pack loads leaves the player empty', async () => {
  const { result } = renderHook(useUniPadEngine);
  const data = await pack(true);
  const decoding = hold('decode');
  let load;
  await flush(() => { load = result.current.loadUniPack(data); return decoding.entered.promise; });
  await flush(() => { result.current.unload(); decoding.resolve(); });
  await flush(() => load);

  assert.equal(await load, null);
  assert.equal(result.current.state.loaded, false);
  assert.equal(result.current.state.loading, false);
  assert.equal(result.current.state.unipack, null);
});


test('leaving the page during decoding never starts lights, a wake lock or MIDI', async () => {
  const { result, unmount } = renderHook(useUniPadEngine);
  const data = await pack(true);
  const decoding = hold('decode');
  let load;
  await flush(() => { load = result.current.loadUniPack(data); return decoding.entered.promise; });
  unmount();
  await flush(() => { decoding.resolve(); return load; });
  assert.deepEqual(started, { led: 0, wake: 0, midi: 0 });
  assert.equal(await load, null);
});

for (const action of ['quit', 'replace', 'leave']) {
  test(`a theme finishing after ${action} cannot replace the current theme`, async () => {
    const { result, unmount } = renderHook(useUniPadEngine);
    await flush(() => result.current.loadUniPack(awaitablePack));
    const theme = { images: {}, colors: {}, metadata: { name: 'Old theme' } };
    const parsing = hold('theme');
    let loading;
    await flush(() => { loading = result.current.loadTheme(theme); return parsing.entered.promise; });
    if (action === 'leave') unmount();
    else await flush(() => action === 'quit' ? result.current.unload() : result.current.loadUniPack(awaitablePack));
    const currentTheme = result.current.state.theme;
    releasedThemes.length = 0;
    await flush(() => { parsing.resolve(); return loading; });
    assert.equal(result.current.state.theme, currentTheme);
    assert.ok(releasedThemes.includes(theme), 'discarded theme releases its object URLs');
  });
}
const awaitablePack = await pack(true);


test('an old theme decode failure cannot reset a newer applied theme', async () => {
  const { result } = renderHook(useUniPadEngine);
  await flush(() => result.current.loadUniPack(awaitablePack));
  const reading = hold('theme');
  let oldTheme;
  await flush(() => { oldTheme = result.current.loadTheme(new Error('Invalid old skin')); return reading.entered.promise; });
  await flush(() => result.current.loadUniPack(awaitablePack));
  const theme = { images: {}, colors: {}, metadata: { name: 'New theme' } };
  await flush(() => result.current.loadTheme(theme));
  await flush(() => { reading.resolve(); return oldTheme; });
  assert.equal(result.current.state.theme, theme);
});

const failure = (file, reason) => ({ file, reason, exclusion: reason === 'limit' ? 'DURATION' : null });

test('a pack whose used sounds all fail does not open and keeps the report for its notice', async () => {
  const { result } = renderHook(useUniPadEngine);
  soundReport = { usedFiles: 2, loadedFiles: 0, failures: [failure('p/sounds/a.wav', 'decode'), failure('p/sounds/b.wav', 'limit')], reservedCost: 0n };
  let load;
  await flush(async () => { load = result.current.loadUniPack(await pack(true)); return load; });

  assert.equal(await load, false);
  assert.equal(result.current.state.loaded, false);
  assert.equal(result.current.state.loading, false);
  assert.equal(result.current.state.criticalError, false);
  assert.deepEqual(result.current.state.soundLoadReport, soundReport);
  assert.equal(started.led, 0, 'no lights start behind the notice');
  assert.equal(started.wake, 0);
  assert.deepEqual(analytics.filter(([name]) => name === 'pack_load').at(-1), ['pack_load', 'failure']);
});

test('a pack with some sounds failed opens with the report; a failed decode is not a successful load', async () => {
  const { result } = renderHook(useUniPadEngine);
  soundReport = { usedFiles: 3, loadedFiles: 2, failures: [failure('p/sounds/a.wav', 'memory')], reservedCost: 0n };
  let load;
  await flush(async () => { load = result.current.loadUniPack(await pack(true)); return load; });

  assert.equal(await load, true);
  assert.equal(result.current.state.loaded, true);
  assert.deepEqual(result.current.state.soundLoadReport, soundReport);
  assert.deepEqual(result.current.state.errors, []);
  assert.deepEqual(analytics, [['pack_load', 'failure']]);
});

test('sounds left out by the limits alone open the pack as a successful load', async () => {
  const { result } = renderHook(useUniPadEngine);
  soundReport = { usedFiles: 2, loadedFiles: 1, failures: [failure('p/sounds/a.wav', 'limit')], reservedCost: 0n };
  await flush(async () => result.current.loadUniPack(await pack(true)));

  assert.equal(result.current.state.loaded, true);
  assert.deepEqual(result.current.state.soundLoadReport, soundReport);
  assert.deepEqual(analytics, [['pack_load', 'success']]);
});

test('a pack of lights only, with no sound to load, opens without a sound notice', async () => {
  const { result } = renderHook(useUniPadEngine);
  soundReport = { usedFiles: 0, loadedFiles: 0, failures: [], reservedCost: 0n };
  let load;
  await flush(async () => { load = result.current.loadUniPack(await pack(true)); return load; });

  assert.equal(await load, true);
  assert.equal(result.current.state.loaded, true);
  assert.equal(result.current.state.soundLoadReport, null);
});
