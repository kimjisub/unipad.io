import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterEach, test, mock } from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid' });
for (const name of ['window', 'document', 'HTMLElement', 'Element', 'SVGElement', 'sessionStorage']) {
  globalThis[name] = dom.window[name];
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
let reducedMotion = true;
const mediaListeners = new Set();
window.matchMedia = () => ({
  get matches() { return reducedMotion; },
  addEventListener(event, listener) { if (event === 'change') mediaListeners.add(listener); },
  removeEventListener(event, listener) { if (event === 'change') mediaListeners.delete(listener); },
});
HTMLElement.prototype.scrollIntoView = () => {};

// Node does not run Next's styled-jsx compiler. Record that known renderer notice,
// and fail the suite on any other React error or unexpected warning.
const rendererErrors = [];
const rendererWarnings = [];
mock.method(console, 'error', (...args) => rendererErrors.push(args.join(' ')));
mock.method(console, 'warn', (...args) => rendererWarnings.push(args.join(' ')));

const React = await import('react');
const { render, cleanup, fireEvent, act } = await import('@testing-library/react');
// TSX components use the CommonJS entry; share its translation context.
const { NextIntlClientProvider } = createRequire(import.meta.url)('next-intl');
const { MotionGlobalConfig } = createRequire(import.meta.url)('framer-motion');
MotionGlobalConfig.skipAnimations = true;
const { OptionPanel } = await import('./OptionPanel.tsx');
const { StoreModal } = await import('./StoreModal.tsx');
const { MainScreen } = await import('./MainScreen.tsx');
const { default: Preloader } = await import('../ui/Preloader.tsx');
const messages = JSON.parse(readFileSync(new URL('../../i18n/messages/en.json', import.meta.url)));
const noop = () => {};
const wrapped = (Component, props) => React.createElement(NextIntlClientProvider, { locale: 'en', messages }, React.createElement(Component, props));
const delay = (ms) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  mock.timers.reset();
  reducedMotion = true;
  for (const listener of mediaListeners) listener();
  for (const error of rendererErrors.splice(0)) {
    assert.ok(error.includes('non-boolean attribute') && error.includes('jsx'), error);
  }
  for (const warning of rendererWarnings.splice(0)) {
    assert.match(warning, /Reduced Motion enabled/);
  }
});

test('option panel opens, keeps its exit animation, reopens and unmounts after closing', async () => {
  const props = {
    visible: false, unipackInfo: { title: 'CI pack', squareButton: true }, theme: { colors: {} },
    onClose: noop, onVolumeChange: noop,
  };
  const view = render(wrapped(OptionPanel, props));
  assert.equal(view.queryByRole('dialog'), null);
  view.rerender(wrapped(OptionPanel, { ...props, visible: true }));
  assert.ok(view.getByRole('dialog'));
  view.rerender(wrapped(OptionPanel, props));
  assert.match(view.getByRole('dialog').className, /animate-fade-out/);
  await delay(100);
  view.rerender(wrapped(OptionPanel, { ...props, visible: true }));
  await delay(180);
  assert.match(view.getByRole('dialog').className, /animate-fade-in/);
  view.rerender(wrapped(OptionPanel, props));
  await delay(280);
  assert.equal(view.queryByRole('dialog'), null);
});

/** What a toggle's circle is drawn in: the colour variables its state's classes read. */
const circle = (view, label) => view.getByRole('button', { name: label, exact: true }).firstElementChild.className;
const variable = (view, name) => view.getByRole('dialog').style.getPropertyValue(name);

test('the menu says which toggles and which mode are on, and draws them in the accent', () => {
  const props = {
    visible: true, unipackInfo: { title: 'CI pack', squareButton: true }, autoPlayExists: true, playMode: 'guidePlay',
    theme: { colors: { checkbox: '#a6b4c9', optionWindowCheckbox: '#ffeb3bcc' } },
    feedbackLight: true, slideMode: false, onClose: noop, onVolumeChange: noop,
  };
  const view = render(wrapped(OptionPanel, props));
  assert.equal(variable(view, '--panel-on'), '#ffeb3bcc');
  assert.match(circle(view, 'Feedback Light'), /bg-\[color:var\(--panel-on\)\]/);
  assert.match(circle(view, 'Slide across pads'), /bg-\[color:var\(--panel-control\)\]/);
  const pressed = (name) => view.getByRole('button', { name, exact: true }).getAttribute('aria-pressed');
  assert.deepEqual(['Feedback Light', 'Slide across pads'].map(pressed), ['true', 'false']);
  assert.deepEqual(['Free play', 'Auto', 'Guide', 'Step'].map((mode) => pressed(`Play mode: ${mode}`)), ['false', 'false', 'true', 'false']);
});

test('free play turns the active mode off, a mode asks for itself, and both close the menu', () => {
  const calls = [];
  const props = {
    visible: true, unipackInfo: { title: 'CI pack', squareButton: true }, autoPlayExists: true, theme: { colors: {} }, onVolumeChange: noop,
    onSwitchPlayMode: (mode) => calls.push(mode), onClose: () => calls.push('close'),
  };
  const press = (playMode, name) => {
    const view = render(wrapped(OptionPanel, { ...props, playMode }));
    fireEvent.click(view.getByRole('button', { name: `Play mode: ${name}` }));
    view.unmount();
    return calls.splice(0);
  };
  assert.deepEqual(press('none', 'Free play'), ['close']);
  assert.deepEqual(press('stepPractice', 'Free play'), ['stepPractice', 'close']);
  assert.deepEqual(press('none', 'Auto'), ['autoPlay', 'close']);
  assert.deepEqual(press('autoPlay', 'Auto'), ['autoPlay', 'close']);
});

test('a long press on Trace Log clears the traces and does not switch it', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const view = render(wrapped(OptionPanel, {
    visible: true, unipackInfo: { title: 'CI pack', squareButton: true }, theme: { colors: {} }, onClose: noop, onVolumeChange: noop,
    onToggleTraceLog: () => calls.push('toggle'), onClearTraceLog: () => calls.push('clear'),
  }));
  const trace = view.getByRole('button', { name: 'Trace Log' });
  const press = (ms) => { fireEvent.pointerDown(trace); act(() => mock.timers.tick(ms)); fireEvent.pointerUp(trace); fireEvent.click(trace); };
  press(650);
  assert.deepEqual(calls, ['clear']);
  press(100);
  assert.deepEqual(calls, ['clear', 'toggle']);
});

test('the options panel takes the theme option_window colour, with content that reads on it', () => {
  const props = { visible: true, unipackInfo: { title: 'CI pack', squareButton: true }, onClose: noop, onVolumeChange: noop };
  const panel = (colors) => {
    const view = render(wrapped(OptionPanel, { ...props, theme: { colors } }));
    const backgrounds = [...view.getByRole('dialog').querySelectorAll('[data-menu-column] > div')].map((column) => column.style.backgroundColor);
    assert.equal(backgrounds.length, 2);
    assert.equal(backgrounds[0], backgrounds[1], 'both columns share the colour');
    const ink = variable(view, '--panel-ink');
    const inkChannels = variable(view, '--panel-ink-rgb');
    view.unmount();
    return { backgroundColor: backgrounds[0], ink, inkChannels };
  };
  const builtIn = panel({ checkbox: '#a6b4c9', optionWindowCheckbox: '#414F66' });
  assert.equal(builtIn.backgroundColor, 'rgb(22, 30, 43)');
  assert.equal(builtIn.ink, '#ffffff');
  assert.equal(builtIn.inkChannels, '255 255 255');
  const light = panel({ checkbox: '#a6b4c9', optionWindow: '#ffffff', optionWindowCheckbox: '#414F66' });
  assert.equal(light.backgroundColor, 'rgba(255, 255, 255, 0.94)');
  assert.equal(light.ink, '#161e2b');
  assert.equal(light.inkChannels, '22 30 43');
  const dark = panel({ checkbox: '#a6b4c9', optionWindow: '#424242', optionWindowCheckbox: '#414F66' });
  assert.equal(dark.backgroundColor, 'rgba(66, 66, 66, 0.94)');
  assert.equal(dark.ink, '#ffffff');
  const faintLight = panel({ checkbox: '#a6b4c9', optionWindow: '#ffffff10', optionWindowCheckbox: '#414F66' });
  assert.equal(faintLight.backgroundColor, 'rgba(255, 255, 255, 0.94)');
  assert.equal(faintLight.ink, '#161e2b');
  const halfBlue = panel({ checkbox: '#a6b4c9', optionWindow: '#0d47a180', optionWindowCheckbox: '#414F66' });
  assert.equal(halfBlue.backgroundColor, 'rgba(13, 71, 161, 0.94)');
  assert.equal(halfBlue.ink, '#ffffff');
});

test('on a light options panel what is on, the current mode and the secondary text are drawn to read on it', () => {
  const drawn = (colors) => {
    const view = render(wrapped(OptionPanel, {
      visible: true, unipackInfo: { title: 'CI pack', squareButton: true }, volumeLevel: 7, traceLogStyle: 'numbers',
      onClose: noop, onVolumeChange: noop, theme: { colors },
    }));
    const names = ['on', 'on-icon', 'here', 'ink-secondary', 'control-ink'];
    const result = {
      ...Object.fromEntries(names.map((name) => [name, variable(view, `--panel-${name}`)])),
      fill: view.getByRole('slider', { name: 'Volume' }).style.getPropertyValue('--volume-fill'),
    };
    view.unmount();
    return result;
  };
  assert.deepEqual(drawn({ checkbox: '#a6b4c9', optionWindowCheckbox: '#414F66' }),
    { on: '#00b8d4', 'on-icon': '#161e2b', here: '#00b8d4', 'ink-secondary': '#a6b4c9', 'control-ink': '#ffffff', fill: '100%' });
  const light = drawn({ checkbox: '#a6b4c9', optionWindow: '#ffffff', optionWindowCheckbox: '#414F66' });
  assert.notEqual(light.on, '#00b8d4');
  assert.equal(light['on-icon'], '#161e2b');
  assert.equal(light['control-ink'], '#161e2b');
  assert.equal(drawn({ checkbox: '#a6b4c9', optionWindow: '#ffffff', optionWindowCheckbox: '#414F67' }).on, '#414F67', 'the accent the theme sets itself');
});

const items = [
  { code: 'first', title: 'First', producerName: 'CI', isLED: false, isAutoPlay: false, downloadCount: 10 },
  { code: 'second', title: 'Second', producerName: 'CI', isLED: true, isAutoPlay: true, downloadCount: 5 },
];
const storeProps = {
  visible: false, loading: false, error: null, items,
  downloadedCodes: new Set(), downloadedPackIdByCode: new Map(),
  downloadingCode: null, failedCode: null, downloadProgress: 0,
  onClose: noop, onReload: noop, onDownload: noop, onRetryFailed: noop,
  onPlayDownloaded: noop, onCancelDownload: noop, onYoutube: noop,
};

test('store restores and keeps session filter and sort preferences', () => {
  sessionStorage.setItem('store_ui_pref_v1', JSON.stringify({ filter: 'led', sort: 'title' }));
  const view = render(wrapped(StoreModal, storeProps));
  view.rerender(wrapped(StoreModal, { ...storeProps, visible: true }));
  assert.equal(view.container.querySelectorAll('[data-store-code]').length, 1);
  assert.equal(view.container.querySelector('[data-store-code]').dataset.storeCode, 'second');
  assert.deepEqual(JSON.parse(sessionStorage.getItem('store_ui_pref_v1')), { filter: 'led', sort: 'title' });
});

test('store keeps keyboard selection, honors a preferred item and recovers when it disappears', () => {
  const downloads = [];
  const props = { ...storeProps, onDownload: (item) => downloads.push(item.code) };
  const view = render(wrapped(StoreModal, props));
  view.rerender(wrapped(StoreModal, { ...props, visible: true }));
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  fireEvent.keyDown(window, { key: 'Enter' });
  assert.deepEqual(downloads, ['second']);
  view.rerender(wrapped(StoreModal, { ...props, visible: true, preferredCode: 'first' }));
  fireEvent.keyDown(window, { key: 'Enter' });
  assert.deepEqual(downloads, ['second', 'first']);
  view.rerender(wrapped(StoreModal, { ...props, visible: true, items: [items[1]] }));
  fireEvent.keyDown(window, { key: 'Enter' });
  assert.deepEqual(downloads, ['second', 'first', 'second']);
  view.rerender(wrapped(StoreModal, { ...props, visible: true, items: [] }));
  fireEvent.keyDown(window, { key: 'Enter' });
  assert.equal(downloads.length, 3);
});

test('Delete opens confirmation without deleting the selected saved pack', async () => {
  const deleted = [];
  const pack = { id: 'ci', title: 'CI pack', producerName: 'CI', buttonX: 8, buttonY: 8, chain: 1, addedAt: 0 };
  const folders = { status: 'ready', view: 'all', record: { version: 1, revision: 0, folders: [], members: {} }, setView: noop };
  const view = render(wrapped(MainScreen, {
    folders, onFolderNotice: noop, onRefreshPacks: noop, savedPacks: [pack], savedThemes: [], lastPlayedPackId: pack.id,
    onPlay: noop, onOpenStore: noop, onImport: noop, onImportTheme: noop,
    onDeletePack: (id) => deleted.push(id), onDeleteTheme: noop, onApplyTheme: noop,
    onClearTheme: noop, onToggleBookmark: noop, settings: { launchpadOpen: false },
  }));
  await view.findByRole('option', { name: 'CI pack by CI' });
  fireEvent.keyDown(window, { key: 'Delete' });
  assert.ok(view.getByRole('alertdialog', { name: 'Confirm deletion' }));
  assert.deepEqual(deleted, []);
  await act(async () => fireEvent.click(view.getByRole('button', { name: 'Cancel' })));
  assert.deepEqual(deleted, []);
  fireEvent.keyDown(window, { key: 'Delete' });
  await act(async () => fireEvent.click(view.getByRole('button', { name: 'Delete', exact: true })));
  assert.deepEqual(deleted, ['ci']);
});

test('preloader appears only on the first visit and dismisses on its original timer', async () => {
  const view = render(React.createElement(Preloader));
  assert.ok(view.getByText('Play Rhythm'));
  assert.equal(sessionStorage.getItem('unipad_preloader_shown'), '1');
  await delay(1650);
  assert.equal(view.queryByText('Play Rhythm'), null);
  view.unmount();
  const second = render(React.createElement(Preloader));
  assert.equal(second.queryByText('Play Rhythm'), null);
});
