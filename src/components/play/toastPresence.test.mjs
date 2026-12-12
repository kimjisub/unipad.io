import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { mainScreenCallbacks, require, stub } from './mainScreenTestPage.mjs';

const React = await import('react');
const { render, cleanup, act } = await import('@testing-library/react');
stub('../../lib/unipack/storage.ts', { getSetting: async () => null, setSetting: async () => {} });
const { NextIntlClientProvider } = require('next-intl');
const { MainScreen } = require('./MainScreen.tsx');
const { StoreModal } = require('./StoreModal.tsx');
const { PlayToast } = require('./PlayToast.tsx');
const { MotionGlobalConfig } = require('framer-motion');
const messages = require('../../i18n/messages/en.json');
afterEach(() => { cleanup(); MotionGlobalConfig.skipAnimations = true; });

const pack = { id: 'one', title: '_Scared_To_Be_Lonely', producerName: 'Tests', buttonX: 8, buttonY: 8, chain: 1, addedAt: 1 };
const wrap = child => React.createElement(NextIntlClientProvider, { locale: 'en', messages }, child);

for (const screen of ['main', 'store']) test(`${screen}: hiding only the hints retains their nodes and keyboard controls`, async () => {
  const props = screen === 'main'
    ? { ...mainScreenCallbacks, savedPacks: [pack], savedThemes: [] }
    : { visible: true, loading: false, error: null, items: [], downloadedCodes: new Set(), downloadedPackIdByCode: new Map(), downloadingCode: null, failedCode: null, downloadProgress: 0, onClose() {}, onReload() {}, onDownload() {}, onRetryFailed() {}, onPlayDownloaded() {}, onYoutube() {} };
  const Component = screen === 'main' ? MainScreen : StoreModal;
  const draw = hidden => wrap(React.createElement(Component, { ...props, shortcutHintsHidden: hidden }));
  const view = render(draw(false));
  const hint = view.getByText(messages.play[screen].keyHintSearch, { exact: true }).parentElement.parentElement;
  const originalClass = hint.className;
  view.rerender(draw(true));
  assert.equal(hint.style.visibility, 'hidden');
  assert.ok(hint.isConnected);
  assert.equal(hint.className, originalClass, 'breakpoints and sizing must stay unchanged');
  const input = view.getByRole('textbox');
  for (const shortcut of [{ key: '/' }, { key: 'k', ctrlKey: true }, { key: 'k', metaKey: true }]) {
    input.blur();
    await act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { ...shortcut, bubbles: true, cancelable: true })));
    assert.equal(document.activeElement, input);
  }
  view.rerender(draw(false));
  assert.equal(hint.style.visibility, '');
});

test('notice replacement and removal clear obsolete text and actions immediately', () => {
  MotionGlobalConfig.skipAnimations = false;
  const draw = notice => React.createElement(React.StrictMode, null, React.createElement(PlayToast, { notice }));
  const view = render(draw({ message: 'First', action: { label: 'Undo first', onPress() {} } }));
  const region = view.getByRole('status');
  view.rerender(draw({ message: 'Replacement' }));
  assert.equal(region.textContent, 'Replacement');
  assert.equal(view.queryByRole('button', { name: 'Undo first' }), null);
  view.rerender(draw(null));
  assert.equal(region.textContent, '', 'cleared notices must leave the live region immediately');
  assert.equal(region.querySelector('.fixed'), null);
  view.rerender(draw({ message: 'Next' }));
  assert.equal(region.textContent, 'Next');
  view.rerender(draw(null));
  assert.equal(region.textContent, '');
  assert.equal(view.getByRole('status'), region, 'the live region itself stays mounted');
});
