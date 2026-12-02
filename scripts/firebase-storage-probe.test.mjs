import assert from 'node:assert/strict';
import test from 'node:test';
import { firebaseStorageProbeSource } from '../e2e/firebase-storage-probe.ts';

const entries = ['index.esm.js', 'index.cjs.js', 'index.node.cjs.js', 'node-esm/index.node.esm.js'];
function probe(entry, indexedDB) {
  return new Function('self', `return (${firebaseStorageProbeSource(entry)});`)({ indexedDB });
}

for (const entry of entries) {
  test(`${entry}: an empty native probe is closed without scheduling a blocking deletion`, async () => {
    let closes = 0;
    let deletions = 0;
    const request = { result: { close: () => { closes++; } } };
    const validate = probe(entry, {
      open: name => {
        assert.equal(name, 'validate-browser-context-for-indexeddb-analytics-module');
        queueMicrotask(() => { request.onupgradeneeded?.(); request.onsuccess(); });
        return request;
      },
      deleteDatabase: () => { deletions++; },
    });
    assert.equal(await validate(), true);
    assert.equal(closes, 1);
    assert.equal(deletions, 0);
  });

  test(`${entry}: native storage denial and synchronous exceptions remain failures`, async () => {
    const request = { error: { message: 'native storage denied' } };
    const denied = probe(entry, { open: () => { queueMicrotask(() => request.onerror()); return request; } });
    await assert.rejects(denied(), error => error === 'native storage denied');
    const failure = new Error('native open threw');
    const throwing = probe(entry, { open: () => { throw failure; } });
    await assert.rejects(throwing(), error => error === failure);
  });

  test(`${entry}: support remains pending until the original request actually completes`, async () => {
    const request = { result: { close: () => {} } };
    const validate = probe(entry, { open: () => request });
    let settled = false;
    const result = validate().then(value => { settled = true; return value; });
    await Promise.resolve();
    assert.equal(settled, false);
    request.onsuccess();
    assert.equal(await result, true);
  });
}
