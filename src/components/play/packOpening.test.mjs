import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, test } from 'node:test';
import { JSDOM } from 'jsdom';
import { corruptSoundArchive } from '../../lib/unipack/corruptArchive.testUtils.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid/play' });
for (const name of ['window', 'document', 'HTMLElement', 'Element', 'SVGElement', 'screen']) globalThis[name] = dom.window[name];
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
const React = await import('react');
const { render, cleanup, act, fireEvent } = await import('@testing-library/react');
const require = createRequire(import.meta.url);
const stub = (path, exports) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const noop = () => {};
const translate = key => key;
stub('next-intl', { useTranslations: () => translate });
stub('framer-motion', { AnimatePresence: ({ children }) => children, motion: { div: 'div' } });
for (const name of ['PadGrid', 'ChainBar', 'ControlPanel', 'OptionPanel', 'SkinImage', 'LaunchpadSettingsModal']) {
  stub(`./${name}.tsx`, { [name]: () => null });
}
let main;
let store, downloadedBytes, downloadError, storeSaves, analytics, metadataRead, storeListing, dialogs, audioPreparations;
stub('./StoreModal.tsx', { StoreModal: props => { store = props; return null; } });
stub('./MainScreen.tsx', { MainScreen: props => { main = props; return null; }, ConfirmDialog: props => { dialogs.push(props); return null; } });
const realStore = require('../../lib/store.ts');
stub('../../lib/store.ts', {
  ...realStore,
  subscribeStoreCount: async () => noop,
  subscribeStoreItems: async () => noop,
  fetchStoreItemsResult: async () => ({ items: storeListing }),
  downloadStoreItem: async () => { if (downloadError) throw downloadError; return downloadedBytes; },
});
stub('../../lib/analytics/logAnalyticsEvent.ts', { logAnalyticsEvent: (name, params) => analytics.push({ name, params }) });
let held = {}, storage, loads, themes, engine, nextResult, library, loadOverrides, loadOptions, savedImports, importSaved;
const deferred = () => { let resolve, reject; return { promise: new Promise((r, j) => { resolve = r; reject = j; }), resolve, reject }; };
const hold = kind => {
  const waiting = { ...deferred(), entered: deferred() };
  (held[kind] ??= []).push(waiting);
  return waiting;
};
const step = async (kind, run) => {
  const waiting = held[kind]?.shift();
  if (waiting) { waiting.entered.resolve(); await waiting.promise; }
  return run();
};
const savedAutoPlay = { current: [{ type: 'delay', delay: 1000 }], backup: [] };
// Saved packs without a title: one imported with its file name kept, one saved before file names were kept.
// An imported pack is opened from its bytes, which name no title.
const untitled = { Untitled: { title: '', fileName: 'INF-008' }, Older: { title: '' } };
const pack = id => ({ ...(id === 'B' ? { autoPlay: savedAutoPlay } : {}), id, title: id, ...untitled[id], zipData: id, info: { title: typeof id === 'string' ? id : 'Imported', buttonX: 8, buttonY: 8, chain: 1 }, soundCount: 1 });
stub('../../lib/unipack/index.ts', {
  listUniPacks: () => step('list', () => [...library.values()]), listThemes: async () => [],
  readPackFolders: async () => ({ version: 1, revision: 0, folders: [], members: {} }),
  getUniPack: id => step('read', () => pack(id)),
  updateUniPackLastOpened: () => step('recent', noop),
  getTheme: () => step('themeRead', () => ({ zipData: 'saved-theme' })),
  getSetting: key => step(key === 'lastThemeId' ? 'themeSetting' : 'setting', () => storage.get(key) ?? null),
  setSetting: (key, value) => step(key === 'lastUniPackId' ? 'lastWrite' : 'write', () => storage.set(key, value)),
  parseUniPack: async data => {
    try { return data.byteLength ? await require('../../lib/unipack/parser.ts').parseUniPack(data) : pack(data); }
    finally { metadataRead.resolve(); }
  },
  readUniPackMetadata: async data => {
    try { return data.byteLength ? await require('../../lib/unipack/parser.ts').readUniPackMetadata(data) : pack(data); }
    finally { metadataRead.resolve(); }
  },
  saveUniPack: (bytes, metadata) => step('save', () => { savedImports.push({ bytes, metadata }); importSaved.resolve(); library.set('Imported', pack('Imported')); return 'Imported'; }),
  saveStoreUniPack: async (bytes, metadata) => { storeSaves.push({ bytes, metadata }); return 'Downloaded'; },
  packNameFromFileName: require('../../lib/unipack/packTitle.ts').packNameFromFileName,
  packDisplayTitle: require('../../lib/unipack/packTitle.ts').packDisplayTitle,
});
function useTestEngine() {
  const [state, setState] = React.useState({
    loaded: false, loading: false, errors: [], soundLoadReport: null, unipack: null, padStates: [], chainStates: [], traceLogSequence: [], theme: { images: {}, colors: {} },
  });
  const revision = React.useRef(0);
  const unload = React.useCallback(() => {
    revision.current++;
    setState(prev => ({ ...prev, loaded: false, loading: false, unipack: null }));
  }, []);
  const loadUniPack = React.useCallback(async (data, autoPlay, options) => {
    loadOverrides.push(autoPlay);
    loadOptions.push(options);
    unload(); const own = revision.current;
    loads.push(data);
    if (data instanceof ArrayBuffer && options?.releaseArchive) require('../../lib/unipack/bufferLifetime.ts').releaseArrayBuffer(data);
    setState(prev => ({ ...prev, loading: true }));
    const opened = await step('load', () => {
      if (own !== revision.current) return null;
      // A load can also be replaced inside the engine (for example by a controller action).
      if (nextResult === null) window.history.replaceState(null, '', '/play?pack=Replacement');
      return nextResult;
    });
    if (opened === true) setState(prev => ({ ...prev, loaded: true, loading: false, unipack: pack(data) }));
    else if (opened === false) setState(prev => ({ ...prev, loading: false }));
    return opened;
  }, [unload]);
  const loadTheme = React.useCallback(async (data, isCurrent = () => true) => {
    await step('themeLoad', noop);
    if (isCurrent()) themes.push(data);
  }, []);
  const prepareAudio = React.useCallback(() => { audioPreparations++; return step('resume', noop); }, []);
  engine = { state, unload, onQuit: engine?.onQuit };
  return { state, loadUniPack, unload, loadTheme, prepareAudio, setMidiProfile: noop, setKeyboardBlocked: noop, setPlayerPadListener: noop,
    setMidiUiContext: context => { engine.onQuit = context.onQuit; } };
}
stub('./useUniPadEngine.ts', { useUniPadEngine: useTestEngine });
const { PlayPage } = require('./PlayPage.tsx');
const flush = async action => act(async () => { await action?.(); });
async function mount(url = '/play', prepare = noop) {
  library = new Map([['A', pack('A')], ['B', pack('B')]]);
  held = {}; storage = new Map(); loads = []; loadOverrides = []; loadOptions = []; themes = []; savedImports = []; importSaved = deferred(); nextResult = true; engine = null; main = null;
  store = null; downloadedBytes = null; downloadError = null; storeSaves = []; analytics = []; metadataRead = deferred();
  storeListing = []; dialogs = []; audioPreparations = 0;
  prepare();
  window.history.replaceState(null, '', url);
  const view = render(React.createElement(PlayPage));
  await flush();
  return view;
}
afterEach(cleanup);
const importFile = (arrayBuffer = async () => new ArrayBuffer(0), name = 'pack.uni') => ({
  name, arrayBuffer, size: 22,
  slice: () => ({ arrayBuffer: () => step('footer', () => new Uint8Array([0x50, 0x4b, 0x05, 0x06]).buffer) }),
});
const currentUrlPack = () => new URL(window.location.href).searchParams.get('pack');

for (const phase of ['resume', 'read']) {
  for (const leave of ['quit', 'unmount']) {
    test(`${leave} during ${phase} prevents a later engine load`, async () => {
      const view = await mount();
      const waiting = hold(phase);
      let opening;
      await flush(() => { opening = main.onPlay('A'); return waiting.entered.promise; });
      await flush(() => leave === 'quit' ? engine.onQuit() : view.unmount());
      await flush(() => { waiting.resolve(); return opening; });
      assert.deepEqual(loads, []);
      assert.equal(await opening, null);
      assert.equal(currentUrlPack(), null);
      assert.equal(storage.has('lastUniPackId'), false);
    });
  }
}

for (const leave of ['quit', 'unmount']) {
  test(`${leave} cancels decoding even while best-effort history is pending`, async () => {
    const view = await mount();
    const history = hold('recent');
    const decoding = hold('load');
    let opening;
    await flush(() => { opening = main.onPlay('A'); return history.entered.promise; });
    assert.deepEqual(loads, ['A'], 'history must not delay the player load');
    await flush(() => leave === 'quit' ? engine.onQuit() : view.unmount());
    await flush(() => {
      if (leave === 'quit') history.resolve();
      else history.reject(new Error('History write failed'));
      decoding.resolve();
      return opening;
    });
    assert.equal(await opening, null);
    assert.equal(currentUrlPack(), null);
    assert.equal(storage.has('lastUniPackId'), false);
  });
}

for (const [id, shown] of [['A', 'A'], ['Untitled', 'INF-008'], ['Older', null]]) {
  test(`the loading screen of saved pack ${id} shows ${shown ?? 'no title'}`, async () => {
    const view = await mount();
    const decoding = hold('load');
    let opening;
    await flush(() => { opening = main.onPlay(id); return decoding.entered.promise; });
    const title = view.container.querySelector('p.truncate');
    assert.equal(title?.textContent ?? null, shown);
    await flush(() => { decoding.resolve(); return opening; });
  });
}

// iPadOS needs binary document types to enable unregistered .uni files.
// A document filter also avoids the media-source menu of an unrestricted input.
for (const playing of [false, true]) {
  test(`the ${playing ? 'player' : 'library'} picker requests archive and binary document types`, async () => {
    const view = await mount();
    if (playing) await flush(() => main.onPlay('A'));
    const packInput = view.container.querySelector('input[data-unipack-import]');
    const themeInput = view.container.querySelector('input[type=file]:not([data-unipack-import])');
    const types = packInput.accept.split(',');
    assert.ok(types.includes('application/octet-stream'), 'unregistered .uni files need a binary document type');
    assert.ok(types.includes('application/zip'), 'ZIP archives remain a document type');
    assert.ok(types.includes('.uni'));
    assert.ok(types.includes('.zip'));
    assert.equal(themeInput.accept, '.zip');
  });
}

test('a saved open passes its stored autoPlay to the player', async () => {
  await mount();
  await flush(() => main.onPlay('B'));
  assert.deepEqual(loadOverrides, [savedAutoPlay]);
  assert.deepEqual(loadOptions, [{ releaseArchive: true }]);
});

test('requests that finish reading in reverse order keep the last requested pack and its record', async () => {
  await mount();
  const waiting = hold('read');
  let first;
  await flush(() => { first = main.onPlay('A'); return waiting.entered.promise; });
  await flush(() => main.onPlay('B'));
  await flush(() => { waiting.resolve(); return first; });
  assert.equal(await first, null);
  assert.deepEqual(loads, ['B']);
  assert.equal(engine.state.unipack.id, 'B');
  assert.equal(currentUrlPack(), 'B');
  assert.equal(storage.get('lastUniPackId'), 'B');
  await flush(() => engine.onQuit());
  assert.equal(main.lastPlayedPackId, 'B');
});

for (const phase of ['themeSetting', 'themeRead', 'themeLoad']) {
  for (const leave of ['quit', 'replace']) {
    test(`${leave} during ${phase} leaves no old theme or address`, async () => {
      await mount(); storage.set('lastThemeId', 'skin');
      const waiting = hold(phase);
      let first;
      await flush(() => { first = main.onPlay('A'); return waiting.entered.promise; });
      await flush(() => leave === 'quit' ? engine.onQuit() : main.onPlay('B'));
      themes.length = 0;
      await flush(() => { waiting.resolve(); return first; });
      assert.equal(await first, null);
      assert.deepEqual(themes, []);
      assert.equal(currentUrlPack(), leave === 'quit' ? null : 'B');
    });
  }
}

for (const source of ['saved', 'import']) for (const reject of [false, true]) {
  test(`${source} opens its address and theme without waiting for ${reject ? 'failed' : 'slow'} last-pack persistence`, async () => {
    const view = await mount();
    storage.set('lastThemeId', 'skin');
    const writing = hold('lastWrite');
    let opened;
    try {
      await flush(() => {
        if (source === 'saved') main.onPlay('A').then(result => { opened = result; });
        else fireEvent.change(view.container.querySelector('input[data-unipack-import]'), { target: { files: [importFile()] } });
        return writing.entered.promise;
      });
      await flush();
      assert.equal(currentUrlPack(), source === 'saved' ? 'A' : 'Imported');
      assert.deepEqual(themes, ['saved-theme']);
      if (source === 'saved') assert.equal(opened, true, 'a pending preference write cannot leave an opened pack unfinished');
    } finally {
      await flush(() => reject ? writing.reject(new Error('Preference write aborted')) : writing.resolve());
    }
    assert.equal(currentUrlPack(), source === 'saved' ? 'A' : 'Imported');
    assert.deepEqual(themes, ['saved-theme']);
    if (source === 'saved') assert.equal(opened, true);
  });
}

test('a last-pack write that finishes late cannot overwrite the newer successful open', async () => {
  await mount();
  const writing = hold('lastWrite');
  let first, second;
  await flush(() => { first = main.onPlay('A'); return writing.entered.promise; });
  await flush(() => { second = main.onPlay('B'); });
  await flush(() => { writing.resolve(); return Promise.all([first, second]); });
  assert.equal(await first, true, 'the first open already finished before its preference write');
  assert.equal(await second, true);
  assert.equal(storage.get('lastUniPackId'), 'B');
  assert.equal(currentUrlPack(), 'B');
});

test('the title and current-pack record follow the latest request while it decodes', async () => {
  const view = await mount();
  const reading = hold('read');
  let first, second;
  await flush(() => { first = main.onPlay('A'); return reading.entered.promise; });
  const decoding = hold('load');
  await flush(() => { second = main.onPlay('B'); return decoding.entered.promise; });
  await flush(() => { reading.resolve(); return first; });
  assert.ok(view.queryByText('B'));
  assert.equal(view.queryByText('A'), null);
  await flush(() => { decoding.resolve(); return second; });
  await flush(() => engine.onQuit());
  assert.equal(main.lastPlayedPackId, 'B');
});

test('a replaced URL restoration does not erase the newer address', async () => {
  let waiting;
  await mount('/play?pack=A', () => { waiting = hold('load'); });
  await flush(() => waiting.entered.promise);
  await flush(() => main.onPlay('B'));
  await flush(() => { waiting.resolve(); });
  assert.equal(currentUrlPack(), 'B');
});

test('an imported pack replaced during decoding is saved without erasing the newer address', async () => {
  const view = await mount();
  const waiting = hold('load');
  await flush(() => {
    fireEvent.change(view.container.querySelector('input[type=file]'), { target: { files: [importFile()] } });
    return waiting.entered.promise;
  });
  await flush(() => main.onPlay('B'));
  await flush(() => { waiting.resolve(); });
  assert.equal(currentUrlPack(), 'B');
  assert.equal(storage.get('lastUniPackId'), 'B');
});

test('a failed saved open clears the address', async () => {
  await mount(); nextResult = false;
  let result;
  await flush(async () => { result = await main.onPlay('A'); });
  assert.equal(result, false);
  assert.equal(currentUrlPack(), null);
});


test('a new request cancels decoding before its own storage read finishes', async () => {
  await mount();
  const decoding = hold('load');
  let first, second;
  await flush(() => { first = main.onPlay('A'); return decoding.entered.promise; });
  const reading = hold('read');
  await flush(() => { second = main.onPlay('B'); return reading.entered.promise; });
  await flush(() => { decoding.resolve(); return first; });
  assert.equal(await first, null);
  assert.equal(engine.state.loaded, false);
  assert.equal(currentUrlPack(), null);
  await flush(() => { reading.resolve(); return second; });
  assert.equal(engine.state.unipack.id, 'B');
});

test('a failed old URL read cannot clear the newer pack address', async () => {
  let reading;
  await mount('/play?pack=A', () => { reading = hold('read'); });
  await flush(() => reading.entered.promise);
  await flush(() => main.onPlay('B'));
  await flush(() => { reading.reject(new Error('Storage read failed')); });
  assert.equal(currentUrlPack(), 'B');
});

test('a last-pack write stays ordered across page unmount and remount', async () => {
  const view = await mount();
  const writing = hold('lastWrite');
  let first, second;
  await flush(() => { first = main.onPlay('A'); return writing.entered.promise; });
  view.unmount();
  render(React.createElement(PlayPage));
  await flush();
  await flush(() => { second = main.onPlay('B'); });
  await flush(() => { writing.resolve(); return Promise.all([first, second]); });
  assert.equal(await first, true, 'the open finished before unmounting');
  assert.equal(storage.get('lastUniPackId'), 'B');
  assert.equal(currentUrlPack(), 'B');
});

for (const result of [null, false]) {
  for (const source of ['saved', 'import', 'restore']) {
    test(`${source} preserves a replacement on null and clears a failure on false: ${result}`, async () => {
      const view = await mount(source === 'restore' ? '/play?pack=A' : '/play', () => { nextResult = result; });
      if (source !== 'restore') {
        window.history.replaceState(null, '', '/play?pack=Previous');
        if (source === 'saved') await flush(() => main.onPlay('A'));
        else await flush(() => fireEvent.change(view.container.querySelector('input[type=file]'), {
          target: { files: [importFile()] },
        }));
      }
      assert.equal(currentUrlPack(), result === false ? null : 'Replacement');
    });
  }
}


for (const phase of ['footer', 'resume', 'file', 'load', 'save']) {
  for (const action of ['quit', 'replace', 'leave']) {
    test(`an import interrupted during ${phase} by ${action} still reaches the saved list`, async () => {
      const view = await mount();
      const waiting = hold(phase);
      const file = importFile(() => step('file', () => new ArrayBuffer(0)));
      await flush(() => {
        fireEvent.change(view.container.querySelector('input[type=file]'), { target: { files: [file] } });
        return waiting.entered.promise;
      });
      await flush(() => {
        if (action === 'leave') view.unmount();
        else if (action === 'quit') engine.onQuit();
        else return main.onPlay('B');
      });
      const previousLoads = [...loads];
      const previousWrites = new Map(storage);
      const previousThemes = [...themes];
      const previousUrl = window.location.href;
      await flush(() => { waiting.resolve(); });
      assert.ok(library.has('Imported'), 'the readable file is saved even when opening it was canceled');
      assert.deepEqual(loads, previousLoads, 'the canceled import starts no new player load');
      assert.deepEqual(storage, previousWrites, 'it does not replace the last pack or theme preferences');
      assert.deepEqual(themes, previousThemes);
      assert.equal(window.location.href, previousUrl);
      if (action === 'replace') {
        assert.equal(engine.state.unipack.id, 'B');
        // Reveal the page's already-refreshed list without running handleQuit's own list refresh.
        await flush(() => engine.unload());
        assert.ok(main.savedPacks.some(pack => pack.id === 'Imported'));
        await flush(() => engine.onQuit());
        assert.equal(main.lastPlayedPackId, 'B', 'the canceled import preserves the current pack used for saving autoPlay');
      } else if (action === 'leave') {
        render(React.createElement(PlayPage));
        await flush();
      }
      assert.ok(main.savedPacks.some(pack => pack.id === 'Imported'), 'the saved file appears without another list refresh');
    });
  }
}

for (const phase of ['file', 'load', 'failed']) {
  test(`import saves unchanged bytes, full list metadata and the file name after ${phase}`, async () => {
    const { packZip, INFO_2X2_2CHAIN, SILENT_WAV } = require('../../lib/unipack/testUtils.ts');
    const bytes = await packZip({ info: INFO_2X2_2CHAIN, keySound: '1 1 1 a.wav\n2 2 2 a.wav',
      'sounds/a.wav': SILENT_WAV, 'keyLed/1 1 1': 'o 1 1 a 5', autoPlay: 'o 1 1\nf 1 1' });
    const original = Buffer.from(bytes).toString('hex');
    const view = await mount();
    const waiting = phase === 'failed' ? null : hold(phase);
    if (phase === 'failed') nextResult = false;
    await flush(() => {
      fireEvent.change(view.container.querySelector('input[type=file]'), { target: { files: [importFile(() => step('file', () => bytes.slice(0)), 'My Pack.UNI')] } });
      return waiting?.entered.promise;
    });
    if (waiting) {
      await flush(() => main.onPlay('B'));
      await flush(() => waiting.resolve());
    }
    await flush(() => importSaved.promise);
    assert.equal(savedImports.length, 1);
    const saved = savedImports[0];
    assert.notEqual(saved.bytes, bytes, 'saving owns a fresh file read');
    assert.equal(Buffer.from(saved.bytes).toString('hex'), original);
    assert.deepEqual([saved.metadata.soundCount, saved.metadata.ledCount, saved.metadata.keyLedExist, saved.metadata.autoPlayExist], [2, 1, true, true]);
    assert.equal(saved.metadata.title, 'Test');
    assert.equal(saved.metadata.fileName, 'My Pack');
  });
}

test('an imported archive with damaged compressed sound bytes is never saved', async () => {
  const bytes = await corruptSoundArchive();
  const view = await mount();
  nextResult = false;
  await flush(() => fireEvent.change(view.container.querySelector('input[type=file]'), {
    target: { files: [importFile(async () => bytes.slice(0))] },
  }));
  await flush(() => metadataRead.promise);
  assert.equal(savedImports.length, 0);
  assert.equal(library.has('Imported'), false);
});

test('a damaged store archive is rejected before replacing a saved copy or recording success', async () => {
  const view = await mount();
  downloadedBytes = await corruptSoundArchive();
  const previous = pack('Previous');
  previous.storeCode = 'damaged';
  library.set(previous.id, previous);
  await flush(() => store.onDownload({ code: 'damaged', title: 'Damaged' }));
  assert.equal(storeSaves.length, 0, 'invalid data must never reach the replacing storage operation');
  assert.equal(library.get(previous.id), previous);
  assert.equal(store.failedCode, 'damaged');
  assert.equal(store.downloadingCode, null);
  assert.equal(analytics.some(event => event.name === 'store_download_success'), false);
  assert.ok(analytics.some(event => event.name === 'store_download_fail' && event.params.error_type === 'invalid_pack'));
  assert.equal(store.failedReason, 'notPackFile', 'the failure is one translated line in the failed row');
  assert.equal(view.queryByText('notPackFile'), null, 'no notice repeats it over the list');
});

const browserText = 'request to https://files.invalid/pack.zip?token=abc failed';
for (const [name, error, errorType, reason] of [
  ['an unclassified error', new Error(browserText), 'other', 'downloadFailed'],
  ['a thrown value that is not an error', browserText, 'other', 'downloadFailed'],
  ['a classified error', new realStore.StoreDownloadError('network', `Network error: ${browserText}`), 'network', 'downloadConnectionFailed'],
]) {
  test(`a failed store download reports only the pack and the type of ${name}`, async () => {
    await mount();
    downloadError = error;
    await flush(() => store.onDownload({ code: 'broken', title: 'Broken' }));
    assert.deepEqual(analytics, [
      { name: 'store_download_start', params: { code: 'broken' } },
      { name: 'store_download_fail', params: { code: 'broken', error_type: errorType } },
    ]);
    assert.equal(store.failedReason, reason);
  });
}

test('opening the store reports no values and still remembers the pack count', async () => {
  await mount();
  await flush(() => main.onOpenStore());
  assert.deepEqual(analytics, [{ name: 'store_open', params: undefined }]);
  assert.equal(storage.get('prevStoreCount'), '0');
});

const basicArchive = () => Uint8Array.from(readFileSync(new URL('../../../e2e/fixtures/basic.uni', import.meta.url))).buffer;
const importInto = (view, arrayBuffer) => fireEvent.change(view.container.querySelector('input[type=file]'), { target: { files: [importFile(arrayBuffer)] } });

test('an import discards its first read before decoding and saves a fresh readable archive afterwards', async () => {
  const view = await mount();
  const reads = [];
  const waiting = hold('load');
  const read = async () => { const bytes = basicArchive(); reads.push(bytes); return bytes; };
  await flush(() => { importInto(view, read); return waiting.entered.promise; });
  try {
    assert.equal(reads.length, 1, 'saving must wait until decoding finishes');
    assert.equal(reads[0].byteLength, 0, 'the archive is no longer retained during decoding');
  } finally { await flush(() => waiting.resolve()); }
  await flush(() => importSaved.promise);
  assert.equal(reads.length, 2);
  assert.equal(savedImports.length, 1);
  assert.deepEqual(new Uint8Array(savedImports[0].bytes), new Uint8Array(basicArchive()));
  assert.equal(currentUrlPack(), 'Imported');
});

test('a file reread failure preserves playback, reports the failed install and allows another import', async () => {
  const view = await mount();
  let reads = 0;
  const reread = hold('reread');
  const read = () => ++reads === 1 ? Promise.resolve(basicArchive()) : step('reread', basicArchive);
  await flush(() => { importInto(view, read); return reread.entered.promise; });
  await flush(() => reread.reject(new DOMException('File is no longer readable', 'NotReadableError')));
  assert.equal(engine.state.loaded, true);
  assert.equal(savedImports.length, 0);
  assert.equal(currentUrlPack(), null);
  assert.ok(view.queryByText('installFailed'), 'a failed reread is visible');
  await flush(() => { importInto(view, async () => basicArchive()); return importSaved.promise; });
  assert.equal(savedImports.length, 1);
  assert.equal(currentUrlPack(), 'Imported');
});

test('a replaced import whose reread fails cannot disturb the replacement', async () => {
  const view = await mount();
  let reads = 0;
  const reread = hold('reread');
  await flush(() => {
    importInto(view, () => ++reads === 1 ? Promise.resolve(basicArchive()) : step('reread', basicArchive));
    return reread.entered.promise;
  });
  await flush(() => main.onPlay('B'));
  await flush(() => reread.reject(new DOMException('File is no longer readable', 'NotReadableError')));
  assert.equal(engine.state.unipack.id, 'B');
  assert.equal(currentUrlPack(), 'B');
  assert.equal(storage.get('lastUniPackId'), 'B');
  assert.equal(savedImports.length, 0);
  assert.equal(view.queryByText('installFailed'), null);
});

// iPhone Safari starts sound only inside a tap, so a pack must claim it in the tap that opens it.
test('the tap that installs a shared pack prepares sound before the download starts', async () => {
  const shared = { code: 'shared', title: 'Shared' };
  await mount('/play?code=shared', () => { storeListing = [shared]; });
  const install = dialogs.findLast(dialog => dialog.message === 'confirmInstall');
  assert.ok(install, 'the shared link asks before installing');
  assert.equal(install.label, 'confirmInstall', 'the dialog is named by its title');
  assert.equal(install.confirmText, 'install', 'the button says what it does');
  act(() => {
    install.onConfirm();
    assert.equal(audioPreparations, 1, 'sound is prepared within the tap, not after the download');
  });
  await flush();
});

test('footer reads finishing in reverse order only open the last selected import', async () => {
  const view = await mount();
  const waiting = hold('footer');
  await flush(() => {
    fireEvent.change(view.container.querySelector('input[type=file]'), {
      target: { files: [importFile(async () => 'First')] },
    });
    return waiting.entered.promise;
  });
  await flush(() => fireEvent.change(view.container.querySelector('input[type=file]'), {
    target: { files: [importFile(async () => 'Second')] },
  }));
  await flush(() => waiting.resolve());
  assert.deepEqual(loads, ['Second']);
  assert.equal(engine.state.unipack.id, 'Second');
  assert.equal(savedImports.length, 2, 'both readable imports still reach the library');
});
