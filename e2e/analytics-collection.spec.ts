import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { installationResponse } from './browser';

// Use Google's executable tag rather than the common fixture, which blocks it.
// The fake ID intentionally differs from the build's G-FAKE-CI configuration.
const MEASUREMENT_ID = 'G-FAKECI';
let tagScript: string;

test.beforeAll(async ({ request }) => {
  const response = await request.get(`https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`);
  expect(response.ok(), 'Google tag script must be available for the transmission test').toBe(true);
  tagScript = await response.text();
});

async function startCollector() {
  // Each test owns its listener and array: late deliveries from another page
  // session cannot be mistaken for an opt-out leaking analytics.
  const received: { url: string; body: string }[] = [];
  const collector = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ url: req.url!, body });
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' });
      res.end();
    });
  });
  await new Promise<void>(resolve => collector.listen(0, '127.0.0.1', resolve));
  const address = collector.address();
  if (!address || typeof address === 'string') throw new Error('collector did not bind');
  return {
    url: `http://127.0.0.1:${address.port}`,
    received,
    close: () => new Promise<void>((resolve, reject) => collector.close(error => error ? reject(error) : resolve())),
  };
}

async function prepare(context: BrowserContext, baseURL: string, ordinary: boolean, collectorURL: string) {
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL || url.origin === collectorURL) return route.continue();
    if (url.hostname === 'www.googletagmanager.com' && url.pathname === '/gtag/js') {
      return route.fulfill({ contentType: 'application/javascript', body: tagScript });
    }
    if (url.hostname === 'firebase.googleapis.com') {
      return route.fulfill({ json: { appId: '1:000000000000:web:fake-ci-placeholder', measurementId: MEASUREMENT_ID } });
    }
    if (url.hostname === 'firebaseinstallations.googleapis.com') return route.fulfill({ json: installationResponse(url) });
    if (url.hostname === 'firebaseremoteconfig.googleapis.com') return route.fulfill({ json: { entries: {} } });
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/.*/, socket => socket.close());
  await context.addInitScript(({ ordinary, collectorURL }) => {
    // All engines normally expose webdriver=true. Only the control/marker cases
    // shadow the navigator getter before application code to model ordinary Safari.
    if (ordinary) Object.defineProperty(navigator, 'webdriver', { get: () => false });
    const state = window as unknown as { dataLayer: IArguments[]; gtag: (...args: unknown[]) => void };
    // Independent native tail probes prove this collector sees requests made
    // while a document leaves, beyond Playwright's routing lifetime.
    addEventListener('pagehide', () => {
      const path = encodeURIComponent(location.pathname);
      navigator.sendBeacon(`${collectorURL}/tail?kind=beacon&path=${path}`, 'tail');
      void fetch(`${collectorURL}/tail?kind=keepalive&path=${path}`, {
        method: 'POST', body: 'tail', keepalive: true, mode: 'no-cors',
      }).catch(() => {});
    });
    state.dataLayer = [];
    state.gtag = function (...args: unknown[]) {
      if (args[0] === 'config') {
        Object.assign(args[2] as object, { transport_url: collectorURL });
      }
      // Match the native gtag queue format consumed by Google's script.
      // eslint-disable-next-line prefer-rest-params
      state.dataLayer.push(arguments);
    };
  }, { ordinary, collectorURL });
}

const queued = (page: Page) => page.evaluate(() =>
  ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? [])
    .map(entry => Array.from(entry)));

for (const condition of ['ordinary', 'webdriver', 'marker'] as const) {
  test(`${condition}: real Google tag collection through navigation and page close`, async ({ page, context, baseURL, browserName }, testInfo) => {
    test.setTimeout(60_000);
    const collector = await startCollector();
    const { received } = collector;
    const hits = () => received.filter(request => request.url.startsWith('/g/collect'));
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const destinations = ['/play' + (condition === 'marker' ? '?no_analytics=1' : ''), '/docs'];
    const observations: { webdriver: boolean; url: string; disabled: boolean; queue: unknown[][] }[] = [];
    // Chromium can discard the beacon when its page closes, even when the
    // keepalive reaches this server. Require that native teardown delivery on
    // every run; retain both probe results in the attachment for all engines.
    const requiredTailKinds = browserName === 'chromium' ? ['keepalive'] : ['beacon', 'keepalive'];
    // Firefox delivers both probes when /play is left for /docs, but when the
    // tab closes it loses one or both of the requests started in pagehide,
    // a different one from run to run. The loss stays with request routing
    // removed and with the collector's connections still open, and nothing
    // reaches the collector for it. So the closing page must deliver at least
    // one probe there: that still proves this collector sees what a closing
    // page sends.
    const closeNeedsEveryKind = browserName !== 'firefox';
    try {
      await prepare(context, baseURL!, condition !== 'webdriver', collector.url);
      for (const destination of destinations) {
        // goto forces a new document, proving the opt-out survives full navigation.
        const previousHits = hits().length;
        await page.goto(destination);
        await expect.poll(async () => (await queued(page)).some(([cmd, name]) => cmd === 'event' && name === 'page_view')).toBe(true);
        await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { google_tag_manager?: unknown }).google_tag_manager))).toBe(true);
        const state = await page.evaluate(id => ({
          webdriver: navigator.webdriver,
          url: location.href,
          disabled: Reflect.get(window, `ga-disable-${id}`) === true,
        }), MEASUREMENT_ID);
        observations.push({ ...state, queue: await queued(page) });
        expect(state.webdriver).toBe(condition === 'webdriver');
        if (condition === 'ordinary') await expect.poll(() => hits().length).toBeGreaterThan(previousHits);
        // Let the actual tag's event batching/engagement timers run before leaving.
        await page.waitForTimeout(1_200);
      }
      await page.close();
      // Keep listening beyond Playwright's page lifetime, and wait for an actual
      // delivery rather than assuming teardown finished after a fixed delay.
      const tailArrived = (kind: string, path: string) =>
        received.some(hit => hit.url === `/tail?kind=${kind}&path=${encodeURIComponent(path)}`);
      for (const kind of requiredTailKinds) {
        await expect.poll(() => tailArrived(kind, '/play'), { message: `native ${kind} on leaving /play` }).toBe(true);
      }
      if (closeNeedsEveryKind) {
        for (const kind of requiredTailKinds) {
          await expect.poll(() => tailArrived(kind, '/docs'), { message: `native ${kind} on leaving /docs` }).toBe(true);
        }
      } else {
        await expect.poll(() => requiredTailKinds.some(kind => tailArrived(kind, '/docs')),
          { message: `a native ${requiredTailKinds.join(' or ')} on closing /docs` }).toBe(true);
      }
    } finally {
      // Finish the page session and drain in-flight requests before evaluating
      // the final count. Preserve the collector's raw record on failures too.
      await context.close();
      await collector.close();
      await testInfo.attach('collection', { body: JSON.stringify({ condition, collectorURL: collector.url, requiredTailKinds, closeNeedsEveryKind, observations, received }, null, 2), contentType: 'application/json' });
    }
    expect(errors).toEqual([]);
    if (condition === 'ordinary') {
      expect(hits().length).toBeGreaterThan(0);
      expect(hits().some(hit => (hit.url + hit.body).includes('en=page_view'))).toBe(true);
    } else {
      expect(received.filter(hit => !hit.url.startsWith('/tail?'))).toEqual([]);
      expect(observations.every(state => state.disabled)).toBe(true);
    }
  });
}

// The home page leaves a web-button press for /play to send. It goes the same way as every other event, so
// the opt-out conditions above keep it from leaving the browser, and /play takes it either way.
for (const condition of ['ordinary', 'webdriver', 'marker'] as const) {
  test(`${condition}: a home web-button press is sent from /play only when collection is allowed`, async ({ page, context, baseURL }, testInfo) => {
    test.setTimeout(60_000);
    const collector = await startCollector();
    const { received } = collector;
    const webPresses = () => received.filter(request => request.url.startsWith('/g/collect'))
      .reduce((count, hit) => count + (hit.url + '\n' + hit.body).split('en=home_web_click').length - 1, 0);
    const heldPress = () => page.evaluate(() => sessionStorage.getItem('unipad:home-start-held-press'));
    const queuedWebPresses = async () => (await queued(page)).filter(([cmd, name]) => cmd === 'event' && name === 'home_web_click').length;
    try {
      await prepare(context, baseURL!, condition !== 'webdriver', collector.url);
      await page.goto('/' + (condition === 'marker' ? '?no_analytics=1' : ''));
      // The home page is heavier than /play and /docs: on a busy Mac its page view took over 5 s once.
      await expect.poll(async () => (await queued(page)).some(([cmd, name]) => cmd === 'event' && name === 'page_view'), { timeout: 15_000 }).toBe(true);
      await Promise.all([
        page.waitForURL(url => url.pathname.endsWith('/play')),
        page.locator('#hero a[data-start-link="web"]:visible').click(),
      ]);
      await expect.poll(queuedWebPresses, { timeout: 15_000 }).toBe(1);
      expect(await heldPress()).toBeNull();
      expect(await page.evaluate(() => navigator.webdriver)).toBe(condition === 'webdriver');
      if (condition === 'ordinary') await expect.poll(webPresses, { timeout: 15_000 }).toBeGreaterThan(0);
      // Let the tag's batching timers run, then leave so anything still held would be sent.
      await page.waitForTimeout(1_200);
      await page.close();
      await expect.poll(() => received.some(hit => hit.url.startsWith('/tail?kind=keepalive'))).toBe(true);
    } finally {
      await context.close();
      await collector.close();
      await testInfo.attach('collection', { body: JSON.stringify({ condition, received }, null, 2), contentType: 'application/json' });
    }
    if (condition === 'ordinary') {
      expect(webPresses()).toBe(1);
    } else {
      expect(received.filter(hit => !hit.url.startsWith('/tail?'))).toEqual([]);
    }
  });
}

// A visitor can press the web button before analytics starts on the home page: Firebase first checks that
// the browser supports its storage, and only then would it store the address's opt-out for the tab. The
// press still reaches /play, and an opted-out visit must stay opted out there.
for (const condition of ['ordinary', 'marker'] as const) {
  test(`${condition}: a web-button press made before analytics starts keeps the visit's collection choice`, async ({ page, context, baseURL }, testInfo) => {
    test.setTimeout(60_000);
    const collector = await startCollector();
    const { received } = collector;
    const webPresses = () => received.filter(request => request.url.startsWith('/g/collect'))
      .reduce((count, hit) => count + (hit.url + '\n' + hit.body).split('en=home_web_click').length - 1, 0);
    const queuedWebPresses = async () => (await queued(page)).filter(([cmd, name]) => cmd === 'event' && name === 'home_web_click').length;
    const tabState = () => page.evaluate(id => ({
      url: location.href,
      optOut: sessionStorage.getItem('unipad:analytics-disabled'),
      held: sessionStorage.getItem('unipad:home-start-held-press'),
      disabled: Reflect.get(window, `ga-disable-${id}`) === true,
      started: ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? []).some(entry => entry[0] === 'config'),
    }), MEASUREMENT_ID);
    let before: Awaited<ReturnType<typeof tabState>> | undefined;
    let after: Awaited<ReturnType<typeof tabState>> | undefined;
    try {
      await prepare(context, baseURL!, true, collector.url);
      await context.addInitScript(() => {
        const probe = window as unknown as { heroListening?: boolean; supportHeld?: boolean };
        const listen = EventTarget.prototype.addEventListener;
        EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<EventTarget['addEventListener']>) {
          if ((this as Element).id === 'hero' && args[0] === 'click') probe.heroListening = true;
          return listen.apply(this, args);
        };
        if (location.pathname !== '/') return;
        // Hold only the success of Firebase's storage support check on the home page, for longer than the test
        // stays there.
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (this: IDBFactory, ...args: Parameters<IDBFactory['open']>) {
          const request = open.apply(this, args);
          if (args[0] === 'validate-browser-context-for-indexeddb-analytics-module') {
            probe.supportHeld = true;
            let onsuccess: IDBOpenDBRequest['onsuccess'] = null;
            Object.defineProperty(request, 'onsuccess', { configurable: true, get: () => onsuccess, set: handler => { onsuccess = handler; } });
            request.addEventListener('success', event => setTimeout(() => onsuccess?.call(request, event), 30_000));
          }
          return request;
        };
      });
      await page.goto('/' + (condition === 'marker' ? '?no_analytics=1' : ''));
      await expect.poll(() => page.evaluate(() => {
        const probe = window as unknown as { heroListening?: boolean; supportHeld?: boolean };
        return Boolean(probe.heroListening && probe.supportHeld);
      }), { timeout: 15_000 }).toBe(true);
      before = await tabState();
      await Promise.all([
        page.waitForURL(url => url.pathname.endsWith('/play')),
        page.locator('#hero a[data-start-link="web"]:visible').click(),
      ]);
      await expect.poll(queuedWebPresses, { timeout: 15_000 }).toBe(1);
      after = await tabState();
      if (condition === 'ordinary') await expect.poll(webPresses, { timeout: 15_000 }).toBeGreaterThan(0);
      // Let the tag's batching timers run, then leave so anything still held would be sent.
      await page.waitForTimeout(1_200);
      await page.close();
      await expect.poll(() => received.some(hit => hit.url.startsWith('/tail?kind=keepalive'))).toBe(true);
    } finally {
      await context.close();
      await collector.close();
      await testInfo.attach('collection', { body: JSON.stringify({ condition, before, after, received }, null, 2), contentType: 'application/json' });
    }
    // Analytics had not started on the home page when it was pressed.
    expect(before?.started).toBe(false);
    expect(after?.held).toBeNull();
    if (condition === 'ordinary') {
      expect(after?.disabled).toBe(false);
      expect(webPresses()).toBe(1);
    } else {
      expect(after?.optOut).toBe('1');
      expect(after?.disabled).toBe(true);
      expect(received.filter(hit => !hit.url.startsWith('/tail?'))).toEqual([]);
    }
  });
}
