import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runReaderContract } from './voiceover-contract-runner.mjs';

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

test('execution timeout kills the runner and its collector, without extending on later test starts', { skip: process.platform === 'win32' }, async () => {
  const folder = mkdtempSync(join(tmpdir(), 'reader-report-reaping-'));
  try {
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
    await time.started;
    assert.equal(time.timers[0].cleared, true, 'preparation finishes before execution begins');
    time.timers[1].callback();
    await rejected;
    assert.equal(time.timers.length, 2, 'later test starts must not renew the execution deadline');
    assert.equal(time.timers[1].cleared, true);
    const status = spawnSync('ps', ['-p', readFileSync(pid, 'utf8'), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim();
    assert.ok(!status || status.startsWith('Z'), `collector remains alive: ${status}`);
  } finally { rmSync(folder, { recursive: true }); }
});
