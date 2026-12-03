import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enterReaderPage } from '../e2e/voiceover-entry.ts';

function reader({ missed = 0, outside = false } = {}) {
  let time = 0;
  const state = { moves: 0, focused: false, cleaned: false, observations: [] };
  const driver = {
    async prepare() { return 'Unique page probe'; },
    async focus() { state.focused = true; },
    async move() { assert.ok(state.focused); state.moves++; },
    async read() { return outside || state.moves <= missed ? 'Browser toolbar' : 'Unique page probe button'; },
    async cleanup() { state.cleaned = true; },
    async navigateToWebContent() { throw new Error('Unable to find "web content" in the VoiceOver Item Chooser after 10 attempts.'); },
  };
  const options = { timeout: 1000, now: () => time, wait: async () => { time += 250; } };
  return { driver, options, state };
}

test('enters the page even when the item chooser cannot find web content', async () => {
  const { driver, options, state } = reader();
  const result = await enterReaderPage(driver, options);
  assert.equal(result.status, 'entered');
  assert.equal(state.moves, 1);
  assert.equal(state.cleaned, true);
});

test('a missed first cursor command is observed and re-sent before app checks', async () => {
  const { driver, options, state } = reader({ missed: 1 });
  const result = await enterReaderPage(driver, options);
  assert.equal(state.moves, 2);
  assert.deepEqual(result.observations.map(o => o.item), ['Browser toolbar', 'Unique page probe button']);
  assert.equal(result.elapsedMs, 250);
});

test('a cursor outside the page fails preparation within the same deadline and keeps observations', async () => {
  const { driver, options, state } = reader({ outside: true });
  await assert.rejects(enterReaderPage(driver, options), error => {
    assert.equal(error.name, 'ReaderEntryError');
    assert.equal(error.record.status, 'failed');
    assert.equal(error.record.elapsedMs, 1000);
    assert.equal(error.record.observations.length, 4);
    return true;
  });
  assert.equal(state.cleaned, true);
});

test('an app assertion after entry retains its original failure', async () => {
  const { driver, options } = reader();
  const appError = new Error('reader left the notice');
  await assert.rejects((async () => {
    await enterReaderPage(driver, options);
    throw appError;
  })(), error => error === appError);
});

test('setup failures, entry failures and application failures have distinct phases', async () => {
  const { readerFailurePhase } = await import('../e2e/voiceover-entry.ts');
  assert.equal(readerFailurePhase(false, false), 'page-setup');
  assert.equal(readerFailurePhase(false, true), 'reader-entry');
  assert.equal(readerFailurePhase(true, true), 'app-check');
});

test('a command failure preserves its cause and does not run application checks', async () => {
  const { driver, options, state } = reader();
  const cause = new Error('cursor command failed');
  driver.move = async () => { throw cause; };
  await assert.rejects(enterReaderPage(driver, options), error => {
    assert.equal(error.cause, cause);
    assert.match(error.record.error, /cursor command failed/);
    return true;
  });
  assert.equal(state.cleaned, true);
});

test('the locked Guidepup API executes one cursor command instead of zero attempts', async () => {
  const { createRequire } = await import('node:module');
  const { dirname, join } = await import('node:path');
  const require = createRequire(import.meta.url);
  // This pinned API counts total attempts, even though its public option is named retries.
  const { retryIfAppleEventTimeout } = require(join(dirname(require.resolve('@guidepup/guidepup')), 'macOS/retryIfAppleEventTimeout.js'));
  const { pageEntryDriver } = await import('../e2e/voiceover-entry.ts');
  let commands = 0;
  const voiceOver = {
    keyboardCommands: { moveCursorToKeyboardFocus: {} },
    async perform(_command, options) {
      await retryIfAppleEventTimeout(async () => { commands++; }, options);
    },
  };
  // Only the command adapter runs; no browser activation or real reader command is invoked.
  await pageEntryDriver({}, voiceOver, 'chromium').move(1000);
  assert.equal(commands, 1);
});

for (const browser of ['chromium', 'webkit', 'firefox']) {
  test(`${browser} confirms the page after the browser's native entry requirements`, async () => {
    const { pageEntryDriver } = await import('../e2e/voiceover-entry.ts');
    let contentFocus = false;
    let nativeEntries = 0;
    let marker = '';
    let time = 0;
    const page = {
      async evaluate(_fn, args) { if (args?.marker) marker = args.marker; },
      bringToFront: async () => {},
      locator: () => ({
        async focus() { if (browser !== 'chromium') contentFocus = true; },
        async click() { throw new Error('setup must not inject pointer input into the page'); },
      }),
    };
    const voiceOver = {
      keyboardCommands: { moveCursorToKeyboardFocus: {} }, perform: async () => {},
      async navigateToWebContent() { nativeEntries++; contentFocus = true; },
      async itemText() { return contentFocus ? `${marker} button` : 'Tab Search menu pop up pop up button'; },
    };
    const driver = pageEntryDriver(page, voiceOver, browser, async () => {});
    const result = await enterReaderPage(driver, {
      timeout: 1000, now: () => time, wait: async () => { time += 250; },
    });
    assert.equal(result.status, 'entered');
    assert.equal(nativeEntries, browser === 'chromium' ? 1 : 0);
    assert.deepEqual(result.observations.map(o => o.item), [`${marker} button`]);
  });
}
