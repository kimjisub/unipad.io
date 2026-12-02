import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import { homeStartDiagnostics, homeStartSettingsCases, installHomeStartObserver } from '../e2e/home-start-diagnostics.ts';

function observer({ failure } = {}) {
  const entries = [];
  const calls = [];
  class Request extends EventTarget { readyState = 'pending'; error = null; transaction = null; }
  const request = new Request();
  class Factory {
    open(...args) { calls.push({ receiver: this, args }); if (failure) throw failure; return request; }
    deleteDatabase(...args) { calls.push({ receiver: this, args }); if (failure) throw failure; return request; }
  }
  class Storage {
    getItem(key) { if (failure) throw failure; return key === 'unipad:home-start-held-press' ? 'home_web_click' : null; }
    setItem() { if (failure) throw failure; }
    removeItem() { if (failure) throw failure; }
  }
  const events = new EventTarget();
  const originalGtag = () => {};
  const context = {
    EventTarget, IDBFactory: Factory, Storage, Error, DOMException,
    performance: { timeOrigin: 42, now: () => 7 }, location: { pathname: '/play' },
    navigator: { cookieEnabled: true }, indexedDB: new Factory(),
    addEventListener: events.addEventListener.bind(events),
    gtag: originalGtag, report: entry => { entries.push(entry); return Promise.resolve(); },
    __name: fn => fn,
  };
  context.window = context;
  vm.runInNewContext(`(${installHomeStartObserver.toString()})({binding: 'report'})`, context);
  return { entries, calls, request, factory: context.indexedDB, storage: new Storage(), context, originalGtag };
}

test('storage observation keeps native request identity, receiver, arguments and pending state', () => {
  const probe = observer();
  assert.equal(probe.factory.open('probe', 2), probe.request);
  assert.equal(probe.calls[0].receiver, probe.factory);
  assert.deepEqual(probe.calls[0].args, ['probe', 2]);
  assert.equal(probe.request.readyState, 'pending');
  assert.equal(probe.entries.filter(entry => entry.event.startsWith('idb:')).length, 1);
  assert.equal(probe.entries.at(-1).event, 'idb:open:call');
  assert.equal(probe.entries.at(-1).document, 42);
});

test('synchronous storage failures are recorded before rethrowing the original exception', () => {
  const failure = new DOMException('denied', 'SecurityError');
  const probe = observer({ failure });
  for (const method of ['open', 'deleteDatabase']) {
    assert.throws(() => probe.factory[method]('probe'), error => error === failure);
    assert.equal(probe.entries.at(-2).event, `idb:${method}:call`);
    assert.equal(probe.entries.at(-1).event, `idb:${method}:throw`);
    assert.equal(probe.entries.at(-1).error, 'SecurityError');
  }
  assert.throws(() => probe.storage.getItem('unipad:home-start-held-press'), error => error === failure);
  assert.equal(probe.entries.at(-1).event, 'held:getItem:throw');
  assert.equal(probe.entries.at(-1).error, 'SecurityError');
});

test('native upgrade cancellation and request errors remain visible to their original listeners', () => {
  const probe = observer();
  const request = probe.factory.open('probe');
  let errors = 0;
  request.addEventListener('error', () => { errors++; });
  request.transaction = new EventTarget();
  request.dispatchEvent(new Event('upgradeneeded'));
  request.transaction.dispatchEvent(new Event('abort'));
  request.error = new DOMException('aborted', 'AbortError');
  request.readyState = 'done';
  request.dispatchEvent(new Event('error'));
  assert.equal(errors, 1);
  assert.ok(probe.entries.some(entry => entry.event === 'idb:upgrade:abort'));
  assert.equal(probe.entries.at(-1).event, 'idb:open:error');
  assert.equal(probe.entries.at(-1).error, 'AbortError');
});

test('gtag assignments and held-press reads preserve their original values', () => {
  const probe = observer();
  assert.equal(probe.context.gtag, probe.originalGtag);
  const replacement = () => {};
  probe.context.gtag = replacement;
  assert.equal(probe.context.gtag, replacement);
  assert.equal(probe.entries.at(-1).event, 'gtag:assigned');
  assert.equal(probe.storage.getItem('unipad:home-start-held-press'), 'home_web_click');
  assert.equal(probe.entries.at(-1).value, 'home_web_click');
});


test('observations distinguish a replacement main document from an auxiliary frame', async () => {
  const mainFrame = {};
  let binding;
  let attachment;
  const page = {
    exposeBinding: async (_name, callback) => { binding = callback; },
    addInitScript: async () => {}, on: () => {}, mainFrame: () => mainFrame,
  };
  const info = { attach: async (_name, data) => { attachment = data; } };
  const diagnostics = await homeStartDiagnostics(page, info);
  binding({ frame: mainFrame }, { event: 'document', document: 1, page: '/' });
  binding({ frame: mainFrame }, { event: 'document', document: 2, page: '/play' });
  binding({ frame: {} }, { event: 'document', document: 3, page: '' });
  await diagnostics.attach();
  const rows = JSON.parse(attachment.body);
  assert.deepEqual(rows.map(row => row.mainFrame), [true, true, false]);
  assert.deepEqual(rows.filter(row => row.mainFrame).map(row => row.document), [1, 2]);
});


test('the series registers fresh cases while preserving the ordinary test name and worker count', async () => {
  const normal = homeStartSettingsCases(false);
  const series = homeStartSettingsCases(true);
  assert.equal(normal.length, 1);
  assert.equal(normal[0], 'a web press made while analytics is still fetching its settings is recorded on /play');
  assert.equal(series.length, 30);
  assert.equal(new Set(series).size, 30);
  assert.ok(series.every(name => name.startsWith(normal[0])));
  const { default: config } = await import('../playwright.config.ts');
  assert.equal(config.workers, 1);
  assert.equal(config.retries, 0);
});
