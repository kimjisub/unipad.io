import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runReaderContract } from './voiceover-contract-runner.mjs';
import { withReaderTestProcesses } from './voiceover-test-processes.mjs';

// A minimal fake child exercises the supervisor without booting Playwright or
// waiting for a real deadline. It still uses real child exit/IPC/pipe events.
test('a runner exit before any test is preparation failure, even with the expected exit code', async () => {
  await assert.rejects(runReaderContract(['-e', 'process.stderr.write("injected setup error"); process.exit(1)']),
    /never reached a test: injected setup error/);
});

test('a runner that reached a test preserves its exit code and error output', async () => {
  const result = await runReaderContract(['-e', `
    process.send({ type: 'reader-contract-started' }, () => {
      process.stderr.write('injected assertion error');
      process.exit(1);
    });
  `]);
  assert.deepEqual(result, { status: 1, stderr: 'injected assertion error' });
});

function clock() {
  const timers = [];
  const started = Promise.withResolvers();
  return {
    timers, started: started.promise,
    setTimeout(callback, ms) {
      assert.equal(ms, 30_000, 'neither deadline may be increased');
      const timer = { callback, cleared: false };
      timers.push(timer);
      if (timers.length === 2) started.resolve();
      return timer;
    },
    clearTimeout(timer) { timer.cleared = true; },
  };
}

test('preparation timeout is a failure and reaps the runner before returning', async () => {
  const time = clock();
  const result = runReaderContract(['-e', 'setInterval(() => {}, 1000)'], time);
  const rejected = assert.rejects(result, /preparation exceeded 30000 ms/);
  time.timers[0].callback();
  await rejected;
  assert.equal(time.timers.length, 1);
  assert.equal(time.timers[0].cleared, true);
});

test('execution timeout kills the runner and its collector, without extending on later test starts', { skip: process.platform === 'win32' }, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'reader-report-reaping-'));
  try {
    await withReaderTestProcesses(t, async () => {
      const pid = join(folder, 'pid');
      const time = clock();
      const result = runReaderContract(['-e', `
        const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
        require('node:fs').writeFileSync(${JSON.stringify(pid)}, String(child.pid));
        process.send({ type: 'reader-contract-started' });
        process.send({ type: 'reader-contract-started' });
        setInterval(() => {}, 1000);
      `], time);
      const rejected = assert.rejects(result, /execution exceeded 30000 ms/);
      rejected.catch(() => {});
      await time.started;
      assert.equal(time.timers[0].cleared, true, 'preparation finishes before execution begins');
      time.timers[1].callback();
      await rejected;
      assert.equal(time.timers.length, 2, 'later test starts must not renew the execution deadline');
      assert.equal(time.timers[1].cleared, true);
      const query = spawnSync('ps', ['-p', readFileSync(pid, 'utf8'), '-o', 'stat='], { encoding: 'utf8' });
      assert.ifError(query.error);
      assert.equal(query.signal, null);
      assert.ok(query.status === 0 || query.status === 1, `process query failed: ${query.stderr}`);
      assert.equal(query.stderr.trim(), '');
      const status = query.stdout.trim();
      assert.ok(query.status === 1 ? status === '' : status.startsWith('Z'), `collector remains alive: ${status}`);
    });
  } finally { rmSync(folder, { recursive: true }); }
});

test('all later test starts are drained without renewing the execution deadline', async () => {
  const time = clock();
  const result = await runReaderContract(['-e', `
    process.send({ type: 'reader-contract-started' }, () => {
      process.send({ type: 'reader-contract-started' }, () => process.exit(1));
    });
  `], time);
  assert.equal(result.status, 1);
  // close follows the drained IPC channel, so both start messages were received.
  assert.equal(time.timers.length, 2);
  assert.ok(time.timers.every(timer => timer.cleared));
});

test('a start message delivered after preparation failure cannot restart the deadline', { skip: process.platform === 'win32' }, async t => {
  // Model a kill whose exit notification is delayed. The real child exits on its
  // own after delivering its queued start, so this stub leaves no live process.
  const kills = [];
  t.mock.method(process, 'kill', (pid, signal) => { kills.push([pid, signal]); return true; });
  const time = clock();
  const result = runReaderContract(['-e', `process.send({ type: 'reader-contract-started' }, () => process.exit(1));`], time);
  const rejected = assert.rejects(result, /preparation exceeded 30000 ms/);
  time.timers[0].callback();
  await rejected;
  assert.equal(kills.length, 1);
  assert.equal(kills[0][1], 'SIGKILL');
  assert.equal(time.timers.length, 1, 'a failed runner cannot start an execution timer');
});

test('a cleanup error reports both the initial timeout and the termination failure', { skip: process.platform === 'win32' }, async t => {
  const kill = process.kill.bind(process);
  const cleanupError = new Error('injected termination failure');
  t.mock.method(process, 'kill', (pid, signal) => {
    // Really reap this test's process, while reporting a synthetic cleanup error.
    kill(pid, signal);
    throw cleanupError;
  });
  const time = clock();
  const result = runReaderContract(['-e', 'setInterval(() => {}, 1000)'], time);
  const rejected = assert.rejects(result, error => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /preparation exceeded 30000 ms/);
    assert.equal(error.errors[1], cleanupError);
    return true;
  });
  time.timers[0].callback();
  await rejected;
  assert.equal(time.timers[0].cleared, true);
});
