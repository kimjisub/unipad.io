import { readFileSync } from 'node:fs';
import { toastDurationMs } from '../src/components/play/toastDuration';
import { type BrowserContext, type Page } from '@playwright/test';
import { undecodablePack } from './basic-pack';
import { test, expect, expectPads } from './browser';
import { recordStoreTransitions } from './store-transition-probe';
import { corruptSoundArchive } from '../src/lib/unipack/corruptArchive.testUtils.mjs';
import { markFirstPlayDone, seedSavedPacks, storedPackRecords } from './saved-packs';
import { expectReceivedStoreCount, forgetStoreCount } from './database';
import { expectClosingConfirmationReleasesPointer, expectConfirmationKeyboard, holdConfirmationExits, observeConfirmationKeys, waitForConfirmationEntrance } from './confirm-dialog';
import { attachSharedLinkState, expectSharedLinkReady, expectSharedLinkRestored, observeSharedLink, sharedLinkState, type SharedLinkProbe } from './shared-link-probe';

test.beforeEach(async ({ page }) => observeSharedLink(page));
test.afterEach(async ({ page }, info) => attachSharedLinkState(page, info));

// Store metadata supplies the direct file address; no request-counting redirect is used.
const STORE_PACK_DOWNLOAD = 'https://unipack.unipad.io/store/browser-pack.zip';

test('shared install confirmation contains keyboard focus and restores its opener', async ({ page, context }, info) => {
  await observeConfirmationKeys(page);
  await connectStore(context);
  await openNewSharedLink(page);
  const dialog = page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true });
  // This confirmation opens from navigation, so its previous focus is the document body.
  await expectConfirmationKeyboard(page, dialog, info);
  await expect(page.locator('body')).toBeFocused();
  await expect(page.locator('[data-pad]')).toHaveCount(0);
  expect(await storedPackRecords(page)).toEqual([]);
});

test('a closed shared install releases the covered deletion even when its fade-out is held', async ({ page, context }, info) => {
  const { deletion, lowerCancel } = await openOverlappingConfirmations(page, context, { holdExits: true });
  await page.keyboard.press('Escape');
  await expectClosingConfirmationReleasesPointer(page, 'Install “Browser Test Pack”', lowerCancel, info);
  await expect(deletion).toHaveCount(0);
  expect((await storedPackRecords(page)).map(pack => pack.id)).toEqual(['saved-before-link']);
});

test('a fresh click on a visible stalled install never deletes the saved pack underneath', async ({ page, context }, info) => {
  // Two page loads, a quiet window past the 500 ms closing pointer guard and two click phases:
  // about 10 s alone, and over 30 s on a busy machine while other store tests run beside it.
  test.slow();
  await page.addInitScript(() => {
    const clicks: { trusted: boolean; detail: number; button: string | null; closedLayer: boolean }[] = [];
    Object.assign(window, { freshInstallClicks: clicks });
    window.addEventListener('click', event => clicks.push({
      trusted: event.isTrusted, detail: event.detail,
      button: (event.target as Element).closest('button')?.textContent ?? null,
      closedLayer: (event.target as Element).closest('[aria-hidden="true"]') !== null,
    }), true);
  });
  const { deletion, installation } = await openOverlappingConfirmations(page, context, { holdExits: true, visibleExit: true });
  await expect(installation).toHaveCSS('transform', 'none');
  await page.keyboard.press('Escape');
  await expect(installation).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'heldConfirmationExits'))).toBeGreaterThan(0);
  await page.waitForTimeout(750);
  const before = await page.evaluate(() => {
    const installation = document.querySelector('[role="alertdialog"][aria-label="Install “Browser Test Pack”"]')!;
    const deletion = document.querySelector('[role="alertdialog"][aria-label="Confirm deletion"]')!;
    const button = (dialog: Element, label: string) => Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === label)!;
    const install = button(installation, 'Install').getBoundingClientRect();
    const remove = button(deletion, 'Delete').getBoundingClientRect();
    const overlap = { left: Math.max(install.left, remove.left), right: Math.min(install.right, remove.right),
      top: Math.max(install.top, remove.top), bottom: Math.min(install.bottom, remove.bottom) };
    const shown = [installation.getBoundingClientRect(), deletion.getBoundingClientRect()];
    const x = Math.min(...shown.map(rect => rect.left)), y = Math.min(...shown.map(rect => rect.top));
    const dialogs = { x, y, width: Math.max(...shown.map(rect => rect.right)) - x, height: Math.max(...shown.map(rect => rect.bottom)) - y };
    const point = { x: (overlap.left + overlap.right) / 2, y: (overlap.top + overlap.bottom) / 2 };
    const layer = installation.parentElement!;
    const hit = document.elementFromPoint(point.x, point.y);
    (Reflect.get(window, 'freshInstallClicks') as unknown[]).length = 0;
    return { overlap, point, dialogs, opacity: getComputedStyle(layer).opacity, pointerEvents: getComputedStyle(layer).pointerEvents,
      hit: hit?.outerHTML.slice(0, 400), held: Reflect.get(window, 'heldConfirmationExits') };
  });
  expect(before.overlap.right).toBeGreaterThan(before.overlap.left);
  expect(before.overlap.bottom).toBeGreaterThan(before.overlap.top);
  expect(Number(before.opacity)).toBeGreaterThan(0);
  expect(before.held).toBeGreaterThan(0);
  await info.attach('visible-install-before-click', { body: JSON.stringify(before), contentType: 'application/json' });
  // Only the two dialogs: a full-page capture costs about a second more on a busy machine.
  await info.attach('visible-install-before-screen', { body: await page.screenshot({ clip: before.dialogs }), contentType: 'image/png' });
  await page.mouse.click(before.point.x, before.point.y);
  const clicks = await page.evaluate(() => Reflect.get(window, 'freshInstallClicks') as { trusted: boolean; detail: number; button: string | null; closedLayer: boolean }[]);
  // If the wrong button fired, wait for its deletion to settle so the failure records actual data loss.
  if (clicks.some(click => click.button === 'Delete')) await expect.poll(async () => (await storedPackRecords(page)).length).toBe(0);
  const saved = await storedPackRecords(page);
  // A failing assertion below gets the automatic failure screenshot of this same screen.
  await info.attach('visible-install-after-click', { body: JSON.stringify({ clicks, savedIds: saved.map(pack => pack.id) }), contentType: 'application/json' });
  expect(saved.map(pack => pack.id)).toEqual(['saved-before-link']);
  expect(clicks).toEqual([{ trusted: true, detail: 1, button: null, closedLayer: true }]);
  await expect(deletion).toBeVisible();

  // The first click was swallowed, not a new sequence in the deletion. Let the same native exit
  // become transparent, then send only the second press at the same overlapping Install/Delete point.
  const closedLayer = page.locator('[role="alertdialog"][aria-label="Install “Browser Test Pack”"]').locator('..');
  await closedLayer.evaluate(layer => {
    for (const animation of layer.getAnimations()) {
      (animation.effect as KeyframeEffect).setKeyframes([{ opacity: 0 }, { opacity: 0 }]);
    }
  });
  await expect(closedLayer).toHaveCSS('opacity', '0');
  await expect(closedLayer).toHaveCSS('pointer-events', 'none');
  const secondHit = await page.evaluate(point => document.elementFromPoint(point.x, point.y)?.closest('button')?.textContent, before.point);
  await info.attach('visible-install-second-target', { body: JSON.stringify({ point: before.point, button: secondHit }), contentType: 'application/json' });
  expect(secondHit, 'the second press actually reaches Delete, beyond the closing layer').toBe('Delete');
  await page.mouse.move(before.point.x, before.point.y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  // Keep actual data loss in the failing baseline result, after its storage transaction settles.
  if (await deletion.count() === 0) await expect.poll(async () => (await storedPackRecords(page)).length).toBe(0);
  const afterSecond = {
    clicks: await page.evaluate(() => Reflect.get(window, 'freshInstallClicks')),
    savedIds: (await storedPackRecords(page)).map(pack => pack.id),
  };
  await info.attach('visible-install-after-second-click', { body: JSON.stringify(afterSecond), contentType: 'application/json' });
  expect(afterSecond.clicks).toEqual([
    { trusted: true, detail: 1, button: null, closedLayer: true },
    { trusted: true, detail: 2, button: 'Delete', closedLayer: false },
  ]);
  expect(afterSecond.savedIds).toEqual(['saved-before-link']);
  await expect(deletion).toBeVisible();
  // A fresh click delivered to the open dialog can still cancel it.
  await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(deletion).toHaveCount(0);
});

for (const answer of ['Enter', 'Escape']) test(`overlapping confirmations give only the shared install dialog ${answer}`, async ({ page, context }, info) => {
  // A closed confirmation must hand over keys even while its fade-out cannot finish.
  const { opener, deletion, lowerCancel, installation } = await openOverlappingConfirmations(page, context, { holdExits: answer === 'Escape', focusLowerCancel: true });
  await info.attach('overlapping-confirmations', { body: await page.screenshot(), contentType: 'image/png' });
  await expect(installation.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
  for (const key of ['Tab', 'Shift+Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await installation.evaluate(element => element.contains(document.activeElement)), `${key} stays in the upper dialog`).toBe(true);
  }
  await page.keyboard.press(answer);
  if (answer === 'Enter') {
    await expectPads(page);
    await expect.poll(async () => (await storedPackRecords(page)).length).toBe(2);
  } else {
    // Hold the install dialog's fade-out, which starts a frame after the answer.
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'heldConfirmationExits')), {
      message: 'no fade-out was held: holdConfirmationExits only sees exits run through Element.animate',
    }).toBeGreaterThan(0);
    await expect(page.locator('[role="alertdialog"][aria-label="Install “Browser Test Pack”"]')).toHaveCount(1);
    // While its exit is still mounted, Enter must reach the deletion's Cancel, not the closed dialog.
    await expect(installation).toHaveCount(0);
    await expect(lowerCancel).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(deletion).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(page.getByRole('option')).toHaveCount(1);
    expect(await storedPackRecords(page)).toHaveLength(1);
  }
  expect((await storedPackRecords(page)).some(pack => pack.id === 'saved-before-link')).toBe(true);
  await info.attach('overlapping-after-answer', { body: await page.screenshot(), contentType: 'image/png' });
});

// The deletion opens on Delete, under where the install dialog's buttons are painted.
for (const holdExits of [false, true]) for (const answer of ['Enter Enter', 'double click Install', 'double click Cancel']) test(`a second press meant for the shared install dialog never answers the deletion under it: ${answer}, held exit=${holdExits}`, async ({ page, context }, info) => {
  const { deletion, lowerCancel, installation } = await openOverlappingConfirmations(page, context, { holdExits });
  const install = installation.getByRole('button', { name: 'Install', exact: true });
  await expect(install).toBeFocused();
  if (answer === 'Enter Enter') {
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
  } else {
    await (answer.endsWith('Install') ? install : installation.getByRole('button', { name: 'Cancel', exact: true })).dblclick();
  }
  await expect(installation).toHaveCount(0);
  if (answer === 'double click Cancel') {
    // The second click falls on the closing dialog, so the deletion still waits for its own answer.
    await expect(deletion).toBeVisible();
    await expect(lowerCancel).toBeFocused();
    await expect(page.getByRole('option')).toHaveCount(1);
  } else {
    await expectPads(page);
    await expect.poll(async () => (await storedPackRecords(page)).length).toBe(2);
  }
  await info.attach('after-second-press', { body: await page.screenshot(), contentType: 'image/png' });
  expect((await storedPackRecords(page)).map(pack => pack.id)).toContain('saved-before-link');
});

for (const holdExits of [false, true]) test(`a slow second click after the closing pointer guard never answers the covered deletion: held exit=${holdExits}`, async ({ page, context }, info) => {
  await page.addInitScript(() => {
    const clicks: { time: number; detail: number; trusted: boolean; button: string | null }[] = [];
    Object.assign(window, { slowConfirmationClicks: clicks });
    window.addEventListener('click', event => clicks.push({
      time: performance.now(), detail: event.detail, trusted: event.isTrusted,
      button: (event.target as Element).closest('button')?.textContent ?? null,
    }), true);
  });
  const { deletion, lowerCancel, installation } = await openOverlappingConfirmations(page, context, { holdExits });
  await page.evaluate(() => { (Reflect.get(window, 'slowConfirmationClicks') as unknown[]).length = 0; });
  await installation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(installation).toHaveCount(0);
  await page.waitForTimeout(600);
  if (holdExits) {
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'heldConfirmationExits')), {
      message: 'the native confirmation fade-out must actually be held',
    }).toBeGreaterThan(0);
    const layer = page.locator('[role="alertdialog"][aria-label="Install “Browser Test Pack”"]').locator('..');
    await expect(layer).toHaveCSS('opacity', '0');
    await expect(layer).toHaveCSS('pointer-events', 'none');
  } else {
    await expect(page.locator('[role="alertdialog"][aria-label="Install “Browser Test Pack”"]')).toHaveCount(0);
  }
  const target = await deletion.getByRole('button', { name: 'Delete', exact: true }).evaluate(button => {
    const rect = button.getBoundingClientRect();
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    return { point, targetHit: button.contains(document.elementFromPoint(point.x, point.y)) };
  });
  await info.attach('slow-second-click-target', { body: JSON.stringify(target), contentType: 'application/json' });
  expect(target.targetHit, 'the second click reaches the uncovered Delete button').toBe(true);
  await page.mouse.move(target.point.x, target.point.y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  const clicks = await page.evaluate(() => Reflect.get(window, 'slowConfirmationClicks') as { time: number; detail: number; trusted: boolean; button: string | null }[]);
  await info.attach('slow-confirmation-clicks', { body: JSON.stringify(clicks), contentType: 'application/json' });
  expect(clicks.map(click => ({ detail: click.detail, trusted: click.trusted, button: click.button }))).toEqual([
    { detail: 1, trusted: true, button: 'Cancel' },
    { detail: 2, trusted: true, button: 'Delete' },
  ]);
  expect(clicks[1].time - clicks[0].time).toBeGreaterThanOrEqual(500);
  await expect(deletion).toBeVisible();
  await expect(lowerCancel).toBeFocused();
  expect((await storedPackRecords(page)).map(pack => pack.id)).toEqual(['saved-before-link']);
  // The next independent click reaches the uncovered dialog normally.
  await lowerCancel.click();
  await expect(deletion).toHaveCount(0);
});

for (const answer of ['Enter', 'Escape']) test(`connection help and shared confirmation share focus and visible order on ${answer}`, async ({ page, context, checkedPage }, info) => {
  const database = await connectStore(context);
  await page.exposeFunction('releaseMixedDialogLookup', () => database.releaseReplies());
  await context.route(STORE_PACK_DOWNLOAD, route => route.fulfill({ body: readFileSync('e2e/fixtures/basic.uni'), contentType: 'application/octet-stream' }));
  await verifyDatabase(page);
  await seedSavedPacks(page, [{ id: 'saved-before-link', title: 'Saved before link', producerName: 'Tests', addedAt: 1 }], { infoOnly: true });
  database.holdReplies();
  // Act on each rendered setup button in the document, without a browser round trip between
  // renders. The real five-second lookup clock still runs; no app state or timers are replaced.
  await page.addInitScript(() => {
    Object.assign(window, { mixedDialogsReady: new Promise<void>(resolve => {
      let step = 0;
      const observer = new MutationObserver(advance);
      observer.observe(document, { childList: true, subtree: true });
      const lookupStarted = () => queueMicrotask(advance);
      window.addEventListener('shared-link-lookup-started', lookupStarted);
      function advance() {
        if (step === 5) return;
        const lookup = Reflect.get(window, 'sharedLinkProbe') as SharedLinkProbe;
        if (step === 0) {
          if (!lookup?.requests.length) return;
          const row = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(row => row.textContent?.includes('Saved before link'));
          if (!row) return;
          step++;
          lookup.events.push({ name: 'open-saved-pack', at: performance.now() });
          row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        } else if (step === 1) {
          const directSettings = document.querySelector<HTMLButtonElement>('button[aria-label="Launchpad Settings"]');
          if (directSettings) {
            step = 3;
            directSettings.click();
            return;
          }
          const menu = document.querySelector<HTMLButtonElement>('button[aria-label="Open menu"]');
          if (!menu) return;
          step++;
          menu.click();
        } else if (step === 2) {
          const settings = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="Menu"] button')).find(button => button.textContent?.startsWith('Launchpad Settings'));
          if (!settings) return;
          step++;
          settings.click();
        } else if (step === 3) {
          const help = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="Launchpad Settings"] button')).find(button => button.textContent === 'Connection and light help');
          if (!help) return;
          step++;
          help.click();
        } else {
          const close = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Close help');
          const region = close?.closest('[role="dialog"]')?.querySelector<HTMLElement>('[role="region"]');
          if (!region) return;
          step = 5;
          lookup.events.push({ name: 'help-ready', at: performance.now() });
          region.focus();
          observer.disconnect();
          window.removeEventListener('shared-link-lookup-started', lookupStarted);
          // Return the held network response at this render, before another driver round trip.
          lookup.events.push({ name: 'release-held-response', at: performance.now() });
          void (Reflect.get(window, 'releaseMixedDialogLookup') as () => Promise<void>)().then(resolve);
        }
      }
      advance();
    }) });
  });
  await page.goto('/play?code=browser-pack');
  await page.evaluate(() => Reflect.get(window, 'mixedDialogsReady') as Promise<void>);
  await expectSharedLinkReady(page);
  const help = page.getByRole('dialog', { name: 'Connection and light help', exact: true });
  const previous = help.getByRole('region');
  const confirmation = page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true });
  await expect(confirmation).toBeVisible();
  // Record errors and focus before assertions so the old implementation's focus loop is preserved.
  await page.keyboard.press('Tab');
  await info.attach('mixed-dialog-errors-and-focus', {
    body: JSON.stringify({ errors: checkedPage.errors, focus: await page.evaluate(() => document.activeElement?.textContent) }),
    contentType: 'application/json',
  });
  await info.attach('mixed-dialogs', { body: await page.screenshot(), contentType: 'image/png' });
  expect(checkedPage.errors).toEqual([]);
  expect(await confirmation.evaluate(element => element.contains(document.activeElement))).toBe(true);
  for (const key of ['Shift+Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await confirmation.evaluate(element => element.contains(document.activeElement))).toBe(true);
  }
  // A centre hit must land on the same dialog that receives keys, above the help and settings.
  expect(await confirmation.evaluate(element => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await confirmation.getByRole('button', { name: 'Install', exact: true }).focus();
  await page.keyboard.press(answer);
  await expect(confirmation).toHaveCount(0);
  if (answer === 'Enter') {
    // Loading another pack unmounts the old player's help. The install must run only once.
    await expect.poll(async () => (await storedPackRecords(page)).length).toBe(2);
    await expectPads(page);
  } else {
    await expect(previous).toBeFocused();
    expect((await storedPackRecords(page)).length).toBe(1);
    await page.keyboard.press('Tab');
    expect(await help.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Connection and light help', exact: true })).toBeFocused();
  }
});

const storeItem = {
  code: 'browser-pack', title: 'Browser Test Pack', producerName: 'UniPad Tests',
  isAutoPlay: true, isLED: true, downloadCount: 42, URL: STORE_PACK_DOWNLOAD,
};

// Keep the real Firebase SDK; only the network peer is local.
// A stalled peer keeps its handshake but drops database replies. This lets the
// retry test restore that same connection without faking the SDK's HTTP fallback.
async function connectStore(context: BrowserContext, firstHandshakeDelayMs = 0) {
  let firstConnection = true;
  let connected = true;
  let liveItem = storeItem;
  let blockedStoreRequests = 0;
  let heldReplies: (() => void)[] | null = null;
  await context.route('**/firebaseremoteconfig.googleapis.com/**', route => route.fulfill({ json: { entries: {}, state: 'NO_CHANGE' } }));
  await context.routeWebSocket(/firebaseio\.com|firebasedatabase\.app/, async socket => {
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.t !== 'd') return;
      const { r, a, b } = message.d;
      if (!connected) {
        if (a === 'g' && b.p === '/store') blockedStoreRequests++;
        return;
      }
      const data = b.p === '/storeCount' ? 42 : { 'browser-pack': liveItem };
      const respond = () => {
        if (a === 'q') socket.send(JSON.stringify({ t: 'd', d: { a: 'd', b: { p: b.p, d: data } } }));
        socket.send(JSON.stringify({ t: 'd', d: { r, b: { s: 'ok', d: a === 'g' ? data : '' } } }));
      };
      if (heldReplies && b.p === '/store') {
        heldReplies.push(respond);
        return;
      }
      respond();
    });
    const delay = firstConnection ? firstHandshakeDelayMs : 0;
    firstConnection = false;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    socket.send(JSON.stringify({ t: 'c', d: { t: 'h', d: { ts: Date.now(), v: '5', h: new URL(socket.url()).hostname, s: 'store-test-session' } } }));
  });
  return {
    block() { connected = false; blockedStoreRequests = 0; },
    reconnect(item = storeItem) { liveItem = item; connected = true; },
    holdReplies() { heldReplies = []; },
    async releaseReplies() {
      await expect.poll(() => heldReplies?.length ?? 0).toBeGreaterThan(0);
      const replies = heldReplies!;
      heldReplies = null;
      replies.forEach(reply => reply());
    },
    async waitForBlockedStoreRequest() {
      await expect.poll(() => blockedStoreRequests, { timeout: 15000 }).toBeGreaterThan(0);
    },
  };
}

/** Opens a saved pack's deletion, then lets the shared link's install confirmation open over it. */
async function openOverlappingConfirmations(page: Page, context: BrowserContext, { holdExits = false, focusLowerCancel = false, visibleExit = false } = {}) {
  const database = await connectStore(context);
  if (holdExits) await holdConfirmationExits(page, { transparent: !visibleExit });
  await context.route(STORE_PACK_DOWNLOAD, route => route.fulfill({ body: readFileSync('e2e/fixtures/basic.uni'), contentType: 'application/octet-stream' }));
  await verifyDatabase(page);
  await seedSavedPacks(page, [{ id: 'saved-before-link', title: 'Saved before link', producerName: 'Tests', addedAt: 1 }]);
  database.holdReplies();
  await page.exposeFunction('releaseOverlappingDialogLookup', () => database.releaseReplies());
  // Prepare the lower dialog at each render, without driver round trips consuming the
  // real five-second lookup deadline. Only setup uses DOM events; the checks use native keys.
  await page.addInitScript(({ focusLowerCancel }) => {
    // Init scripts survive navigation. Consume this setup once so a later reload is inert.
    const key = 'overlapping-dialog-setup-consumed';
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, 'true');
    const setup = { status: 'waiting for the saved row' };
    Object.assign(window, { overlappingDialogSetup: setup });
    let step = 0;
    const observer = new MutationObserver(advance);
    observer.observe(document, { childList: true, subtree: true, attributes: true });
    // Initial focus can arrive without a DOM mutation.
    const onFocus = () => queueMicrotask(advance);
    document.addEventListener('focusin', onFocus);
    function advance() {
      if (step === 3) return;
      const row = document.querySelector<HTMLElement>('[data-pack-id="saved-before-link"]');
      if (!row) return;
      if (step === 0) {
        step++;
        setup.status = 'waiting for row selection after Space';
        row.focus();
        row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
      } else if (step === 1) {
        if (row.getAttribute('aria-selected') !== 'true') return;
        step++;
        setup.status = 'waiting for the deletion dialog after Delete';
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
      } else {
        const deletion = document.querySelector('[role="alertdialog"][aria-label="Confirm deletion"]');
        const label = focusLowerCancel ? 'Cancel' : 'Delete';
        const target = Array.from(deletion?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(button => button.textContent === label);
        if (!target) return;
        // The normal initial focus is Delete; preserve that setup for the double-input checks.
        setup.status = `waiting for lower ${label} focus (current: ${document.activeElement?.textContent})`;
        if (focusLowerCancel) target.focus();
        if (document.activeElement !== target) return;
        step = 3;
        observer.disconnect();
        document.removeEventListener('focusin', onFocus);
        setup.status = 'waiting for the held lookup reply';
        void (Reflect.get(window, 'releaseOverlappingDialogLookup') as () => Promise<void>)().then(
          () => { setup.status = 'ready'; },
          error => { setup.status = `lookup release failed: ${String(error)}`; },
        );
      }
    }
    advance();
  }, { focusLowerCancel });
  await page.goto('/play?code=browser-pack');
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, 'overlappingDialogSetup') as { status: string })?.status), {
    message: 'prepare the lower dialog and focus its expected button before releasing the shared lookup',
  }).toBe('ready');
  const opener = page.getByRole('option', { name: 'Saved before link by Tests', exact: true });
  const deletion = page.getByRole('alertdialog', { name: 'Confirm deletion', exact: true });
  const lowerCancel = deletion.getByRole('button', { name: 'Cancel', exact: true });
  await expect(deletion).toBeVisible();
  const installation = page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true });
  await expectSharedLinkReady(page);
  await expect(installation).toBeVisible();
  if (holdExits) await waitForConfirmationEntrance(installation);
  return { opener, deletion, lowerCancel, installation };
}

/**
 * Opens /play twice, as someone who has played before (so the store opens without the first-play
 * guide), and waits for the store count from the database.
 */
async function verifyDatabase(page: Page) {
  await markFirstPlayDone(page);
  await expectReceivedStoreCount(page, 42);
}

/** With no saved pack, the store opens from Get a pack. */
const openStore = (page: Page) => page.getByRole('button', { name: 'Get a pack', exact: true }).click();

async function openNewSharedLink(page: Page) {
  // Route registration alone does not put the SDK online. Warm it before the
  // link's bounded lookup so a slow first connection is not an outage test.
  await verifyDatabase(page);
  await forgetStoreCount(page);
  await page.goto('/play?code=browser-pack');
  await expectSharedLinkReady(page);
}

test.afterEach(async ({ page }, testInfo) => {
  if (!testInfo.tags.includes('@store-transitions')) return;
  await testInfo.attach('store-transitions', {
    body: JSON.stringify(await page.evaluate(() => Reflect.get(window, 'storeTransitions')), null, 2),
    contentType: 'application/json',
  });
  await testInfo.attach('store-screen', { body: await page.screenshot(), contentType: 'image/png' });
});

test('shows store results even if the outgoing loading animation cannot finish', { tag: '@store-transitions' }, async ({ page, context }) => {
  await recordStoreTransitions(page, true);
  const database = await connectStore(context);
  await verifyDatabase(page);
  database.holdReplies();
  await openStore(page);
  const dialog = page.getByRole('dialog', { name: 'Store', exact: true });
  await expect.poll(() => dialog.getByText('Loading store...').evaluate(message => {
    const view = message.parentElement!;
    return getComputedStyle(view).opacity === '1' && view.getAnimations().length === 0;
  })).toBe(true);
  await database.releaseReplies();
  await Promise.all([
    expect(dialog.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled({ timeout: 6500 }),
    expect(dialog.getByRole('option', { name: /Browser Test Pack/ })).toBeVisible({ timeout: 6500 }),
    expect(dialog.getByText('Loading store...')).toHaveCount(0, { timeout: 6500 }),
  ]);
});

for (const cached of [false, true]) {
  test(`ends blocked store loading and retries after reconnecting (cached: ${cached})`, { tag: '@store-transitions' }, async ({ page, context }) => {
    await recordStoreTransitions(page);
    const database = await connectStore(context);
    await verifyDatabase(page);
    if (cached) {
      await openStore(page);
      await expect(page.getByRole('option', { name: /Browser Test Pack/ })).toBeVisible();
    }
    database.block();
    await page.reload();
    await openStore(page);
    const dialog = page.getByRole('dialog', { name: 'Store', exact: true });
    // Start the deadline check only after the SDK has sent the stalled request.
    await database.waitForBlockedStoreRequest();
    await expect.poll(() => dialog.getByText(/Can't reach the store/).evaluateAll(messages =>
      messages.some(message => message.checkVisibility({ opacityProperty: true, visibilityProperty: true }))),
    { timeout: 6500, intervals: [100], message: 'store connection message is painted' }).toBe(true);
    await expect(dialog.getByText('Loading store...')).toHaveCount(0);
    if (cached) await expect(dialog.getByRole('option', { name: /Browser Test Pack/ })).toBeVisible();
    database.reconnect({ ...storeItem, title: 'Reconnected Test Pack' });
    await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
    // Observe request completion and the resulting view within the same deadline.
    await Promise.all([
      expect(dialog.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled({ timeout: 6500 }),
      expect(dialog.getByRole('option', { name: /Reconnected Test Pack/ })).toBeVisible({ timeout: 6500 }),
      expect(dialog.getByText(/Can't reach the store/)).toHaveCount(0, { timeout: 6500 }),
    ]);
  });
}

test('offers a retry for a shared link when Firebase is blocked', async ({ page, context }, testInfo) => {
  const database = await connectStore(context);
  await verifyDatabase(page);
  database.block();
  await page.goto('/play?code=browser-pack');
  // Shared lookup starts after local storage restoration, when the list appears.
  await expect(page.getByRole('button', { name: 'Get a pack', exact: true })).toBeVisible();
  try {
    await expect(page.getByText(/Can't reach the store/)).toBeVisible({ timeout: 6500 });
    await expect(page.getByText('Shared pack not found in store.')).toHaveCount(0);
  } finally {
    await testInfo.attach('blocked-shared-link', { body: await page.screenshot(), contentType: 'image/png' });
  }
  database.reconnect();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('option', { name: /Browser Test Pack/ })).toBeVisible({ timeout: 6500 });
});

for (const pending of ['remote configuration', 'installation from the previous document']) {
  test(`a fresh shared link reaches its confirmation with pending ${pending}`, async ({ page, context }, info) => {
    await connectStore(context);
    let heldConfigurations = 0;
    let configurationRequests = 0;
    const readInstallation = () => page.evaluate(() => new Promise<{ registrationStatus: number; registrationTime: number } | null>((resolve, reject) => {
      const open = indexedDB.open('firebase-installations-database');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('firebase-installations-store');
        const records = tx.objectStore('firebase-installations-store').getAll();
        tx.oncomplete = () => { db.close(); resolve(records.result[0] ?? null); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    }));
    if (pending === 'remote configuration') {
      await context.route('**/firebaseremoteconfig.googleapis.com/**', () => { heldConfigurations++; });
    } else {
      let heldInstallations = 0;
      await context.route('**/firebaseinstallations.googleapis.com/**', () => { heldInstallations++; });
      await page.goto('/play');
      await expect.poll(() => heldInstallations).toBeGreaterThan(0);
      // Read the real SDK record after it sent registration, before replacing the document.
      const registration = await readInstallation();
      expect(registration, 'the SDK saved its installation record').not.toBeNull();
      expect(registration!.registrationStatus).toBe(1);
      expect(Date.now() - registration!.registrationTime).toBeLessThan(5000);
      await info.attach('pending-installation', { body: JSON.stringify(registration), contentType: 'application/json' });
      context.on('request', request => {
        if (new URL(request.url()).hostname === 'firebaseremoteconfig.googleapis.com') configurationRequests++;
      });
    }
    try {
      // No store warm-up or saved list: this document must make its own bounded lookup.
      await page.goto('/play?code=browser-pack');
      await expect(page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true })).toBeVisible({ timeout: 6500 });
      await expectSharedLinkReady(page);
      if (pending === 'remote configuration') {
        // The app may show the confirmation before it asks for the configuration.
        await expect.poll(() => heldConfigurations).toBeGreaterThan(0);
      } else {
        // This document's configuration still waits for the installation, which never completes.
        expect((await readInstallation())?.registrationStatus).toBe(1);
        expect(configurationRequests).toBe(0);
      }
      expect(await storedPackRecords(page)).toEqual([]);
      await expect(page.getByText(/Can't reach the store/)).toHaveCount(0);
    } finally {
      await info.attach('shared-link-pending-service', { body: await page.screenshot(), contentType: 'image/png' });
    }
  });
}

for (const firstHandshakeDelayMs of [0, 6000]) {
  test(`a connected shared link still asks before installing and plays the downloaded pack (first handshake delay: ${firstHandshakeDelayMs}ms)`, async ({ page, context }) => {
    await connectStore(context, firstHandshakeDelayMs);
    await context.route(STORE_PACK_DOWNLOAD, route => route.fulfill({ body: readFileSync('e2e/fixtures/basic.uni'), contentType: 'application/octet-stream' }));
    await openNewSharedLink(page);
    // Observe the late database reply before checking which view the link chose.
    await expectReceivedStoreCount(page, 42);
    const confirmation = page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true });
    await expect(confirmation).toBeVisible();
    await expect(page.locator('[data-pad]')).toHaveCount(0);
    await confirmation.getByRole('button', { name: 'Install', exact: true }).click();
    await expectPads(page);
  });
}

test('a store download with damaged compressed audio stays unsaved and offers a working retry', async ({ page, context }, testInfo) => {
  await connectStore(context);
  const damaged = Buffer.from(await corruptSoundArchive());
  let broken = true;
  await context.route(STORE_PACK_DOWNLOAD, route => route.fulfill({
    body: broken ? damaged : readFileSync('e2e/fixtures/basic.uni'), contentType: 'application/octet-stream',
  }));
  await verifyDatabase(page);
  await openStore(page);
  const dialog = page.getByRole('dialog', { name: 'Store', exact: true });
  const row = dialog.locator('[data-store-code="browser-pack"]');
  await row.getByRole('button', { name: 'Download', exact: true }).click();
  try {
    await expect(row.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    expect(await storedPackRecords(page)).toEqual([]);
    await expect(dialog.getByRole('button', { name: 'Play Downloaded Pack' })).toHaveCount(0);
  } finally {
    await testInfo.attach('damaged-download', { body: await page.screenshot(), contentType: 'image/png' });
  }
  broken = false;
  await row.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Play Downloaded Pack' })).toBeVisible();
  const saved = await storedPackRecords(page);
  expect(saved).toHaveLength(1);
  expect(saved[0].zipData).toEqual([...readFileSync('e2e/fixtures/basic.uni')]);
  await dialog.getByRole('button', { name: 'Play Downloaded Pack' }).click();
  await expectPads(page);
});

test('a shared pack that cannot open leaves the link out of the address', async ({ page, context }, testInfo) => {
  await connectStore(context);
  const pack = await undecodablePack();
  await context.route(STORE_PACK_DOWNLOAD, route => route.fulfill({ body: pack.buffer, contentType: 'application/octet-stream' }));
  let failures = 0;
  page.on('console', message => { if (message.text().includes('Failed to load UniPack')) failures += 1; });
  const error = page.getByRole('alertdialog', { name: "Can't open this pack's sounds", exact: true });
  const packs = page.getByRole('listbox', { name: 'UniPack list' }).getByRole('option');
  // Left in the address, the link would open the pack again and count another play on every reload.
  const expectNoReopen = async (opened: number) => {
    await expect(page).not.toHaveURL(/[?&](code|pack)=/);
    await page.reload();
    await expect(packs).toHaveCount(1);
    // Give a link restore time to open the pack.
    await page.waitForTimeout(1000);
    await expect(error).toHaveCount(0);
    expect(failures).toBe(opened);
  };

  await openNewSharedLink(page);
  await page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true }).getByRole('button', { name: 'Install', exact: true }).click();
  try {
    await expect(error).toBeVisible();
  } finally {
    await testInfo.attach('shared-pack-failed', { body: await page.screenshot(), contentType: 'image/png' });
  }
  await expectNoReopen(1);

  // A saved link restores locally, without the new-install path's /store lookup.
  await page.goto('/play?code=browser-pack');
  await expectSharedLinkRestored(page);
  await expect(error).toBeVisible();
  await expect(page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true })).toHaveCount(0);
  expect((await sharedLinkState(page)).requests).toEqual([]);
  await expectNoReopen(2);
});

test('Enter on the shared link confirmation\'s Cancel button installs nothing', async ({ page, context }) => {
  await connectStore(context);
  let downloads = 0;
  await context.route(STORE_PACK_DOWNLOAD, route => {
    downloads += 1;
    return route.fulfill({ body: readFileSync('e2e/fixtures/basic.uni'), contentType: 'application/octet-stream' });
  });
  await openNewSharedLink(page);
  const confirmation = page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true });
  await expect(confirmation.getByRole('button', { name: 'Install', exact: true })).toBeFocused();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(confirmation).toHaveCount(0);
  // Give a started install time to reach the download and open the pack.
  await page.waitForTimeout(1000);
  expect(downloads).toBe(0);
  await expect(page.locator('[data-pad]')).toHaveCount(0);
});

test('ends a stalled shared pack download and retries it', async ({ page, context }, testInfo) => {
  await connectStore(context);
  let stalled = true;
  await context.route(STORE_PACK_DOWNLOAD, route => {
    if (stalled) return;
    return route.fulfill({ body: readFileSync('e2e/fixtures/basic.uni'), contentType: 'application/octet-stream' });
  });
  await openNewSharedLink(page);
  await page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true }).getByRole('button', { name: 'Install', exact: true }).click();
  const row = page.getByRole('dialog', { name: 'Store', exact: true }).locator('[data-store-code="browser-pack"]');
  try {
    await expect(row.getByText("Couldn't connect", { exact: true })).toBeVisible({ timeout: 6500 });
    await expect(row.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  } finally {
    await testInfo.attach('stalled-shared-download', { body: await page.screenshot(), contentType: 'image/png' });
  }
  stalled = false;
  await row.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('button', { name: /Play Downloaded Pack/ })).toBeVisible();
});

for (const { holdExit, observerDelayMs } of [
  { holdExit: false, observerDelayMs: 0 },
  { holdExit: true, observerDelayMs: 0 },
  { holdExit: true, observerDelayMs: 3100 },
]) for (const [status, reason] of [[404, 'Pack not found on server.'], [503, 'Store server error']] as const) test(`a shared install that fails takes down its Downloading notice (HTTP ${status}${holdExit ? ', exit held' : ''}${observerDelayMs ? ', observer delayed 3100 ms' : ''})`, async ({ page, context }, testInfo) => {
  await page.addInitScript(({ holdExit, noticeDuration }) => {
    // Keep native frames and all other timers running. Only this notice's dismissal
    // callback is held; its real timer still fires and clearTimeout still cancels it.
    const schedule = window.setTimeout;
    const cancel = window.clearTimeout;
    const lifetime = { armed: false, scheduled: 0, scheduledAt: 0, fired: 0, cleared: 0, delay: 0 };
    let noticeTimer: number | undefined;
    Object.assign(window, { downloadNoticeLifetime: lifetime });
    window.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (!lifetime.armed || delay !== noticeDuration) return schedule(callback, delay, ...args);
      lifetime.armed = false;
      lifetime.scheduled++;
      lifetime.scheduledAt = performance.now();
      lifetime.delay = delay;
      noticeTimer = schedule(() => { lifetime.fired++; }, delay);
      return noticeTimer;
    }) as typeof window.setTimeout;
    window.clearTimeout = id => {
      if (noticeTimer !== undefined && id === noticeTimer) lifetime.cleared++;
      cancel(id);
    };
    const exits: { playState: string; startTime: number | null; currentTime: number | null; paused: string; opacity: string }[] = [];
    Object.assign(window, { heldDownloadNoticeExits: exits });
    if (!holdExit) return;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<typeof animate>) {
      const animation = animate.apply(this, args);
      if (this.textContent === 'Downloading “Browser Test Pack”'
        && (animation.effect as KeyframeEffect)?.getKeyframes().at(-1)?.opacity === '0') {
        // Framer Motion can choose a future native startTime. Observe an actual
        // fading frame, rather than treating ready/running alone as a started exit.
        const holdStartedExit = () => {
          const currentTime = animation.currentTime as number | null;
          const opacity = getComputedStyle(this).opacity;
          if (animation.playState === 'running' && (currentTime === null || currentTime <= 0 || Number(opacity) >= 1)) {
            requestAnimationFrame(holdStartedExit);
            return;
          }
          const started = { playState: animation.playState, startTime: animation.startTime as number | null,
            currentTime };
          animation.pause();
          exits.push({ ...started, paused: animation.playState, opacity });
        };
        void animation.ready.then(() => requestAnimationFrame(holdStartedExit));
      }
      return animation;
    };
  }, { holdExit, noticeDuration: toastDurationMs('Downloading “Browser Test Pack”') });
  await connectStore(context);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let heldSince: number | undefined;
  await context.route(STORE_PACK_DOWNLOAD, async route => {
    heldSince ??= performance.now();
    await held;
    await route.fulfill({ status, body: 'Unavailable' });
  });
  await openNewSharedLink(page);
  await page.evaluate(() => { Reflect.get(window, 'downloadNoticeLifetime').armed = true; });
  await page.getByRole('alertdialog', { name: 'Install “Browser Test Pack”', exact: true }).getByRole('button', { name: 'Install', exact: true }).click();
  const row = page.getByRole('dialog', { name: 'Store', exact: true }).locator('[data-store-code="browser-pack"]');
  try {
    const notice = page.getByText('Downloading “Browser Test Pack”', { exact: true });
    await expect(notice).toBeVisible();
    await expect(notice.locator('..')).toHaveCSS('opacity', '1');
    // The confirmation must finish leaving while the notice is actually painted.
    await expect(page.locator('[role="alertdialog"][aria-label="Install “Browser Test Pack”"]')).toHaveCount(0);
    const shownAt = await page.evaluate(() => performance.now());
    await expect(page.getByRole('status')).toContainText(['Downloading “Browser Test Pack”']);
    await testInfo.attach('active-download-notice-screen', { body: await page.screenshot(), contentType: 'image/png' });
    // Deliberately slow the observer, never the page's frames or retry timer. Count the delay from
    // the notice's own timer, which starts with the held request: the store gives up on a reply
    // 5 s after asking, so slow steps before this point must not push the reply past that limit.
    if (observerDelayMs) {
      const elapsed = await page.evaluate(() => performance.now() - Reflect.get(window, 'downloadNoticeLifetime').scheduledAt);
      await new Promise(resolve => setTimeout(resolve, Math.max(0, observerDelayMs - elapsed)));
    }
    // Read the late state in one call and answer at once: every further round trip before the
    // reply eats into the store's connection limit. Past that limit the store has already taken
    // the notice down, so fail on the held reply rather than wait out the whole test for it.
    const heldPastLimit = `the ${status} reply was held past the store's 5 s connection limit, so the row would rightly say Couldn’t connect`;
    const replyHeldFor = () => heldSince === undefined ? null : performance.now() - heldSince;
    expect(replyHeldFor() ?? 0, heldPastLimit).toBeLessThan(5000);
    const activeNotice = await notice.evaluate(element => ({
      opacity: getComputedStyle(element.parentElement!).opacity,
      liveRegions: Array.from(document.querySelectorAll('[role="status"]'), region => region.textContent),
      textCount: document.querySelectorAll('[role="status"] span').length,
      confirmationCount: document.querySelectorAll('[role="alertdialog"][aria-label="Install “Browser Test Pack”"]').length,
      lifetime: Reflect.get(window, 'downloadNoticeLifetime'), observedAt: performance.now(),
    }), undefined, { timeout: Math.max(1, 5000 - (replyHeldFor() ?? 0)) }).catch((error: unknown) => {
      expect(replyHeldFor() ?? 0, heldPastLimit).toBeLessThan(5000);
      throw error;
    });
    const heldFor = replyHeldFor();
    expect(heldFor ?? 0, heldPastLimit).toBeLessThan(5000);
    release();
    await testInfo.attach('active-download-notice-state', { body: JSON.stringify({ shownAt, heldFor, ...activeNotice }), contentType: 'application/json' });
    expect(activeNotice.opacity).toBe('1');
    expect(activeNotice.confirmationCount).toBe(0);
    expect(activeNotice.textCount).toBe(1);
    expect(activeNotice.liveRegions.some(text => text?.includes('Downloading “Browser Test Pack”'))).toBe(true);
    expect(activeNotice.lifetime.scheduled).toBe(1);
    expect(activeNotice.observedAt - activeNotice.lifetime.scheduledAt).toBeGreaterThanOrEqual(observerDelayMs);
    if (observerDelayMs) expect(activeNotice.lifetime.fired).toBe(1);
    await expect(row.getByText(reason, { exact: true })).toBeVisible({ timeout: 6500 });
    // Left alone the notice stays for its own display time (about 3 s), saying the opposite of the row.
    await expect(page.getByText('Downloading “Browser Test Pack”', { exact: true })).toHaveCount(0, { timeout: 1000 });
    await expect(page.getByRole('status').filter({ hasText: 'Downloading' })).toHaveCount(0);
    await expect(page.getByText(reason, { exact: true })).toHaveCount(1);
    await expect.poll(() => row.evaluate(element => {
      for (let current: Element | null = element; current; current = current.parentElement) {
        if (getComputedStyle(current).opacity !== '1') return false;
      }
      return true;
    }), { message: 'the failure row and its containing sheet finish entering before capture' }).toBe(true);
    await testInfo.attach('download-notice-state', {
      body: JSON.stringify({ liveRegions: await page.getByRole('status').allTextContents(),
        lifetime: await page.evaluate(() => Reflect.get(window, 'downloadNoticeLifetime')),
        exits: await page.evaluate(() => Reflect.get(window, 'heldDownloadNoticeExits')) }), contentType: 'application/json',
    });
  } finally {
    release();
    await testInfo.attach('download-animation-observation', { body: JSON.stringify(await page.evaluate(() => ({
      exits: Reflect.get(window, 'heldDownloadNoticeExits'), lifetime: Reflect.get(window, 'downloadNoticeLifetime'),
    }))), contentType: 'application/json' });
    await testInfo.attach('failed-shared-install', { body: await page.screenshot(), contentType: 'image/png' });
  }
});


test('ends store loading while the database is blocked and remote configuration is pending', async ({ page, context }) => {
  const database = await connectStore(context);
  database.block();
  // A new context has no saved remote configuration, so the first document fetches it.
  // Keep that request pending: the store's own limit must still end the loading.
  let pendingConfigurationRequests = 0;
  await context.route('**/firebaseremoteconfig.googleapis.com/**', route => {
    if (route.request().url().includes('/namespaces/firebase:fetch')) {
      pendingConfigurationRequests++;
      return;
    }
    return route.fulfill({ json: { entries: {}, state: 'NO_CHANGE' } });
  });
  await page.goto('/play');
  await openStore(page);
  const dialog = page.getByRole('dialog', { name: 'Store', exact: true });
  await expect(dialog.getByText(/Can't reach the store/)).toBeVisible({ timeout: 6500 });
  await expect(dialog.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect.poll(() => pendingConfigurationRequests).toBeGreaterThan(0);
});


test('ends store loading when Firebase HTTP and WebSockets are refused', async ({ page, context, baseURL }, testInfo) => {
  await connectStore(context);
  await verifyDatabase(page);
  await context.routeWebSocket(/.*/, socket => socket.close());
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL
    ? route.continue() : route.abort('blockedbyclient'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openStore(page);
  const dialog = page.getByRole('dialog', { name: 'Store', exact: true });
  try {
    await expect(dialog.getByText(/Can't reach the store/)).toBeVisible({ timeout: 6500 });
    await expect(dialog.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  } finally {
    await testInfo.attach('refused-firebase', { body: await page.screenshot(), contentType: 'image/png' });
  }
});
