import { expect, type Page } from '@playwright/test';

export interface ImportStage { stage: string; time: number }

/** Delays import reads and delivery of the real setting commit, without holding native transactions open. */
export function delayImportStages({ readMs = 8000, settingMs = 8000 }: { readMs?: number; settingMs?: number } = {}) {
  const stages: { stage: string; time: number }[] = [];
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
  const held = new WeakSet<IDBTransaction>();
  const nativeTransaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
    const transaction = nativeTransaction.apply(this, args);
    // Install before the app's handler. Request success no longer settles setSetting; its
    // completion event is the result the preparation helpers must wait for.
    transaction.addEventListener('complete', event => {
      if (!held.has(transaction)) return;
      event.stopImmediatePropagation();
      stages.push({ stage: 'saved setting held', time: performance.now() });
      document.documentElement.dataset.heldPlaybackSetting = 'true';
      setTimeout(() => {
        stages.push({ stage: 'saved setting released', time: performance.now() });
        document.documentElement.dataset.releasedPlaybackSetting = 'true';
        transaction.dispatchEvent(new Event('complete'));
      }, settingMs);
    }, { once: true });
    return transaction;
  };
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    const request = put.apply(this, args);
    if (this.transaction.db.name === 'unipad' && this.name === 'settings' && args[0].key === 'lastUniPackId') {
      held.add(this.transaction);
      IDBObjectStore.prototype.put = put;
      IDBDatabase.prototype.transaction = nativeTransaction;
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
