import { expect, type Page } from '@playwright/test';

export interface ImportStage { stage: string; time: number }

/** Delay import reads and the real setting transaction, keeping requests and events native. */
export function delayImportStages({ readMs = 8000, settingMs = 8000, settingStartEvent = '' }:
  { readMs?: number; settingMs?: number; settingStartEvent?: string } = {}) {
  const stages: ImportStage[] = [];
  Object.assign(window, { importStages: stages });
  if (readMs) {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      File.prototype.arrayBuffer = read;
      stages.push({ stage: 'read started', time: performance.now() });
      await new Promise(resolve => setTimeout(resolve, readMs));
      stages.push({ stage: 'read released', time: performance.now() });
      return read.call(this);
    };
  }
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
    const request = put.apply(this, args);
    if (this.transaction.db.name === 'unipad' && this.name === 'settings' && args[0]?.key === 'lastUniPackId') {
      IDBObjectStore.prototype.put = put;
      const store = request.source as IDBObjectStore;
      let started: number | undefined;
      if (settingStartEvent) window.addEventListener(settingStartEvent, () => { started = performance.now(); }, { once: true });
      request.addEventListener('success', () => {
        if (!settingStartEvent) started = performance.now();
        stages.push({ stage: 'saved setting held', time: performance.now() });
        document.documentElement.dataset.heldPlaybackSetting = 'true';
        // Chained native reads keep the write active. A prepared reader must still queue
        // behind it; suppressing completion delivery cannot exercise that dependency.
        const keepActive = () => {
          if (started === undefined || performance.now() - started < settingMs) store.get('keep-active').onsuccess = keepActive;
        };
        keepActive();
      });
      this.transaction.addEventListener('complete', () => {
        stages.push({ stage: 'saved setting released', time: performance.now() });
        document.documentElement.dataset.releasedPlaybackSetting = 'true';
        document.documentElement.dataset.playbackSettingDelay = String(performance.now() - started!);
      }, { once: true });
    }
    return request;
  };
}

export const readImportStages = (page: Page) => page.evaluate(() =>
  (window as unknown as { importStages: ImportStage[] }).importStages);

export function expectImportStageDelays(stages: ImportStage[]) {
  expect(stages.map(({ stage }) => stage)).toEqual(['read started', 'read released', 'saved setting held', 'saved setting released']);
  // Allow timer precision rounding while keeping the combined delay beyond one state budget.
  expect(stages[1].time - stages[0].time).toBeGreaterThanOrEqual(7950);
  expect(stages[3].time - stages[2].time).toBeGreaterThanOrEqual(7950);
}
