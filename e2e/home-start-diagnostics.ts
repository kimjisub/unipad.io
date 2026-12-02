import type { Page, TestInfo } from '@playwright/test';

/** Fresh contexts share one worker/browser in the opt-in series; failures are never retried. */
export function homeStartSettingsCases(series = process.env.E2E_HOME_START_SERIES === '1'): string[] {
  const title = 'a web press made while analytics is still fetching its settings is recorded on /play';
  return Array.from({ length: series ? 30 : 1 }, (_, index) => series ? `${title} (context ${index + 1}/30)` : title);
}

/** Runs before application scripts; observes the original calls without retrying or completing them. */
export function installHomeStartObserver({ binding }: { binding: string }) {
  const heldKey = 'unipad:home-start-held-press';
  const emit = (event: string, details: object = {}) => {
    const report = Reflect.get(window, binding) as (entry: object) => Promise<void>;
    // Delivery must not turn a page being replaced into an unhandled rejection.
    void report({ event, document: performance.timeOrigin, page: location.pathname, at: performance.now(), ...details }).catch(() => {});
  };
  const errorName = (error: unknown) => error instanceof Error || error instanceof DOMException ? error.name : typeof error;
  emit('document', { cookies: navigator.cookieEnabled, indexedDB: 'indexedDB' in window });
  for (const event of ['DOMContentLoaded', 'load', 'pagehide']) addEventListener(event, () => emit(event));

  let sequence = 0;
  for (const method of ['open', 'deleteDatabase'] as const) {
    const original = IDBFactory.prototype[method];
    // Both methods return the original native request and preserve synchronous exceptions.
    const observe = function (this: IDBFactory, ...args: [string, number?]) {
      const id = ++sequence;
      const stack = new Error().stack;
      emit(`idb:${method}:call`, { id, name: args[0], stack });
      let request: IDBOpenDBRequest;
      try { request = Reflect.apply(original, this, args); }
      catch (error) { emit(`idb:${method}:throw`, { id, error: errorName(error) }); throw error; }
      for (const event of ['success', 'error', 'blocked', 'upgradeneeded']) request.addEventListener(event, () => {
        emit(`idb:${method}:${event}`, { id, error: request.readyState === 'done' ? request.error?.name : undefined });
        if (event === 'upgradeneeded' && request.transaction) {
          for (const end of ['complete', 'abort', 'error']) request.transaction.addEventListener(end, () => emit(`idb:upgrade:${end}`, { id }));
        }
      });
      return request;
    };
    Reflect.set(IDBFactory.prototype, method, observe);
  }

  for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
    const original = Storage.prototype[method];
    Reflect.set(Storage.prototype, method, function (this: Storage, ...args: string[]) {
      const observe = args[0] === heldKey;
      if (observe) emit(`held:${method}:call`, { stack: new Error().stack });
      try {
        const result = Reflect.apply(original, this, args);
        if (observe) emit(`held:${method}:return`, { value: result, written: method === 'setItem' ? args[1] : undefined });
        return result;
      } catch (error) {
        if (observe) emit(`held:${method}:throw`, { error: errorName(error) });
        throw error;
      }
    });
  }

  // Observe assignments without wrapping the function the SDK adopts as its core gtag function.
  let gtag = Reflect.get(window, 'gtag');
  Object.defineProperty(window, 'gtag', {
    configurable: true,
    get: () => gtag,
    set: value => { emit('gtag:assigned', { type: typeof value }); gtag = value; },
  });
  for (const method of ['addEventListener', 'removeEventListener'] as const) {
    const original = EventTarget.prototype[method];
    Reflect.set(EventTarget.prototype, method, function (this: EventTarget, ...args: Parameters<EventTarget['addEventListener']>) {
      if ((this as Element).id === 'hero' && args[0] === 'click') emit(`hero:${method}`);
      return original.apply(this, args);
    });
  }
}

/** Collects in Node immediately, so the previous document's observations survive navigation. */
export async function homeStartDiagnostics(page: Page, info: TestInfo) {
  const entries: object[] = [];
  const record = (entry: object) => entries.push({ receivedAt: Date.now(), ...entry });
  const binding = '__homeStartDiagnostic';
  await page.exposeBinding(binding, (source, entry: object) => {
    record({ ...entry, mainFrame: source.frame === page.mainFrame() });
  });
  await page.addInitScript(installHomeStartObserver, { binding });
  page.on('console', message => record({ event: 'console', type: message.type(), text: message.text() }));
  page.on('pageerror', error => record({ event: 'pageerror', name: error.name, message: error.message }));
  const requestDetails = (request: import('@playwright/test').Request) => {
    const url = new URL(request.url());
    return { url: url.origin + url.pathname, type: request.resourceType(), referer: request.headers().referer };
  };
  page.on('request', request => record({ event: 'request', ...requestDetails(request) }));
  page.on('requestfinished', request => record({ event: 'requestfinished', ...requestDetails(request) }));
  page.on('requestfailed', request => record({ event: 'requestfailed', ...requestDetails(request), failure: request.failure() }));
  return {
    record,
    snapshot: async (phase: string) => {
      const state = await page.evaluate(() => {
        const layer = Reflect.get(window, 'dataLayer') as IArguments[] | undefined;
        const recorder = Reflect.get(window, 'homeStartRecorder') as { layer: IArguments[]; push: unknown } | undefined;
        return {
          document: performance.timeOrigin, page: location.pathname, at: performance.now(),
          held: sessionStorage.getItem('unipad:home-start-held-press'),
          commands: layer?.map(entry => Array.from(entry)),
          sameLayer: recorder?.layer === layer, samePush: recorder?.push === layer?.push,
          heroBound: Reflect.get(window, 'heroBound'), gtag: typeof Reflect.get(window, 'gtag'),
        };
      });
      record({ event: 'snapshot', phase, ...state });
    },
    attach: async () => {
      await info.attach('home-start-initialization', { body: JSON.stringify(entries, null, 2), contentType: 'application/json' });
    },
  };
}
