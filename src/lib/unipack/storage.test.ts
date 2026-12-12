import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  getUniPack,
  listUniPacks,
  saveUniPackAutoPlay,
  toggleUniPackBookmark,
  updateUniPackLastOpened,
  type StoredAutoPlay,
  type StoredUniPack,
} from './storage';

type Request = { result?: unknown; error?: DOMException; onsuccess?: () => void; onerror?: () => void };

/** Serializes transactions and clones reads/writes, including rollback on abort. */
function fakeIndexedDB(initial?: StoredUniPack) {
  const { zipData: _zipData, ...metadata } = initial ?? {};
  void _zipData;
  const records = new Map<string, unknown>([
    ['unipacks', structuredClone(initial)],
    ['unipackMetadata', initial ? structuredClone(metadata) : undefined],
  ]);
  let archiveReads = 0;
  let archiveWrites = 0;
  let nextRead: (() => void) | undefined;
  let abortWrite = false;
  let readFailure: DOMException | undefined;
  let putFailure: DOMException | undefined;
  let explicitAborts = 0;
  let heldOpen: { release?: () => void } | undefined;
  const pending: (() => void)[] = [];
  let active = false;
  const startNext = () => {
    active = false;
    pending.shift()?.();
  };
  const db = {
    close() {},
    transaction(storeNames: string | string[], mode: IDBTransactionMode) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const operations: (() => void)[] = [];
      let draft: Map<string, unknown>;
      let aborted = false;
      let running = false;
      const transaction = {
        error: null as DOMException | null,
        oncomplete: undefined as (() => void) | undefined,
        onabort: undefined as (() => void) | undefined,
        abort() { explicitAborts++; aborted = true; },
        objectStore(name: string) {
          assert.ok(names.includes(name), `Store ${name} is outside the transaction`);
          return {
            get(id: string) {
              const request: Request = {};
              operations.push(() => {
                if (readFailure) {
                  request.error = transaction.error = readFailure;
                  readFailure = undefined;
                  request.onerror?.();
                  aborted = true;
                  return;
                }
                if (name === 'unipacks') archiveReads++;
                const record = draft.get(name) as StoredUniPack | undefined;
                request.result = structuredClone(record?.id === id ? record : undefined);
                const hook = nextRead;
                nextRead = undefined;
                hook?.();
                request.onsuccess?.();
              });
              return request;
            },
            index() {
              return {
                openCursor() {
                  const request: Request = {};
                  const record = draft.get(name);
                  const deliver = (result: unknown) => operations.push(() => {
                    request.result = result;
                    request.onsuccess?.();
                  });
                  deliver(record ? { value: structuredClone(record), continue: () => deliver(null) } : null);
                  return request;
                },
              };
            },
            put(value: StoredUniPack) {
              assert.equal(mode, 'readwrite');
              if (name === 'unipacks') archiveWrites++;
              if (putFailure) {
                const error = putFailure;
                putFailure = undefined;
                throw error;
              }
              const copy = structuredClone(value);
              const request: Request = {};
              operations.push(() => {
                draft.set(name, copy);
                request.result = copy.id;
                request.onsuccess?.();
              });
              return request;
            },
          };
        },
      };
      const step = () => {
        if (aborted) {
          transaction.onabort?.();
          startNext();
          return;
        }
        const operation = operations.shift();
        if (operation) {
          operation();
          setImmediate(step);
        } else if (mode === 'readwrite' && abortWrite) {
          abortWrite = false;
          transaction.error = new DOMException('Storage is full.', 'QuotaExceededError');
          aborted = true;
          setImmediate(step);
        } else {
          if (mode === 'readwrite') for (const [name, record] of draft) records.set(name, record);
          transaction.oncomplete?.();
          startNext();
        }
      };
      const start = () => {
        assert.equal(running, false);
        running = true;
        active = true;
        draft = new Map(names.map(name => [name, structuredClone(records.get(name))]));
        setImmediate(step);
      };
      if (active) pending.push(start);
      else start();
      return transaction;
    },
  };
  return {
    factory: {
      open() {
        const request: Request = { result: db };
        const hold = heldOpen;
        heldOpen = undefined;
        if (hold) hold.release = () => request.onsuccess?.();
        else setImmediate(() => request.onsuccess?.());
        return request;
      },
    } as unknown as IDBFactory,
    /** Keeps the next database open waiting until the returned function is called. */
    holdNextOpen() {
      const hold: { release?: () => void } = {};
      heldOpen = hold;
      return () => setImmediate(() => hold.release?.());
    },
    afterNextRead(hook: () => void) { nextRead = hook; },
    abortNextWrite() { abortWrite = true; },
    failNextRead() { readFailure = new DOMException('Read failed.', 'UnknownError'); },
    throwOnNextPut() { putFailure = new DOMException('Cannot clone value.', 'DataCloneError'); },
    archiveAccesses() { return { reads: archiveReads, writes: archiveWrites }; },
    explicitAbortCount() { return explicitAborts; },
  };
}

function installDB(t: TestContext, db: ReturnType<typeof fakeIndexedDB>) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: db.factory });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
}

const original: StoredUniPack = {
  id: 'saved-pack', title: 'Test pack', producerName: 'Tests',
  buttonX: 8, buttonY: 8, chain: 1, zipData: new Uint8Array([1, 2, 3]).buffer,
  addedAt: 10, lastOpenedAt: 20, openCount: 3, bookmark: false,
};
const mapped: StoredAutoPlay = {
  current: [{ type: 'delay', delay: 100 }],
  backup: [{ type: 'delay', delay: 1000 }],
};

for (const [name, update] of [
  ['recent opening', updateUniPackLastOpened],
  ['bookmark', toggleUniPackBookmark],
] as const) {
  for (const autoPlay of [undefined, { current: mapped.backup, backup: mapped.current }]) {
    test(`${name} preserves a concurrent autoPlay save (${autoPlay ? 'existing' : 'first'} mapping)`, async (t) => {
      const initial = { ...original, ...(autoPlay ? { autoPlay } : {}) };
      const db = fakeIndexedDB(initial);
      installDB(t, db);
      let saving: Promise<void> | undefined;
      // Queue another metadata write while the first readwrite transaction is active;
      // both updates must survive in the order their transactions commit.
      db.afterNextRead(() => { saving = saveUniPackAutoPlay(original.id, mapped); });
      const startedAt = Date.now();
      const result = await update(original.id);
      const completedAt = Date.now();
      await saving;
      const saved = await getUniPack(original.id);
      assert.deepEqual(saved?.autoPlay, mapped);
      assert.deepEqual(saved, {
        ...initial,
        autoPlay: mapped,
        ...(name === 'bookmark'
          ? { bookmark: true }
          : { openCount: 4, lastOpenedAt: saved?.lastOpenedAt }),
      });
      if (name === 'bookmark') assert.equal(result, true);
      else {
        assert.ok(saved!.lastOpenedAt >= startedAt);
        assert.ok(saved!.lastOpenedAt <= completedAt);
      }
    });
  }

  test(`${name} leaves a missing pack absent`, async (t) => {
    const db = fakeIndexedDB();
    installDB(t, db);
    assert.equal(await update('missing'), name === 'bookmark' ? false : undefined);
    assert.equal(await getUniPack('missing'), undefined);
  });

  test(`${name} rejects an aborted commit without changing the pack`, async (t) => {
    const db = fakeIndexedDB({ ...original, autoPlay: mapped });
    installDB(t, db);
    db.abortNextWrite();
    await assert.rejects(update(original.id), { name: 'QuotaExceededError' });
    assert.deepEqual(await getUniPack(original.id), { ...original, autoPlay: mapped });
  });
}

test('a list read after an unawaited recent-opening write shows the write even when its storage opens later', async (t) => {
  const db = fakeIndexedDB(original);
  installDB(t, db);
  // Each call opens its own connection, so the write's transaction can begin after the list's.
  const release = db.holdNextOpen();
  const opening = updateUniPackLastOpened(original.id);
  const listing = listUniPacks();
  let ticks = Promise.resolve();
  for (let i = 0; i < 20; i++) ticks = ticks.then(() => new Promise(resolve => setImmediate(resolve)));
  await Promise.race([listing, ticks]);
  release();
  await opening;
  assert.deepEqual((await listing).map(pack => pack.openCount), [original.openCount! + 1]);
});

test('opening initializes a missing count and bookmarking can be toggled off', async (t) => {
  const db = fakeIndexedDB({ ...original, openCount: undefined, bookmark: undefined, autoPlay: mapped });
  installDB(t, db);
  await updateUniPackLastOpened(original.id);
  assert.equal(await toggleUniPackBookmark(original.id), true);
  assert.equal(await toggleUniPackBookmark(original.id), false);
  const saved = await getUniPack(original.id);
  assert.equal(saved?.openCount, 1);
  assert.equal(saved?.bookmark, false);
  assert.deepEqual(saved?.autoPlay, mapped);
});

for (const [name, update] of [
  ['recent opening', updateUniPackLastOpened],
  ['bookmark', toggleUniPackBookmark],
  ['autoPlay', (id: string) => saveUniPackAutoPlay(id, mapped)],
] as const) {
  for (const failure of ['read error', 'put exception'] as const) {
    test(`${name} rolls back a ${failure} and reports the cause`, async (t) => {
      const db = fakeIndexedDB(original);
      installDB(t, db);
      if (failure === 'read error') db.failNextRead();
      else db.throwOnNextPut();
      await assert.rejects(update(original.id), {
        name: failure === 'read error' ? 'UnknownError' : 'DataCloneError',
      });
      assert.equal(db.explicitAbortCount(), failure === 'put exception' ? 1 : 0);
      assert.deepEqual(await getUniPack(original.id), original);
    });
  }
}

test('autoPlay saving rejects a missing pack', async (t) => {
  const db = fakeIndexedDB();
  installDB(t, db);
  await assert.rejects(saveUniPackAutoPlay('missing', mapped), { name: 'NotFoundError' });
  assert.equal(db.explicitAbortCount(), 1);
  assert.equal(await getUniPack('missing'), undefined);
});

for (const [name, update] of [
  ['recent opening', updateUniPackLastOpened],
  ['bookmark', toggleUniPackBookmark],
  ['autoPlay', (id: string) => saveUniPackAutoPlay(id, mapped)],
] as const) {
  test(`${name} never reads or writes the archive`, async (t) => {
    const db = fakeIndexedDB(original);
    installDB(t, db);
    await update(original.id);
    assert.deepEqual(db.archiveAccesses(), { reads: 0, writes: 0 });
  });
}

test('reading a chunked archive discards each stored chunk once it is copied', async (t) => {
  const chunkBytes = 8 * 1024 * 1024;
  const source = new Uint8Array(chunkBytes + 3);
  for (let i = 0; i < source.length; i++) source[i] = (i * 7) % 251;
  const chunks = [source.slice(0, chunkBytes).buffer, source.slice(chunkBytes).buffer];
  const { zipData: _zipData, ...metadata } = original;
  void _zipData;
  const records: Record<string, (key: unknown) => unknown> = {
    unipacks: () => ({ id: original.id, format: 'chunks-v1', byteLength: source.length, chunkCount: chunks.length }),
    unipackMetadata: () => structuredClone(metadata),
    // Chunks are handed over as read so the test can see whether the reader kept them.
    unipackChunks: key => ({ data: chunks[(key as [string, number])[1]] }),
  };
  const db = {
    close() {},
    transaction() {
      let outstanding = 0;
      const transaction = {
        error: null,
        oncomplete: undefined as (() => void) | undefined,
        onabort: undefined as (() => void) | undefined,
        abort() { setImmediate(() => transaction.onabort?.()); },
        objectStore(name: string) {
          return {
            get(key: unknown) {
              const request: Request = {};
              outstanding++;
              setImmediate(() => {
                request.result = records[name](key);
                request.onsuccess?.();
                if (--outstanding === 0) setImmediate(() => { if (outstanding === 0) transaction.oncomplete?.(); });
              });
              return request;
            },
          };
        },
      };
      return transaction;
    },
  };
  installDB(t, { factory: { open() { const request: Request = { result: db }; setImmediate(() => request.onsuccess?.()); return request; } } as unknown as IDBFactory } as ReturnType<typeof fakeIndexedDB>);
  const saved = await getUniPack(original.id);
  assert.ok(saved);
  assert.ok(Buffer.from(saved.zipData).equals(Buffer.from(source)));
  assert.deepEqual(chunks.map(chunk => chunk.byteLength), [0, 0]);
});
