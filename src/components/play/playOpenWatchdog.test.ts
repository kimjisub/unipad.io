import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAY_OPEN_TIMEOUT_MS, playOpenWatchdogSource, SETTLE_MS } from './playOpenWatchdog';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
afterEach(() => mock.timers.reset());

const WEBKIT = 'Apple Computer, Inc.';
const CHROME = 'Google Inc.';

type Listener = (event: Record<string, unknown>) => void;

/** Runs the head script on a fake page of the given browser vendor and returns handles to drive it. */
function page(vendor: string, { navigation = true } = {}) {
  const listeners: { target: string; type: string; listener: Listener }[] = [];
  const on = (target: string) => (type: string, listener: Listener) => listeners.push({ target, type, listener });
  const opening = { hidden: false };
  const failure = { hidden: true };
  const win: Record<string, unknown> = {
    addEventListener: on('window'),
    ...(navigation ? { navigation: { addEventListener: on('navigation') } } : {}),
  };
  const doc = {
    getElementById: (id: string) => (id === 'play-opening' ? opening : id === 'play-open-failed' ? failure : null),
    addEventListener: on('document'),
  };
  const run = new Function('window', 'document', 'navigator', 'location', 'setTimeout', 'clearTimeout', playOpenWatchdogSource());
  run(win, doc, { vendor }, { reload: () => {} }, setTimeout, clearTimeout);
  const fire = (target: string, type: string, event: Record<string, unknown> = {}) => {
    for (const entry of listeners) if (entry.target === target && entry.type === type) entry.listener(event);
  };
  return {
    shown: () => !failure.hidden && opening.hidden,
    scriptFails: (src = 'https://unipad.test/_next/static/chunks/app.js') => fire('window', 'error', { target: { tagName: 'SCRIPT', src } }),
    fire,
    started: () => (win.__unipadPlayStarted as () => void)(),
  };
}

test('outside WebKit a failed app script shows the state at once', () => {
  const p = page(CHROME);
  p.scriptFails();
  assert.equal(p.shown(), true);
});

test('a script that is not one of the app\'s does not show the state', () => {
  for (const vendor of [CHROME, WEBKIT]) {
    const p = page(vendor);
    p.scriptFails('https://www.googletagmanager.com/gtag/js');
    mock.timers.tick(PLAY_OPEN_TIMEOUT_MS - 1);
    assert.equal(p.shown(), false);
  }
});

test('in WebKit a failed app script is held a moment, then shows on a page that stays', () => {
  const p = page(WEBKIT);
  p.scriptFails();
  p.scriptFails();
  mock.timers.tick(SETTLE_MS - 1);
  assert.equal(p.shown(), false, 'a page that is leaving is replaced within the moment');
  mock.timers.tick(1);
  assert.equal(p.shown(), true);
});

for (const type of ['pointerdown', 'keydown']) {
  test(`pressing the page (${type}) during a hold shows the state at once`, () => {
    const p = page(WEBKIT);
    p.scriptFails();
    p.fire('window', type);
    assert.equal(p.shown(), true);
  });
}

for (const vendor of [CHROME, WEBKIT]) {
  test(`after beforeunload a failed app script is left to the 30 s limit (${vendor})`, () => {
    const p = page(vendor);
    mock.timers.tick(2_000);
    p.fire('window', 'beforeunload');
    p.scriptFails();
    mock.timers.tick(PLAY_OPEN_TIMEOUT_MS - 2_000 - 1);
    assert.equal(p.shown(), false, 'a slow next page never shows it on the page being left');
    mock.timers.tick(1);
    assert.equal(p.shown(), true, 'a page still here at the limit shows it');
  });

  test(`pressing the page after a leave that did not happen shows a held failure at once (${vendor})`, () => {
    const p = page(vendor);
    p.fire('window', 'beforeunload');
    p.scriptFails();
    mock.timers.tick(SETTLE_MS);
    assert.equal(p.shown(), false);
    p.fire('window', 'pointerdown');
    assert.equal(p.shown(), true);
  });
}

test('a navigate event to another document holds like beforeunload; in-page or download ones do not', () => {
  const leaving = page(CHROME);
  leaving.fire('navigation', 'navigate', { destination: { sameDocument: false }, downloadRequest: null });
  leaving.scriptFails();
  assert.equal(leaving.shown(), false);
  for (const event of [{ destination: { sameDocument: true }, downloadRequest: null }, { destination: { sameDocument: false }, downloadRequest: 'pack.zip' }]) {
    const staying = page(CHROME);
    staying.fire('navigation', 'navigate', event);
    staying.scriptFails();
    assert.equal(staying.shown(), true);
  }
  // A browser without the Navigation API still runs the script.
  const old = page(CHROME, { navigation: false });
  old.scriptFails();
  assert.equal(old.shown(), true);
});

test('a page shown again from the back-forward cache shows what it held; its first showing does not', () => {
  const p = page(WEBKIT);
  p.fire('window', 'beforeunload');
  p.scriptFails();
  p.fire('window', 'pageshow', { persisted: false });
  assert.equal(p.shown(), false, 'the old page may finish loading while it leaves');
  p.fire('window', 'pageshow', { persisted: true });
  assert.equal(p.shown(), true);
});

test('an app that starts during the hold never shows the state', () => {
  const p = page(WEBKIT);
  p.fire('window', 'beforeunload');
  p.scriptFails();
  p.started();
  mock.timers.tick(PLAY_OPEN_TIMEOUT_MS);
  p.fire('window', 'pointerdown');
  assert.equal(p.shown(), false);
});

test('the 30 s limit shows the state with no failed script', () => {
  for (const vendor of [CHROME, WEBKIT]) {
    const p = page(vendor);
    mock.timers.tick(PLAY_OPEN_TIMEOUT_MS - 1);
    assert.equal(p.shown(), false);
    mock.timers.tick(1);
    assert.equal(p.shown(), true);
  }
});
