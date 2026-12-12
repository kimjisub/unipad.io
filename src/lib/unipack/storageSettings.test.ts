import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSettings, setSetting } from './storage';

test('settings share one open, retain missing values, and close after the reads settle', async t => {
  let opens = 0;
  let transactions = 0;
  let closes = 0;
  const keys: string[] = [];
  const transaction = {
    oncomplete: () => {},
    objectStore(name: string) {
      assert.equal(name, 'settings');
      return { get(key: string) {
        keys.push(key);
        const request = { result: key === 'missing' ? undefined : { value: key === 'volumeLevel' ? '0' : 'false' }, onsuccess: () => {} };
        queueMicrotask(() => request.onsuccess());
        return request;
      } };
    },
  };
  const db = { close() { closes++; }, transaction(name: string, mode: string) {
    transactions++;
    assert.equal(name, 'settings');
    assert.equal(mode, 'readonly');
    setImmediate(() => transaction.oncomplete());
    return transaction;
  } };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() {
    opens++;
    const request = { result: db, onsuccess: () => {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  } } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
  assert.deepEqual(await getSettings(['volumeLevel', 'watermark', 'missing']), new Map([
    ['volumeLevel', '0'], ['watermark', 'false'], ['missing', null],
  ]));
  assert.deepEqual(keys, ['volumeLevel', 'watermark', 'missing']);
  assert.deepEqual({ opens, transactions, closes }, { opens: 1, transactions: 3, closes: 1 });
  assert.deepEqual(await getSettings([]), new Map());
  assert.equal(opens, 1);
});

for (const failure of ['open', 'transaction', 'request', 'abort']) {
  test(`a settings ${failure} failure settles and closes any opened connection`, async t => {
    let closes = 0;
    const error = new DOMException('Read failed.', 'UnknownError');
    const transaction = { error, onabort: () => {}, objectStore() {
      return { get() {
        if (failure === 'request') throw error;
        queueMicrotask(() => transaction.onabort());
        return {};
      } };
    } };
    const db = { close() { closes++; }, transaction() {
      if (failure === 'transaction') throw error;
      return transaction;
    } };
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() {
      const request = { result: db, error, onsuccess: () => {}, onerror: () => {} };
      queueMicrotask(() => failure === 'open' ? request.onerror() : request.onsuccess());
      return request;
    } } });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    });
    if (failure === 'open') await assert.rejects(getSettings(['volumeLevel']), error);
    else assert.deepEqual(await getSettings(['volumeLevel']), new Map([['volumeLevel', null]]));
    assert.equal(closes, failure === 'open' ? 0 : 1);
  });
}

test('one failed setting keeps a successfully read muted volume', async t => {
  let opens = 0;
  let closes = 0;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() {
    opens++;
    const request = { result: { close() { closes++; }, transaction() {
      return { objectStore() { return { get(key: string) {
        const read = { result: { value: '0' }, error: new DOMException('Read failed.', 'UnknownError'), onsuccess: () => {}, onerror: () => {} };
        queueMicrotask(() => key === 'volumeLevel' ? read.onsuccess() : read.onerror());
        return read;
      } }; } };
    } }, onsuccess: () => {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  } } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
  assert.deepEqual(await getSettings(['volumeLevel', 'watermark']), new Map([['volumeLevel', '0'], ['watermark', null]]));
  assert.deepEqual({ opens, closes }, { opens: 1, closes: 1 });
});

for (const outcome of ['complete', 'abort'] as const) {
  test(`setting writes stay pending after request success and settle on ${outcome}`, async t => {
    let closes = 0;
    let settled = false;
    const error = new DOMException('The write was cancelled.', 'AbortError');
    const transaction = {
      error: null as DOMException | null,
      oncomplete: () => {}, onabort: () => {},
      objectStore(name: string) {
        assert.equal(name, 'settings');
        return { put(record: unknown) {
          assert.deepEqual(record, { key: 'midiProfile', value: 'matrix' });
          const request = { result: 'midiProfile', onsuccess: () => {} };
          queueMicrotask(() => request.onsuccess());
          return request;
        } };
      },
    };
    const db = { close() { closes++; }, transaction(name: string, mode: string) {
      assert.equal(name, 'settings');
      assert.equal(mode, 'readwrite');
      return transaction;
    } };
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() {
      const request = { result: db, onsuccess: () => {} };
      queueMicrotask(() => request.onsuccess());
      return request;
    } } });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    });
    const write = setSetting('midiProfile', 'matrix');
    void write.then(() => { settled = true; }, () => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'request success is not a committed setting');
    assert.equal(closes, 0);
    if (outcome === 'complete') {
      transaction.oncomplete();
      await write;
    } else {
      transaction.error = error;
      transaction.onabort();
      await assert.rejects(write, error);
    }
    assert.equal(settled, true);
    assert.equal(closes, 1);
  });
}
