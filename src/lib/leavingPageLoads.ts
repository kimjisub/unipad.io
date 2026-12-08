// WebKit, the engine of every iPhone browser, stops a page's loads as soon as a full-page navigation
// begins (a reload, an address typed, a link that loads a new document), yet keeps running and showing
// the old page until the next one arrives. What an in-app link was still loading then fails: the new
// page's data, or a piece of its code. Next replaces the old page with its "This page couldn't load"
// screen for the rest of that wait, which also reaches analytics as an exception; when the data failed
// before the new page could start on it, Next even sends the browser to the link's address instead of
// the one the person chose. While the page is leaving, such a failure is held instead: the next page
// replaces this one anyway. If the page is still here when the hold ends (the leave was cancelled, for
// example at a "leave this page?" prompt), the failure goes through as before. The hold outlasts a slow
// mobile page load, so a page that is really leaving never shows the screen.
export const LEAVING_HOLD_MS = 60_000;

type PageWindow = Pick<Window, 'addEventListener' | 'fetch' | 'setTimeout' | 'location'>;

// Next marks every request for page data, prefetches included, with this header. Arguments the check
// cannot read (a header value fetch itself refuses, an address that does not parse) are not page data, so
// the caller gets the real fetch's answer, rejection included, exactly as without this file.
function isPageData(input: RequestInfo | URL, init: RequestInit | undefined, origin: string): boolean {
  try {
    const request = typeof Request !== 'undefined' && input instanceof Request ? input : undefined;
    if (new Headers(init?.headers ?? request?.headers).get('rsc') !== '1') return false;
    return new URL(request ? request.url : String(input), origin).origin === origin;
  } catch {
    return false;
  }
}

// The script and style files Next loads for a page it opens: same origin, under /_next/.
function nextAssetElement(target: EventTarget | null, origin: string): EventTarget | undefined {
  const element = target as { tagName?: unknown; src?: unknown; href?: unknown } | null;
  const address = element?.tagName === 'SCRIPT' ? element.src : element?.tagName === 'LINK' ? element.href : undefined;
  if (typeof address !== 'string' || !URL.canParse(address)) return undefined;
  const url = new URL(address);
  return url.origin === origin && url.pathname.startsWith('/_next/') ? target! : undefined;
}

// Reading starts only when Next reads, so the response's other readers behave as before.
function holdBody(response: Response, settle: (error: unknown) => Promise<never>): Response {
  const { body } = response;
  if (!body) return response;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const held = new ReadableStream<Uint8Array>({
    async pull(controller) {
      reader ??= body.getReader();
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        return settle(error);
      }
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel: reason => (reader ?? body).cancel(reason),
  }, { highWaterMark: 0 });
  Object.defineProperty(response, 'body', { value: held, configurable: true });
  return response;
}

export function holdLoadFailuresWhileLeaving(win: PageWindow = window): void {
  let leftAt = -Infinity;
  const leaving = () => Date.now() < leftAt + LEAVING_HOLD_MS;
  const waiting = new Set<() => void>();
  // Resolves once the page has not been leaving for a whole hold; a later leave extends it.
  const leaveOver = () => new Promise<void>(resolve => {
    const check = () => {
      if (leaving()) return void win.setTimeout(check, leftAt + LEAVING_HOLD_MS - Date.now());
      waiting.delete(check);
      resolve();
    };
    waiting.add(check);
    check();
  });

  const stayed = () => {
    leftAt = -Infinity;
    for (const check of [...waiting]) check();
  };
  win.addEventListener('beforeunload', () => { leftAt = Date.now(); });
  // A page shown again from the back-forward cache is here: what it held goes through now.
  win.addEventListener('pageshow', stayed);
  // beforeunload also comes when nothing leaves: a "leave this page?" prompt answered with stay, or a
  // mailto: link in some browsers. A person pressing or typing on the page again shows it stayed, so its
  // next link fails or falls back to a full load as before instead of waiting out the hold. A leave the
  // person starts from the page (a link, a reload key) presses before beforeunload, so it is still held.
  win.addEventListener('pointerdown', stayed, true);
  win.addEventListener('keydown', stayed, true);

  // Only a network failure (TypeError) is held; an abort goes through at once.
  const settle = (error: unknown): Promise<never> => error instanceof TypeError && leaving()
    ? leaveOver().then(() => Promise.reject(error))
    : Promise.reject(error);

  const fetch = win.fetch;
  win.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const response = fetch.call(win, input, init);
    if (!isPageData(input, init, win.location.origin)) return response;
    return response.then(received => holdBody(received, settle), settle);
  }) as typeof fetch;

  // A file's load error reaches the window's capture listeners before the element's own handler, which
  // Next uses to report the failure. Stop it there while leaving, and send it again after the hold.
  const passed = new WeakSet<Event>();
  win.addEventListener('error', event => {
    const element = nextAssetElement(event.target, win.location.origin);
    if (!element || passed.has(event) || !leaving()) return;
    event.stopImmediatePropagation();
    void leaveOver().then(() => {
      const again = new Event('error');
      passed.add(again);
      element.dispatchEvent(again);
    });
  }, true);
}
