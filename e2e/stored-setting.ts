import { expect, type Page } from '@playwright/test';

/** Observe the selected write's commit separately from the subsequent fresh-value assertion. */
export async function withStoredSetting<T>(page: Page, key: string, value: string,
  check: (read: () => Promise<string | null>, committed: () => Promise<void>) => Promise<T>): Promise<T> {
  const observer = await page.evaluateHandle(async ({ key, value }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('unipad');
      open.onupgradeneeded = () => open.transaction!.abort();
      open.onerror = () => reject(open.error);
      open.onsuccess = () => resolve(open.result);
    });
    let closed = false;
    let observed = false;
    let finish!: (error: string | null) => void;
    // Resolve an outcome instead of leaving a rejection unhandled before committed() is called.
    const completion = new Promise<string | null>(resolve => { finish = resolve; });
    db.onversionchange = () => {
      closed = true;
      db.close();
      finish('The setting observer was closed by a database version change.');
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      const record = args[0];
      const matches = !observed && this.transaction.db.name === 'unipad' && this.name === 'settings'
        && record?.key === key && record?.value === value;
      const request = put.apply(this, args);
      if (matches) {
        observed = true;
        this.transaction.addEventListener('complete', () => finish(null), { once: true });
        this.transaction.addEventListener('abort', () => finish(`Setting write aborted: ${this.transaction.error?.name ?? 'AbortError'}`), { once: true });
      }
      return request;
    };
    return {
      observed: () => observed,
      async committed() {
        const error = await completion;
        if (error) throw new Error(error);
      },
      read: () => new Promise<string | null>((resolve, reject) => {
        if (closed) { reject(new Error('The setting observer was closed by a database version change.')); return; }
        const transaction = db.transaction('settings');
        transaction.onabort = () => reject(transaction.error ?? new DOMException('The read was aborted.', 'AbortError'));
        const request = transaction.objectStore('settings').get(key);
        request.onsuccess = () => resolve(request.result?.value ?? null);
        request.onerror = () => reject(request.error);
      }),
      close() { IDBObjectStore.prototype.put = put; db.close(); },
    };
  }, { key, value });
  let failed = false;
  try {
    return await check(() => observer.evaluate(o => o.read()), async () => {
      await expect.poll(() => observer.evaluate(o => o.observed()), { message: `No setting write observed for ${key}=${value}` }).toBe(true);
      await observer.evaluate(o => o.committed());
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      if (!page.isClosed()) await observer.evaluate(o => o.close());
      await observer.dispose();
    } catch (error) {
      if (!failed) throw error;
    }
  }
}
