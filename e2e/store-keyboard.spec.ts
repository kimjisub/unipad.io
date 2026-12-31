import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, expectPads, stateTimeout } from './browser';
import { connectStore, startEachPageOnSocket } from './database';
import { markFirstPlayDone, seedSavedPacks } from './saved-packs';

// The Firefox project turns the content sandbox off for its sound tests. That Firefox drops real mouse
// presses at some places in the window, even on a page with two plain buttons. Nothing here listens to
// sound, so these tests press in Firefox as people run it.
test.use({
  launchOptions: [async ({ browserName, launchOptions }, run) => {
    if (browserName !== 'firefox') return run(launchOptions);
    const env = { ...(launchOptions.env ?? process.env) };
    delete env.MOZ_DISABLE_CONTENT_SANDBOX;
    await run({ ...launchOptions, env, firefoxUserPrefs: { ...launchOptions.firefoxUserPrefs, 'media.cubeb.sandbox': true } });
  }, { scope: 'worker' }],
});

// The store sorts by download count, most first.
const PACKS = ['First', 'Second', 'Third'].map((title, i) => ({
  code: `keyboard-${i}`,
  title,
  producerName: 'Browser Test',
  isAutoPlay: false,
  isLED: i === 1,
  downloadCount: 30 - i * 10,
  url: `https://unipad-browser-test.invalid/keyboard-${i}.zip`,
}));
const [first, second, third] = PACKS.map((pack) => pack.title);

const store = (page: Page) => page.getByRole('dialog');
const search = (page: Page) => store(page).getByRole('textbox');

async function openStore(page: Page, context: BrowserContext, touch = false, keyboard = false, packs = PACKS) {
  const database = await connectStore(context, packs.length, Object.fromEntries(packs.map((pack) => [pack.code, pack])));
  await markFirstPlayDone(page);
  await database.publish(packs.length);
  const opener = page.getByRole('button', { name: 'Get a pack', exact: true });
  if (keyboard) {
    await opener.focus();
    await page.keyboard.press('Enter');
  } else await opener.click();
  await expect(store(page).getByRole('option')).toHaveCount(packs.length, { timeout: stateTimeout });
  await expect(touch ? store(page) : search(page)).toBeFocused({ timeout: stateTimeout });
}

/** Records every pack download the store starts; each one fails at once, so none blocks the next. */
async function recordDownloads(page: Page) {
  const urls: string[] = [];
  await page.route((url) => url.hostname === 'unipad-browser-test.invalid', (route) => {
    urls.push(route.request().url());
    return route.fulfill({ status: 404, body: 'Not Found' });
  });
  return urls;
}

const KEY_CODES: Record<string, number> = { Enter: 13, ArrowDown: 40, ArrowRight: 39 };

/**
 * Sends the keydown an input method sends with the key that finishes or moves inside a composed
 * syllable, carrying one of its two marks: `isComposing` (Chrome, Firefox) or only the legacy key
 * code 229 (Safari, which sends that Enter after the composition has ended).
 */
async function pressComposingKey(page: Page, key: string, mark: 'isComposing' | 'keyCode229') {
  await search(page).evaluate((input, { key, keyCode }) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: keyCode !== 229 });
    Object.defineProperty(event, 'keyCode', { get: () => keyCode });
    input.dispatchEvent(event);
  }, { key, keyCode: mark === 'keyCode229' ? 229 : KEY_CODES[key] });
}

async function expectSelected(page: Page, title: string) {
  const selected = store(page).getByRole('listbox').locator('[aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAccessibleName(`${title} by Browser Test`);
}

// Narrow screens list the packs one under another; wide ones lay them out in a grid, where the packs
// here share one row and left and right step through them.
for (const { layout, viewport, next, previous } of [
  { layout: 'list', viewport: { width: 900, height: 800 }, next: 'ArrowDown', previous: 'ArrowUp' },
  { layout: 'grid', viewport: { width: 1280, height: 800 }, next: 'ArrowRight', previous: 'ArrowLeft' },
]) test.describe(`one pack at a time in the ${layout}`, () => {
  test.use({ viewport });

  test('arrows move the store selection one pack at a time and wrap at the ends', async ({ page, context }, testInfo) => {
    await openStore(page, context);

    // Arrows typed in the search field move the selection.
    await search(page).click();
    await expectSelected(page, first);
    await page.keyboard.press(previous);
    await expectSelected(page, third);
    await page.keyboard.press(next);
    await expectSelected(page, first);
    await page.keyboard.press(next);
    await expectSelected(page, second);
    await expect(search(page)).toBeFocused();

    // Home and End stay with the text caret in the search field.
    await page.keyboard.press('End');
    await expectSelected(page, second);
    await page.keyboard.press('Home');
    await expectSelected(page, second);

    // With the search field left, the arrows still move the selection.
    await page.keyboard.press('Escape');
    await expect(search(page)).not.toBeFocused();
    await expect(store(page)).toBeVisible();
    await page.keyboard.press(next);
    await expectSelected(page, third);
    await page.keyboard.press(next);
    await expectSelected(page, first);
    await page.keyboard.press(previous);
    await expectSelected(page, third);
    await page.keyboard.press(previous);
    await expectSelected(page, second);

    await expect(store(page).getByRole('heading', { level: 3 })).toHaveText(second);
    const screenshot = await page.screenshot({ path: testInfo.outputPath('store-arrow-selection.png'), animations: 'disabled' });
    await testInfo.attach('store-arrow-selection', { body: screenshot, contentType: 'image/png' });
  });

  test('Enter that finishes a composed Hangul syllable in the search field does not download', async ({ page, context }) => {
    const downloads = await recordDownloads(page);
    await openStore(page, context);
    await search(page).click();
    await expectSelected(page, first);

    await pressComposingKey(page, 'Enter', 'isComposing');
    await pressComposingKey(page, 'Enter', 'keyCode229');
    // Once a plain arrow has moved the selection, any download those keys started shows its Cancel or Retry button.
    await page.keyboard.press(next);
    await expectSelected(page, second);
    await expect(store(page).getByRole('button', { name: /^(Cancel|Retry)$/ })).toHaveCount(0);

    // Enter once the syllable is done still downloads the selected pack.
    await page.keyboard.press('Enter');
    await expect.poll(() => downloads).toEqual([PACKS[1].url]);
  });

  test('arrows inside a composed Hangul syllable in the search field do not move the selection', async ({ page, context }) => {
    await openStore(page, context);
    await search(page).click();
    await expectSelected(page, first);

    await pressComposingKey(page, next, 'isComposing');
    await pressComposingKey(page, next, 'keyCode229');
    // A plain arrow after them moves one step from where the selection started.
    await page.keyboard.press(next);
    await expectSelected(page, second);
  });

  test('Enter after a mouse press on the YouTube button downloads the pack picked afterwards', async ({ page, context }) => {
    await page.addInitScript(() => {
      const opened: string[] = [];
      Object.assign(window, { openedUrls: opened });
      window.open = (url) => {
        opened.push(String(url));
        return null;
      };
    });
    const downloads = await recordDownloads(page);
    await openStore(page, context);

    // Chrome leaves focus on a pressed button even though Tab never reaches this one.
    await store(page).getByRole('button', { name: 'YouTube', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { openedUrls: string[] }).openedUrls.length)).toBe(1);
    await page.keyboard.press(next);
    await expectSelected(page, second);

    await page.keyboard.press('Enter');
    await expect.poll(() => downloads).toEqual([PACKS[1].url]);
    await expectSelected(page, second);
    expect(await page.evaluate(() => (window as unknown as { openedUrls: string[] }).openedUrls.length)).toBe(1);
  });

  test('the details panel shows the selected pack after fast arrow presses', async ({ page, context }) => {
    // Thirty rounds of key presses, each followed by a check of the panel.
    test.setTimeout(60_000);
    await openStore(page, context);
    await search(page).click();

    for (let round = 0; round < 30; round++) {
      for (let press = 0; press < 3 + (round % 7); press++) await page.keyboard.press(round % 2 ? previous : next);
      const selected = await store(page).getByRole('listbox').locator('[aria-selected="true"]').getAttribute('aria-label');
      await expect(store(page).getByRole('heading', { level: 3 }), `round ${round}`).toHaveText(selected!.replace(' by Browser Test', ''));
    }
  });
});

test('in the grid up and down move one visual row, and the selected pack stays in view', async ({ page, context }, testInfo) => {
  const packs = Array.from({ length: 23 }, (_, i) => ({ ...PACKS[0], code: `grid-${i}`, title: `Grid ${i}`, downloadCount: 100 - i }));
  await openStore(page, context, false, false, packs);
  await expect(store(page).getByRole('option').last()).toHaveCSS('transform', 'none');
  const tops = await store(page).getByRole('option').evaluateAll(options => options.map(option => (option as HTMLElement).offsetTop));
  const columns = tops.filter(top => top === tops[0]).length;
  expect(columns).toBeGreaterThan(2);
  const lastInColumn = (column: number) => Math.min(column + columns * (Math.ceil(packs.length / columns) - 1), packs.length - 1);

  await page.keyboard.press('ArrowRight');
  await expectSelected(page, 'Grid 1');
  await page.keyboard.press('ArrowDown');
  await expectSelected(page, `Grid ${1 + columns}`);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expectSelected(page, `Grid ${lastInColumn(1)}`);
  const selected = store(page).getByRole('listbox').locator('[aria-selected="true"]');
  await expect(selected).toBeInViewport({ ratio: 1 });
  await testInfo.attach('store-grid-last-row', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  await page.keyboard.press('ArrowDown');
  await expectSelected(page, 'Grid 1');
  await expect(selected).toBeInViewport({ ratio: 1 });

  // Typed text keeps left and right for its caret; up and down still move.
  await search(page).fill('Grid');
  await page.keyboard.press('ArrowLeft');
  await expectSelected(page, 'Grid 1');
  await page.keyboard.press('ArrowDown');
  await expectSelected(page, `Grid ${1 + columns}`);
});

test('Enter on a focused store button presses that button instead of downloading', async ({ page, context }, testInfo) => {
  const downloads = await recordDownloads(page);
  await openStore(page, context);
  await expectSelected(page, first);

  await store(page).getByRole('button', { name: 'LED', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(store(page).getByRole('option')).toHaveCount(1);
  await expect(store(page).getByRole('button', { name: 'LED', exact: true })).toBeFocused();
  expect(downloads).toEqual([]);
  await testInfo.attach('store-button-focus', { body: await page.screenshot(), contentType: 'image/png' });

  await store(page).getByRole('button', { name: 'Close', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(store(page)).toHaveCount(0);
  expect(downloads).toEqual([]);
});

/**
 * Chrome on macOS and Windows sends a Korean input method's Enter twice: once marked as composing,
 * then, after the composition has ended, as a plain Enter. Only the plain one acts, as Enter after
 * Latin text does, so finishing a syllable with Enter downloads the selected pack once.
 */
test('Chrome\'s plain Enter after a finished Hangul syllable downloads the selected pack once', async ({ page, context }) => {
  const downloads = await recordDownloads(page);
  await openStore(page, context);
  await search(page).click();
  await expectSelected(page, first);

  await search(page).evaluate((input) => {
    const keydown = (keyCode: number, isComposing: boolean) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing });
      Object.defineProperty(event, 'keyCode', { get: () => keyCode });
      input.dispatchEvent(event);
    };
    keydown(229, true);
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '\uC544' }));
    keydown(13, false);
  });
  await expect.poll(() => downloads).toEqual([PACKS[0].url]);
});

test.describe('touch store focus', () => {
  test.use({ hasTouch: true, viewport: { width: 740, height: 360 } });

  test('opening and reloading leaves search for an explicit tap', async ({ page, context }) => {
    await openStore(page, context, true);
    await expect(search(page)).not.toBeFocused();
    await store(page).getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(store(page).getByRole('option')).toHaveCount(PACKS.length, { timeout: stateTimeout });
    await expect(search(page)).not.toBeFocused();
    await search(page).click();
    await expect(search(page)).toBeFocused();
    await search(page).fill('Second');
    await expect(store(page).getByRole('option')).toHaveCount(1);
    await expect(store(page).getByRole('option')).toHaveAccessibleName(`${second} by Browser Test`);
    await expect(store(page).getByRole('heading', { level: 3 })).toHaveText(second);
  });

  /** Opens the store with no database connection and waits for its Retry. */
  async function openFailedStore(page: Page) {
    await markFirstPlayDone(page);
    await page.getByRole('button', { name: 'Get a pack', exact: true }).click();
    const retry = store(page).getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible({ timeout: 6500 });
    expect(await store(page).evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
    return retry;
  }

  async function expectListWithoutSearchFocus(page: Page) {
    await expect(store(page).getByRole('option')).toHaveCount(PACKS.length, { timeout: stateTimeout });
    await expect(search(page)).not.toBeFocused();
    expect(await store(page).evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
  }

  // The store keeps listening while it shows Retry, and the database reconnects on its own timer:
  // once connecting works, the list can come back before Retry is pressed. So Retry is pressed
  // while connecting still fails, and only then does connecting start to work; whichever answer
  // comes first, Retry's load or the live listing, the store shows the list.
  test('connection failure and retry never focus search', async ({ page, context }) => {
    const retry = await openFailedStore(page);
    await retry.click();
    await connectStore(context, PACKS.length, Object.fromEntries(PACKS.map(pack => [pack.code, pack])));
    await expectListWithoutSearchFocus(page);
  });

  test('connection failure recovering on its own never focuses search', async ({ page, context }) => {
    const retry = await openFailedStore(page);
    await connectStore(context, PACKS.length, Object.fromEntries(PACKS.map(pack => [pack.code, pack])));
    await expectListWithoutSearchFocus(page);
    await expect(retry).toHaveCount(0);
  });
});

test('store keeps Tab inside and returns focus to its keyboard opener', async ({ page, context }) => {
  await openStore(page, context, false, true);
  const opener = page.getByRole('button', { name: 'Get a pack', exact: true });
  const close = store(page).getByRole('button', { name: 'Close', exact: true });
  const reload = store(page).getByRole('button', { name: 'Reload', exact: true });
  await reload.focus();
  await page.keyboard.press('Shift+Tab');
  expect(await store(page).evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab');
  await expect(reload).toBeFocused();
  await opener.focus();
  expect(await store(page).evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
  await close.click();
  await expect(store(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
});


for (const locale of ['en', 'ko'] as const) for (const landscape of [true, false]) {
  test.describe(`touch failure recovery ${locale} ${landscape ? 'landscape' : 'portrait'}`, () => {
    test.use({ hasTouch: true, viewport: landscape ? { width: 740, height: 332 } : { width: 360, height: 740 } });
    const labels = locale === 'en'
      ? { install: 'Install', retry: 'Retry', close: 'Close', reason: 'Pack not found on server.', connection: "Couldn't connect" }
      : { install: '설치', retry: '다시 시도', close: '닫기', reason: '서버에서 팩을 찾을 수 없습니다.', connection: '연결할 수 없어요' };

    test('failed shared install with saved packs keeps the reason and retry in view before search', async ({ page, context }, info) => {
      test.slow();
      const pack = { ...PACKS[0], title: 'A long shared pack title that wraps across the narrow store details panel' };
      await startEachPageOnSocket(context);
      const database = await connectStore(context, 1, { [pack.code]: pack });
      await markFirstPlayDone(page);
      await database.publish(1);
      await seedSavedPacks(page, [{ id: 'saved-before-failure', title: 'Saved pack', producerName: 'Browser Test', addedAt: 1 }]);
      await recordDownloads(page);
      await page.goto(`/${locale}/play?code=${pack.code}`);
      await page.getByRole('alertdialog').getByRole('button', { name: labels.install, exact: true }).click();
      const row = store(page).locator(`[data-store-code="${pack.code}"]`);
      const reason = row.getByText(labels.reason, { exact: true });
      const retry = row.getByRole('button', { name: labels.retry, exact: true });
      await expect(reason).toBeInViewport({ ratio: 1, timeout: stateTimeout });
      await expect(retry).toBeInViewport({ ratio: 1 });
      await expect(search(page)).not.toBeFocused();
      await expect(page.locator('[role="alertdialog"]')).toHaveCount(0);
      await info.attach('failed-install-before-search', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
      await search(page).click();
      await expect(search(page)).toBeFocused();
      await search(page).fill('no matching title');
      await expect(store(page).getByRole('option')).toHaveCount(0);
    });

    test('store connection failure keeps retry in view before search', async ({ page }, info) => {
      await markFirstPlayDone(page, `/${locale}/play`);
      await page.getByRole('button', { name: locale === 'en' ? 'Get a pack' : '팩 받기', exact: true }).click();
      const retry = store(page).getByRole('button', { name: labels.retry, exact: true });
      await expect(retry).toBeInViewport({ ratio: 1, timeout: 6500 });
      await expect(store(page)).toBeFocused();
      await info.attach('connection-failed-before-search', { body: await page.screenshot(), contentType: 'image/png' });
    });
  });
}

/** Whether the page's Firebase installation finished registering (status 2) and was stored. */
function installationRegistered(page: Page) {
  return page.evaluate(() => new Promise<boolean>((resolve, reject) => {
    const request = indexedDB.open('firebase-installations-database');
    // Never create the database: the SDK would then skip creating its store.
    let missing = false;
    request.onupgradeneeded = () => { missing = true; request.transaction?.abort(); };
    request.onerror = () => (missing ? resolve(false) : reject(request.error));
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('firebase-installations-store')) { db.close(); resolve(false); return; }
      const read = db.transaction('firebase-installations-store').objectStore('firebase-installations-store').openCursor();
      read.onsuccess = () => { db.close(); resolve(read.result?.value?.registrationStatus === 2); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
}

// Hold the store reads until the test answers them. The shared-link lookup and the store list read
// the same path, and the database may send them in either order or only after it reconnects, so the
// test picks the order: it decides whether the store has loaded when the confirmation opens.
async function gatedStore(context: BrowserContext, pack: typeof PACKS[number]) {
  await context.route('**/firebaseremoteconfig.googleapis.com/**', route => route.fulfill({ json: { entries: {}, state: 'NO_CHANGE' } }));
  let open = false; const waiting: { a: string; socket: unknown; answer: () => void }[] = [];
  await context.routeWebSocket(/firebaseio\.com|firebasedatabase\.app/, socket => {
    // A closed connection's reads are sent again on the next one.
    socket.onClose(() => { for (const read of waiting.filter(read => read.socket === socket)) waiting.splice(waiting.indexOf(read), 1); });
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.t !== 'd') return;
      const { r, a, b } = message.d;
      const answer = () => {
        if (a === 'q' && (b.p === '/store' || b.p === '/storeCount')) {
          const d = b.p === '/store' ? { [pack.code]: pack } : 1;
          socket.send(JSON.stringify({ t: 'd', d: { a: 'd', b: { p: b.p, d } } }));
          socket.send(JSON.stringify({ t: 'd', d: { r, b: { s: 'ok', d: '' } } }));
          return;
        }
        socket.send(JSON.stringify({ t: 'd', d: { r, b: { s: 'ok', d: a === 'g' ? (b.p === '/store' ? { [pack.code]: pack } : 1) : '' } } }));
      };
      if (open || b?.p !== '/store') answer(); else waiting.push({ a, socket, answer });
    });
    socket.send(JSON.stringify({ t: 'c', d: { t: 'h', d: { ts: Date.now(), v: '5', h: new URL(socket.url()).hostname, s: 'browser-test-session' } } }));
  });
  let lookupAnswered = false;
  // The lookup starts before the store opens, so its read is the first one held.
  const lookup = () => (lookupAnswered ? -1 : waiting.findIndex(read => read.a === 'g'));
  return {
    lookupHeld: () => lookup() !== -1,
    listHeld: () => waiting.some(read => read.a === 'q'),
    answerLookup: () => {
      const index = lookup();
      if (index === -1) throw new Error('No shared-link lookup is waiting.');
      lookupAnswered = true;
      waiting.splice(index, 1)[0].answer();
    },
    /** Answers every other store read, now and later; a lookup not yet answered stays held. */
    answerList: () => {
      open = true;
      const index = lookup();
      const kept = index === -1 ? [] : waiting.splice(index, 1);
      for (const read of waiting.splice(0)) read.answer();
      waiting.push(...kept);
    },
  };
}


for (const touch of [false, true]) test.describe(`overlapping store confirmation touch=${touch}`, () => {
  test.use({ hasTouch: touch, viewport: { width: 1024, height: 768 } });
  for (const listFirst of [false, true]) test(listFirst
    ? 'a shared install confirmation over the loaded store returns focus to the control it covered'
    : 'a shared install confirmation owns focus and keys above the store', async ({ page, context, checkedPage }, info) => {
    // The shared list leaves out WebKit's lines for Firebase reads cut off by the setup's page loads.
    const { errors } = checkedPage;
    await startEachPageOnSocket(context);
    const gate = await gatedStore(context, PACKS[0]);
    await markFirstPlayDone(page);
    // The setup's first page left before its Firebase installation was stored. The next page then
    // waits up to 10 s for that registration before the database connects, past the 5 s the
    // shared-link lookup allows itself, so let this page store it first.
    await expect.poll(() => installationRegistered(page), { timeout: stateTimeout }).toBe(true);
    await recordDownloads(page);
    await page.goto(`/play?code=${PACKS[0].code}`);
    // The lookup has started, so the database sends its read before the store's own.
    await expect(page.getByText('Downloading shared pack...', { exact: true })).toBeVisible({ timeout: stateTimeout });
    const opener = page.getByRole('button', { name: 'Get a pack', exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(store(page)).toBeFocused();
    await expect.poll(() => gate.lookupHeld() && gate.listHeld(), { timeout: stateTimeout }).toBe(true);
    if (listFirst) {
      gate.answerList();
      await expect(search(page)).toBeVisible({ timeout: stateTimeout });
      gate.answerLookup();
    } else {
      gate.answerLookup();
    }
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible({ timeout: stateTimeout });
    if (!listFirst) gate.answerList();
    await info.attach('confirmation-over-store', { body: await page.screenshot(), contentType: 'image/png' });
    expect(errors).toEqual([]);
    await expect(confirm.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
    // The store has loaded under the confirmation by now. Neither it nor a stray focus may steal keys.
    await search(page).focus();
    await expect(confirm.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(confirm.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirm.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
    if (touch) await confirm.getByRole('button', { name: 'Install', exact: true }).tap();
    else await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(store(page)).toBeVisible();
    // Focus returns to what the confirmation covered: the store itself while it was still loading,
    // or the control the loaded store had selected, which is search only for a fine pointer.
    await expect(listFirst && !touch ? search(page) : store(page)).toBeFocused();
    await store(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(store(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(errors).toEqual([]);
  });
});

test.describe('touch device with a hardware keyboard', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });
  test('arrows and Enter download and retry the selected pack without closing the store', async ({ page, context }, info) => {
    const downloads = await recordDownloads(page);
    await openStore(page, context, true);
    await page.keyboard.press('ArrowRight');
    await expectSelected(page, second);
    await page.keyboard.press('Enter');
    await expect.poll(() => downloads).toEqual([PACKS[1].url]);
    await expect(store(page)).toBeVisible();
    const row = store(page).locator(`[data-store-code="${PACKS[1].code}"]`);
    await expect(row.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect.poll(() => downloads).toEqual([PACKS[1].url, PACKS[1].url]);
    await expect(store(page)).toBeVisible();
    await info.attach('touch-keyboard-after-enter', { body: await page.screenshot(), contentType: 'image/png' });
  });
  test('Enter plays the selected pack after it has downloaded', async ({ page, context }) => {
    await page.route((url) => url.hostname === 'unipad-browser-test.invalid', route => route.fulfill({ path: 'e2e/fixtures/basic.uni' }));
    await openStore(page, context, true);
    await page.keyboard.press('ArrowRight');
    await expectSelected(page, second);
    await page.keyboard.press('Enter');
    await expect(store(page).locator(`[data-store-code="${PACKS[1].code}"]`).getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: stateTimeout });
    await page.keyboard.press('Enter');
    await expectPads(page);
    await expect(store(page)).toHaveCount(0);
  });

});

for (const touch of [false, true]) test.describe(`store notices and search, touch=${touch}`, () => {
  test.use({ hasTouch: touch, viewport: touch ? { width: 740, height: 360 } : { width: 1280, height: 800 } });

  test('a downloaded notice is painted above the open store', async ({ page, context }, info) => {
    const pack = await readFile(resolve('e2e/fixtures/basic.uni'));
    await page.route(PACKS[0].url, route => route.fulfill({
      body: pack,
      headers: { 'content-type': 'application/zip', 'access-control-allow-origin': '*' },
    }));
    await openStore(page, context, touch);
    await store(page).getByRole('option', { name: `${first} by Browser Test` })
      .getByRole('button', { name: 'Download', exact: true }).click();
    const notice = page.getByText(`Downloaded: ${first}`, { exact: true });
    await expect(notice).toBeVisible();
    await expect.poll(() => notice.evaluate(element => {
      // Notices pass pointer input through. Temporarily enable hit testing to check paint order,
      // then restore the real behaviour even when the store covers the notice.
      const layer = element.closest<HTMLElement>('.fixed')!;
      const original = layer.style.pointerEvents;
      layer.style.pointerEvents = 'auto';
      try {
        const box = element.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return top === element || element.contains(top);
      } finally {
        layer.style.pointerEvents = original;
      }
    })).toBe(true);
    await expect(store(page)).toBeVisible();
    await info.attach('downloaded-notice-above-store', { body: await page.screenshot(), contentType: 'image/png' });
  });

  test('search keeps a typed slash and native modified search keys', async ({ page, context }, info) => {
    const packs = [{ ...PACKS[0], title: 'AC/DC' }, PACKS[1]];
    const database = await connectStore(context, packs.length, Object.fromEntries(packs.map(pack => [pack.code, pack])));
    await markFirstPlayDone(page);
    await database.publish(packs.length);
    await page.getByRole('button', { name: 'Get a pack', exact: true }).click();
    await expect(store(page).getByRole('option')).toHaveCount(packs.length, { timeout: stateTimeout });
    await search(page).click();
    await page.keyboard.type('AC/DC');
    await expect(search(page)).toHaveValue('AC/DC');
    await expect(store(page).getByRole('option')).toHaveCount(1);
    await expect(store(page).getByRole('option')).toHaveAccessibleName('AC/DC by Browser Test');
    for (const ctrlKey of [false, true]) {
      const prevented = await search(page).evaluate((input, ctrl) => {
        const event = new KeyboardEvent('keydown', { key: 'k', ctrlKey: ctrl, metaKey: !ctrl, bubbles: true, cancelable: true });
        input.dispatchEvent(event);
        return event.defaultPrevented;
      }, ctrlKey);
      expect(prevented, 'text entry retains native Ctrl/Cmd+K handling').toBe(false);
    }
    await info.attach('slash-search-result', { body: await page.screenshot(), contentType: 'image/png' });
    // Outside a text field, / is still a shortcut to the store search.
    await page.keyboard.press('Escape');
    await expect(store(page)).toBeFocused();
    await page.keyboard.press('/');
    await expect(search(page)).toBeFocused();
    await expect(search(page)).toHaveValue('');
  });
});
