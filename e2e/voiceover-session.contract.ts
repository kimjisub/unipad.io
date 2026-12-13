// Fault injection for the worker's VoiceOver session, run by the real test runner: one worker at a
// time, no retries, as the VoiceOver job runs. The screen reader is a fake whose state outlives each
// worker in a file (READER_CONTRACT_STATE), as a real VoiceOver outlives the worker that started it.
// No browser and no screen reader is started.
import { expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { attachReaderObservation, enterReaderPage, recordReaderEntry, type EntryDriver } from './voiceover-entry';
import { runProbeProcess } from './voiceover-probe-process';
import type { NativeReader } from './voiceover-session';
import { readerSessionTest } from './voiceover-session-fixture';

interface FakeState { running: boolean; starts: number; stops: number; resets: number; startFails: number[]; stopFails: number[] }
const statePath = process.env.READER_CONTRACT_STATE!;
const load = (): FakeState => JSON.parse(readFileSync(statePath, 'utf8'));
const save = (state: FakeState) => writeFileSync(statePath, JSON.stringify(state));
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const fakeVoiceOver: NativeReader = {
  async start() {
    const state = load();
    state.starts++;
    save(state);
    await pause(20);
    if (state.startFails.includes(state.starts)) {
      // The shape of the hosted-runner failure: Guidepup's error, its attempt's error, the osascript timeout.
      throw new Error('VoiceOver cannot be started', { cause: new Error('VoiceOver cannot be started', { cause: new Error('spawnSync /usr/bin/osascript ETIMEDOUT') }) });
    }
    // As Guidepup's start: it quits any VoiceOver left running, then starts its own.
    save({ ...load(), running: true });
  },
  async stop() {
    const state = load();
    state.stops++;
    save(state);
    await pause(20);
    if (state.stopFails.includes(state.stops)) throw new Error('VoiceOver did not quit');
    save({ ...load(), running: false });
  },
  running: async () => load().running,
  async reset() { const state = load(); state.resets++; save(state); },
};

const test = readerSessionTest(() => fakeVoiceOver);
test.afterEach(async ({}, info) => { await attachReaderObservation(info, true); });

const enter = (info: Parameters<typeof recordReaderEntry>[1], driver: EntryDriver, timeout = 1000) =>
  recordReaderEntry(async () => {
    const record = await enterReaderPage(driver, { timeout });
    await info.attach('reader-entry', { body: JSON.stringify(record), contentType: 'application/json' });
  }, info).catch(async (error: unknown) => {
    const record = (error as { record?: unknown }).record;
    if (record) await info.attach('reader-entry', { body: JSON.stringify(record), contentType: 'application/json' });
    throw error;
  });

const pageProbe = (): EntryDriver => ({
  prepare: async () => 'Page probe', focus: async () => {}, move: async () => {}, read: async () => 'Page probe button', cleanup: async () => {},
});

test('session: the first test starts the reader', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  expect(load()).toMatchObject({ running: true, starts: 1 });
  await enter(info, pageProbe());
});

test('session: the next test reuses it with cleared logs', async ({ readerStart }, info) => {
  expect(readerStart).toMatchObject({ action: 'reuse', running: true });
  expect(load()).toMatchObject({ starts: 1, resets: 1 });
  await enter(info, pageProbe());
});

test('session: an app failure keeps its own reason', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('reuse');
  await enter(info, pageProbe());
  expect('the app', 'injected application assertion failure').toBe('as expected');
});

test('session: a start failure in a new worker', async ({ readerStart }) => {
  void readerStart;
  throw new Error('unreachable: the reader did not start');
});

test('session: a cursor capture delay, then the stop fails', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  // The real capture supervisor and a capture that ends its key step, then never ends its item read.
  const stalled = `const out = r => process.stdout.write(JSON.stringify(r) + '\\n');
    out({ step: 'load', phase: 'end', ms: 5, processMs: 30 }); out({ step: 'keys', phase: 'begin', ms: 5 });
    out({ step: 'keys', phase: 'end', ms: 40 }); out({ step: 'item', phase: 'begin', ms: 40 }); setInterval(() => {}, 1000);`;
  await enter(info, { ...pageProbe(), async move(remaining) { await runProbeProcess(['-e', stalled], remaining); } }, 1000);
});

test('session: the next worker starts afresh after a failed stop', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  // The failed stop left a VoiceOver running; the new start ended it and started its own.
  expect(load()).toMatchObject({ running: true, starts: 4, stops: 2 });
  await enter(info, pageProbe());
});
