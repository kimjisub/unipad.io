import type { Page } from '@playwright/test';

/** Prepare the observer before the action; each poll still reads a fresh native transaction. */
export async function withStoredSetting<T>(page: Page, key: string, check: (read: () => Promise<string | null>) => Promise<T>): Promise<T> {
  const database = await page.evaluateHandle(() => new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('unipad');
    // The app must have initialized the schema; a test must never create an empty database.
    open.onupgradeneeded = () => open.transaction!.abort();
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  }));
  try {
    return await check(() => database.evaluate((db, key) => new Promise<string | null>((resolve, reject) => {
      const transaction = db.transaction('settings');
      transaction.onabort = () => reject(transaction.error ?? new DOMException('The read was aborted.', 'AbortError'));
      const request = transaction.objectStore('settings').get(key);
      request.onsuccess = () => resolve(request.result?.value ?? null);
      request.onerror = () => reject(request.error);
    }), key));
  } finally {
    try { await database.evaluate(db => db.close()); }
    finally { await database.dispose(); }
  }
}
