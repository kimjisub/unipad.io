import { resolve } from 'node:path';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { test, expect, expectPads } from './browser';
import { connectStore, startEachPageOnSocket } from './database';
import { measureElements, measureReachability, reachable, resize } from './layout';
import { expectSavedPackCount, importSavedPack, savedRecords, seedSavedPacks } from './saved-packs';

const viewports = [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 430, height: 932 }];
// Phone widths, then the wider ones where the store number and the language decide when the buttons wrap.
const widths = [
  ...Array.from({ length: 12 }, (_, step) => 320 + step * 10),
  ...Array.from({ length: 11 }, (_, step) => 440 + step * 20),
];

const locales = [
  { locale: 'en-US', sort: ['Title', 'Producer', 'Date added'], import: '+ Import', search: 'Search unipacks', ascending: 'Sort ascending', descending: 'Sort descending', theme: 'Theme', settings: 'Settings', addTheme: 'Add theme', back: 'Back', store: 'Store', play: 'Play', getPack: 'Get a pack', importFile: 'Import file', guide: 'Getting started guide' },
  { locale: 'ko-KR', sort: ['제목', '제작자', '추가한 날짜'], import: '+ 가져오기', search: '유니팩 검색', ascending: '오름차순 정렬', descending: '내림차순 정렬', theme: '테마', settings: '설정', addTheme: '테마 추가', back: '뒤로', store: '스토어', play: '연주하기', getPack: '팩 받기', importFile: '파일 가져오기', guide: '시작 안내' },
] as const;

const packTitle = 'Browser Test Pack';
// Live visitors see this number on the store button, which makes the button row wider.
const storeCount = 128;

/** Every control in the bar, in reading order. */
function bar(page: Page, text: (typeof locales)[number]) {
  return {
    sort: page.getByRole('button', { name: new RegExp(`^(${text.sort.join('|')})$`) }),
    direction: page.getByRole('button', { name: new RegExp(`^(${text.ascending}|${text.descending})$`) }),
    search: page.getByRole('textbox', { name: text.search, exact: true }),
    settings: page.getByRole('button', { name: text.settings, exact: true }),
    // The empty list shows its own store button further down the page.
    store: page.getByRole('button', { name: new RegExp(`^${text.store}`) }).first(),
    import: page.getByRole('button', { name: text.import, exact: true }),
  };
}

/** The store answers with a count, as it does for a visitor; a build without a database stops here. */
async function showStoreCount(page: Page, context: BrowserContext, text: (typeof locales)[number], open: () => Promise<void>) {
  const database = await connectStore(context, storeCount);
  // Importing a pack leaves its first page as soon as it is saved, often while the socket opens.
  await startEachPageOnSocket(context);
  await open();
  await database.publish(storeCount);
  await expect(bar(page, text).store).toContainText(String(storeCount));
}

type Measurement = Awaited<ReturnType<typeof measureElements>>[number];

/** The whole control is on screen, a press at its centre reaches it and no two controls touch. */
function expectReachable(names: string[], measurements: Measurement[]) {
  for (const [index, name] of names.entries()) {
    const { box, inside, pressable } = measurements[index];
    expect({ inside, pressable }, name).toEqual({ inside: true, pressable: true });
    for (const [otherIndex, otherName] of names.entries()) {
      if (otherIndex <= index) continue;
      const other = measurements[otherIndex].box;
      const overlaps = box.x < other.x + other.width && other.x < box.x + box.width
        && box.y < other.y + other.height && other.y < box.y + box.height;
      expect(overlaps, `${name} overlaps ${otherName}`).toBe(false);
    }
  }
}

/** Measured once fonts and the CSS size transitions they start have settled. */
async function expectAllReachable(controls: Record<string, Locator>) {
  const named = Object.entries(controls);
  expectReachable(named.map(([name]) => name), await measureReachability(named.map(([, control]) => control), { transitions: true }));
}

async function expectFileChooser(page: Page, control: Locator) {
  const chooser = page.waitForEvent('filechooser');
  await control.click();
  await chooser;
}

async function expectStoreOpens(page: Page, control: Locator) {
  await control.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

// Observe the real dialog throughout opening and closing: Motion may create native
// animations on a later frame, and its transform spring only writes inline styles.
for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test.describe(`store motion: ${reducedMotion}`, () => {
    test.use({ reducedMotion });

    test('store shell respects the motion preference when opening and closing', async ({ page, context }, testInfo) => {
      const database = await connectStore(context, 0);
      await page.addInitScript(() => {
        const samples: { phase: string; target: string; kind: string; value: string | number }[] = [];
        let phase = 'open';
        Object.assign(window, { storeMotionSamples: samples });
        const shell = (element: Element) => element.parentElement?.getAttribute('role') === 'dialog'
          ? element === element.parentElement.firstElementChild ? 'backdrop' : 'panel' : null;
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (keyframes, options) {
          const target = shell(this);
          if (target) {
            samples.push({ phase, target, kind: 'native', value: typeof options === 'number' ? options : Number(options?.duration ?? 0) });
          }
          return animate.call(this, keyframes, options);
        };
        // Observe continuously, including frames after the Escape handler has returned.
        new MutationObserver(records => {
          for (const record of records) {
            const element = record.target;
            const target = element instanceof HTMLElement ? shell(element) : null;
            if (target && element instanceof HTMLElement && element.style.transform && element.style.transform !== 'none') {
              samples.push({ phase, target, kind: 'transform', value: element.style.transform });
            }
          }
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
        window.addEventListener('keydown', event => { if (event.key === 'Escape') phase = 'close'; }, true);
      });
      await page.goto('/play');
      await database.publish(0);
      await page.getByRole('button', { name: 'Get a pack', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      // Move focus to a button so Escape means close, even when the search loads.
      await dialog.getByRole('button', { name: 'Close', exact: true }).focus();
      await testInfo.attach('open', { body: await page.screenshot(), contentType: 'image/png' });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      const samples = await page.evaluate(() => (window as unknown as {
        storeMotionSamples: { phase: string; target: string; kind: string; value: string | number }[];
      }).storeMotionSamples);
      await testInfo.attach('motion-samples', { body: JSON.stringify(samples, null, 2), contentType: 'application/json' });
      await testInfo.attach('closed', { body: await page.screenshot(), contentType: 'image/png' });
      for (const phase of ['open', 'close']) {
        const moving = samples.filter(sample => sample.phase === phase && (sample.kind === 'transform' || Number(sample.value) > 0));
        if (reducedMotion === 'reduce') expect(moving, `${phase} must not animate the shell`).toEqual([]);
        else {
          for (const target of ['backdrop', 'panel']) {
            expect(moving.some(sample => sample.target === target && sample.kind === 'native'), `${phase} keeps the ${target} fade`).toBe(true);
          }
          // The exit spring is driven by JavaScript and is absent from getAnimations().
          if (phase === 'close') expect(moving.some(sample => sample.target === 'panel' && sample.kind === 'transform'), 'keeps the panel exit spring').toBe(true);
        }
      }
    });
  });
}

test('saved pack navigation connects after leaving a delayed database handshake', async ({ page, context }, testInfo) => {
  // Keep the real SDK and storage, but hold every incoming frame in the first
  // document so leaving it cannot clear the SDK's socket failure record.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('delayed-database-document')) return;
    sessionStorage.setItem('delayed-database-document', 'true');
    const NativeSocket = window.WebSocket;
    const probe = { heldFrames: 0 };
    Object.assign(window, { delayedDatabase: probe });
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!/firebaseio\.com|firebasedatabase\.app/.test(String(url))) return;
        this.addEventListener('message', event => {
          event.stopImmediatePropagation();
          probe.heldFrames++;
        });
      }
    };
  });
  let documents = 0;
  const pollingRequests: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
    if (/firebaseio\.com|firebasedatabase\.app/.test(request.url()) && new URL(request.url()).pathname === '/.lp') {
      pollingRequests.push(request.url());
    }
  });
  try {
    await showStoreCount(page, context, locales[0], async () => {
      await page.goto('/play');
      await expect.poll(() => page.evaluate(() => Reflect.get(window, 'delayedDatabase')?.heldFrames ?? 0)).toBeGreaterThan(0);
      await page.locator('input[data-unipack-import]').setInputFiles(resolve('e2e/fixtures/basic.uni'));
      await expectPads(page);
      await expectSavedPackCount(page, 1);
      const before = await page.evaluate(() => ({
        marker: localStorage.getItem('firebase:previous_websocket_failure'),
        heldFrames: Reflect.get(window, 'delayedDatabase').heldFrames,
      }));
      await testInfo.attach('before-navigation', { body: JSON.stringify({ documents, ...before }), contentType: 'application/json' });
      expect(documents).toBe(1);
      expect(before.marker).toBe('true');
      expect(before.heldFrames).toBeGreaterThan(0);
      await page.goto('/play');
    });
    expect(documents).toBe(2);
    expect(await savedRecords(page)).toHaveLength(1);
    expect(pollingRequests).toEqual([]);
  } finally {
    await testInfo.attach('database-polling-requests', { body: JSON.stringify(pollingRequests), contentType: 'application/json' });
  }
});

test('reachability reads moving controls in the same browser turn', async ({ page }) => {
  await page.setContent('<div style="display:flex;gap:20px"><button>Theme</button><button>+ Import</button></div>');
  await page.evaluate(() => {
    const hitTest = document.elementFromPoint.bind(document);
    const turns: number[] = [];
    let turn = 0;
    Object.assign(window, { measurementTurns: turns });
    document.elementFromPoint = (x, y) => {
      turns.push(turn);
      // The microtask moves the layout after this synchronous browser evaluation finishes.
      queueMicrotask(() => {
        document.querySelector('div')!.style.marginLeft = `${++turn * 10}px`;
      });
      return hitTest(x, y);
    };
  });
  await expectAllReachable({ theme: page.getByRole('button', { name: 'Theme' }), import: page.getByRole('button', { name: '+ Import' }) });
  const turns = await page.evaluate(() => (window as unknown as { measurementTurns: number[] }).measurementTurns);
  expect(turns).toEqual([0, 0]);
});

test('reachability never combines rectangles from different layouts', async ({ page }) => {
  await page.setContent(`<style>
    div { display: flex; gap: 80px; width: 240px; }
    button { width: 80px; height: 40px; flex-shrink: 0; }
  </style><div><button>Theme</button><button>+ Import</button></div>`);
  await page.evaluate(() => {
    const row = document.querySelector('div')!;
    // Each layout has two disjoint 80px buttons, 80px apart. Swapping both in one task
    // keeps them disjoint, but rectangles read on opposite sides of a swap overlap.
    let reversed = false;
    setInterval(() => {
      reversed = !reversed;
      row.style.flexDirection = reversed ? 'row-reverse' : 'row';
    }, 0);
  });
  const controls = { theme: page.getByRole('button', { name: 'Theme' }), import: page.getByRole('button', { name: '+ Import' }) };
  for (let sample = 0; sample < 40; sample++) await expectAllReachable(controls);
});

test('reachability waits for the native size transition before measuring', async ({ page }) => {
  await page.setContent(`<style>button { font-size: 12px; transition: font-size 150ms; } div { display: flex; gap: 20px; }</style>
    <div><button>Theme</button><button>+ Import</button></div>`);
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button')];
    buttons.forEach(button => button.getBoundingClientRect());
    buttons.forEach(button => { button.style.fontSize = '24px'; });
    const animations = document.getAnimations();
    if (animations.length !== 2) throw new Error(`Expected two native transitions, got ${animations.length}`);
    animations.forEach(animation => { animation.pause(); animation.currentTime = 75; });
    const probe = { started: false, earlyReads: 0 };
    Object.assign(window, { transitionProbe: probe });
    const getAnimations = document.getAnimations.bind(document);
    document.getAnimations = () => { probe.started = true; return getAnimations(); };
    const hitTest = document.elementFromPoint.bind(document);
    document.elementFromPoint = (x, y) => {
      probe.started = true;
      if (animations.some(animation => animation.playState !== 'finished')) probe.earlyReads++;
      return hitTest(x, y);
    };
  });
  await Promise.all([
    expectAllReachable({ theme: page.getByRole('button', { name: 'Theme' }), import: page.getByRole('button', { name: '+ Import' }) }),
    (async () => {
      await page.waitForFunction(() => (window as unknown as { transitionProbe: { started: boolean } }).transitionProbe.started);
      await page.evaluate(() => document.getAnimations().forEach(animation => animation.finish()));
    })(),
  ]);
  expect(await page.evaluate(() => (window as unknown as { transitionProbe: { earlyReads: number } }).transitionProbe.earlyReads)).toBe(0);
});

for (const text of locales) {
  test.describe(text.locale, () => {
    test.use({ locale: text.locale });

    for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      test(`localized pack labels fit ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await resize(page, viewport);
        await page.goto('/play');
        const korean = text.locale === 'ko-KR';
        const hint = page.getByRole('heading', { name: korean ? '설치된 유니팩이 없습니다' : 'No UniPacks installed', exact: true });
        await expect(hint).toBeVisible();
        await testInfo.attach('empty-screen', { body: await page.screenshot(), contentType: 'image/png' });
        const wordBreak = await hint.evaluate(el => getComputedStyle(el).wordBreak);
        await seedSavedPacks(page, [{ id: 'labels', title: 'A long pack title for the list', producerName: 'UniPad', addedAt: 1 }]);
        await page.reload();
        const row = page.getByRole('option');
        await expect(row).toHaveCount(1);
        await row.click();
        await expect(row).toHaveAttribute('aria-selected', 'true');
        await testInfo.attach('selected-screen', { body: await page.screenshot(), contentType: 'image/png' });
        expect(wordBreak).toBe(korean ? 'keep-all' : 'normal');
        const autoplay = korean ? '자동재생' : 'Autoplay';
        const badge = row.getByText(autoplay, { exact: true });
        await expect(badge).toBeVisible();
        await expect(badge).toHaveCSS('font-size', '12px');
        await expect(row.getByText('LED', { exact: true })).toHaveCSS('font-size', '12px');
        const bounds = await row.evaluate((el, label) => {
          const rowBox = el.getBoundingClientRect();
          // A wrapper range also counts its dot and nested span as separate rectangles.
          const badge = [...el.querySelectorAll('span')].find(span => span.childElementCount === 0 && span.textContent === label)!;
          const box = badge.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(badge);
          return { height: rowBox.height, inside: box.left >= rowBox.left && box.right <= rowBox.right
            && box.top >= rowBox.top && box.bottom <= rowBox.bottom, lines: range.getClientRects().length,
          color: getComputedStyle(badge).color };
        }, autoplay);
        expect(bounds.height).toBe(56);
        expect(bounds.inside).toBe(true);
        expect(bounds.lines).toBe(1);
        expect(bounds.color).not.toMatch(/^rgba/);
        await expect(page.getByText(autoplay, { exact: true })).toHaveCount(2);
        const labels = korean ? ['제목', '제작자', '추가한 날짜'] : ['Title', 'Producer', 'Date added'];
        await page.getByRole('button', { name: labels[2], exact: true }).click();
        for (const label of labels) {
          await expect(page.getByRole('button', { name: label, exact: true }).last()).toBeInViewport();
        }
        await page.keyboard.press('Escape');
        await expectFileChooser(page, page.getByRole('button', { name: korean ? '+ 가져오기' : '+ Import', exact: true }));
      });
    }

    for (const textScale of [100, 125, 140, 150, 200]) {
      test(`bookmarked pack feature labels fit at 320px with ${textScale}% text`, async ({ page }, testInfo) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await resize(page, { width: 320, height: 640 });
        await page.goto('/play');
        await seedSavedPacks(page, [{ id: 'labels', title: 'Selected pack', producerName: 'UniPad', addedAt: 1, bookmark: true }]);
        await page.reload();
        await page.addStyleTag({ content: `html { font-size: ${textScale}% !important; }` });
        const row = page.getByRole('option');
        await row.click();
        await expect(row).toHaveAttribute('aria-selected', 'true');
        await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
        const measurements = await row.evaluate(el => {
          const row = el.getBoundingClientRect();
          // Creator names may intentionally use ellipsis; feature labels must remain whole.
          const labels = [...el.querySelectorAll('span')].filter(span => span.childElementCount === 0 && !span.classList.contains('truncate'));
          return labels.map(label => {
            const range = document.createRange();
            range.selectNodeContents(label);
            return { text: label.textContent, inside: [...range.getClientRects()].every(rect =>
              rect.left >= row.left && rect.right <= row.right && rect.top >= row.top && rect.bottom <= row.bottom) };
          });
        });
        for (const label of [row.locator('svg.lucide-bookmark'), row.getByText('LED', { exact: true }), row.getByText(text.locale === 'ko-KR' ? '자동재생' : 'Autoplay', { exact: true })]) {
          await label.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
          await expect(label).toBeInViewport({ ratio: 1 });
        }
        await testInfo.attach('bookmarked-pack', { body: await page.screenshot(), contentType: 'image/png' });
        await testInfo.attach('feature-label-bounds', { body: JSON.stringify(measurements), contentType: 'application/json' });
        // LED and Autoplay. The bookmark is an icon, checked on its own above and below.
        expect(measurements.length).toBeGreaterThanOrEqual(2);
        expect(measurements.every(label => label.inside), JSON.stringify(measurements)).toBe(true);
        const bookmark = await row.locator('svg.lucide-bookmark').boundingBox();
        expect(bookmark!.width, 'bookmark retains its icon width').toBeGreaterThanOrEqual(12);
        if (textScale === 100) expect((await row.boundingBox())!.height, 'default row height').toBe(56);
      });
    }

    test('selected row play shortcut fits the short list with 200% text', async ({ page, context }, testInfo) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await showStoreCount(page, context, text, () => importSavedPack(page, '/play'));
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      const row = page.getByRole('option');
      if (await row.getAttribute('aria-selected') !== 'true') await row.click();
      await resize(page, { width: 360, height: 600 });
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
      // Measure before scrolling: the taller feature row must not move the shortcut below the list.
      const bounds = await row.locator(':scope > [aria-hidden] > svg').evaluate(el => {
        const label = el.getBoundingClientRect();
        const clips = [];
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          if (/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)) {
            const rect = parent.getBoundingClientRect();
            clips.push({ top: rect.top, bottom: rect.bottom });
          }
        }
        return { top: label.top, bottom: label.bottom, clips };
      });
      await testInfo.attach('selected-row-play', { body: await page.screenshot(), contentType: 'image/png' });
      await testInfo.attach('play-shortcut-bounds', { body: JSON.stringify(bounds), contentType: 'application/json' });
      expect(bounds.clips.every(clip => bounds.top >= clip.top && bounds.bottom <= clip.bottom), JSON.stringify(bounds)).toBe(true);
    });

    test('first-pack actions stay on screen at 320px with 200% text', async ({ page }, testInfo) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await resize(page, { width: 320, height: 800 });
      await page.goto('/play');
      const getPack = page.getByRole('button', { name: text.getPack, exact: true });
      const importFile = page.getByRole('button', { name: text.importFile, exact: true });
      const guide = page.getByRole('link', { name: text.guide, exact: true });
      await expect(getPack).toBeVisible();
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      const measurements = await Promise.all([getPack, importFile, guide].map(control => control.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return { text: el.textContent, left: rect.left, right: rect.right, height: rect.height,
          inside: rect.left >= 0 && rect.right <= document.documentElement.clientWidth };
      })));
      // The screen is taller than this viewport at 200%; scroll before capturing.
      await guide.scrollIntoViewIfNeeded();
      await testInfo.attach('first-pack-actions', { body: await page.screenshot(), contentType: 'image/png' });
      await testInfo.attach('first-pack-action-bounds', { body: JSON.stringify(measurements), contentType: 'application/json' });
      expect(measurements.every(control => control.inside), JSON.stringify(measurements)).toBe(true);
      expect(measurements[0].height, 'the primary action is at least 48 px tall').toBeGreaterThanOrEqual(48);
      expect(Math.min(measurements[1].height, measurements[2].height), 'secondary actions are at least 44 px tall').toBeGreaterThanOrEqual(44);
      await expect(guide).toHaveAttribute('href', '/docs/get-started');
      await expect(guide).toHaveAttribute('target', '_blank');
      await expectFileChooser(page, importFile);
      await expectStoreOpens(page, getPack);
    });

    // One test per screen size, with the same checks. All three sizes in one test made about 25 browser
    // calls, and on a busy machine each took 0.3-4 s, which did not fit one test's time limit.
    for (const viewport of viewports) {
      test(`every control works on a phone-width screen with no saved packs at ${viewport.width}x${viewport.height}`, async ({ page, context }) => {
        // Check controls independently of decorative motion; set this before the app mounts.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const database = await connectStore(context, storeCount);
        await page.goto('/play');
        await database.publish(storeCount);
        const theme = page.getByRole('button', { name: text.theme, exact: true });
        const getPack = page.getByRole('button', { name: text.getPack, exact: true });
        const importFile = page.getByRole('button', { name: text.importFile, exact: true });
        const guide = page.getByRole('link', { name: text.guide, exact: true });
        await resize(page, viewport);
        await expectAllReachable({ theme, getPack, importFile, guide });
        // One way into the store and one import, with no count of packs, plays or store items.
        await expect(page.getByRole('button', { name: text.import, exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: new RegExp(`^${text.store}`) })).toHaveCount(0);
        await expect(page.getByText(String(storeCount))).toHaveCount(0);
        await expectFileChooser(page, theme);
        await expectStoreOpens(page, getPack);
        await expectFileChooser(page, importFile);
      });
    }

    test('the bar and the first pack fit a short screen at every narrow width', async ({ page, context }) => {
      test.setTimeout(90_000);
      await showStoreCount(page, context, text, () => importSavedPack(page, '/play'));
      const row = page.getByRole('option', { name: new RegExp(packTitle) });
      // Wide windows place some of the buttons elsewhere, so start narrow.
      await resize(page, { width: widths[0], height: 568 });
      // The bar keeps the same elements at every narrow width; only CSS wrapping moves them. Find them once,
      // then let one browser call per width resize, settle and measure: a busy machine makes each call slow.
      const named = Object.entries(bar(page, text));
      const names = named.map(([name]) => name);
      const elements = await Promise.all(named.map(([, control]) => control.elementHandle()));
      try {
        for (const width of widths) {
          const measurements = await measureElements(page, elements, { viewport: { width, height: 568 }, transitions: true });
          expectReachable(names.map(name => `${name} at ${width}px`), measurements);
          expect(measurements[names.indexOf('search')].box.width, `search box width at ${width}px`).toBeGreaterThanOrEqual(112);
          await expect(row, `first pack at ${width}px`).toBeInViewport({ ratio: 0.99 });
        }
      } finally {
        await Promise.all(elements.map(element => element.dispose()));
      }
    });

    test('every control works on a phone-width screen with a saved pack', async ({ page, context }) => {
      // Check controls independently of decorative motion; set this before the app mounts.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      test.setTimeout(90_000);
      await showStoreCount(page, context, text, () => importSavedPack(page, '/play'));
      const controls = bar(page, text);
      const row = page.getByRole('option', { name: new RegExp(packTitle) });
      for (const viewport of viewports) {
        await resize(page, viewport);
        await expect(row).toBeInViewport({ ratio: 0.99 });

        await controls.search.click();
        await page.keyboard.type('no such pack');
        await expect(controls.search).toHaveValue('no such pack');
        await expect(row).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(row).toBeVisible();

        await controls.sort.click();
        await page.getByRole('button', { name: text.sort[0], exact: true }).last().click();
        const direction = await controls.direction.getAttribute('aria-label');
        await controls.direction.click();
        await expect(controls.direction).not.toHaveAttribute('aria-label', direction!);
        await controls.sort.click();
        await page.getByRole('button', { name: text.sort[2], exact: true }).last().click();

        // Themes are added in the settings, which take the whole screen here.
        await controls.settings.click();
        await expect(row).toBeHidden();
        await expectFileChooser(page, page.getByRole('button', { name: text.addTheme, exact: true }));
        await page.getByRole('button', { name: text.back, exact: true }).click();
        await expect(controls.settings).toBeFocused();
        await expect(row).toBeVisible();
        await expectStoreOpens(page, controls.store);
        await expectFileChooser(page, controls.import);
      }
    });

    test('the search box and the first pack stay usable at 320px with 200% text', async ({ page, context }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await showStoreCount(page, context, text, () => importSavedPack(page, '/play'));
      const controls = bar(page, text);
      const row = page.getByRole('option', { name: new RegExp(packTitle) });
      await expect(row).toBeVisible();
      await resize(page, { width: 320, height: 800 });
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      // Measure every control after the text resize has finished moving the layout.
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
      await expectAllReachable(controls);
      expect((await controls.search.boundingBox())!.width, 'search box width').toBeGreaterThanOrEqual(224);
      // A larger row scrolls within the list; its features must remain completely readable.
      await expect(row).toBeInViewport();
      for (const label of [row.getByText('LED', { exact: true }), row.getByText(text.locale === 'ko-KR' ? '자동재생' : 'Autoplay', { exact: true })]) {
        await label.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
        await expect(label).toBeInViewport({ ratio: 1 });
      }
    });
  });
}

// Include every reported short height and the widths where the counted store button wraps.
const shortScreens = [
  { width: 360, height: 600 },
  ...Array.from({ length: 16 }, (_, index) => ({ width: 340 + index * 10, height: 640 })),
  { width: 320, height: 640 }, { width: 320, height: 667 }, { width: 360, height: 700 },
];
const scrollSwitchScreens = [{ width: 320, height: 568 }, { width: 640, height: 360 }];
// Short enough that the details scroll in both layouts.
const scrolledDetailsScreens = [{ width: 320, height: 440 }, { width: 640, height: 360 }];

for (const text of locales) {
  for (const textScale of [100, 200]) {
    test.describe(`${text.locale} ${textScale}% text`, () => {
      test.use({ locale: text.locale, reducedMotion: 'reduce' });
      test('selected pack can start without scrolling on short phones', async ({ page, context }, testInfo) => {
        test.setTimeout(120_000);
        await showStoreCount(page, context, text, () => importSavedPack(page, '/play'));
        if (textScale === 200) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
        const row = page.getByRole('option', { name: new RegExp(packTitle) });
        if (await row.getAttribute('aria-selected') !== 'true') await row.click();
        await expect(row).toHaveAttribute('aria-selected', 'true');
        const play = page.getByRole('button', { name: text.play, exact: true });
        // Coming from the wide layout, the first narrow frame is drawn before the toolbar follows. Phones never cross it.
        await resize(page, shortScreens[0]);
        await expect(play).toBeInViewport({ ratio: 1 });
        const measurements = [];
        for (const viewport of [...shortScreens, ...(textScale === 100 ? scrollSwitchScreens : [])]) {
          await resize(page, viewport);
          // Never let locator.click scroll the details to disguise a clipped action.
          const state = await reachable(play);
          const search = await bar(page, text).search.boundingBox();
          const pack = await row.boundingBox();
          measurements.push({ ...viewport, state, searchWidth: search!.width, packHeight: pack!.height });
          if (viewport.width === 360 && viewport.height === 600) {
            await testInfo.attach('short-selected-pack', { body: await page.screenshot(), contentType: 'image/png' });
          }
          await testInfo.attach(`layout-${viewport.width}x${viewport.height}`, { body: JSON.stringify(measurements.at(-1)), contentType: 'application/json' });
          await expect(play).toBeInViewport({ ratio: 1 });
          expect(state, `play at ${viewport.width}x${viewport.height}`).toEqual({ inside: true, pressable: true });
          expect(search!.width, 'search box width').toBeGreaterThanOrEqual(180);
          if (textScale === 100) expect(pack!.height, 'default first pack height').toBe(56);
          else expect(pack!.height, 'enlarged row grows with its content').toBeGreaterThanOrEqual(56);
          // Enlarged rows can scroll inside the list; their complete feature labels are checked above.
          await expect(row).toBeInViewport({ ratio: textScale === 100 ? 0.99 : 0.1 });
        }
        // A visible button must actually open the pack and start sound from a pad.
        const decoded = await page.evaluate(() => window.browserProbe.audio.decoded.length);
        await play.click();
        await expectPads(page);
        await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded.length)).toBeGreaterThan(decoded);
        // Phone playback asks for landscape before accepting pad input.
        await resize(page, { width: 700, height: 360 });
        const pad = page.locator('[data-pad="0,0"]');
        const starts = await page.evaluate(() => window.browserProbe.audio.starts.length);
        await pad.click();
        await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBeGreaterThan(starts);
      });
    });
  }

  test.describe(`${text.locale} scrolled details`, () => {
    test.use({ locale: text.locale, reducedMotion: 'reduce' });
    for (const viewport of scrolledDetailsScreens) {
      test(`switching packs restores playback after scrolling at ${viewport.width}x${viewport.height}`, async ({ page, context }, testInfo) => {
        await showStoreCount(page, context, text, () => importSavedPack(page, '/play'));
        await page.locator('input[data-unipack-import]').setInputFiles(resolve('meta/unipack-conformance/chain-release-v1/packs/manual.uni'));
        await expectPads(page);
        await expect.poll(async () => (await savedRecords(page)).length).toBe(2);
        await page.goto('/play');
        await resize(page, viewport);
        const first = page.getByRole('option', { name: new RegExp(packTitle) });
        const second = page.getByRole('option', { name: /Chain Release v1 manual/ });
        const play = page.getByRole('button', { name: text.play, exact: true });
        for (const [from, to] of [[first, second], [second, first]]) {
          if (await from.getAttribute('aria-selected') !== 'true') await from.click();
          await expect(from).toHaveAttribute('aria-selected', 'true');
          const details = page.locator('div.overflow-y-auto').filter({ has: play });
          await details.evaluate(element => { element.scrollTop = element.scrollHeight; });
          await expect.poll(() => details.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
          // The actions hold still at the panel's bottom edge while the facts scroll.
          await expect(play).toBeInViewport({ ratio: 1 });
          expect(await reachable(play)).toEqual({ inside: true, pressable: true });
          await to.click();
          await expect(to).toHaveAttribute('aria-selected', 'true');
          await testInfo.attach('switched-pack', { body: await page.screenshot(), contentType: 'image/png' });
          // Check before clicking: Playwright would otherwise scroll a clipped button into view.
          await expect(play).toBeInViewport({ ratio: 1 });
          expect(await reachable(play)).toEqual({ inside: true, pressable: true });
          expect(await details.evaluate(element => element.scrollTop)).toBe(0);
        }
        await play.click();
        await expectPads(page);
      });
    }
  });
}
