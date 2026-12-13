import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { enterReaderPage } from '../e2e/voiceover-entry.ts';

test('the fake entry contract does not load native screen-reader drivers', () => {
  const require = createRequire(import.meta.url);
  assert.equal(Boolean(require.cache[require.resolve('@guidepup/guidepup')]), false,
    'native driver loading belongs to page preparation, outside the fake reporting contract');
});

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
  // A reader that did not start is its own phase, never a page or app failure.
  assert.equal(readerFailurePhase(false, false, { requested: true, started: false }), 'reader-start');
  assert.equal(readerFailurePhase(false, false, { requested: true, started: true }), 'page-setup');
  assert.equal(readerFailurePhase(false, true, { requested: true, started: true }), 'reader-entry');
  assert.equal(readerFailurePhase(true, true, { requested: true, started: true }), 'app-check');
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

test('native preparation begins a trace before waiting and records its completed time', async () => {
  const { driver, options } = reader();
  const notes = [];
  let release;
  driver.prepare = () => new Promise(resolve => { release = resolve; });
  driver.diagnostics = { snapshot: async () => ({ processes: [] }), note: event => notes.push(event) };
  const pending = enterReaderPage(driver, options);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notes.map(n => [n.phase, n.event]), [['prepare', 'begin']]);
  release('Unique page probe');
  const record = await pending;
  assert.equal(record.status, 'entered');
  assert.deepEqual(record.diagnostics.beforePreparation, { processes: [] });
  assert.deepEqual(notes.map(n => [n.phase, n.event]), [['prepare', 'begin'], ['prepare', 'end']]);
});

for (const failedPhase of ['prepare', 'cursor']) {
  test(`a ${failedPhase} failure captures process state before cleanup and retains its cause`, async () => {
    const { driver, options } = reader();
    const events = [];
    const nativeError = new Error('Unable to send keys', { cause: new Error('System Events: Connection is invalid. (-609)') });
    driver[failedPhase === 'prepare' ? 'prepare' : 'move'] = async () => { throw nativeError; };
    let snapshots = 0;
    driver.diagnostics = {
      async snapshot() { events.push('snapshot'); return { processes: [{ name: 'System Events', pids: [++snapshots] }] }; },
      note: event => events.push(`${event.phase}:${event.event}`),
    };
    driver.cleanup = async () => { events.push('cleanup'); };
    await assert.rejects(enterReaderPage(driver, options), error => {
      assert.equal(error.cause, nativeError);
      assert.equal(error.record.failedPhase, failedPhase);
      assert.match(error.record.error, /Connection is invalid/);
      assert.deepEqual(error.record.diagnostics.beforePreparation.processes[0].pids, [1]);
      assert.deepEqual(error.record.diagnostics.onFailure.processes[0].pids, [2]);
      return true;
    });
    assert.deepEqual(events.slice(-2), ['snapshot', 'cleanup']);
    assert.ok(events.includes(`${failedPhase}:failed`));
  });
}

test('an unreadable diagnostic is recorded without replacing the entry failure', async () => {
  const { driver, options, state } = reader();
  const nativeError = new Error('original key failure');
  driver.prepare = async () => { throw nativeError; };
  driver.diagnostics = { snapshot: async () => { throw new Error('process lookup failed'); }, note: () => {} };
  await assert.rejects(enterReaderPage(driver, options), error => {
    assert.equal(error.cause, nativeError);
    assert.match(error.record.diagnostics.beforePreparation.error, /process lookup failed/);
    assert.match(error.record.diagnostics.onFailure.error, /process lookup failed/);
    return true;
  });
  assert.equal(state.cleaned, true);
});

test('a failed trace sink cannot prevent preparation or replace its native error', async () => {
  const { driver, options, state } = reader();
  const nativeError = new Error('original key failure');
  driver.prepare = async () => { throw nativeError; };
  driver.diagnostics = { snapshot: async () => ({ processes: [] }), note: () => { throw new Error('trace sink failed'); } };
  await assert.rejects(enterReaderPage(driver, options), error => {
    assert.equal(error.cause, nativeError);
    assert.equal(error.record.diagnostics.noteErrors.length, 2);
    assert.ok(error.record.diagnostics.noteErrors.every(e => e.includes('trace sink failed')));
    return true;
  });
  assert.equal(state.cleaned, true);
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
        // Only WebKit follows page focus natively. Chrome, and Firefox for a page opened while
        // VoiceOver already ran, kept native focus in the toolbar on hosted Macs.
        async focus() { if (browser === 'webkit') contentFocus = true; },
        async click() { throw new Error('setup must not inject pointer input into the page'); },
      }),
    };
    const voiceOver = {
      keyboardCommands: { moveCursorToKeyboardFocus: {} }, perform: async () => {},
      async navigateToWebContent() { nativeEntries++; contentFocus = true; },
      async itemText() { return contentFocus ? `${marker} button` : browser === 'firefox' ? 'Browser tabs toolbar item palette' : 'Tab Search menu pop up pop up button'; },
    };
    const driver = pageEntryDriver(page, voiceOver, browser, async () => {}, () => voiceOver.itemText());
    const result = await enterReaderPage(driver, {
      timeout: 1000, now: () => time, wait: async () => { time += 250; },
    });
    assert.equal(result.status, 'entered');
    assert.equal(nativeEntries, browser === 'webkit' ? 0 : 1);
    assert.deepEqual(result.observations.map(o => o.item), [`${marker} button`]);
  });
}

function preparing({ startFailures = 0, entryFailures = 0, startMs = 1000, entryMs = 2000 } = {}) {
  let time = 0;
  const calls = { starts: 0, entries: [] };
  const options = {
    workMs: 60_000, entryTimeout: 15_000, now: () => time, wait: async ms => { time += ms; },
    async start() {
      calls.starts++;
      time += startMs;
      if (calls.starts <= startFailures) throw new Error('VoiceOver could not be started');
    },
    async enter(timeout) {
      calls.entries.push(timeout);
      const { enterReaderPage } = await import('../e2e/voiceover-entry.ts');
      const failing = calls.entries.length <= entryFailures;
      const { driver } = reader({ outside: failing });
      // Each entry costs its own time; a failing one spends its whole limit.
      const start = time;
      return enterReaderPage(driver, { timeout, now: () => time, wait: async () => { time += failing ? 250 : entryMs - (time - start); } });
    },
  };
  return { options, calls, elapsed: () => time };
}

test('runner preparation waits through a failed VoiceOver start and a missed entry, within its own limit', async () => {
  const { prepareReader } = await import('../e2e/voiceover-entry.ts');
  const { options, calls } = preparing({ startFailures: 1, startMs: 5_000, entryFailures: 1 });
  const record = await prepareReader(options);
  assert.equal(record.status, 'ready');
  assert.deepEqual(record.voiceOverStarts.map(s => [s.ms, !!s.error]), [[5_000, true], [5_000, false]]);
  assert.deepEqual(record.entries.map(e => e.status), ['failed', 'entered']);
  // Every entry keeps the measured tests' own entry limit.
  assert.deepEqual(calls.entries, [15_000, 15_000]);
  // The started VoiceOver is the worker's: preparation leaves it running for the measured tests.
  assert.equal('stop' in record, false);
});

test('runner preparation that never gets ready fails with its record, never beyond its own limit', async () => {
  const { prepareReader, ReaderPreparationError } = await import('../e2e/voiceover-entry.ts');
  const { options, calls, elapsed } = preparing({ entryFailures: 99 });
  await assert.rejects(prepareReader(options), error => {
    assert.ok(error instanceof ReaderPreparationError);
    assert.equal(error.record.status, 'failed');
    assert.ok(error.record.entries.length >= 3);
    assert.ok(error.record.entries.every(e => e.status === 'failed'));
    return true;
  });
  assert.ok(calls.entries.every(t => t <= 15_000));
  // The last entry is cut to what is left of the 60 s; the worker's end then stops VoiceOver.
  assert.ok(elapsed() <= 60_000 + 250, `elapsed ${elapsed()}`);
});

test('a VoiceOver that never starts fails preparation without an entry', async () => {
  const { prepareReader, ReaderPreparationError } = await import('../e2e/voiceover-entry.ts');
  const { options, calls } = preparing({ startFailures: 99, startMs: 14_800 });
  await assert.rejects(prepareReader(options), error => error instanceof ReaderPreparationError && error.record.entries.length === 0);
  assert.deepEqual(calls.entries, []);
});

test('an entry late in the preparation gets only what is left of the preparation limit', async () => {
  const { prepareReader } = await import('../e2e/voiceover-entry.ts');
  const { options, calls } = preparing({ startFailures: 2, startMs: 10_000, entryFailures: 1 });
  const record = await prepareReader(options);
  assert.equal(record.status, 'ready');
  assert.deepEqual(calls.entries, [15_000, 60_000 - 3 * 10_000 - 250 * 2 - 15_000 - 250]);
});

test('a capture that fails keeps the steps it reached in the entry record', async () => {
  const { driver, options } = reader();
  const cut = Object.assign(new Error('Reader cursor capture exceeded 1000 ms'), { steps: [
    { step: 'keys', phase: 'begin', ms: 50 }, { step: 'keys', phase: 'end', ms: 300 }, { step: 'item', phase: 'begin', ms: 300 },
  ] });
  driver.move = async () => { throw cut; };
  await assert.rejects(enterReaderPage(driver, options), error => {
    assert.equal(error.cause, cut);
    assert.deepEqual(error.record.failedSteps, cut.steps);
    assert.deepEqual(error.record.observations, []);
    return true;
  });
});

test('each observation keeps the steps of the capture that read it', async () => {
  const { driver, options } = reader();
  const steps = [{ step: 'keys', phase: 'end', ms: 300 }, { step: 'item', phase: 'end', ms: 420, reads: 1 }];
  driver.steps = () => steps;
  const result = await enterReaderPage(driver, options);
  assert.deepEqual(result.observations[0].steps, steps);
});
