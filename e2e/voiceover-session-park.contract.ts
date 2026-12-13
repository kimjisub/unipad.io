// Fault injection for a reader moved out of the browser before each test's page closes (as Firefox's
// tests use it), run by the real test runner: one worker at a time, no retries. The screen reader is
// the contracts' fake.
import { expect } from '@playwright/test';
import { attachReaderObservation } from './voiceover-entry';
import { enter, fakeVoiceOver, load, pageProbe } from './voiceover-session-fake';
import { readerSessionTest } from './voiceover-session-fixture';

const test = readerSessionTest(() => fakeVoiceOver);
test.use({ readerParkEachTest: true });
test.afterEach(async ({}, info) => { await attachReaderObservation(info, true); });

test('park: the first test starts the reader, which is moved out of the browser when the test ends', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  expect(load()).toMatchObject({ running: true, starts: 1, parks: 0 });
  await enter(info, pageProbe());
});

test('park: the next test reuses the moved reader; the app check fails, then the move fails', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('reuse');
  expect(load()).toMatchObject({ running: true, starts: 1, parks: 1, resets: 1 });
  await enter(info, pageProbe());
  expect('the app', 'injected application assertion failure').toBe('as expected');
});

test('park: a new worker starts afresh; the reader quits while it is moved', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  expect(load()).toMatchObject({ running: true, starts: 2, stops: 1, parks: 2 });
  await enter(info, pageProbe());
});

test('park: after a reader that quit, the next worker starts afresh', async ({ readerStart }, info) => {
  expect(readerStart.action).toBe('start');
  expect(load()).toMatchObject({ running: true, starts: 3, stops: 1, parks: 3 });
  await enter(info, pageProbe());
});
