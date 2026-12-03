// Fault injection for the entry/reporting boundary. No browser or real screen reader is started.
import { test, expect } from '@playwright/test';
import { enterReaderPage, recordReaderEntry, attachReaderAttempt } from './voiceover-entry';

test.afterEach(async ({}, info) => { await attachReaderAttempt(info, true); });
for (const fault of ['none', 'entry', 'app'] as const) {
  test(`injected ${fault}`, async ({}, info) => {
    let time = 0;
    const driver = {
      prepare: async () => 'Page probe', focus: async () => {}, move: async () => {},
      read: async () => fault === 'entry' ? 'Toolbar' : 'Page probe button', cleanup: async () => {},
    };
    await recordReaderEntry(async () => {
      await enterReaderPage(driver, { timeout: 1000, now: () => time, wait: async () => { time += 250; } });
    }, info);
    expect(fault, 'injected application assertion failure').not.toBe('app');
  });
}
