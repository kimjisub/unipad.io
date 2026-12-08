import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { holdLoadFailuresWhileLeaving, LEAVING_HOLD_MS, SETTLE_MS } from './leavingPageLoads';

const ORIGIN = 'https://unipad.test';
const PAGE_DATA = { headers: { RSC: '1', 'Next-Router-Prefetch': '1' } };
const cutOff = () => new TypeError('Load failed');

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
afterEach(() => mock.timers.reset());

type Listener = (event: Event) => void;

/** A window whose fetch answers with the given result; `fire` dispatches one of its events to the window's listeners. */
function fakeWindow(answer: () => Promise<Response> = () => Promise.resolve(new Response()), vendor = 'Apple Computer, Inc.') {
  const listeners: { type: string; listener: Listener; capture: boolean }[] = [];
  const calls: unknown[][] = [];
  const win = {
    location: { origin: ORIGIN },
    navigator: { vendor },
    setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay),
    addEventListener: (type: string, listener: Listener, capture?: boolean) => listeners.push({ type, listener, capture: capture === true }),
    navigation: {
      addEventListener: (type: string, listener: Listener) => listeners.push({ type: `navigation:${type}`, listener, capture: false }),
    },
    fetch: function (this: unknown, ...args: unknown[]) {
      calls.push([this, ...args]);
      return answer();
    },
  };
  holdLoadFailuresWhileLeaving(win as unknown as Window);
  const fire = (type: string, event = new Event(type)) => {
    for (const entry of listeners) if (entry.type === type) entry.listener(event);
    return event;
  };
  return { fetch: win.fetch as typeof fetch, calls, win, fire, listeners };
}

/** A Navigation API navigate event to another document, or with the given destination and download. */
const navigateEvent = (sameDocument = false, downloadRequest: string | null = null) =>
  Object.assign(new Event('navigate'), { destination: { sameDocument }, downloadRequest });

/** A body that sends one chunk, then fails with `error` when the test says so. */
function failingBody(error: Error) {
  let fail!: () => void;
  const failed = new Promise<void>(resolve => { fail = resolve; });
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array([1])); },
    async pull(controller) { await failed; controller.error(error); },
  });
  return { response: new Response(body, { headers: { 'content-type': 'text/x-component' } }), fail };
}

const PENDING = Symbol('pending');

/** What `promise` has come to once every queued callback ran, without moving the fake clock. */
async function state(promise: Promise<unknown>) {
  let result = PENDING as { value: unknown } | { error: unknown } | typeof PENDING;
  promise.then(value => { result = { value }; }, error => { result = { error }; });
  await new Promise(resolve => setImmediate(resolve));
  return result;
}

const pending = async (promise: Promise<unknown>, message?: string) => assert.equal(await state(promise), PENDING, message);

async function failure(promise: Promise<unknown>) {
  const result = await state(promise);
  assert.ok(result !== PENDING && 'error' in result, 'expected a failure');
  return String(result.error);
}

async function readAll(response: Response) {
  const reader = response.body!.getReader();
  const chunks: number[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(...value);
  }
}

test('passes other requests through untouched', async () => {
  const original = Promise.resolve(new Response('x'));
  const page = fakeWindow(() => original);
  assert.equal(page.fetch(`${ORIGIN}/api/store`), original);
  assert.equal(page.fetch('https://firebase.googleapis.com/x', PAGE_DATA), original);
  assert.equal(page.calls[0][0], page.win, 'the real fetch keeps its window');
});

test('delivers page data unchanged', async () => {
  const page = fakeWindow(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'x-test': 'kept' } }));
  const response = await page.fetch(`${ORIGIN}/docs/guide?_rsc=a`, PAGE_DATA);
  assert.equal(response.headers.get('x-test'), 'kept');
  assert.deepEqual(await readAll(response), [1, 2, 3]);
});

test('a page-data body failure with no leave announced (iPhone Safari) is held a moment, then goes through', async () => {
  const { response, fail } = failingBody(cutOff());
  const page = fakeWindow(async () => response);
  const reader = (await page.fetch(`${ORIGIN}/docs/guide?_rsc=a`, PAGE_DATA)).body!.getReader();
  assert.deepEqual((await reader.read()).value, new Uint8Array([1]));
  const next = reader.read();
  fail();
  await pending(next, 'a page that is leaving is replaced within the moment');
  mock.timers.tick(SETTLE_MS - 1);
  await pending(next);
  mock.timers.tick(1);
  assert.match(await failure(next), /Load failed/);
});

test('outside WebKit a failure goes through at once unless a leave was announced', async () => {
  const page = fakeWindow(() => Promise.reject(cutOff()), 'Google Inc.');
  await failure(page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA));
  const script = asset('SCRIPT', `${ORIGIN}/_next/static/chunks/guide.js`);
  script.loadFails(page);
  assert.equal(script.handled.length, 1);
  page.fire('beforeunload');
  const answer = page.fetch(`${ORIGIN}/docs?_rsc=b`, PAGE_DATA);
  await pending(answer);
  mock.timers.tick(LEAVING_HOLD_MS);
  await failure(answer);
});

test('a navigate event to another document holds like beforeunload', async () => {
  const page = fakeWindow(() => Promise.reject(cutOff()));
  page.fire('navigation:navigate', navigateEvent());
  const answer = page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA);
  await pending(answer);
  mock.timers.tick(LEAVING_HOLD_MS - 1);
  await pending(answer);
  mock.timers.tick(1);
  await failure(answer);
});

test('an in-page navigate event or a download does not count as leaving', async () => {
  for (const event of [navigateEvent(true), navigateEvent(false, 'pack.zip')]) {
    const page = fakeWindow(() => Promise.reject(cutOff()));
    page.fire('navigation:navigate', event);
    const answer = page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA);
    await pending(answer);
    mock.timers.tick(SETTLE_MS);
    await failure(answer);
  }
});

test('a page-data body failure is held while the page leaves, then goes through if it is still here', async () => {
  const { response, fail } = failingBody(cutOff());
  const page = fakeWindow(async () => response);
  const reader = (await page.fetch(new URL(`${ORIGIN}/docs/guide?_rsc=a`), { headers: new Headers({ rsc: '1' }) })).body!.getReader();
  await reader.read();
  page.fire('beforeunload');
  const next = reader.read();
  fail();
  await pending(next, 'held while leaving');
  mock.timers.tick(LEAVING_HOLD_MS - 1);
  await pending(next);
  mock.timers.tick(1);
  assert.match(await failure(next), /Load failed/);
});

test('a later leave keeps holding a failure the first one held', async () => {
  const { response, fail } = failingBody(cutOff());
  const page = fakeWindow(async () => response);
  const reader = (await page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA)).body!.getReader();
  await reader.read();
  page.fire('beforeunload');
  const next = reader.read();
  fail();
  mock.timers.tick(LEAVING_HOLD_MS / 2);
  page.fire('beforeunload');
  mock.timers.tick(LEAVING_HOLD_MS / 2);
  await pending(next);
  mock.timers.tick(LEAVING_HOLD_MS / 2);
  await failure(next);
});

test('a page shown again from the back-forward cache stops holding', async () => {
  const { response, fail } = failingBody(cutOff());
  const page = fakeWindow(async () => response);
  const reader = (await page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA)).body!.getReader();
  await reader.read();
  page.fire('beforeunload');
  const next = reader.read();
  fail();
  await pending(next);
  page.fire('pageshow');
  await failure(next);
});

for (const type of ['pointerdown', 'keydown']) {
  test(`pressing the page after a leave that did not happen (${type}) stops holding`, async () => {
    const { response, fail } = failingBody(cutOff());
    const page = fakeWindow(async () => response);
    const reader = (await page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA)).body!.getReader();
    await reader.read();
    page.fire('beforeunload');
    const held = reader.read();
    fail();
    await pending(held, 'held while leaving');
    page.fire(type);
    assert.match(await failure(held), /Load failed/, 'what was held goes through at once');
    const refused = fakeWindow(() => Promise.reject(cutOff()));
    refused.fire('beforeunload');
    const answer = refused.fetch(`${ORIGIN}/docs?_rsc=b`, PAGE_DATA);
    await pending(answer);
    refused.fire(type);
    await failure(answer);
  });
}

test('a page file held by a leave that did not happen goes through when the page is pressed', async () => {
  const page = fakeWindow();
  const script = asset('SCRIPT', `${ORIGIN}/_next/static/chunks/guide.js`);
  page.fire('beforeunload');
  script.loadFails(page);
  assert.equal(script.handled.length, 0);
  page.fire('pointerdown');
  await state(Promise.resolve());
  assert.equal(script.handled.length, 1);
});

test('arguments the check cannot read get the real fetch\'s answer, as without the hold', async () => {
  const refused = Promise.reject(new TypeError('Failed to fetch'));
  refused.catch(() => {});
  const page = fakeWindow(() => refused);
  // A header value that is not a byte string makes Headers throw; the real fetch's rejection is returned.
  assert.equal(page.fetch(`${ORIGIN}/docs?_rsc=a`, { headers: { RSC: '1', 'x-name': '한글' } }), refused);
  assert.equal(page.fetch('http://[bad', PAGE_DATA), refused);
});

test('only network failures are held: an abort goes through while leaving', async () => {
  const { response, fail } = failingBody(new DOMException('aborted', 'AbortError'));
  const page = fakeWindow(async () => response);
  const reader = (await page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA)).body!.getReader();
  await reader.read();
  page.fire('beforeunload');
  const next = reader.read();
  fail();
  assert.match(await failure(next), /aborted/);
});

test('a page-data request refused while leaving is held too', async () => {
  const page = fakeWindow(() => Promise.reject(cutOff()));
  page.fire('beforeunload');
  const answer = page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA);
  await pending(answer);
  mock.timers.tick(LEAVING_HOLD_MS);
  await failure(answer);
});

test('a page-data request refused while the page stays fails after the moment', async () => {
  const page = fakeWindow(() => Promise.reject(cutOff()));
  const answer = page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA);
  await pending(answer);
  mock.timers.tick(SETTLE_MS);
  await failure(answer);
});

test('cancelling the held body cancels the real one', async () => {
  let cancelled: unknown;
  const body = new ReadableStream<Uint8Array>({ cancel: reason => { cancelled = reason; } });
  const page = fakeWindow(async () => new Response(body));
  const response = await page.fetch(`${ORIGIN}/docs?_rsc=a`, PAGE_DATA);
  await response.body!.cancel('done');
  assert.equal(cancelled, 'done');
});

/** A script or style element of the page, with the load error the browser sends it. */
function asset(tagName: string, address: string) {
  const script = tagName === 'SCRIPT';
  const element = Object.assign(new EventTarget(), { tagName, src: script ? address : '', href: script ? '' : address });
  const handled: Event[] = [];
  element.addEventListener('error', event => handled.push(event));
  // The window's capture listener runs first; the element's own handler only if it was not stopped.
  const loadFails = (page: ReturnType<typeof fakeWindow>) => {
    const event = new Event('error');
    Object.defineProperty(event, 'target', { value: element });
    let stopped = false;
    event.stopImmediatePropagation = () => { stopped = true; };
    for (const entry of page.listeners) if (entry.type === 'error' && entry.capture) entry.listener(event);
    if (!stopped) handled.push(event);
  };
  return { element, handled, loadFails };
}

test('a page file that fails while the page stays reaches its handler after the moment', async () => {
  const page = fakeWindow();
  const script = asset('SCRIPT', `${ORIGIN}/_next/static/chunks/guide.js`);
  script.loadFails(page);
  assert.equal(script.handled.length, 0);
  mock.timers.tick(SETTLE_MS);
  await state(Promise.resolve());
  assert.equal(script.handled.length, 1);
});

test('a page file that fails while the page leaves reaches its handler only once the hold ends', async () => {
  const page = fakeWindow();
  const script = asset('SCRIPT', `${ORIGIN}/_next/static/chunks/guide.js`);
  const style = asset('LINK', `${ORIGIN}/_next/static/chunks/guide.css`);
  page.fire('beforeunload');
  script.loadFails(page);
  style.loadFails(page);
  assert.equal(script.handled.length + style.handled.length, 0, 'held while leaving');
  mock.timers.tick(LEAVING_HOLD_MS);
  await state(Promise.resolve());
  assert.equal(script.handled.length, 1);
  assert.equal(style.handled.length, 1);
  // The error sent again is not held a second time.
  page.fire('beforeunload');
  script.element.dispatchEvent(new Event('error'));
  assert.equal(script.handled.length, 2);
});

test('a held page file failure goes through when the page is shown again', async () => {
  const page = fakeWindow();
  const script = asset('SCRIPT', `${ORIGIN}/_next/static/chunks/guide.js`);
  page.fire('beforeunload');
  script.loadFails(page);
  page.fire('pageshow');
  await state(Promise.resolve());
  assert.equal(script.handled.length, 1);
});

test('files that are not Next\'s own page files are never held', () => {
  const page = fakeWindow();
  page.fire('beforeunload');
  for (const [tagName, address] of [['SCRIPT', 'https://www.googletagmanager.com/_next/gtag.js'], ['SCRIPT', `${ORIGIN}/analytics.js`], ['IMG', `${ORIGIN}/_next/image.png`], ['SCRIPT', '']]) {
    const file = asset(tagName, address);
    file.loadFails(page);
    assert.equal(file.handled.length, 1, `${tagName} ${address}`);
  }
});
