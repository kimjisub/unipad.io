import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { describeError, idleReader, readerSession, ReaderSessionError } from '../e2e/voiceover-session.ts';

test('the session lifecycle loads no native screen-reader driver', () => {
  const require = createRequire(import.meta.url);
  assert.equal(Boolean(require.cache[require.resolve('@guidepup/guidepup')]), false);
});

/** A fake VoiceOver: each call costs time on a test clock; faults are chosen per call number. */
function fakeReader({ startFails = [], stopFails = [], stopLeavesRunning = false, diesAfterStart = false } = {}) {
  let time = 0;
  const calls = { start: 0, stop: 0, reset: 0, running: 0 };
  let running = false;
  const native = {
    async start() {
      calls.start++;
      time += 3000;
      if (startFails.includes(calls.start)) {
        throw new Error('VoiceOver cannot be started', { cause: new Error('VoiceOver cannot be started', { cause: new Error('spawnSync /usr/bin/osascript ETIMEDOUT') }) });
      }
      running = !diesAfterStart;
    },
    async stop() {
      calls.stop++;
      time += 1000;
      if (stopFails.includes(calls.stop)) throw new Error('VoiceOver did not quit');
      if (!stopLeavesRunning) running = false;
    },
    async running() { calls.running++; time += 20; return running; },
    async reset() { calls.reset++; },
  };
  return { native, calls, now: () => time, isRunning: () => running };
}

test('VoiceOver starts once for the worker and each later test reuses it with cleared logs', async () => {
  const { native, calls, now, isRunning } = fakeReader();
  const session = readerSession(native, now);
  const events = [await session.open(), await session.open(), await session.open()];
  assert.deepEqual(events.map(e => e.action), ['start', 'reuse', 'reuse']);
  assert.equal(calls.start, 1);
  assert.equal(calls.reset, 2);
  assert.deepEqual(events.slice(1).map(e => e.running), [true, true]);
  const stop = await session.close();
  assert.deepEqual([stop.action, stop.running, stop.ms], ['stop', false, 1020]);
  assert.equal(isRunning(), false);
  assert.equal(session.started, false);
  assert.deepEqual(session.events.map(e => [e.action, e.atMs, e.ms]), [['start', 0, 3000], ['reuse', 3000, 20], ['reuse', 3020, 20], ['stop', 3040, 1020]]);
});

test('a failed start keeps every cause, starts nothing and stops nothing', async () => {
  const { native, calls, now } = fakeReader({ startFails: [1] });
  const session = readerSession(native, now);
  await assert.rejects(session.open(), /VoiceOver cannot be started/);
  assert.equal(session.events[0].error, 'Error: VoiceOver cannot be started <- Error: VoiceOver cannot be started <- Error: spawnSync /usr/bin/osascript ETIMEDOUT');
  assert.equal(session.events[0].ms, 3000);
  assert.equal(await session.close(), undefined);
  assert.equal(calls.stop, 0);
  // A later attempt in the same worker (as preparation's own retry) starts afresh.
  const event = await session.open();
  assert.equal(event.action, 'start');
});

test('a VoiceOver gone between tests fails the next test and is not started again silently', async () => {
  const { native, calls, now } = fakeReader({ diesAfterStart: true });
  const session = readerSession(native, now);
  await session.open();
  await assert.rejects(session.open(), error => {
    assert.ok(error instanceof ReaderSessionError);
    assert.match(error.message, /stopped after an earlier test/);
    assert.equal(error.event.running, false);
    return true;
  });
  assert.equal(calls.start, 1);
  assert.equal(calls.reset, 0);
  assert.equal(session.started, false);
});

test('a failed stop is thrown with its own reason, and the process table is still read', async () => {
  const { native, calls, now } = fakeReader({ stopFails: [1], stopLeavesRunning: true });
  const session = readerSession(native, now);
  await session.open();
  await assert.rejects(session.close(), /VoiceOver did not quit/);
  const stop = session.events.at(-1);
  assert.deepEqual([stop.action, stop.running, stop.error], ['stop', true, 'Error: VoiceOver did not quit']);
  assert.equal(calls.running, 1);
  assert.equal(session.started, true);
});

test('a stop that reports success while VoiceOver still runs is a failure', async () => {
  const { native, now } = fakeReader({ stopLeavesRunning: true });
  const session = readerSession(native, now);
  await session.open();
  await assert.rejects(session.close(), error => error instanceof ReaderSessionError && /still running after it was stopped/.test(error.message));
});

test('a process table that cannot be read after a stop fails the stop', async () => {
  const { native, now } = fakeReader();
  const session = readerSession({ ...native, running: async () => { throw new Error('pgrep timed out'); } }, now);
  await session.open();
  await assert.rejects(session.close(), /pgrep timed out/);
});

test('describeError stops at a bounded depth and keeps non-Error causes', () => {
  assert.equal(describeError(new Error('outer', { cause: 'plain cause' })), 'Error: outer <- plain cause');
  let deep = new Error('0');
  for (let i = 1; i < 10; i++) deep = new Error(String(i), { cause: deep });
  assert.equal(describeError(deep).split(' <- ').length, 6);
});

test('the idle reader walks the same steps without a screen reader', async () => {
  const session = readerSession(idleReader());
  assert.equal((await session.open()).action, 'start');
  assert.equal((await session.open()).action, 'reuse');
  assert.equal((await session.close()).running, false);
});
