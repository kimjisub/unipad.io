// Fault injection for a reader started and quit for each test (as Firefox's tests use it), run by
// the real test runner: one worker at a time, no retries. The screen reader is the contracts' fake.
import { expect } from '@playwright/test';
import { attachReaderObservation } from './voiceover-entry';
import { enter, fakeVoiceOver, load, pageProbe } from './voiceover-session-fake';
import { readerSessionTest } from './voiceover-session-fixture';

const test = readerSessionTest(() => fakeVoiceOver);
test.use({ readerRestartEachTest: true });
test.afterEach(async ({}, info) => { await attachReaderObservation(info, true); });

test('restart: each test starts its own reader', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  expect(load()).toMatchObject({ running: true, starts: 1, stops: 0 });
  await enter(info, pageProbe());
});

test('restart: the next test starts again after the last one quit it', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  expect(load()).toMatchObject({ running: true, starts: 2, stops: 1 });
  await enter(info, pageProbe());
});

test('restart: after a quit that failed, the next test starts afresh', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  await enter(info, pageProbe());
});
