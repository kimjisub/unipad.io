import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { watchFile, unwatchFile } from 'node:fs';
import * as timers from 'node:timers';

// Copy these references before enabling timer mocks.
const realSetTimeout = timers.setTimeout;
const realClearTimeout = timers.clearTimeout;
import { runProbeProcess } from '../e2e/voiceover-probe-process.ts';
import { enterReaderPage, pageEntryDriver } from '../e2e/voiceover-entry.ts';

const require = createRequire(import.meta.url);
const lib = dirname(require.resolve('@guidepup/guidepup'));
const worker = fileURLToPath(new URL('../e2e/voiceover-probe.mjs', import.meta.url));

// Preparation is bounded separately from the capture deadline under test. The real
// native stub must be reached before advancing the parent's controlled clock.
function reachedBoundary(path) {
  let timer;
  const ready = new Promise((resolve, reject) => {
    const check = () => { if (existsSync(path)) resolve(); };
    // Stat polling does not consume the shared Mac's finite native watch handles.
    watchFile(path, { interval: 50 }, check);
    timer = realSetTimeout(() => reject(new Error('Native stub was not reached during preparation')), 30_000);
    check();
  });
  return { ready, close() { unwatchFile(path); realClearTimeout(timer); } };
}

for (const fault of ['none', 'command', 'item', 'speech', 'crash']) {
  test(`the pinned capture queue ${fault === 'none' ? 'completes one move' : `terminates a stalled ${fault} and its subprocess`}`, { skip: process.platform === 'win32' }, async t => {
    const folder = mkdtempSync(join(tmpdir(), 'reader-capture-'));
    try {
      const events = join(folder, 'events');
      const pid = join(folder, 'pid');
      const preload = join(folder, 'native-stubs.cjs');
      // Only OS boundaries are mocked; the worker uses the real pinned keyboard/client queue.
      writeFileSync(preload, `
        const { appendFileSync, writeFileSync } = require('node:fs');
        const { spawn } = require('node:child_process');
        const fault = ${JSON.stringify(fault)};
        const stalled = () => new Promise(() => {
          const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
          writeFileSync(${JSON.stringify(pid)}, String(child.pid));
        });
        require(${JSON.stringify(join(lib, 'macOS/sendKeys/sendKeys.js'))}).sendKeys = async () => {
          appendFileSync(${JSON.stringify(events)}, 'move\\n');
          if (fault === 'crash') { stalled(); throw new Error('injected command crash'); }
          if (fault === 'command') await stalled();
        };
        require(${JSON.stringify(join(lib, 'macOS/VoiceOver/itemText.js'))}).itemText = async () => {
          if (fault === 'item') await stalled();
          return 'Unique page probe button';
        };
        require(${JSON.stringify(join(lib, 'macOS/VoiceOver/lastSpokenPhrase.js'))}).lastSpokenPhrase = async () => {
          if (fault === 'speech') await stalled();
          return 'Probe';
        };
      `);
      let cleaned = false;
      const driver = pageEntryDriver({
        evaluate: async (_fn, value) => { if (typeof value === 'string') cleaned = true; },
        locator: () => ({ focus: async () => {} }),
      }, { navigateToWebContent: async () => {} }, 'chromium', async () => {}, async remaining => {
        const output = await runProbeProcess(['--require', preload, worker, String(remaining)], remaining);
        return JSON.parse(output).item;
      });
      // The real successful capture also collects speech; give it the unchanged entry budget.
      if (fault === 'none') {
        await driver.prepare();
        await driver.move(15_000);
        assert.equal(await driver.read(), 'Unique page probe button');
        await driver.cleanup();
      } else {
        const boundary = reachedBoundary(pid);
        // Only the supervisor's clock is controlled. The real pinned queue and its
        // subprocess still execute, crash and get reaped as they do in production.
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
        let settled = false;
        const result = enterReaderPage(driver, { timeout: 1500 }).finally(() => { settled = true; });
        const rejected = assert.rejects(result, error => {
          assert.equal(error.name, 'ReaderEntryError');
          assert.match(error.record.error, fault === 'crash' ? /Reader capture exited 1/ : /Reader cursor capture exceeded 1500 ms/);
          assert.equal(error.record.status, 'failed');
          return true;
        });
        let primaryFailure;
        try {
          await Promise.race([
            boundary.ready,
            rejected.then(() => assert.ok(existsSync(pid), 'capture exited before reaching the native stub')),
          ]);
          assert.ok(existsSync(pid), 'the stalled native boundary must actually have been reached');
          if (fault !== 'crash') {
            assert.equal(settled, false, 'preparation must not consume the capture deadline');
            t.mock.timers.tick(1499);
            await Promise.resolve();
            assert.equal(settled, false, 'the capture must remain pending before its deadline');
            t.mock.timers.tick(1);
          }
          await rejected;
        } catch (error) {
          primaryFailure = error;
          throw error;
        } finally {
          // Also reap the process if preparation or an assertion failed.
          t.mock.timers.tick(1500);
          try {
            // Reaping must not replace the preparation or assertion failure.
            await rejected.catch(error => { if (!primaryFailure) throw error; });
          } finally {
            boundary.close();
            t.mock.timers.reset();
          }
        }
        const query = spawnSync('ps', ['-p', readFileSync(pid, 'utf8'), '-o', 'stat='], { encoding: 'utf8' });
        assert.ifError(query.error);
        assert.equal(query.signal, null);
        assert.ok(query.status === 0 || query.status === 1, `process query failed: ${query.stderr}`);
        assert.equal(query.stderr.trim(), '');
        const status = query.stdout.trim();
        assert.ok(query.status === 1 ? status === '' : status.startsWith('Z'), `native subprocess remains alive: ${status}`);
      }
      assert.equal(cleaned, true);
      assert.equal(readFileSync(events, 'utf8'), 'move\n', 'exactly one command, no queued retry after cleanup');
    } finally { rmSync(folder, { recursive: true }); }
  });
}
