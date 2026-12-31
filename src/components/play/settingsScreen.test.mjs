import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { mainScreenCallbacks, require, stub } from './mainScreenTestPage.mjs';

const React = await import('react');
const { render, cleanup, fireEvent, act, within } = await import('@testing-library/react');
stub('../../lib/unipack/storage.ts', { getSetting: async () => null, setSetting: async () => {}, getTheme: async () => undefined });
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
const { NextIntlClientProvider } = require('next-intl');
const { MainScreen } = require('./MainScreen.tsx');
const messages = require('../../i18n/messages/en.json');
afterEach(cleanup);

const packs = ['Alpha', 'Bravo'].map((title, index) => ({
  id: title, title, producerName: 'Tests', buttonX: 8, buttonY: 8, chain: 1, addedAt: index, lastOpenedAt: 0,
}));
const themes = [{ id: 'one', name: 'Theme one', author: 'Tests' }, { id: 'two', name: 'Theme two', author: 'Tests' }];
const screen = (props = {}, settings = {}) => React.createElement(React.StrictMode, null,
  React.createElement(NextIntlClientProvider, { locale: 'en', messages }, React.createElement(MainScreen, {
    ...mainScreenCallbacks, savedPacks: packs, savedThemes: themes, lastPlayedPackId: 'Bravo', ...props,
    settings: { ...mainScreenCallbacks.settings, ...settings },
  })));
const flush = action => act(async () => { action?.(); });

async function open(props, settings) {
  const view = render(screen(props, settings));
  await flush();
  await flush(() => fireEvent.click(view.getByRole('button', { name: 'Settings' })));
  return view;
}
const title = view => view.queryByRole('heading', { name: 'Settings' });
const selected = view => view.getAllByRole('option').filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.dataset.packId);
const card = (view, name) => view.getByText(name).closest('li');

test('settings take focus, and Escape returns it to their button with the pack still selected', async () => {
  const view = await open();
  assert.equal(document.activeElement, title(view));
  assert.deepEqual(selected(view), []);
  await flush(() => fireEvent.keyDown(document.activeElement, { key: 'Escape' }));
  assert.equal(title(view), null);
  assert.equal(document.activeElement, view.getByRole('button', { name: 'Settings' }));
  assert.deepEqual(selected(view), ['Bravo']);
});

test('choosing any pack, also the one selected before, or the store leaves the settings', async () => {
  const opened = [];
  const view = await open({ onOpenStore: () => opened.push('store') });
  await flush(() => fireEvent.click(view.getByRole('option', { name: 'Bravo by Tests' })));
  assert.equal(title(view), null);
  assert.deepEqual(selected(view), ['Bravo']);
  await flush(() => fireEvent.click(view.getByRole('button', { name: 'Settings' })));
  await flush(() => fireEvent.click(view.getByRole('button', { name: /^Store/ })));
  assert.equal(title(view), null);
  assert.deepEqual(opened, ['store']);
});

test('list keys do not reach a pack from the settings, and Escape in the search box stays there', async () => {
  const played = [];
  const view = await open({ onPlay: id => played.push(id) });
  for (const key of ['ArrowDown', 'Enter', 'Delete']) await flush(() => fireEvent.keyDown(document.activeElement, { key }));
  assert.ok(title(view));
  assert.equal(view.queryByRole('alertdialog'), null);
  assert.deepEqual(played, []);
  const search = view.getByRole('textbox');
  search.focus();
  await flush(() => fireEvent.keyDown(search, { key: 'Escape' }));
  assert.ok(title(view));
});

test('the theme in use is marked; the others apply, and the default theme resets', async () => {
  const calls = [];
  const props = { activeThemeId: 'one', onApplyTheme: id => calls.push(id), onClearTheme: () => calls.push('default') };
  const view = await open(props);
  assert.ok(within(card(view, 'Theme one')).getByText('In use'));
  assert.equal(within(card(view, 'Theme one')).queryByRole('button', { name: 'Apply' }), null);
  assert.equal(within(card(view, 'Default theme')).queryByRole('button', { name: 'Delete theme' }), null);
  await flush(() => fireEvent.click(within(card(view, 'Theme two')).getByRole('button', { name: 'Apply' })));
  await flush(() => fireEvent.click(within(card(view, 'Default theme')).getByRole('button', { name: 'Apply' })));
  assert.deepEqual(calls, ['two', 'default']);
  view.rerender(screen({ ...props, activeThemeId: null }));
  assert.equal(document.activeElement, within(card(view, 'Default theme')).getByText('In use'), 'focus stays on the card');
});

test('play rows wait for the stored choices, then show and change them', async () => {
  let read;
  const changes = [];
  const view = await open({}, {
    onOpen: () => new Promise(resolve => { read = resolve; }), slideMode: true, traceLogStyle: 'lines',
    onSlideModeChange: on => changes.push(on), onTraceLogStyleChange: style => changes.push(style),
  });
  const slide = view.getByRole('switch', { name: 'Slide across pads' });
  const trace = view.getByRole('combobox', { name: 'Trace style' });
  assert.match(slide.className, /invisible/);
  assert.match(trace.parentElement.className, /invisible/);
  await flush(() => read());
  assert.doesNotMatch(slide.className, /invisible/);
  assert.doesNotMatch(trace.parentElement.className, /invisible/);
  assert.equal(slide.getAttribute('aria-checked'), 'true');
  assert.equal(trace.value, 'lines');
  fireEvent.click(slide);
  fireEvent.change(trace, { target: { value: 'numbers' } });
  assert.deepEqual(changes, [false, 'numbers']);
});
