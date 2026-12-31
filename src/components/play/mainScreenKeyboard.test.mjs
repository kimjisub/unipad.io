import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { mainScreenCallbacks, require, stub } from './mainScreenTestPage.mjs';

// Capture the real clock before any test enables mocked timers.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const HISTORY_TRAVERSAL_TIMEOUT_MS = 10_000;

const React = await import('react');
const { render, cleanup, fireEvent, act, within, waitFor } = await import('@testing-library/react');
stub('../../lib/unipack/storage.ts', { getSetting: async () => null, setSetting: async () => {} });
const { NextIntlClientProvider } = require('next-intl');
const { MainScreen, ConfirmDialog } = require('./MainScreen.tsx');
const { LaunchpadConnectionHelp } = require('./LaunchpadConnectionHelp.tsx');
const messages = (await import('../../i18n/messages/en.json', { with: { type: 'json' } })).default;
const packs = ['Alpha', 'Bravo', 'Charlie'].map((title, index) => ({
  id: title, title, producerName: 'Tests', buttonX: 8, buttonY: 8, chain: 1,
  addedAt: index, lastOpenedAt: 0,
}));
afterEach(cleanup);

test('the confirmation owns focus, search defaults and outside keys until it unmounts', async () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const background = [];
  const record = event => background.push(event.key);
  window.addEventListener('keydown', record);
  const dialog = round => React.createElement(React.StrictMode, null,
    React.createElement(NextIntlClientProvider, { locale: 'en', messages },
      React.createElement(ConfirmDialog, { message: `Question ${round}`, onConfirm() {}, onCancel() {} })));
  try {
    const view = render(dialog(0));
    const buttons = within(view.getByRole('alertdialog')).getAllByRole('button');
    assert.equal(document.activeElement, buttons[1]);
    assert.equal(fireEvent.keyDown(buttons[1], { key: 'Tab' }), false);
    assert.equal(document.activeElement, buttons[0]);
    assert.equal(fireEvent.keyDown(buttons[0], { key: 'Tab', shiftKey: true }), false);
    assert.equal(document.activeElement, buttons[1]);
    for (const shortcut of [{ key: '/' }, { key: 'k', ctrlKey: true }, { key: 'K', metaKey: true }]) {
      assert.equal(fireEvent.keyDown(buttons[1], shortcut), false);
    }
    for (const key of ['q', 'ArrowDown', 'Delete']) fireEvent.keyDown(opener, { key });
    assert.deepEqual(background, []);
    opener.focus();
    assert.equal(document.activeElement, buttons[1], 'programmatic focus cannot escape');
    buttons[0].focus();
    view.rerender(dialog(1));
    assert.equal(document.activeElement, buttons[0], 'a render preserves the chosen button');
    view.unmount();
    assert.equal(document.activeElement, opener);
    fireEvent.keyDown(opener, { key: 'q' });
    assert.deepEqual(background, ['q'], 'the guard is removed when closed');
  } finally {
    window.removeEventListener('keydown', record);
    opener.remove();
  }
});

for (const closeLowerFirst of [false, true]) test(`only the newest confirmation owns focus and keys (remove lower first: ${closeLowerFirst})`, async () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const calls = [];
  const screen = (lower, upper) => React.createElement(React.StrictMode, null,
    React.createElement(NextIntlClientProvider, { locale: 'en', messages },
      lower && React.createElement(ConfirmDialog, {
        key: 'lower', message: 'Delete?', label: 'Lower',
        onConfirm: () => calls.push('delete'), onCancel: () => calls.push('cancel delete'),
      }),
      upper && React.createElement(ConfirmDialog, {
        key: 'upper', message: 'Install?', label: 'Upper',
        onConfirm: () => calls.push('install'), onCancel: () => calls.push('cancel install'),
      })));
  try {
    const view = render(screen(true, false));
    const lowerCancel = within(view.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' });
    lowerCancel.focus();
    const errors = listenerErrors(() => view.rerender(screen(true, true)));
    assert.deepEqual(errors, [], 'opening the upper dialog must not start a focus loop');
    const upper = view.getByRole('alertdialog', { name: 'Upper' });
    assert.ok(upper.contains(document.activeElement));
    for (const shiftKey of [false, true]) {
      fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey });
      assert.ok(upper.contains(document.activeElement));
    }
    if (closeLowerFirst) {
      view.rerender(screen(false, true));
      assert.ok(upper.contains(document.activeElement), 'removing a covered dialog leaves focus on the upper dialog');
    }
    fireEvent.keyDown(document.body, { key: 'Enter' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    assert.deepEqual(calls, ['install', 'cancel install']);
    view.rerender(screen(!closeLowerFirst, false));
    if (!closeLowerFirst) {
      assert.equal(document.activeElement, lowerCancel);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      assert.deepEqual(calls, ['install', 'cancel install', 'cancel delete']);
    }
    view.unmount();
    assert.equal(document.activeElement, opener);
  } finally {
    opener.remove();
  }
});

for (const expireWhileWaiting of [false, true]) for (const helpFirst of [true, false]) test(`help and confirmation share focus, keys and visible order (help first: ${helpFirst}, deadline during waitFor: ${expireWhileWaiting})`, async t => {
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const calls = [];
  const returnFocusRef = { current: opener };
  const historyBefore = window.history.state;
  let helpEntry;
  async function waitForClosed(target) {
    // Start the existing deadline first, then expire it before jsdom can run
    // any remaining history task. A close that still needs popstate must fail.
    if (expireWhileWaiting) t.mock.timers.enable({ apis: ['setTimeout'] });
    let closed;
    try {
      closed = waitFor(() => assert.equal(target.isConnected, false));
      if (expireWhileWaiting) t.mock.timers.tick(1000);
    } finally {
      if (expireWhileWaiting) t.mock.timers.reset();
    }
    await closed;
  }
  async function pressEscape(target) {
    await act(async () => {
      let onPopState, historyDeadline;
      const traversed = target.getAttribute('role') === 'dialog' ? new Promise((resolve, reject) => {
        onPopState = resolve;
        window.addEventListener('popstate', onPopState, { once: true });
        historyDeadline = realSetTimeout(() => reject(new Error(
          `Connection help did not emit popstate within ${HISTORY_TRAVERSAL_TIMEOUT_MS} ms after Escape`,
        )), HISTORY_TRAVERSAL_TIMEOUT_MS);
      }) : null;
      try {
        fireEvent.keyDown(document.body, { key: 'Escape' });
        if (traversed) {
          assert.equal(target.isConnected, true, 'help stays mounted until history traversal');
          assert.equal(window.history.state?.connectionHelp, helpEntry, 'this help history entry is still current');
          assert.equal(calls.includes('help'), false, 'onClose waits for popstate');
          await traversed;
        }
      } finally {
        realClearTimeout(historyDeadline);
        if (onPopState) window.removeEventListener('popstate', onPopState);
      }
    });
  }
  function Screen() {
    const [both, setBoth] = React.useState(false);
    const [help, setHelp] = React.useState(true);
    const [confirmation, setConfirmation] = React.useState(true);
    return React.createElement(NextIntlClientProvider, { locale: 'en', messages },
      React.createElement('button', { onClick: () => setBoth(true) }, 'Open second'),
      help && (helpFirst || both) && React.createElement(LaunchpadConnectionHelp, {
        requestedProfile: 'auto', modelLabel: 'Auto Detect', returnFocusRef,
        onClose: () => { calls.push('help'); setHelp(false); },
      }),
      confirmation && (!helpFirst || both) && React.createElement(ConfirmDialog, {
        message: 'Install?', onConfirm: () => calls.push('install'),
        onCancel: () => { calls.push('confirmation'); setConfirmation(false); },
      }));
  }
  try {
    const view = render(React.createElement(React.StrictMode, null, React.createElement(Screen)));
    const lower = view.getByRole(helpFirst ? 'dialog' : 'alertdialog');
    const previous = helpFirst ? within(lower).getByRole('region') : within(lower).getByRole('button', { name: 'Cancel' });
    previous.focus();
    const errors = listenerErrors(() => fireEvent.click(view.getByText('Open second')));
    assert.deepEqual(errors, [], 'mixed dialogs must not fight for focus');
    const upper = view.getByRole(helpFirst ? 'alertdialog' : 'dialog');
    helpEntry = window.history.state?.connectionHelp;
    assert.ok(helpEntry, 'help owns a history entry');
    assert.ok(upper.contains(document.activeElement), 'the newest dialog owns focus');
    assert.ok(Number(upper.parentElement.style.zIndex) > Number(lower.parentElement.style.zIndex), 'keyboard order matches visible order');
    for (const shiftKey of [false, true]) {
      assert.deepEqual(listenerErrors(() => fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey })), []);
      assert.ok(upper.contains(document.activeElement));
    }
    await pressEscape(upper);
    await waitForClosed(upper);
    assert.deepEqual(calls, [helpFirst ? 'confirmation' : 'help']);
    assert.equal(document.activeElement, previous, 'closing the upper dialog restores the lower selection');
    await pressEscape(lower);
    await waitForClosed(lower);
    assert.deepEqual(calls, helpFirst ? ['confirmation', 'help'] : ['help', 'confirmation']);
    assert.equal(Boolean(window.history.state?.connectionHelp), false);
    assert.equal(document.activeElement, opener);
  } finally {
    cleanup();
    // Restore the fixture even when closing fails, without masking its error.
    window.history.replaceState(historyBefore, '');
    opener.remove();
  }
});

test('a dialog that takes the place of another, or closes together with the one it covered, returns focus to the first opener', () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const screen = (...names) => React.createElement(React.StrictMode, null,
    React.createElement(NextIntlClientProvider, { locale: 'en', messages }, names.map(name => (
      React.createElement(ConfirmDialog, { key: name, message: name, label: name, onConfirm() {}, onCancel() {} })))));
  try {
    const view = render(screen('menu'));
    view.rerender(screen('move'));
    assert.ok(view.getByRole('alertdialog', { name: 'move' }).contains(document.activeElement));
    view.rerender(screen('move', 'failure'));
    assert.ok(view.getByRole('alertdialog', { name: 'failure' }).contains(document.activeElement));
    view.rerender(screen());
    assert.equal(document.activeElement, opener);
    // The next dialog starts afresh, from wherever focus is by then.
    const other = document.createElement('button');
    opener.after(other);
    other.focus();
    view.rerender(screen('menu'));
    view.rerender(screen());
    assert.equal(document.activeElement, other);
    other.remove();
  } finally {
    cleanup();
    opener.remove();
  }
});

test('outside keys keep browser defaults while search defaults and page listeners stay blocked', () => {
  render(React.createElement(NextIntlClientProvider, { locale: 'en', messages },
    React.createElement(ConfirmDialog, { message: 'Question', onConfirm() {}, onCancel() {} })));
  const received = [];
  const record = event => received.push(event.key);
  window.addEventListener('keydown', record);
  try {
    for (const shortcut of [
      { key: 'r', ctrlKey: true }, { key: 'F5' }, { key: '=', ctrlKey: true },
      { key: '-', ctrlKey: true }, { key: 'c', ctrlKey: true },
      { key: 'c', metaKey: true }, { key: 'p', ctrlKey: true },
    ]) assert.equal(fireEvent.keyDown(document.body, shortcut), true, JSON.stringify(shortcut));
    for (const shortcut of [{ key: '/' }, { key: 'k', ctrlKey: true }, { key: 'k', metaKey: true }]) {
      assert.equal(fireEvent.keyDown(document.body, shortcut), false);
    }
    assert.deepEqual(received, []);
  } finally {
    window.removeEventListener('keydown', record);
  }
});

const narrowMedia = window.matchMedia;
afterEach(() => { window.matchMedia = narrowMedia; });

async function mount(theme = false) {
  // Saved themes are deleted in the settings; on wide screens the list stays beside them.
  if (theme) window.matchMedia = () => ({ ...narrowMedia(), matches: true });
  const deletedPacks = [], deletedThemes = [], played = [];
  const view = render(React.createElement(React.StrictMode, null,
    React.createElement(NextIntlClientProvider, { locale: 'en', messages }, React.createElement(MainScreen, {
      ...mainScreenCallbacks,
      savedPacks: packs, savedThemes: [{ id: 'theme', name: 'Test theme', author: 'Tests' }],
      lastPlayedPackId: theme ? null : 'Bravo', onPlay: id => played.push(id),
      onDeletePack: id => deletedPacks.push(id), onDeleteTheme: id => deletedThemes.push(id),
    }))));
  await view.findByRole('option', { name: 'Bravo by Tests' });
  await act(async () => {});
  if (theme) {
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Settings' })); });
    fireEvent.click(view.getByRole('button', { name: 'Delete theme' }));
  }
  else fireEvent.keyDown(view.getByRole('option', { name: 'Bravo by Tests' }), { key: 'Delete' });
  return { view, deletedPacks, deletedThemes, played };
}
const shortcuts = [
  { key: 'ArrowDown' }, { key: 'ArrowUp' }, { key: '/' },
  { key: 'k', ctrlKey: true }, { key: 'k', metaKey: true },
  { key: 'Delete' }, { key: 'Backspace' },
];

for (const theme of [false, true]) for (const shortcut of shortcuts) {
  test(`${theme ? 'theme' : 'pack'} deletion keeps the background unchanged on ${JSON.stringify(shortcut)}`, async () => {
    const { view, deletedPacks, deletedThemes, played } = await mount(theme);
    const dialog = view.getByRole('alertdialog');
    for (const name of ['Delete', 'Cancel']) {
      const button = within(dialog).getByRole('button', { name, exact: true });
      button.focus();
      const defaultAllowed = fireEvent.keyDown(button, shortcut);
      if (shortcut.key === '/' || shortcut.key === 'k') {
        assert.equal(defaultAllowed, false, 'native browser search must not steal focus either');
      }
      assert.ok(document.activeElement === button, 'search must not take focus from the confirmation');
      assert.deepEqual(view.getAllByRole('option').filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.dataset.packId), theme ? [] : ['Bravo']);
      assert.ok(view.getByRole('alertdialog') === dialog);
    }
    assert.deepEqual([deletedPacks, deletedThemes, played], [[], [], []]);
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    await act(async () => {});
    assert.equal(view.queryByRole('alertdialog'), null);
    fireEvent.keyDown(window, { key: '/' });
    assert.ok(document.activeElement === view.getByRole('textbox'));
  });
}

for (const theme of [false, true]) test(`${theme ? 'theme' : 'pack'} deletion still confirms the original item after blocked arrows`, async () => {
  const { deletedPacks, deletedThemes, played } = await mount(theme);
  fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' });
  fireEvent.keyDown(window, { key: 'Enter' });
  await act(async () => {});
  assert.deepEqual(deletedPacks, theme ? [] : ['Bravo']);
  assert.deepEqual(deletedThemes, theme ? ['theme'] : []);
  assert.deepEqual(played, []);
});

/** Exceptions thrown inside window listeners while `action` runs; jsdom reports them as error events. */
function listenerErrors(action) {
  const errors = [];
  const record = event => { errors.push(event.error?.message ?? event.message); event.preventDefault(); };
  window.addEventListener('error', record);
  try { action(); } finally { window.removeEventListener('error', record); }
  return errors;
}

/** Counts window keydown listeners attached and removed while `action` runs. */
async function countKeyDownListeners(action) {
  const counts = { added: 0, removed: 0 };
  const { addEventListener, removeEventListener } = window;
  window.addEventListener = function (type, ...rest) {
    if (type === 'keydown') counts.added++;
    return addEventListener.call(this, type, ...rest);
  };
  window.removeEventListener = function (type, ...rest) {
    if (type === 'keydown') counts.removed++;
    return removeEventListener.call(this, type, ...rest);
  };
  try { await action(); } finally {
    window.addEventListener = addEventListener;
    window.removeEventListener = removeEventListener;
  }
  return counts;
}

for (const confirming of [false, true]) test(`a keydown without a key, as autofill sends, is ignored ${confirming ? 'during deletion' : 'by the list'}`, async () => {
  const { view } = await mount(false);
  if (!confirming) fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await act(async () => {});
  const errors = listenerErrors(() => {
    window.dispatchEvent(new window.Event('keydown', { bubbles: true }));
    view.getByRole('textbox').dispatchEvent(new window.Event('keydown', { bubbles: true }));
  });
  assert.deepEqual(errors, []);
});

test('moving the selection 50 times keeps the list\'s window key handler attached once', async () => {
  const { view } = await mount(false);
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await act(async () => {});
  const counts = await countKeyDownListeners(async () => {
    for (let step = 0; step < 50; step++) {
      fireEvent.keyDown(window, { key: 'ArrowDown' });
      await act(async () => {});
    }
  });
  assert.deepEqual(counts, { added: 0, removed: 0 });
  // Newest first the rows are Charlie, Bravo, Alpha; 50 steps down from Bravo wrap round to Charlie.
  const selected = view.getAllByRole('option').filter(row => row.getAttribute('aria-selected') === 'true');
  assert.deepEqual(selected.map(row => row.dataset.packId), ['Charlie']);
});

test('a confirmation re-rendered 50 times keeps one listener, answers with the latest callbacks and still goes first', async () => {
  const calls = [];
  const background = [];
  const onBackground = event => background.push(event.key);
  window.addEventListener('keydown', onBackground);
  const dialog = round => React.createElement(NextIntlClientProvider, { locale: 'en', messages },
    React.createElement(ConfirmDialog, {
      message: 'Delete?', onConfirm: () => calls.push(`confirm ${round}`), onCancel: () => calls.push(`cancel ${round}`),
    }));
  try {
    let view;
    const counts = await countKeyDownListeners(async () => {
      view = render(dialog(0));
      for (let round = 1; round <= 50; round++) view.rerender(dialog(round));
      fireEvent.keyDown(document.body, { key: 'Enter' });
      fireEvent.keyDown(document.body, { key: 'Escape' });
      view.unmount();
    });
    assert.deepEqual(counts, { added: 1, removed: 1 });
    assert.deepEqual(calls, ['confirm 50', 'cancel 50']);
  } finally {
    window.removeEventListener('keydown', onBackground);
  }
  assert.deepEqual(background, [], 'page listeners attached before the dialog must not see its keys');
});

test('while the store is open the list ignores its keys, and takes them again once it closes', async () => {
  const played = [], deleted = [];
  const screen = keyboardDisabled => React.createElement(NextIntlClientProvider, { locale: 'en', messages },
    React.createElement(MainScreen, {
      ...mainScreenCallbacks, savedPacks: packs, savedThemes: [], lastPlayedPackId: 'Bravo', keyboardDisabled,
      onPlay: id => played.push(id), onDeletePack: id => deleted.push(id),
    }));
  const view = render(screen(false));
  await view.findByRole('option', { name: 'Bravo by Tests' });
  await act(async () => {});
  const selectedIds = () => view.getAllByRole('option').filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.dataset.packId);
  view.rerender(screen(true));
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Delete', '/']) fireEvent.keyDown(window, { key });
  await act(async () => {});
  assert.deepEqual(selectedIds(), ['Bravo']);
  assert.equal(view.queryByRole('alertdialog'), null);
  assert.ok(document.activeElement !== view.getByRole('textbox'));
  assert.deepEqual([played, deleted], [[], []]);
  view.rerender(screen(false));
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  await act(async () => {});
  assert.deepEqual(selectedIds(), ['Alpha']);
});

function overlappingConfirmations(calls, upper) {
  const { AnimatePresence } = require('framer-motion');
  return React.createElement(NextIntlClientProvider, { locale: 'en', messages },
    React.createElement(ConfirmDialog, {
      message: 'Delete?', label: 'Lower',
      onConfirm: () => calls.push('delete'), onCancel: () => calls.push('cancel delete'),
    }),
    React.createElement(AnimatePresence, null, upper && React.createElement(ConfirmDialog, {
      key: 'upper', message: 'Install?', label: 'Upper', confirmText: 'Install',
      onConfirm: () => calls.push('install'), onCancel: () => calls.push('cancel install'),
    })));
}

/** Node gives framer-motion no animation frames, so with animations on an exit never finishes. */
async function withStalledExits(run) {
  const { MotionGlobalConfig } = require('framer-motion');
  const skipAnimations = MotionGlobalConfig.skipAnimations;
  MotionGlobalConfig.skipAnimations = false;
  try {
    await run();
  } finally {
    MotionGlobalConfig.skipAnimations = skipAnimations;
  }
}

test('a closing confirmation hands focus and keys to the one it covered before its exit animation ends', () => withStalledExits(async () => {
  const calls = [];
  const screen = upper => overlappingConfirmations(calls, upper);
  const view = render(screen(false));
  const lower = view.getByRole('alertdialog', { name: 'Lower' });
  const lowerCancel = within(lower).getByRole('button', { name: 'Cancel' });
  lowerCancel.focus();
  view.rerender(screen(true));
  const upper = view.getByRole('alertdialog', { name: 'Upper' });
  assert.ok(upper.contains(document.activeElement));
  view.rerender(screen(false));
  assert.ok(upper.isConnected, 'the closing dialog is still mounted');
  assert.ok(upper.inert);
  assert.equal(view.queryByRole('alertdialog', { name: 'Upper' }), null, 'it has left the accessibility tree');
  assert.ok(Number(upper.parentElement.style.zIndex) > Number(lower.parentElement.style.zIndex), 'it fades out above the dialog it covered');
  assert.equal(document.activeElement, lowerCancel);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  fireEvent.keyDown(document.body, { key: 'Enter' });
  assert.deepEqual(calls, ['cancel delete', 'delete']);
  // jsdom does not enforce inert; the uncovered dialog's guard must still pull focus back.
  upper.querySelector('button').focus();
  assert.ok(lower.contains(document.activeElement), 'focus cannot return to the closing dialog');
}));

test('a second press or click meant for a closing confirmation cannot confirm the one it covered', () => withStalledExits(async () => {
  const calls = [];
  const screen = upper => overlappingConfirmations(calls, upper);
  const view = render(screen(false));
  const lower = view.getByRole('alertdialog', { name: 'Lower' });
  // The deletion opens on its destructive button.
  assert.equal(document.activeElement, within(lower).getByRole('button', { name: 'Delete' }));
  view.rerender(screen(true));
  const upper = view.getByRole('alertdialog', { name: 'Upper' });
  const install = within(upper).getByRole('button', { name: 'Install' });
  view.rerender(screen(false));
  assert.equal(document.activeElement, within(lower).getByRole('button', { name: 'Cancel' }), 'the uncovered deletion takes focus on Cancel');
  // A held Enter keeps repeating after the install closed; the deletion ignores it until a fresh press.
  const repeated = fireEvent.keyDown(document.body, { key: 'Enter', repeat: true });
  assert.equal(repeated, false, 'the repeat cannot activate the focused button either');
  // jsdom ignores inert, so this click reaches the closing layer as a hit on its painted button would.
  fireEvent.click(install);
  fireEvent.click(upper.parentElement);
  assert.deepEqual(calls, []);
  fireEvent.keyDown(document.body, { key: 'Enter' });
  assert.deepEqual(calls, ['delete']);
}));

test('a dialog opened while another fades out paints above it', () => withStalledExits(async () => {
  const calls = [];
  const { AnimatePresence } = require('framer-motion');
  const screen = which => React.createElement(NextIntlClientProvider, { locale: 'en', messages },
    React.createElement(AnimatePresence, null, React.createElement(ConfirmDialog, {
      key: which, message: which, label: which, onConfirm: () => calls.push(which), onCancel: () => {},
    })));
  const view = render(screen('First'));
  const first = view.getByRole('alertdialog', { name: 'First' });
  view.rerender(screen('Second'));
  const second = view.getByRole('alertdialog', { name: 'Second' });
  assert.ok(first.isConnected, 'the first dialog is still fading out');
  assert.ok(Number(second.parentElement.style.zIndex) > Number(first.parentElement.style.zIndex));
  fireEvent.keyDown(document.body, { key: 'Enter' });
  assert.deepEqual(calls, ['Second']);
}));

for (const reopen of [false, true]) test(`a stalled closing layer releases later pointers and cancels that release if reopened: ${reopen}`, () => withStalledExits(async () => {
  const screen = upper => overlappingConfirmations([], upper);
  const view = render(screen(true));
  const upper = view.getByRole('alertdialog', { name: 'Upper' });
  const layer = upper.parentElement;
  layer.style.opacity = '0';
  view.rerender(screen(false));
  assert.ok(upper.isConnected, 'the closing dialog is still mounted');
  assert.equal(layer.style.pointerEvents, '', 'the second click still meets the closing layer');
  if (reopen) view.rerender(screen(true));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
  assert.ok(upper.isConnected, 'pointer release does not unmount the held exit');
  assert.equal(layer.style.pointerEvents, reopen ? '' : 'none');
  assert.equal(layer.getAttribute('aria-hidden'), reopen ? null : 'true');
}));

test('an uncovered confirmation ignores the second click after the pointer guard, then accepts a fresh click', () => withStalledExits(async () => {
  const calls = [];
  const view = render(overlappingConfirmations(calls, true));
  const lower = view.getByRole('alertdialog', { name: 'Lower' });
  const closingLayer = view.getByRole('alertdialog', { name: 'Upper' }).parentElement;
  closingLayer.style.opacity = '0';
  view.rerender(overlappingConfirmations(calls, false));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
  assert.equal(closingLayer.style.pointerEvents, 'none');
  const cancel = within(lower).getByRole('button', { name: 'Cancel' });
  const remove = within(lower).getByRole('button', { name: 'Delete' });
  assert.equal(document.activeElement, cancel);
  assert.equal(fireEvent.mouseDown(remove, { detail: 2 }), false, 'the second down must not focus Delete');
  assert.equal(fireEvent.click(remove, { detail: 2 }), false);
  assert.deepEqual(calls, []);
  assert.equal(document.activeElement, cancel);
  fireEvent.click(remove, { detail: 1 });
  assert.deepEqual(calls, ['delete']);
}));

test('a first click swallowed by the closing layer cannot release the uncovered confirmation double-click guard', () => withStalledExits(async () => {
  const calls = [];
  const view = render(overlappingConfirmations(calls, true));
  const closingLayer = view.getByRole('alertdialog', { name: 'Upper' }).parentElement;
  view.rerender(overlappingConfirmations(calls, false));
  const lower = view.getByRole('alertdialog', { name: 'Lower' });
  const remove = within(lower).getByRole('button', { name: 'Delete' });
  // Capture listeners see both events before the closing layer swallows them.
  fireEvent.mouseDown(closingLayer, { detail: 1 });
  fireEvent.click(closingLayer, { detail: 1 });
  assert.equal(fireEvent.mouseDown(remove, { detail: 2 }), false);
  assert.equal(fireEvent.click(remove, { detail: 2 }), false);
  assert.deepEqual(calls, []);
  // An independent click that really reaches the uncovered dialog still works.
  fireEvent.mouseDown(remove, { detail: 1 });
  fireEvent.click(remove, { detail: 1 });
  assert.deepEqual(calls, ['delete']);
}));

test('a fresh click inside the uncovered confirmation permits its own later clicks', () => withStalledExits(async () => {
  const calls = [];
  const view = render(overlappingConfirmations(calls, true));
  view.rerender(overlappingConfirmations(calls, false));
  const lower = view.getByRole('alertdialog', { name: 'Lower' });
  fireEvent.mouseDown(within(lower).getByText('Delete?'), { detail: 1 });
  fireEvent.click(within(lower).getByText('Delete?'), { detail: 1 });
  fireEvent.mouseDown(within(lower).getByRole('button', { name: 'Delete' }), { detail: 2 });
  fireEvent.click(within(lower).getByRole('button', { name: 'Delete' }), { detail: 2 });
  assert.deepEqual(calls, ['delete']);
}));

for (const reopen of [false, true]) test(`a visible stalled exit keeps its pointer guard until transparent, with reopen=${reopen}`, () => withStalledExits(async () => {
  const screen = upper => overlappingConfirmations([], upper);
  const view = render(screen(true));
  const layer = view.getByRole('alertdialog', { name: 'Upper' }).parentElement;
  // Node has no compositor. Hold its computed paint independently of Motion's inline updates,
  // as the browser test holds a native opacity animation without completing its lifecycle.
  let paintedOpacity = '0.6';
  const getComputedStyle = window.getComputedStyle;
  window.getComputedStyle = (...args) => {
    const style = getComputedStyle.apply(window, args);
    if (args[0] === layer) style.opacity = paintedOpacity;
    return style;
  };
  try {
    view.rerender(screen(false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
    assert.equal(layer.style.pointerEvents, '', 'painted Install must not expose Delete underneath');
    if (reopen) view.rerender(screen(true));
    paintedOpacity = '0';
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    assert.equal(layer.style.pointerEvents, reopen ? '' : 'none');
  } finally {
    window.getComputedStyle = getComputedStyle;
  }
}));

for (const stalled of [false, true]) test(`the last closed dialog guards page clicks until a fresh click (stalled: ${stalled})`, async () => {
  const run = async () => {
    const calls = [];
    const { AnimatePresence } = require('framer-motion');
    const screen = open => React.createElement(NextIntlClientProvider, { locale: 'en', messages },
      React.createElement('button', { onClick: event => calls.push(event.detail) }, 'Import'),
      React.createElement(AnimatePresence, null, open && React.createElement(ConfirmDialog, {
        message: 'Delete?', onConfirm() {}, onCancel() {},
      })));
    const view = render(screen(true));
    const closingLayer = view.getByRole('alertdialog').parentElement;
    view.rerender(screen(false));
    const target = view.getByRole('button', { name: 'Import' });
    if (stalled) {
      assert.ok(closingLayer.isConnected);
      fireEvent.mouseDown(closingLayer, { detail: 1 });
      fireEvent.click(closingLayer, { detail: 1 });
    }
    for (const detail of [2, 3]) {
      assert.equal(fireEvent.mouseDown(target, { detail }), false);
      assert.equal(fireEvent.click(target, { detail }), false);
      assert.equal(fireEvent.doubleClick(target, { detail }), false);
    }
    assert.deepEqual(calls, []);
    assert.equal(fireEvent.click(target, { detail: 0 }), true, 'keyboard activation remains available');
    assert.equal(fireEvent.click(target, { detail: 2 }), false, 'keyboard activation does not start a pointer sequence');
    assert.equal(fireEvent.mouseDown(target, { detail: 1 }), true);
    for (const detail of [1, 2, 3]) assert.equal(fireEvent.click(target, { detail }), true);
    assert.equal(fireEvent.doubleClick(target, { detail: 2 }), true);
    assert.deepEqual(calls, [0, 1, 2, 3]);
  };
  if (stalled) await withStalledExits(run);
  else await run();
});


test('the page click guard leaves pointer input available and removes all listeners on a fresh click', () => {
  fireEvent.mouseDown(document.body, { detail: 1 });
  const watched = new Map();
  const types = ['mousedown', 'click', 'dblclick'];
  const { addEventListener, removeEventListener } = window;
  window.addEventListener = function (type, listener, ...rest) {
    if (types.includes(type)) watched.set(type, listener);
    return addEventListener.call(this, type, listener, ...rest);
  };
  window.removeEventListener = function (type, listener, ...rest) {
    if (watched.get(type) === listener) watched.delete(type);
    return removeEventListener.call(this, type, listener, ...rest);
  };
  try {
    const view = render(React.createElement(NextIntlClientProvider, { locale: 'en', messages },
      React.createElement(ConfirmDialog, { message: 'Delete?', onConfirm() {}, onCancel() {} })));
    view.unmount();
    assert.deepEqual([...watched.keys()].sort(), types.toSorted());
    for (const pointerType of ['mouse', 'touch']) {
      assert.equal(fireEvent.pointerDown(document.body, { pointerType, detail: 2 }), true);
      assert.equal(fireEvent.pointerUp(document.body, { pointerType, detail: 2 }), true);
    }
    assert.equal(fireEvent.click(document.body, { detail: 0 }), true);
    assert.equal(watched.size, 3);
    fireEvent.mouseDown(document.body, { detail: 1 });
    assert.equal(watched.size, 0);
    assert.equal(fireEvent.click(document.body, { detail: 2 }), true);
  } finally {
    window.addEventListener = addEventListener;
    window.removeEventListener = removeEventListener;
  }
});
