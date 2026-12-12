import type { Page, Request, TestInfo } from '@playwright/test';

const probeTimeout = 750;
// Event elapsedMs uses the worker's monotonic clock; probe elapsedMs is a duration.
const stamp = () => ({ at: new Date().toISOString(), elapsedMs: performance.now() });

/** Event records only while a checked action is current; no page round trips on success. */
export function navigationDiagnostics(page: Page, info: TestInfo) {
  let current: {
    /** Host time when the test invokes the click/key action, before its promise resolves. */
    action: ReturnType<typeof stamp>;
    fromUrl: string;
    requests: { url: string; resourceType: string; start: ReturnType<typeof stamp>; end?: ReturnType<typeof stamp>; failure?: string }[];
  } | undefined;
  const requests = new Map<Request, NonNullable<typeof current>['requests'][number]>();
  let attached = false;
  const onRequest = (request: Request) => {
    if (!current || request.frame() !== page.mainFrame()) return;
    const url = new URL(request.url());
    if (request.resourceType() !== 'document' && !url.searchParams.has('_rsc')) return;
    const record = { url: request.url(), resourceType: request.resourceType(), start: stamp() };
    current.requests.push(record);
    requests.set(request, record);
  };
  const onEnd = (request: Request) => {
    const record = requests.get(request);
    if (!record) return;
    record.end = stamp();
    record.failure = request.failure()?.errorText;
    requests.delete(request);
  };
  page.on('request', onRequest);
  page.on('requestfinished', onEnd);
  page.on('requestfailed', onEnd);

  // Playwright's evaluate has no timeout option. Bound each one-shot query on the host,
  // whose clock still runs if the renderer is occupied or its virtual clock is paused.
  async function probe<T>(query: () => Promise<T>) {
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        query().then(value => ({ status: 'responded' as const, elapsedMs: performance.now() - start, value })),
        new Promise<{ status: 'no response'; elapsedMs: number }>(resolve => {
          timer = setTimeout(() => resolve({ status: 'no response', elapsedMs: performance.now() - start }), probeTimeout);
        }),
      ]);
    } catch (error) {
      return { status: 'error' as const, elapsedMs: performance.now() - start, error: String(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    begin() {
      current = { action: stamp(), fromUrl: page.url(), requests: [] };
      requests.clear();
      attached = false;
    },
    async attachFailure(error: unknown) {
      if (!current || attached) return;
      attached = true;
      const failure = stamp();
      const lastObservedUrl = page.url(); // Playwright's cached main-frame URL; never waits on the renderer.
      const [renderer, browser] = await Promise.all([
        probe(() => page.evaluate(() => location.href)),
        // Cookies are queried by the browser, without executing any page JavaScript.
        // Discard their contents; the response itself is the diagnostic.
        probe(async () => { await page.context().cookies(); return 'responded'; }),
      ]);
      await info.attach('navigation-failure', { contentType: 'application/json', body: JSON.stringify({
        ...current, failure, lastObservedUrl, error: String(error), probeTimeoutMs: probeTimeout,
        renderer: { query: 'location.href', ...renderer },
        browser: { query: 'browserContext.cookies', ...browser },
      }, null, 2) }).catch(attachmentError => {
        // An attachment problem must never replace the original navigation failure.
        console.warn(`Could not attach navigation diagnostics: ${attachmentError}`);
      });
    },
    dispose() {
      page.off('request', onRequest);
      page.off('requestfinished', onEnd);
      page.off('requestfailed', onEnd);
    },
  };
}
