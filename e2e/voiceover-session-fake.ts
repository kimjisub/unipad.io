// A fake VoiceOver for the session contracts: its state outlives each worker in a file
// (READER_CONTRACT_STATE), as a real VoiceOver outlives the worker that started it; faults are chosen
// by call number. No screen reader is started.
import { readFileSync, writeFileSync } from 'node:fs';
import { enterReaderPage, recordReaderEntry, type EntryDriver } from './voiceover-entry';
import type { NativeReader } from './voiceover-session';

export interface FakeState {
  running: boolean; starts: number; stops: number; resets: number; startFails: number[]; stopFails: number[];
  /** Moves out of the browser, and which of them fail or find the reader quit afterwards. */
  parks?: number; parkFails?: number[]; parkQuits?: number[];
}
export const statePath = process.env.READER_CONTRACT_STATE!;
export const load = (): FakeState => JSON.parse(readFileSync(statePath, 'utf8'));
const save = (state: FakeState) => writeFileSync(statePath, JSON.stringify(state));
export const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const fakeVoiceOver: NativeReader = {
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
  async park() {
    const state = load();
    state.parks = (state.parks ?? 0) + 1;
    if (state.parkQuits?.includes(state.parks)) state.running = false;
    save(state);
    await pause(20);
    if (state.parkFails?.includes(state.parks)) throw new Error('VoiceOver could not be moved out of the browser');
  },
};

/** Enters a fake page as a measured test does, attaching its entry record either way. */
export const enter = (info: Parameters<typeof recordReaderEntry>[1], driver: EntryDriver, timeout = 1000) =>
  recordReaderEntry(async () => {
    const record = await enterReaderPage(driver, { timeout });
    await info.attach('reader-entry', { body: JSON.stringify(record), contentType: 'application/json' });
  }, info).catch(async (error: unknown) => {
    const record = (error as { record?: unknown }).record;
    if (record) await info.attach('reader-entry', { body: JSON.stringify(record), contentType: 'application/json' });
    throw error;
  });

export const pageProbe = (): EntryDriver => ({
  prepare: async () => 'Page probe', focus: async () => {}, move: async () => {}, read: async () => 'Page probe button', cleanup: async () => {},
});
