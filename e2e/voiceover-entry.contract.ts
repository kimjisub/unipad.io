// Fault injection for the entry/reporting boundary. No browser or real screen reader is started.
import { test as base, expect } from '@playwright/test';
import { enterReaderPage, recordReaderEntry, attachReaderObservation } from './voiceover-entry';

const test = base.extend<{ teardownFault: void }>({
  teardownFault: [async ({}, use, info) => {
    await use();
    if (info.title === 'injected teardown') {
      await new Promise(resolve => setTimeout(resolve, 10));
      throw new Error('injected fixture teardown failure');
    }
  }, { auto: true }],
});

test.afterEach(async ({}, info) => { await attachReaderObservation(info, true); });
for (const fault of ['none', 'entry', 'app', 'teardown'] as const) {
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
