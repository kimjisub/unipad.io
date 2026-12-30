import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { test, expect, expectPads } from './browser';
import { connectStore, startEachPageOnSocket } from './database';
import { expectSavedPackCount } from './saved-packs';

const FN = 'http://127.0.0.1:5051/demo-unipad/us-central1/';
const DB = 'http://127.0.0.1:9051';
const KEY = 'unipad:download-reports:v1';
const CODE = 'browser-test';
const URL = 'https://unipack.unipad.io/store/browser-test.zip';
const store = { [CODE]: { code: CODE, title: 'Browser Test Pack', producerName: 'UniPad Tests', downloadCount: 1, URL } };
const realServer = process.env.ACCOUNTING_EMULATOR_TEST === '1';
const pendingRequests = new WeakMap<BrowserContext, Set<Promise<void>>>();

test.afterEach(async ({ context }) => {
  const pending = pendingRequests.get(context);
  while (pending?.size) await Promise.all([...pending]);
});

async function db(path: string, value?: unknown) {
  const response = await fetch(`${DB}/${path}.json?ns=demo-unipad`, value === undefined ? {} : {
    method: 'PUT', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  });
  expect(response.ok).toBe(true);
  return response.json();
}

async function archiveCount(page: Page) {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open('unipad');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction('unipacks');
      const count = transaction.objectStore('unipacks').count();
      transaction.oncomplete = () => { database.close(); resolve(count.result); };
      transaction.onabort = () => { database.close(); reject(transaction.error); };
    };
  }));
}

async function setup(page: Page, options: { issue?: 'disabled' | 'fail'; loseReply?: boolean; failure?: 'network' | 'zip' | 'storage' | 'refresh'; staleUrl?: boolean } = {}) {
  await startEachPageOnSocket(page.context());
  const listing = { ...store, [CODE]: { ...store[CODE], URL: options.staleUrl ? '' : URL } };
  const database = await connectStore(page.context(), 1, listing);
  const calls: { url: string; body: Record<string, string>; saved?: number }[] = [];
  const forbidden: string[] = [];
  const metadataReads: string[] = [];
  const replies: string[] = [];
  let serial = 0, count = 1, lost = false;
  const counted = new Set<string>();
  if (realServer) {
    await db('store', store);
    await db('downloadAccounting', { config: { enabled: true } });
  }
  page.context().on('request', request => {
    if (/cloudfunctions\.net\/(issueDownloadReceipt|completeDownload|increaseDownloadCount|downloadUniPackLegacy)/.test(request.url())) forbidden.push(request.url());
  });
  const pending = new Set<Promise<void>>();
  pendingRequests.set(page.context(), pending);
  const handleAccounting = async (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type',
    } });
    const action = route.request().url().slice(FN.length);
    // The saved count shows a completion arrives after the commit. Reading it waits for any archive
    // write, and the app gives up on a request after five real seconds, so a receipt request (sent
    // while the archive may still be saving) is answered without it.
    const saved = action === 'completeDownload' ? await archiveCount(route.request().frame().page()) : undefined;
    calls.push({ url: action, body: route.request().postDataJSON(), saved });
    if (action === 'issueDownloadReceipt' && options.issue === 'fail') return route.abort('failed');
    let answer: { status: string; receipt?: string; expiresAt?: number };
    if (action === 'issueDownloadReceipt' && options.issue === 'disabled') answer = { status: 'disabled' };
    else if (realServer) {
      const response = await route.fetch();
      answer = await response.json();
    } else if (action === 'issueDownloadReceipt') {
      answer = { status: 'issued', receipt: `000000000001.${(++serial).toString(16).padStart(64, '0')}`, expiresAt: Date.now() + 7 * 86400000 };
    } else {
      const receipt = route.request().postDataJSON().receipt;
      answer = { status: counted.has(receipt) ? 'already_counted' : 'counted' };
      if (!counted.has(receipt)) { count++; counted.add(receipt); }
    }
    replies.push(answer.status);
    if (action === 'completeDownload' && options.loseReply && !lost) { lost = true; return route.abort('failed'); }
    return route.fulfill({ json: answer, headers: { 'access-control-allow-origin': '*' } });
  };
  await page.context().route(FN + '**', route => {
    const work = handleAccounting(route);
    pending.add(work);
    void work.then(() => pending.delete(work), () => pending.delete(work));
    return work;
  });
  await page.context().route('**/store.json', route => {
    metadataReads.push(route.request().url());
    return route.fulfill({ json: listing, headers: { 'access-control-allow-origin': '*' } });
  });
  const pack = await readFile(resolve('e2e/fixtures/basic.uni'));
  await page.route(URL, route => options.failure === 'network' ? route.abort('failed') : route.fulfill({
    body: options.failure === 'zip' ? Buffer.from('invalid archive') : pack,
    headers: { 'content-type': 'application/zip', 'access-control-allow-origin': '*' },
  }));
  if (options.failure === 'storage' || options.failure === 'refresh') await page.addInitScript(failure => {
    const put = IDBObjectStore.prototype.put;
    let saved = false;
    const openCursor = IDBIndex.prototype.openCursor;
    IDBIndex.prototype.openCursor = function (...args: Parameters<typeof openCursor>) {
      if (failure === 'refresh' && saved && this.objectStore.name === 'unipackMetadata') {
        Object.assign(window, { savedListErrorInjected: true });
        throw new DOMException('List unavailable', 'UnknownError');
      }
      return Reflect.apply(openCursor, this, args);
    };
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'unipacks') {
        if (failure === 'storage') throw new DOMException('Storage full', 'QuotaExceededError');
        this.transaction.addEventListener('complete', () => { saved = true; }, { once: true });
      }
      return Reflect.apply(put, this, args);
    };
  }, options.failure);
  // The pack list's Store button, or the empty screen's Get a pack.
  const open = async () => {
    await page.goto('/play'); await database.publish(1);
    await page.getByRole('button', { name: /^(Store|Get a pack)/ }).first().click();
  };
  // A new browser opens the store from the empty list's Get a pack, on the first-download path: a
  // saved pack shows Play now in its row instead of a completion notice.
  await open();
  const row = page.locator(`[data-store-code="${CODE}"]`);
  await expect(row.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  listing[CODE].URL = URL;
  return { calls, forbidden, replies, metadataReads, row, open, count: async () => realServer ? db(`store/${CODE}/downloadCount`) : count };
}

const queue = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), KEY);

for (const state of ['hidden', 'offline'] as const) {
  test(`a page becoming ${state} while waiting for a report lock retains its full retry budget`, async ({ page }, info) => {
    await page.addInitScript(({ key, code }) => {
      const now = Date.now();
      localStorage.setItem(key, JSON.stringify([{ code, receipt: '000000000001.' + 'a'.repeat(64),
        expiresAt: now + 86400000, completedAt: now, attempts: [] }]));
      const request = navigator.locks.request.bind(navigator.locks);
      let locks = 0;
      Object.defineProperty(window, 'reportLockCount', { get: () => locks });
      navigator.locks.request = ((name: string, options: LockOptions | LockGrantedCallback<unknown>, callback?: LockGrantedCallback<unknown>) => {
        const work = typeof options === 'function' ? options : callback!;
        const wrapped: LockGrantedCallback<unknown> = async lock => {
          if (name === key && ++locks === 2) {
            await new Promise<void>(resolve => Object.assign(window, { releaseReportLock: resolve }));
            try { return await work(lock); }
            finally { Object.assign(window, { reportLockFinished: true }); }
          }
          return work(lock);
        };
        return typeof options === 'function' ? request(name, wrapped) : request(name, options, wrapped);
      }) as typeof navigator.locks.request;
    }, { key: KEY, code: CODE });
    const f = await setup(page);
    // A retry is triggered by page use, including a browser that first mounted the page hidden.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    try {
      await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, 'releaseReportLock'))).toBe('function');
    } finally {
      await info.attach('lock-preparation', { body: JSON.stringify(await page.evaluate(key => ({
        locks: Reflect.get(window, 'reportLockCount'), visible: document.visibilityState, online: navigator.onLine,
        queue: localStorage.getItem(key),
      }), KEY)), contentType: 'application/json' });
    }
    await page.evaluate(state => {
      if (state === 'hidden') Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      else Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      (Reflect.get(window, 'releaseReportLock') as () => void)();
    }, state);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'reportLockFinished'))).toBe(true);
    const retained = await queue(page);
    expect(retained[0].attempts).toEqual([]);
    expect(f.calls).toEqual([]);
    await info.attach('inactive-report', { body: JSON.stringify({ state, retained, calls: f.calls, forbidden: f.forbidden }), contentType: 'application/json' });
    await page.evaluate(state => {
      if (state === 'hidden') Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      else Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
      window.dispatchEvent(new Event('focus'));
    }, state);
    await expect.poll(() => f.calls.length).toBe(1);
    expect(f.calls[0].url).toBe('completeDownload');
    await expect.poll(() => queue(page)).toEqual([]);
    expect(f.forbidden).toEqual([]);
  });
}

test('saving a store pack reports once after commit, preserves the displayed count, and playing does not report again', async ({ page }, info) => {
  const f = await setup(page);
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(f.row.getByRole('button', { name: 'Play now', exact: true })).toBeVisible();
  await expect.poll(() => f.calls.filter(c => c.url === 'completeDownload').length).toBe(1);
  expect(f.calls.map(c => c.url)).toEqual(['issueDownloadReceipt', 'completeDownload']);
  expect(f.calls[1].saved).toBe(1);
  expect(f.calls[0].body).toEqual({ code: CODE });
  expect(Object.keys(f.calls[1].body).sort()).toEqual(['code', 'receipt']);
  await expectSavedPackCount(page, 1);
  await expect.poll(f.count).toBe(2);
  await expect.poll(() => queue(page)).toEqual([]);
  await info.attach('downloaded', { body: await page.screenshot(), contentType: 'image/png' });
  await f.row.getByRole('button', { name: 'Play now', exact: true }).click(); await expectPads(page);
  expect(f.calls).toHaveLength(2); expect(f.forbidden).toEqual([]);
  await info.attach('requests', { body: JSON.stringify({ calls: f.calls, replies: f.replies, forbidden: f.forbidden }), contentType: 'application/json' });
});

for (const failure of ['network', 'zip', 'storage'] as const) {
  test(`${failure} failure sends no completion and leaves no pending report`, async ({ page }, info) => {
    const f = await setup(page, { failure });
    await f.row.getByRole('button', { name: 'Download', exact: true }).click();
    await expect(f.row.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect.poll(() => f.calls.length).toBe(1);
    expect(f.calls[0].url).toBe('issueDownloadReceipt');
    expect(await queue(page)).toEqual([]); expect(await f.count()).toBe(1); expect(f.forbidden).toEqual([]);
    await info.attach('requests', { body: JSON.stringify(f.calls), contentType: 'application/json' });
  });
}

for (const issue of ['disabled', 'fail'] as const) {
  test(`receipt issuance ${issue} does not block saving or playing`, async ({ page }) => {
    const f = await setup(page, { issue });
    await f.row.getByRole('button', { name: 'Download', exact: true }).click();
    await expect(f.row.getByRole('button', { name: 'Play now', exact: true })).toBeVisible();
    await expectSavedPackCount(page, 1);
    expect(await queue(page)).toEqual([]); expect(await f.count()).toBe(1);
    await f.row.getByRole('button', { name: 'Play now', exact: true }).click(); await expectPads(page);
    expect(f.calls.map(c => c.url)).toEqual(['issueDownloadReceipt']); expect(f.forbidden).toEqual([]);
  });
}


test('storage commit ends cancellation while the receipt and saved list are pending', async ({ page }, info) => {
  const f = await setup(page);
  let issueRoute: Route | undefined;
  await page.context().route(FN + 'issueDownloadReceipt', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    issueRoute = route;
  });
  await page.evaluate(() => {
    let committed = false;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'unipacks') this.transaction.addEventListener('complete', () => { committed = true; });
      return Reflect.apply(put, this, args);
    };
    const cursor = IDBIndex.prototype.openCursor;
    IDBIndex.prototype.openCursor = function (...args: Parameters<typeof cursor>) {
      if (committed && this.objectStore.name === 'unipackMetadata') {
        const request = { result: null, onsuccess: null as null | (() => void) };
        Object.assign(window, { releaseSavedList: () => request.onsuccess?.() });
        return request as unknown as IDBRequest<IDBCursorWithValue | null>;
      }
      return Reflect.apply(cursor, this, args);
    };
  });
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect.poll(() => archiveCount(page)).toBe(1);
  await expect.poll(() => Boolean(issueRoute)).toBe(true);
  await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, 'releaseSavedList'))).toBe('function');
  try {
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  } finally {
    // Answer the receipt before the capture: the app gives up on a receipt after five real seconds,
    // and a full-page capture alone can take that long on a busy machine. The list stays pending.
    await issueRoute!.fulfill({ json: { status: 'issued', receipt: '000000000001.' + 'a'.repeat(64),
      expiresAt: Date.now() + 86400000 }, headers: { 'access-control-allow-origin': '*' } });
    await info.attach('saved-before-list-refresh', { body: await page.screenshot(), contentType: 'image/png' });
    await page.evaluate(() => Reflect.get(window, 'releaseSavedList')());
  }
  // The saved list read back empty, so the row cannot offer Play now: the notice still says it is saved.
  await expect(page.getByText('Downloaded: Browser Test Pack')).toBeVisible();
  await expect.poll(() => f.calls.filter(call => call.url === 'completeDownload').length).toBe(1);
  expect(f.calls[0].saved).toBe(1);
  await expect.poll(() => queue(page)).toEqual([]);
  expect(f.forbidden).toEqual([]);
  await info.attach('saved-completion', { body: JSON.stringify({ saved: await archiveCount(page),
    calls: f.calls, queue: await queue(page), forbidden: f.forbidden }), contentType: 'application/json' });
  await info.attach('saved-after-list-refresh', { body: await page.screenshot(), contentType: 'image/png' });
});

test('an active archive save has ended cancellation and reports the committed pack once', async ({ page }, info) => {
  const f = await setup(page);
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: Parameters<typeof transaction>) {
      const tx = Reflect.apply(transaction, this, args);
      if (args[1] === 'readwrite' && tx.objectStoreNames.contains('unipacks')) {
        let hold = true;
        Object.assign(window, { saveTransactionPending: true, releaseSaveTransaction: () => { hold = false; } });
        // Keep the real write transaction alive with native reads, without replacing its writes or commit.
        const keepAlive = () => {
          if (!hold) return;
          tx.objectStore('unipacks').get('__save_keepalive__').onsuccess = keepAlive;
        };
        keepAlive();
        tx.addEventListener('complete', () => Object.assign(window, { saveTransactionPending: false }));
      }
      return tx;
    };
  });
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'saveTransactionPending'))).toBe(true);
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  try {
    await expect.soft(cancel).toHaveCount(0);
    // On the previous implementation this cancels reporting while the native write still commits.
    if (await cancel.isVisible()) await cancel.click();
    await info.attach('active-save-cancellation-ended', { body: await page.screenshot(), contentType: 'image/png' });
  } finally {
    await page.evaluate(() => Reflect.get(window, 'releaseSaveTransaction')());
  }
  await expect(f.row.getByRole('button', { name: 'Play now', exact: true })).toBeVisible();
  await expect.poll(() => f.calls.filter(call => call.url === 'completeDownload').length).toBe(1);
  expect(await archiveCount(page)).toBe(1);
  await expect.poll(() => queue(page)).toEqual([]);
  expect(f.forbidden).toEqual([]);
  await info.attach('active-save-completion', { body: JSON.stringify({ saved: await archiveCount(page),
    calls: f.calls, queue: await queue(page), forbidden: f.forbidden }), contentType: 'application/json' });
  await info.attach('active-save-completed', { body: await page.screenshot(), contentType: 'image/png' });
});

test('failed list refresh does not cancel an already saved pack completion', async ({ page }, info) => {
  const f = await setup(page, { failure: 'refresh' });
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(page.getByText('Downloaded: Browser Test Pack')).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'savedListErrorInjected'))).toBe(true);
  await expect.poll(f.count).toBe(2);
  expect(await archiveCount(page)).toBe(1);
  expect(f.calls.filter(c => c.url === 'completeDownload')).toHaveLength(1);
  expect(f.calls.find(c => c.url === 'completeDownload')?.saved).toBe(1);
  expect(f.forbidden).toEqual([]);
  await info.attach('failed-list-refresh', { body: JSON.stringify({ injected: true,
    saved: await archiveCount(page), calls: f.calls, forbidden: f.forbidden }), contentType: 'application/json' });
});

test('lost completion response persists through closing the tab and retries the same receipt once after a minute', async ({ page, context }, info) => {
  const f = await setup(page, { loseReply: true });
  await page.clock.install();
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(f.row.getByRole('button', { name: 'Play now', exact: true })).toBeVisible();
  await expect.poll(async () => (await queue(page))[0]?.attempts.length).toBe(1);
  await expect.poll(f.count).toBe(2);
  const pending = await queue(page);
  // Same origin and persistent browser storage, with a new page instance.
  const reopened = await context.newPage();
  await reopened.clock.install({ time: new Date(pending[0].attempts[0] + 60000) });
  await page.close();
  await reopened.goto('/play');
  await expect.poll(() => f.calls.filter(c => c.url === 'completeDownload').length).toBe(2);
  await expect.poll(() => queue(reopened)).toEqual([]);
  const completions = f.calls.filter(c => c.url === 'completeDownload');
  expect(completions[1].body).toEqual(completions[0].body);
  expect(await f.count()).toBe(2); expect(f.replies).toContain('already_counted'); expect(f.forbidden).toEqual([]);
  await info.attach('retry-record', { body: JSON.stringify({ pending, calls: f.calls, replies: f.replies }), contentType: 'application/json' });
});

test('opening a shared link and importing an external file do not request a receipt', async ({ page }) => {
  const f = await setup(page);
  await page.goto(`/play?code=${CODE}`);
  await expect(page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”' })).toBeVisible();
  expect(f.calls).toEqual([]);
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles(resolve('e2e/fixtures/basic.uni'));
  await expectPads(page); await expectSavedPackCount(page, 1);
  expect(f.calls).toEqual([]); expect(f.forbidden).toEqual([]);
});

test('canceling a download does not send a completion', async ({ page }) => {
  const f = await setup(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(URL, async route => { await held; await route.abort('failed').catch(() => {}); });
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); release();
  // A cancel is not a failure: the row offers Download again.
  await expect(page.getByRole('dialog', { name: 'Store', exact: true }).getByRole('status')).toHaveText('Browser Test Pack Download canceled.');
  await expect(f.row.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  await expect(f.row.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  expect(await archiveCount(page)).toBe(0);
  expect(f.calls.map(c => c.url)).toEqual(['issueDownloadReceipt']);
  expect(await queue(page)).toEqual([]); expect(await f.count()).toBe(1); expect(f.forbidden).toEqual([]);
});


test('an old cached item without a file URL refreshes metadata and never uses the legacy counting redirect', async ({ page }) => {
  const f = await setup(page, { staleUrl: true });
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(f.row.getByRole('button', { name: 'Play now', exact: true })).toBeVisible();
  await expect.poll(f.count).toBe(2);
  expect(f.metadataReads).toHaveLength(1);
  expect(f.forbidden).toEqual([]);
});


test('a separate new download gets a fresh receipt and adds one more after save', async ({ page }) => {
  const f = await setup(page);
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect.poll(f.count).toBe(2);
  await page.getByRole('dialog', { name: 'Store', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
  const saved = page.getByRole('listbox', { name: 'UniPack list' }).getByRole('option').first();
  await saved.click(); await saved.focus(); await page.keyboard.press('Delete');
  await page.getByRole('alertdialog', { name: 'Confirm deletion', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expectSavedPackCount(page, 0);
  await page.getByRole('button', { name: 'Get a pack', exact: true }).click();
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect.poll(f.count).toBe(3);
  const completed = f.calls.filter(c => c.url === 'completeDownload');
  expect(completed).toHaveLength(2);
  expect(completed[0].body.receipt).not.toBe(completed[1].body.receipt);
  expect(f.forbidden).toEqual([]);
});

test('phone-width store information stays unchanged while a saved pack is counted', async ({ page }, info) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const f = await setup(page);
  const downloads = page.getByRole('dialog', { name: 'Store', exact: true }).locator('dl > div').filter({ hasText: 'Downloads' }).locator('dd');
  await expect(downloads).toBeVisible();
  await expect(downloads).toHaveText('1');
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(f.row.getByRole('button', { name: 'Play now', exact: true })).toBeVisible();
  await expect.poll(f.count).toBe(2);
  await expect(downloads).toHaveText('1');
  expect(f.forbidden).toEqual([]);
  await info.attach('phone-store', { body: await page.screenshot(), contentType: 'image/png' });
});


test('canceling the metadata refresh leaves no completion report', async ({ page }) => {
  const f = await setup(page, { staleUrl: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.context().route('**/store.json', async route => { await held; await route.abort('failed').catch(() => {}); });
  const asked = page.waitForRequest(request => new globalThis.URL(request.url()).pathname === '/store.json');
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await asked;
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); release();
  // A cancel is not a failure: the row offers Download again.
  await expect(page.getByRole('dialog', { name: 'Store', exact: true }).getByRole('status')).toHaveText('Browser Test Pack Download canceled.');
  await expect(f.row.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  await expect(f.row.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  expect(f.calls.map(c => c.url)).toEqual(['issueDownloadReceipt']);
  expect(await queue(page)).toEqual([]); expect(await f.count()).toBe(1); expect(f.forbidden).toEqual([]);
});


test('unavailable report storage does not block saving or playing and sends no untracked completion', async ({ page }) => {
  await page.addInitScript(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Reports unavailable', 'QuotaExceededError');
      return set.call(this, name, value);
    };
  }, KEY);
  const f = await setup(page);
  await f.row.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(f.row.getByRole('button', { name: 'Play now', exact: true })).toBeVisible();
  await expectSavedPackCount(page, 1);
  await f.row.getByRole('button', { name: 'Play now', exact: true }).click(); await expectPads(page);
  expect(f.calls.map(c => c.url)).toEqual(['issueDownloadReceipt']);
  expect(await f.count()).toBe(1); expect(f.forbidden).toEqual([]);
});
