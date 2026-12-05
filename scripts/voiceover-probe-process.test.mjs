import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { runProbeProcess } from '../e2e/voiceover-probe-process.ts';
import { enterReaderPage, pageEntryDriver } from '../e2e/voiceover-entry.ts';

const require = createRequire(import.meta.url);
const lib = dirname(require.resolve('@guidepup/guidepup'));
const worker = fileURLToPath(new URL('../e2e/voiceover-probe.mjs', import.meta.url));

for (const fault of ['none', 'command', 'item', 'speech', 'crash']) {
  test(`the pinned capture queue ${fault === 'none' ? 'completes one move' : `terminates a stalled ${fault} and its subprocess`}`, { skip: process.platform === 'win32' }, async () => {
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
        const start = performance.now();
        await assert.rejects(enterReaderPage(driver, { timeout: 1500 }), error => {
          assert.equal(error.name, 'ReaderEntryError');
          assert.match(error.record.error, fault === 'crash' ? /Reader capture exited 1/ : /Reader cursor capture exceeded/);
          assert.equal(error.record.status, 'failed');
          return true;
        });
        assert.ok(performance.now() - start < 2500, 'the 1500 ms capture budget must include collection, plus process-reaping overhead');
        assert.ok(existsSync(pid), 'the stalled native boundary must actually have been reached');
        const status = spawnSync('ps', ['-p', readFileSync(pid, 'utf8'), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim();
        assert.ok(!status || status.startsWith('Z'), `native subprocess remains alive: ${status}`);
      }
      assert.equal(cleaned, true);
      assert.equal(readFileSync(events, 'utf8'), 'move\n', 'exactly one command, no queued retry after cleanup');
    } finally { rmSync(folder, { recursive: true }); }
  });
}
