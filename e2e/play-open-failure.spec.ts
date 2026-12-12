import type { Page } from '@playwright/test';
import { test, expect } from './browser';
import { seedSavedPacks } from './saved-packs';
import { withoutDynamicViewportUnits } from './dynamic-viewport';

const APP_SCRIPTS = '**/_next/static/**/*.js';

const locales = [
  { browserLocale: 'ko-KR', lang: 'ko', loading: '불러오는 중...', failed: '연주 화면을 열지 못했어요', retry: '다시 시도' },
  { browserLocale: 'en-US', lang: 'en', loading: 'Loading...', failed: "Couldn't open the player", retry: 'Retry' },
];

/** Records, from before the page's first byte, whether the failure state was ever shown. */
async function watchFailureState(page: Page) {
  await page.addInitScript(() => {
    const record = window as unknown as { failureShown?: boolean };
    record.failureShown = false;
    const check = () => {
      const failure = document.getElementById('play-open-failed');
      if (failure && !failure.hidden) record.failureShown = true;
    };
    new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  });
  return () => page.evaluate(() => (window as unknown as { failureShown?: boolean }).failureShown);
}

for (const l of locales) {
  test.describe(`${l.lang} player that cannot open`, () => {
    test.use({ locale: l.browserLocale });

    test('shows the failure state within 8 s when the app scripts fail to download, and Retry reloads', async ({ page, browserName }) => {
      await page.route(APP_SCRIPTS, route => route.abort());
      const started = Date.now();
      await page.goto('/play', { waitUntil: 'commit' });
      const failure = page.getByText(l.failed, { exact: true });
      await expect(failure).toBeVisible({ timeout: 8_000 });
      expect(Date.now() - started).toBeLessThan(8_000);
      await expect(page.getByText(l.loading, { exact: true })).toBeHidden();
      const retry = page.getByRole('button', { name: l.retry, exact: true });
      await expect(retry).toBeVisible();

      // Retry is the page's own reload, done by the page's head script alone.
      await page.unroute(APP_SCRIPTS);
      await page.evaluate(() => Object.assign(window, { beforeRetry: true }));
      await Promise.all([page.waitForEvent('framenavigated'), retry.click()]);
      await expect.poll(() => page.evaluate(() => [
        (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type,
        'beforeRetry' in window,
      ])).toEqual(['reload', false]);
      // Playwright's WebKit keeps the aborted chunk for later loads in the same tab (a reload
      // or another address there fails the same way; a new tab opens the player), so only
      // Chromium and Firefox show the player coming back.
      if (browserName === 'webkit') return;
      await expect(page.locator('#play-opening')).toHaveCount(0, { timeout: 20_000 });
      await expect(failure).toHaveCount(0);
    });

    test('shows the failure state when the app has not started 30 s after the page arrived', async ({ page }) => {
      await page.clock.install();
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route(APP_SCRIPTS, async route => { await held; await route.continue().catch(() => {}); });
      try {
        await page.goto('/play', { waitUntil: 'commit' });
        await expect(page.getByText(l.loading, { exact: true })).toBeVisible();
        await page.clock.runFor(29_000);
        await expect(page.getByText(l.loading, { exact: true })).toBeVisible();
        await page.clock.runFor(1_000);
        await expect(page.getByText(l.failed, { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: l.retry, exact: true })).toBeVisible();
      } finally {
        release();
      }
    });

    test('never shows the failure state while slow app scripts start the player', async ({ page }) => {
      const failureShown = await watchFailureState(page);
      await page.route(APP_SCRIPTS, async route => {
        await new Promise(resolve => setTimeout(resolve, 6_000));
        await route.continue().catch(() => {});
      });
      const started = Date.now();
      await page.goto('/play', { waitUntil: 'commit' });
      const loading = page.getByText(l.loading, { exact: true });
      await expect(loading).toBeVisible();
      await expect(loading).toBeHidden({ timeout: 30_000 });
      expect(Date.now() - started, 'the scripts were held').toBeGreaterThanOrEqual(6_000);
      await expect(page.locator('#play-opening')).toHaveCount(0);
      expect(await failureShown()).toBe(false);
    });

    test('never shows the failure state once the player has started, however long reading saved packs takes', async ({ page }) => {
      await page.goto('/play');
      await seedSavedPacks(page, [{ id: 'saved', title: 'Browser Test Pack', producerName: 'UniPad Tests', addedAt: 1 }]);
      const failureShown = await watchFailureState(page);
      // A write transaction over every pack store, kept open until released, holds the
      // player's first read of its saved packs, so it stays on "Loading..." after starting.
      await page.addInitScript(() => {
        let released = false;
        Object.assign(window, { releaseStorage: () => { released = true; } });
        const request = indexedDB.open('unipad');
        request.onsuccess = () => {
          const db = request.result;
          const names = [...db.objectStoreNames];
          const transaction = db.transaction(names, 'readwrite');
          const store = transaction.objectStore(names[0]);
          const spin = () => { if (!released) store.count().onsuccess = spin; };
          spin();
          transaction.oncomplete = () => db.close();
        };
      });
      await page.clock.install();
      await page.reload();
      const opening = page.locator('#play-opening');
      // The loading screen has been taken over by the app: React has hydrated it.
      await expect.poll(() => opening.evaluate(node => Object.keys(node).some(key => key.startsWith('__react')))).toBe(true);
      // Well past the 30 s limit while the saved packs are still being read.
      await page.clock.runFor(60_000);
      await expect(page.getByText(l.loading, { exact: true })).toBeVisible();
      expect(await failureShown()).toBe(false);
      await page.evaluate(() => (window as unknown as { releaseStorage: () => void }).releaseStorage());
      await expect(page.getByRole('option')).toHaveCount(1);
      await expect(page.getByText(l.failed, { exact: true })).toHaveCount(0);
      expect(await failureShown()).toBe(false);
    });
  });
}

test.describe('player that cannot open, in a browser without dynamic viewport units', () => {
  test.use({ locale: 'ko-KR', viewport: { width: 390, height: 844 } });

  test('keeps the failure state in the middle of the screen', async ({ page }, info) => {
    // Only the head script runs here, so the page never sets a fallback height: the frame has to
    // fall back to the window's height by itself, or the state sits at the top of the screen.
    const rewritten = await withoutDynamicViewportUnits(page);
    await page.route(APP_SCRIPTS, route => route.abort());
    await page.goto('/play', { waitUntil: 'commit' });
    const failure = page.locator('#play-open-failed');
    await expect(page.getByText(locales[0].failed, { exact: true })).toBeVisible({ timeout: 8_000 });
    try {
      expect(rewritten(), 'style sheets carried dvh values to remove').toBeGreaterThan(0);
      const box = await failure.boundingBox();
      expect(box).not.toBeNull();
      const middle = box!.y + box!.height / 2;
      expect(Math.abs(middle - 844 / 2), `failure state middle at ${middle}px`).toBeLessThan(2);
      expect(Math.abs(box!.x + box!.width / 2 - 390 / 2)).toBeLessThan(2);
    } finally {
      await info.attach('player-open-failed-without-dvh', { body: await page.screenshot(), contentType: 'image/png' });
    }
  });
});

test.describe('player page left while its app scripts download', () => {
  test.use({ locale: 'ko-KR' });

  /**
   * Opens the player with its app scripts held, then leaves with `leave` while they are still downloading. The
   * next page is held for `nextPageMs`, so the page being left stays on screen meanwhile. Returns what the page
   * being left did: how many app scripts failed on it and whether it showed the failure state.
   */
  async function leaveWhileScriptsDownload(page: Page, leave: (page: Page) => Promise<unknown>, nextPageMs: number, { announceLeave = true, nextScriptsMs = 0 } = {}) {
    const record = { scriptErrors: 0, failureShown: false };
    await page.exposeBinding('reportLeftPage', (_source, what: string) => {
      if (what === 'script error') record.scriptErrors++;
      else record.failureShown = true;
    });
    await page.addInitScript(announce => {
      const report = (window as unknown as { reportLeftPage: (what: string) => void }).reportLeftPage;
      if (!announce) {
        // iPhone Safari sends the page nothing before it leaves: this listener comes before the page's own.
        const silence = (event: Event) => event.stopImmediatePropagation();
        addEventListener('beforeunload', silence);
        (window as unknown as { navigation?: EventTarget }).navigation?.addEventListener('navigate', silence);
      }
      addEventListener('error', event => {
        const target = event.target as HTMLScriptElement | null;
        if (target?.tagName === 'SCRIPT' && target.src.includes('/_next/static/')) report('script error');
      }, true);
      let told = false;
      new MutationObserver(() => {
        const failure = document.getElementById('play-open-failed');
        if (failure && !failure.hidden && !told) { told = true; report('failure shown'); }
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
    }, announceLeave);
    let leaving = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(APP_SCRIPTS, async route => {
      await held;
      // Model slow delivery after the new document has replaced the old one.
      if (nextScriptsMs) await new Promise(resolve => setTimeout(resolve, nextScriptsMs));
      await route.continue().catch(() => {});
    });
    await page.route(url => url.pathname === '/play' || url.pathname === '/docs', async route => {
      if (leaving && route.request().isNavigationRequest()) await new Promise(resolve => setTimeout(resolve, nextPageMs));
      await route.continue().catch(() => {});
    });
    try {
      await page.goto('/play', { waitUntil: 'commit' });
      await expect(page.getByText(locales[0].loading, { exact: true })).toBeVisible();
      leaving = true;
      const started = Date.now();
      await leave(page);
      if (new URL(page.url()).pathname === '/play') {
        // Keep the new document's scripts held until its transient loading state is observed.
        await expect(page.getByText(locales[0].loading, { exact: true })).toBeVisible();
      }
      expect(Date.now() - started, 'the next page was held').toBeGreaterThanOrEqual(nextPageMs);
    } finally {
      release();
    }
    // Releasing the routes only allows delivery to begin. Let the document finish
    // loading its scripts before checking the app's subsequent ready state.
    await page.waitForLoadState('load');
    await expect(page.locator('#play-opening')).toHaveCount(0);
    return record;
  }

  for (const nextScriptsMs of [0, 6_000]) {
    test(`a reload never shows the failure state while the next page takes long (scripts delayed ${nextScriptsMs} ms)`, async ({ page, browserName }) => {
      // Longer than the moment WebKit holds a failed script for: here the browser announced the leave.
      const left = await leaveWhileScriptsDownload(page, p => p.reload({ waitUntil: 'commit' }), 8_000, { nextScriptsMs });
      // Chromium keeps the page's downloads until the next page replaces it; WebKit and Firefox stop them.
      if (browserName !== 'chromium') expect(left.scriptErrors, 'the leave stopped the app scripts').toBeGreaterThan(0);
      expect(left.failureShown).toBe(false);
      await expect(page.getByText(locales[0].loading, { exact: true })).toHaveCount(0);
    });
  }

  test('a typed address never shows the failure state when the browser announces nothing, as on iPhone', async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit', 'only WebKit stops the downloads of a page that announced no leave');
    const left = await leaveWhileScriptsDownload(page, p => p.goto('/docs', { waitUntil: 'commit' }), 3_000, { announceLeave: false });
    expect(left.scriptErrors, 'the leave stopped the app scripts').toBeGreaterThan(0);
    expect(left.failureShown).toBe(false);
    await expect(page).toHaveURL(/\/docs$/);
  });
});
