// WebKit, the engine of every iPhone browser, stops a page's loads as soon as a full-page navigation
// begins (a reload, an address typed, a link that loads a new document), yet keeps running and showing
// the old page until the next one arrives. What an in-app link was still loading then fails: the new
// page's data, or a piece of its code. Next replaces the old page with its "This page couldn't load"
// screen for the rest of that wait, which also reaches analytics as an exception; when the data failed
// before the new page could start on it, Next even sends the browser to the link's address instead of
// the one the person chose.
//
// iPhone Safari tells the page nothing before those loads fail: no beforeunload, and for a reload or a
// typed address no navigate event either; pagehide comes only when the next page replaces this one. So
// in WebKit such a failure is always held for a moment first; other engines keep the old page's loads
// until it is replaced, so there it goes through at once unless a leave was announced. A page that is really leaving is replaced within
// it; on a page that stays, the failure goes through once the moment is over, or at once when the
// person presses or types on the page. When the page did announce a leave (beforeunload, where it is
// sent, or a navigate event to another document) the hold lasts until the leave is long over, so a
// slow mobile load never shows the screen; if the page is still here then, the failure goes through.
export const SETTLE_MS = 5_000;
export const LEAVING_HOLD_MS = 60_000;

type PageWindow = Pick<Window, 'addEventListener' | 'fetch' | 'setTimeout' | 'location'> & {
  navigator: Pick<Navigator, 'vendor'>;
  /** The Navigation API, where the browser has it; TypeScript's DOM types do not describe it yet. */
  navigation?: Pick<EventTarget, 'addEventListener'>;
};

/** The parts of a Navigation API navigate event this file reads. */
type NavigateEvent = Event & { destination?: { sameDocument?: boolean }; downloadRequest?: string | null };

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
  // Every browser on iPhone and iPad, and Safari on the Mac, names this vendor.
  const webKit = win.navigator.vendor === 'Apple Computer, Inc.';
  let leftAt = -Infinity;
  const holding = () => webKit || Date.now() < leftAt + LEAVING_HOLD_MS;
  const waiting = new Set<() => void>();
  // Resolves once the failure is SETTLE_MS old and the page has not been leaving for a whole hold (a
  // later leave extends it), or as soon as the page shows it stayed.
  const settled = (failedAt: number) => new Promise<void>(resolve => {
    const release = () => {
      waiting.delete(release);
      resolve();
    };
    const check = () => {
      if (!waiting.has(release)) return;
      const until = Math.max(webKit ? failedAt + SETTLE_MS : -Infinity, leftAt + LEAVING_HOLD_MS);
      if (Date.now() >= until) return release();
      win.setTimeout(check, until - Date.now());
    };
    waiting.add(release);
    check();
  });
  const stayed = () => {
    leftAt = -Infinity;
    for (const release of [...waiting]) release();
  };

  const left = () => { leftAt = Date.now(); };
  win.addEventListener('beforeunload', left);
  // A link or script that loads another document. A download or an in-page navigation keeps the page.
  win.navigation?.addEventListener('navigate', event => {
    const { destination, downloadRequest } = event as NavigateEvent;
    if (destination?.sameDocument === false && downloadRequest == null) left();
  });
  // A page shown again from the back-forward cache is here: what it held goes through now.
  win.addEventListener('pageshow', stayed);
  // beforeunload and navigate also come when nothing leaves: a "leave this page?" prompt answered with
  // stay, or a mailto: link. A person pressing or typing on the page shows it stayed, so its next link
  // fails or falls back to a full load as before instead of waiting out a hold. A leave the person
  // starts from the page (a link, a reload key) presses before it begins, so it is still held.
  win.addEventListener('pointerdown', stayed, true);
  win.addEventListener('keydown', stayed, true);

  // Only a network failure (TypeError) is held; an abort goes through at once.
  const settle = (error: unknown): Promise<never> => error instanceof TypeError && holding()
    ? settled(Date.now()).then(() => Promise.reject(error))
    : Promise.reject(error);

  const fetch = win.fetch;
  win.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const response = fetch.call(win, input, init);
    if (!isPageData(input, init, win.location.origin)) return response;
    return response.then(received => holdBody(received, settle), settle);
  }) as typeof fetch;

  // A file's load error reaches the window's capture listeners before the element's own handler, which
  // Next uses to report the failure. Stop it there, and send it again after the hold.
  const passed = new WeakSet<Event>();
  win.addEventListener('error', event => {
    const element = nextAssetElement(event.target, win.location.origin);
    if (!element || passed.has(event) || !holding()) return;
    event.stopImmediatePropagation();
    void settled(Date.now()).then(() => {
      const again = new Event('error');
      passed.add(again);
      element.dispatchEvent(again);
    });
  }, true);
}
