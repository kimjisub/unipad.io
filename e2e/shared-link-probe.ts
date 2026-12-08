import type { Page, TestInfo } from '@playwright/test';
import { expect } from './browser';

export interface SharedLinkProbe {
  document: { url: string; origin: number };
  restoredAt?: number;
  requests: { id: number; sentAt: number; repliedAt?: number }[];
  deadlines: { startedAt: number; firedAt?: number; source: string }[];
  expired: boolean;
  events: { name: string; at: number }[];
}

/** Observe each document's real storage and Firebase traffic without replacing responses or clocks. */
export async function observeSharedLink(page: Page) {
  await page.addInitScript(() => {
    const probe: SharedLinkProbe = {
      document: { url: location.href, origin: performance.timeOrigin },
      requests: [], deadlines: [], expired: false, events: [],
    };
    Object.assign(window, { sharedLinkProbe: probe });
    const record = (name: string) => probe.events.push({ name, at: performance.now() });
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) {
      const request = get.apply(this, args);
      if (this.name === 'settings' && args[0] === 'lastUniPackId') {
        request.addEventListener('success', () => {
          probe.restoredAt = performance.now();
          record('storage-restored');
        });
      }
      return request;
    };
    const NativeSocket = window.WebSocket;
    type Message = { t?: string; d?: { r?: number; a?: string; b?: { p?: string; s?: string } } };
    const decode = (data: string): Message | null => {
      try { return JSON.parse(data); } catch { return null; }
    };
    window.WebSocket = class extends NativeSocket {
      private readonly storeRequests = new Map<number, SharedLinkProbe['requests'][number]>();
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener('message', event => {
          if (typeof event.data !== 'string') return;
          const message = decode(event.data);
          const request = message?.t === 'd' && message.d?.r !== undefined ? this.storeRequests.get(message.d.r) : undefined;
          if (request && message?.d?.b?.s === 'ok') {
            request.repliedAt = performance.now();
            record('store-get-response');
          }
        });
      }
      send(data: Parameters<WebSocket['send']>[0]) {
        let request: SharedLinkProbe['requests'][number] | undefined;
        if (typeof data === 'string') {
          const message = decode(data);
          if (message?.t === 'd' && message.d?.a === 'g' && message.d.b?.p === '/store' && typeof message.d.r === 'number') {
            request = { id: message.d.r, sentAt: performance.now() };
            this.storeRequests.set(request.id, request);
            probe.requests.push(request);
          }
        }
        super.send(data);
        if (request) {
          record('store-get-request');
          // Setup may now open a saved pack without preventing the initial shared lookup.
          window.dispatchEvent(new Event('shared-link-lookup-started'));
        }
      }
    };
    const timeout = window.setTimeout;
    window.setTimeout = function (handler: TimerHandler, delay?: number, ...args: unknown[]) {
      // Keep all five-second callbacks as written, including the store's rejection callback.
      if (delay !== 5000 || typeof handler !== 'function') return timeout(handler, delay, ...args);
      const deadline: SharedLinkProbe['deadlines'][number] = { startedAt: performance.now(), source: String(handler) };
      probe.deadlines.push(deadline);
      return timeout(function (this: Window, ...params: unknown[]) {
        deadline.firedAt = performance.now();
        if (deadline.source.includes('Error(') && !probe.requests.some(request => request.repliedAt !== undefined)) probe.expired = true;
        return Reflect.apply(handler, this, params);
      }, delay, ...args);
    } as typeof window.setTimeout;
    const seen = new Set<string>();
    new MutationObserver(() => {
      for (const [name, selector] of Object.entries({
        'saved-row': '[data-pack-id="saved-before-link"]',
        pads: '[data-pad]', help: '[role="dialog"][aria-label="Connection and light help"]',
        confirmation: '[role="alertdialog"][aria-label="Install “Browser Test Pack”"]',
      })) {
        if (!seen.has(name) && document.querySelector(selector)) {
          seen.add(name);
          record(name);
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

export async function sharedLinkState(page: Page): Promise<SharedLinkProbe> {
  return page.evaluate(() => Reflect.get(window, 'sharedLinkProbe'));
}

/** Both new and saved shared links wait for this document's local restoration. */
export async function expectSharedLinkRestored(page: Page) {
  await expect.poll(async () => (await sharedLinkState(page)).restoredAt,
    { message: 'the current shared-link document finishes reading its saved settings' }).toBeDefined();
}

/** A previous document's cached store count cannot establish a new pack lookup's readiness. */
export async function expectSharedLinkReady(page: Page) {
  await expectSharedLinkRestored(page);
  await expect.poll(async () => {
    const probe = await sharedLinkState(page);
    return probe.requests.length > 0 || probe.expired;
  }, { message: 'the current shared-link document starts its own /store lookup' }).toBe(true);
  await expect.poll(async () => {
    const probe = await sharedLinkState(page);
    if (probe.expired) return 'expired';
    return probe.restoredAt !== undefined && probe.requests.some(request => request.repliedAt !== undefined) ? 'ready' : 'waiting';
  }, { message: 'the current shared-link document restores storage and receives its /store response' }).toMatch(/^(ready|expired)$/);
  expect((await sharedLinkState(page)).expired, 'shared lookup expired during preparation').toBe(false);
}

export async function attachSharedLinkState(page: Page, info: TestInfo) {
  await info.attach('shared-link-preparation', { body: JSON.stringify(await sharedLinkState(page)), contentType: 'application/json' });
}
