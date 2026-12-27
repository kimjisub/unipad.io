import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitForReaderTestExit } from './voiceover-process-exit.mjs';

function observation(outputs) {
  let elapsed = 0;
  let calls = 0;
  return {
    query: () => ({ status: 0, stdout: outputs[Math.min(calls++, outputs.length - 1)], stderr: '' }),
    now: () => elapsed,
    pause: async ms => { elapsed += ms; },
    elapsed: () => elapsed,
    calls: () => calls,
  };
}

test('cleanup observes a descendant still exiting after its leader closed', async () => {
  const time = observation(['57591 57413 ?E', '57591 57413 ?E', '']);
  await waitForReaderTestExit([{ pid: 57413, detached: true }], time);
  assert.equal(time.calls(), 3);
  assert.equal(time.elapsed(), 100);
});

test('a live descendant still fails at the unchanged cleanup bound', async () => {
  const time = observation(['57591 57413 S']);
  await assert.rejects(waitForReaderTestExit([{ pid: 57413, detached: true }], time),
    /fixture left processes after cleanup observation: 57591 57413 S/);
  assert.equal(time.elapsed(), 30_000);
});

test('zombies and unrelated groups do not count as live owned descendants', async () => {
  const time = observation(['57591 57413 Z\n60000 60000 S']);
  await waitForReaderTestExit([{ pid: 57413, detached: true }], time);
  assert.equal(time.calls(), 1);
});

test('a non-detached child is matched by pid only', async () => {
  const time = observation(['57591 57413 S', '57591 57413 Z']);
  await waitForReaderTestExit([{ pid: 57591, detached: false }], time);
  assert.equal(time.calls(), 2);
});

test('a failed process query cannot count as successful cleanup', async () => {
  await assert.rejects(waitForReaderTestExit([], {
    query: () => ({ status: 1, stdout: '', stderr: 'injected query failure' }),
  }), /injected query failure/);
  const error = new Error('injected spawn failure');
  await assert.rejects(waitForReaderTestExit([], { query: () => ({ error }) }), /injected spawn failure/);
});
