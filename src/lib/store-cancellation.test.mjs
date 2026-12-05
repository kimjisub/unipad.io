import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Keep Firebase initialization pending without replacing the store download implementation.
const source = readFileSync(new URL('./store.ts', import.meta.url), 'utf8')
  .replace("'firebase/database'", JSON.stringify(import.meta.resolve('firebase/database')))
  .replace("'./firebase'", JSON.stringify('data:text/javascript,export const initFirebaseServices = () => new Promise(() => {});'));
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { downloadStoreItem } = await import('data:text/javascript;base64,' + Buffer.from(javascript).toString('base64'));

for (const alreadyCanceled of [false, true]) {
  test(`an old cached item cancels during Firebase initialization (already canceled: ${alreadyCanceled})`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const caller = new AbortController();
    const requests = [];
    t.mock.method(globalThis, 'fetch', async url => { requests.push(url); throw Error('unexpected fetch'); });
    if (alreadyCanceled) caller.abort();
    const downloading = downloadStoreItem({ code: 'old-cache', title: 'Old Pack', producerName: 'Tests',
      isAutoPlay: false, isLED: false, downloadCount: 1 }, undefined, caller.signal);
    let outcome;
    const finished = downloading.then(() => { outcome = 'saved'; }, error => { outcome = error.message; });
    caller.abort();
    for (let n = 0; n < 30; n++) await Promise.resolve();
    const immediate = outcome;
    // Settle a broken implementation too, while proving cancellation needed no clock advance.
    t.mock.timers.tick(5000); await finished;
    assert.match(immediate ?? 'still waiting', /canceled/i);
    assert.deepEqual(requests, []);
  });
}
