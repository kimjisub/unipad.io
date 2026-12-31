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
let coarsePointer = false;
const mediaListeners = new Set();
window.matchMedia = (query) => ({
  get matches() { return query === '(pointer: coarse)' ? coarsePointer : reducedMotion; },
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
const { render, cleanup, fireEvent, act, within } = await import('@testing-library/react');
// TSX components use the CommonJS entry; share its translation context.
const { NextIntlClientProvider } = createRequire(import.meta.url)('next-intl');
const { MotionGlobalConfig } = createRequire(import.meta.url)('framer-motion');
MotionGlobalConfig.skipAnimations = true;
const { StoreModal } = await import('./StoreModal.tsx');
const messages = JSON.parse(readFileSync(new URL('../../i18n/messages/en.json', import.meta.url)));
const noop = () => {};
const wrapped = (Component, props) => React.createElement(NextIntlClientProvider, { locale: 'en', messages }, React.createElement(Component, props));
const delay = (ms) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

afterEach(async () => {
  await delay(100);
  cleanup();
  sessionStorage.clear();
  mock.timers.reset();
  reducedMotion = true;
  coarsePointer = false;
  for (const listener of mediaListeners) listener();
  for (const error of rendererErrors.splice(0)) {
    assert.ok(error.includes('non-boolean attribute') && error.includes('jsx'), error);
  }
  for (const warning of rendererWarnings.splice(0)) {
    assert.match(warning, /Reduced Motion enabled/);
  }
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


const selected = (view) => view.container.querySelector('[aria-selected="true"]')?.dataset.storeCode;

for (const initiallyVisible of [false, true]) {
  test(`preferred pack is selected on first open (initially visible: ${initiallyVisible})`, () => {
    const props = { ...storeProps, visible: initiallyVisible, preferredCode: 'second' };
    const view = render(wrapped(StoreModal, props));
    if (!initiallyVisible) view.rerender(wrapped(StoreModal, { ...props, visible: true }));
    assert.equal(selected(view), 'second');
  });
}

test('preferred pack wins when the current selection disappears', async () => {
  const props = { ...storeProps, visible: true };
  const view = render(wrapped(StoreModal, props));
  await act(async () => view.rerender(wrapped(StoreModal, {
    ...props, items: [{ ...items[0], code: 'third' }, items[1]], preferredCode: 'second',
  })));
  assert.equal(selected(view), 'second');
});

test('empty and late-arriving lists recover to a valid preference or first item', () => {
  const props = { ...storeProps, visible: true, preferredCode: 'second' };
  const view = render(wrapped(StoreModal, { ...props, items: [] }));
  assert.equal(selected(view), undefined);
  view.rerender(wrapped(StoreModal, props));
  assert.equal(selected(view), 'second');
  view.rerender(wrapped(StoreModal, { ...props, preferredCode: 'missing', items: [items[0]] }));
  assert.equal(selected(view), 'first');
  view.rerender(wrapped(StoreModal, { ...props, items: [] }));
  assert.equal(selected(view), undefined);
});

test('manual selection, search, filters, sorting, keyboard and reopen stay usable', async () => {
  const downloads = [];
  const props = { ...storeProps, visible: true, preferredCode: 'second', onDownload: item => downloads.push(item.code) };
  const view = render(wrapped(StoreModal, props));
  assert.equal(selected(view), 'second');
  fireEvent.click(view.container.querySelector('[data-store-code="first"]'));
  assert.equal(selected(view), 'first');
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  fireEvent.keyDown(window, { key: 'Enter' });
  assert.deepEqual(downloads, ['second']);
  const search = view.getByRole('textbox');
  fireEvent.change(search, { target: { value: 'Second' } });
  assert.equal(view.getAllByRole('option').length, 1);
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(view.getByRole('button', { name: 'LED', exact: true }));
  assert.equal(view.getAllByRole('option').length, 1);
  fireEvent.click(view.getByRole('button', { name: 'All', exact: true }));
  fireEvent.click(view.getByRole('button', { name: 'A-Z', exact: true }));
  assert.deepEqual(view.getAllByRole('option').map(x => x.dataset.storeCode), ['first', 'second']);
  view.rerender(wrapped(StoreModal, { ...props, visible: false }));
  await delay(50);
  view.rerender(wrapped(StoreModal, props));
  assert.equal(selected(view), 'second');
});


test('a keydown without a key, as autofill sends, is ignored and later keys still work', () => {
  const downloads = [];
  const view = render(wrapped(StoreModal, { ...storeProps, visible: true, onDownload: item => downloads.push(item.code) }));
  const errors = [];
  const record = (event) => { errors.push(event.error?.message ?? event.message); event.preventDefault(); };
  window.addEventListener('error', record);
  try {
    window.dispatchEvent(new window.Event('keydown', { bubbles: true }));
    view.getByRole('textbox').dispatchEvent(new window.Event('keydown', { bubbles: true }));
  } finally {
    window.removeEventListener('error', record);
  }
  assert.deepEqual(errors, []);
  fireEvent.keyDown(window, { key: 'Enter' });
  assert.deepEqual(downloads, ['first']);
});

test('changing the selection and download state keeps the store\'s window key handler attached once', async () => {
  const props = { ...storeProps, visible: true };
  const view = render(wrapped(StoreModal, props));
  let added = 0;
  const { addEventListener } = window;
  window.addEventListener = function (type, ...rest) {
    if (type === 'keydown') added++;
    return addEventListener.call(this, type, ...rest);
  };
  try {
    for (let step = 0; step < 50; step++) fireEvent.keyDown(window, { key: 'ArrowDown' });
    for (const downloadingCode of ['first', null, 'second', null]) {
      await act(async () => view.rerender(wrapped(StoreModal, { ...props, downloadingCode })));
    }
  } finally {
    window.addEventListener = addEventListener;
  }
  assert.equal(added, 0);
  assert.equal(selected(view), 'first');
});

test('store initial focus does not take focus back from a chosen button', async () => {
  const view = render(wrapped(StoreModal, { ...storeProps, visible: true }));
  const led = view.getByRole('button', { name: 'LED', exact: true });
  led.focus();
  assert.equal(document.activeElement === led, true, 'the chosen LED button keeps focus');
  // Real timers: the old pending focus runs before this later timer resolves.
  await delay(100);
  assert.equal(document.activeElement === led, true, 'the chosen LED button keeps focus');
});

test('store initial focus reaches search when loading finishes later', async () => {
  const props = { ...storeProps, visible: true };
  const view = render(wrapped(StoreModal, { ...props, loading: true }));
  await delay(100);
  view.rerender(wrapped(StoreModal, props));
  assert.equal(document.activeElement === view.getByRole('textbox'), true, 'search receives focus when the result view first appears');
});

test('store initial focus preserves a button selected while loading', async () => {
  const props = { ...storeProps, visible: true };
  const view = render(wrapped(StoreModal, { ...props, loading: true }));
  const close = view.getByRole('button', { name: 'Close', exact: true });
  close.focus();
  view.rerender(wrapped(StoreModal, props));
  await delay(100);
  assert.equal(document.activeElement === close, true, 'the chosen Close button keeps focus');
});

test('a selected pack offers YouTube, download and play, and never links to its download file', () => {
  const calls = [];
  const record = (kind) => (item) => calls.push(`${kind}:${item.code}`);
  const packs = items.map((item) => ({ ...item, url: `https://unipack.unipad.io/store/${item.code}.zip` }));
  const view = render(wrapped(StoreModal, {
    ...storeProps, visible: true, items: packs,
    downloadedCodes: new Set(['second']), downloadedPackIdByCode: new Map([['second', 'pack-second']]),
    onYoutube: record('youtube'), onDownload: record('download'), onPlayDownloaded: record('play'),
  }));
  const option = (code) => view.container.querySelector(`[data-store-code="${code}"]`);

  for (const code of ['first', 'second']) {
    fireEvent.click(option(code));
    assert.equal(selected(view), code);
    assert.ok(!view.queryByRole('button', { name: /website/i }), `${code} shows a Website button`);
    assert.ok(!view.container.querySelector('[href*=".zip"]'), `${code} links to its download file`);
  }
  fireEvent.click(view.getByRole('button', { name: 'Play Downloaded Pack' }));
  fireEvent.click(option('first'));
  fireEvent.click(view.getByRole('button', { name: 'YouTube' }));
  fireEvent.click(within(option('first')).getByRole('button', { name: 'Download' }));
  fireEvent.click(within(option('second')).getByRole('button', { name: 'Play' }));
  assert.deepEqual(calls, ['play:second', 'youtube:first', 'download:first', 'play:second']);
});


for (const loading of [false, true]) test(`touch store opens without text entry, including late results: loading=${loading}`, () => {
  coarsePointer = true;
  const props = { ...storeProps, visible: true };
  const view = render(wrapped(StoreModal, { ...props, loading }));
  const dialog = view.getByRole('dialog');
  assert.equal(document.activeElement === dialog, true);
  view.rerender(wrapped(StoreModal, props));
  assert.equal(document.activeElement === dialog, true);
  const search = view.getByRole('textbox');
  search.focus();
  fireEvent.change(search, { target: { value: 'Second' } });
  view.rerender(wrapped(StoreModal, { ...props, failedCode: 'first', failedReason: 'Pack not found on server.' }));
  assert.equal(document.activeElement === search, true, 'explicit search is retained when a failure arrives');
  assert.equal(view.getAllByRole('option').length, 1);
});

test('touch connection failure and retry keep focus on a non-input control', () => {
  coarsePointer = true;
  const props = { ...storeProps, visible: true };
  const view = render(wrapped(StoreModal, { ...props, error: "Couldn't connect" }));
  assert.equal(document.activeElement === view.getByRole('dialog'), true);
  view.getByRole('button', { name: 'Retry', exact: true }).focus();
  view.rerender(wrapped(StoreModal, { ...props, loading: true }));
  assert.equal(document.activeElement === view.getByRole('dialog'), true);
  view.rerender(wrapped(StoreModal, props));
  assert.equal(document.activeElement === view.getByRole('dialog'), true);
});

test('a touch store whose Close is disabled focuses the dialog without opening text entry', () => {
  coarsePointer = true;
  const view = render(wrapped(StoreModal, { ...storeProps, visible: true, loading: true, downloadingCode: 'first' }));
  assert.equal(document.activeElement === view.getByRole('dialog'), true);
});

test('the store keeps its place for the whole visit when the first download makes the first saved pack', () => {
  const props = { ...storeProps, visible: true, besideLibrary: false };
  const view = render(wrapped(StoreModal, props));
  const beside = () => view.getByRole('dialog').lastElementChild.className.includes('lg:left-');
  assert.equal(beside(), false);
  view.rerender(wrapped(StoreModal, { ...props, besideLibrary: true }));
  assert.equal(beside(), false, 'the open store does not move');
  view.unmount();
  const next = render(wrapped(StoreModal, { ...props, visible: false, besideLibrary: false }));
  next.rerender(wrapped(StoreModal, { ...props, besideLibrary: true }));
  assert.equal(next.getByRole('dialog').lastElementChild.className.includes('lg:left-'), true, 'the next visit opens beside the packs');
});

test('left and right stay with the caret of typed search text', () => {
  const place = (name, value) => Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: value });
  const originals = ['offsetLeft', 'offsetTop'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]);
  // jsdom has no layout: put the packs side by side, as the wide grid does.
  place('offsetLeft', function () { return this.dataset.storeCode === 'second' ? 168 : 0; });
  place('offsetTop', () => 0);
  try {
    const view = render(wrapped(StoreModal, { ...storeProps, visible: true }));
    const search = view.getByRole('textbox');
    fireEvent.keyDown(search, { key: 'ArrowRight' });
    assert.equal(selected(view), 'second', 'an empty search gives the key to the packs');
    fireEvent.keyDown(search, { key: 'ArrowLeft', altKey: true });
    assert.equal(selected(view), 'second', 'Alt+Left is the browser\'s Back');
    fireEvent.change(search, { target: { value: 'c' } });
    assert.equal(fireEvent.keyDown(search, { key: 'ArrowLeft' }), true, 'the caret keeps the key');
    assert.equal(selected(view), 'second');
    fireEvent.keyDown(view.getByRole('dialog'), { key: 'ArrowLeft' });
    assert.equal(selected(view), 'first', 'outside the field the packs take it');
  } finally {
    for (const [name, descriptor] of originals) Object.defineProperty(HTMLElement.prototype, name, descriptor);
  }
});

test('store contains both Tab directions and restores the previous control on close', async () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const props = { ...storeProps, visible: true };
  const view = render(wrapped(StoreModal, props));
  const first = view.getByRole('button', { name: 'Reload', exact: true });
  first.focus();
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  assert.equal(view.getByRole('dialog').contains(document.activeElement), true);
  fireEvent.keyDown(document.activeElement, { key: 'Tab' });
  assert.equal(document.activeElement === first, true);
  opener.focus();
  assert.equal(document.activeElement === view.getByRole('textbox'), true);
  view.rerender(wrapped(StoreModal, { ...props, visible: false }));
  assert.equal(document.activeElement === opener, true, 'focus returns after the dialog closes');
  await delay(100);
  opener.remove();
});
