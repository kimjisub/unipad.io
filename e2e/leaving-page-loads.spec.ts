import { test as base, expect, type PageErrors } from './browser';
import type { Page } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// The guide's data is about 56 KB. With its first 10 KB the page has started on the guide and waits for
// the rest; with only 2 KB a cut-off stream takes another path (Next falls back to a full page load).
const PART_BYTES = 10_000;

/** What of the guide is still loading when the page is left: the rest of its data, or its script files. */
type Loading = 'data' | 'code';

// Sits between the browser and the test server and keeps part of the guide from arriving, as a slow
// network does: either the rest of the guide's data stream, or the script files the guide needs. It
// also holds the guide's prefetches, so the link has to load the page itself, and holds the next
// document until the test lets it through, so the old page stays on screen meanwhile.
class PageLoadProxy {
  loading: Loading = 'data';
  /** Break the data stream after its first part instead of keeping it open, as a failing network does. */
  breakStream = false;
  /** The part of the guide that is kept back has been asked for: its data started, or a script was held. */
  readonly guideLoading: Promise<void>;
  /** The browser gave up what was held: the page stopped its own loads. */
  readonly guideClosed: Promise<void>;
  private holdScripts = false;
  private holdDocuments = false;
  private release!: () => void;
  private readonly released = new Promise<void>(resolve => { this.release = resolve; });

  private constructor(private readonly server: http.Server, private readonly target: string) {
    let loading!: () => void;
    let closed!: () => void;
    this.guideLoading = new Promise(resolve => { loading = resolve; });
    this.guideClosed = new Promise(resolve => { closed = resolve; });
    server.on('request', (request: http.IncomingMessage, response: http.ServerResponse) => {
      const url = request.url ?? '/';
      const guide = url.startsWith('/docs/guide?');
      if (guide && request.headers['next-router-prefetch']) return;
      if (guide && request.headers.rsc === '1' && this.loading === 'data') {
        response.on('close', closed);
        return this.forward(request, response, () => {
          loading();
          if (this.breakStream) response.destroy();
        });
      }
      if (this.holdScripts && /^\/_next\/static\/chunks\/[^?]+\.js(\?|$)/.test(url)) {
        // Next tries a failed script once more. Once the page is leaving that try fails at once,
        // so a failure that is not held shows within the test's look at the old page.
        if (this.holdDocuments) return void response.destroy();
        response.on('close', closed);
        return loading();
      }
      const document = !request.headers.rsc && request.headers.accept?.includes('text/html');
      if (document && this.holdDocuments) return void this.released.then(() => this.forward(request, response));
      this.forward(request, response);
    });
  }

  static async start(target: string) {
    const server = http.createServer();
    const proxy = new PageLoadProxy(server, target);
    await new Promise<void>(resolve => server.listen(0, 'localhost', resolve));
    return proxy;
  }

  get origin() {
    return `http://localhost:${(this.server.address() as AddressInfo).port}`;
  }

  /** From now on, the guide's part chosen by `loading` is kept back. The data is always cut when asked for. */
  keepGuideBack() {
    this.holdScripts = this.loading === 'code';
  }

  /** The next documents wait until `letDocumentsThrough`. */
  holdNextDocuments() {
    this.holdDocuments = true;
  }

  /** The next document and its script files load; what was held before stays held. */
  letDocumentsThrough() {
    this.holdDocuments = false;
    this.holdScripts = false;
    this.release();
  }

  /** With `onPart`, only the stream's first PART_BYTES are sent, and the stream is left open. */
  private forward(request: http.IncomingMessage, response: http.ServerResponse, onPart?: () => void) {
    const { host } = new URL(this.target);
    const headers = { ...request.headers, host };
    // Uncompressed, so the part sent is a fixed share of the page data.
    if (onPart) delete headers['accept-encoding'];
    const upstream = http.request(new URL(request.url ?? '/', this.target), { method: request.method, headers }, answer => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      if (!onPart) return void answer.pipe(response);
      let sent = 0;
      answer.on('data', (chunk: Buffer) => {
        if (sent >= PART_BYTES) return;
        const part = chunk.subarray(0, PART_BYTES - sent);
        sent += part.length;
        response.write(part);
        if (sent >= PART_BYTES) onPart();
      });
    });
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
  }

  async close() {
    this.letDocumentsThrough();
    this.server.closeAllConnections();
    await new Promise(resolve => this.server.close(resolve));
  }
}

const test = base.extend<{ pageLoads: PageLoadProxy }>({
  pageLoads: async ({}, provide) => {
    const proxy = await PageLoadProxy.start(test.info().project.use.baseURL!);
    await provide(proxy);
    await proxy.close();
  },
  // Every page of these tests goes through the proxy; the page-error check allows only its origin.
  baseURL: async ({ pageLoads }, provide) => {
    await provide(pageLoads.origin);
  },
});

const guideLink = 'a[href="/docs/guide#launchpad"]';

const leaves = {
  reload: page => page.reload(),
  'typed address': page => page.goto('/docs/terms'),
  'link to a new document': (page, checkedPage) =>
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full-page load is the point
    checkedPage.navigate(() => page.evaluate(() => { location.href = '/docs/terms'; }), { waitForDocument: true }),
} satisfies Record<string, (page: Page, checkedPage: PageErrors) => Promise<unknown>>;

// iPhone Safari sends no beforeunload, so the page learns of a reload or a typed address only when the
// next page replaces it. Desktop WebKit sends it; these tests also run with it kept from the page.
const hidesBeforeunload = {
  'with beforeunload': false,
  'without beforeunload, as iPhone Safari': true,
};

for (const loading of ['data', 'code'] as const) {
  for (const [leave, start] of Object.entries(leaves)) for (const [announce, silent] of Object.entries(hidesBeforeunload)) {
    test(`the page stays as it was when it is left by a ${leave} while an in-app link loads its ${loading}, ${announce}`, async ({ page, checkedPage, pageLoads, browserName }) => {
      test.skip(browserName !== 'webkit', 'only WebKit stops a page’s loads as soon as a full-page navigation starts');
      // At the window itself capture listeners run first, so this one keeps the event from every other.
      if (silent) await page.addInitScript(() => addEventListener('beforeunload', event => event.stopImmediatePropagation(), true));
      pageLoads.loading = loading;
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto('/');
      await page.locator(guideLink).waitFor();
      pageLoads.keepGuideBack();
      await page.locator(guideLink).click();
      await pageLoads.guideLoading;
      pageLoads.holdNextDocuments();
      const left = start(page, checkedPage);
      await pageLoads.guideClosed;
      // The old page keeps running and showing until the next document arrives; locators wait for that
      // document, so the old page is read directly. Give a failure there the time a frame takes on a busy
      // machine to replace the page. Next's error screen replaces the whole site layout; the old page may
      // still show the home page or already the guide, with the part that waits for its code empty.
      const shown = await page.evaluate(async () => {
        await new Promise(resolve => setTimeout(resolve, 1_000));
        const main = document.getElementById('main-content');
        return Boolean(main?.checkVisibility() && main.innerText.trim());
      });
      expect(shown, 'the site layout and its content are still on screen').toBe(true);
      expect(checkedPage.errors).toEqual([]);
      pageLoads.letDocumentsThrough();
      await left;
      await expect(page.locator('h1').first()).toBeVisible();
    });
  }
}

// Not kept while the page stays: Next asks for the data again and then opens the guide as a full page.
// WebKit first holds the failure for a moment (iPhone Safari would not say whether the page is leaving),
// other engines pass it on at once. A hold that never ended would keep the link from ever arriving.
test('a stream that breaks while the page stays still lets the link open its page', async ({ page, checkedPage, pageLoads, browserName }) => {
  pageLoads.breakStream = true;
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/');
  // The full page load replaces the document, cutting off the old page's Firebase requests.
  await checkedPage.navigate(() => page.locator(guideLink).click(), { waitForDocument: true });
  await pageLoads.guideClosed;
  // The moment WebKit holds a failure (SETTLE_MS, 5 s), plus the expectation's usual 5 s.
  await expect(page).toHaveURL(/\/docs\/guide#launchpad$/, { timeout: browserName === 'webkit' ? 10_000 : 5_000 });
  await expect(page.locator('#launchpad')).toBeAttached();
});
