import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import * as timers from 'node:timers';
import { withReaderTestProcesses } from './voiceover-test-processes.mjs';

// Copy these references before enabling timer mocks.
const realSetTimeout = timers.setTimeout;
const realClearTimeout = timers.clearTimeout;
import { parseProbeOutput, runProbeProcess } from '../e2e/voiceover-probe-process.ts';
import { enterReaderPage, pageEntryDriver } from '../e2e/voiceover-entry.ts';

const require = createRequire(import.meta.url);
const lib = dirname(require.resolve('@guidepup/guidepup'));
const worker = fileURLToPath(new URL('../e2e/voiceover-probe.mjs', import.meta.url));

function processId(path) {
  try {
    const value = readFileSync(path, 'utf8').trim();
    return /^[1-9]\d*$/.test(value) ? value : undefined;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Preparation is bounded separately from the capture deadline under test. The real
// native stub must be reached before advancing the parent's controlled clock.
function reachedBoundary(path, clock = { setTimeout: realSetTimeout, clearTimeout: realClearTimeout }) {
  let poll;
  let deadline;
  const close = () => { clock.clearTimeout(poll); clock.clearTimeout(deadline); };
  const ready = new Promise((resolve, reject) => {
    const check = () => {
      if (processId(path)) { close(); resolve(); }
      else poll = clock.setTimeout(check, 50);
    };
    deadline = clock.setTimeout(() => {
      close();
      reject(new Error('Native stub was not reached during preparation'));
    }, 30_000);
    // Each poll reads existence, including a marker created immediately after the
    // first check. A file-change watcher can miss that creation during its setup.
    check();
  });
  return { ready, close };
}

for (const createdAt of [0, 50]) {
  test(`readiness detects a marker created after the check at ${createdAt} ms`, async t => {
    const folder = mkdtempSync(join(tmpdir(), 'reader-readiness-'));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const marker = join(folder, 'pid');
    const boundary = reachedBoundary(marker, globalThis);
    try {
      let ready = false;
      const observed = boundary.ready.then(() => { ready = true; });
      t.mock.timers.tick(createdAt);
      writeFileSync(marker, '12345');
      t.mock.timers.tick(50);
      await Promise.resolve();
      assert.equal(ready, true, 'every poll must detect an existing unchanged marker');
      await observed;
    } finally {
      boundary.close();
      t.mock.timers.reset();
      rmSync(folder, { recursive: true });
    }
  });
}

for (const partial of ['', '0', 'not a process id']) {
  test(`readiness waits for a complete positive process id after ${JSON.stringify(partial)}`, async t => {
    const folder = mkdtempSync(join(tmpdir(), 'reader-readiness-'));
    const marker = join(folder, 'pid');
    writeFileSync(marker, partial);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const boundary = reachedBoundary(marker, globalThis);
    try {
      let ready = false;
      const observed = boundary.ready.then(() => { ready = true; });
      t.mock.timers.tick(50);
      await Promise.resolve();
      assert.equal(ready, false, 'an empty or invalid file must not start cleanup');
      writeFileSync(marker, '12345');
      t.mock.timers.tick(50);
      await observed;
      assert.equal(ready, true);
      assert.equal(processId(marker), '12345');
    } finally {
      boundary.close();
      t.mock.timers.reset();
      rmSync(folder, { recursive: true });
    }
  });
}

test('readiness rejects a missing marker at the unchanged preparation deadline', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'reader-readiness-'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const boundary = reachedBoundary(join(folder, 'pid'), globalThis);
  try {
    let settled = false;
    const rejected = assert.rejects(boundary.ready.finally(() => { settled = true; }),
      /Native stub was not reached during preparation/);
    t.mock.timers.tick(29_999);
    await Promise.resolve();
    assert.equal(settled, false);
    t.mock.timers.tick(1);
    await rejected;
  } finally {
    boundary.close();
    t.mock.timers.reset();
    rmSync(folder, { recursive: true });
  }
});

// Where a stalled capture was cut: the step it had begun and not ended.
const cutStep = { command: 'keys', item: 'item', crash: 'keys' };

const scenarios = ['focus', 'top', 'interact', 'next'].flatMap(command =>
  ['none', 'command', 'item', 'speech', 'crash'].map(fault => ({ command, fault })))
  .concat(['none', 'item', 'speech'].map(fault => ({ command: 'read', fault })));
for (const { command, fault } of scenarios) {
  test(`the pinned ${command} capture queue ${fault === 'none' ? 'completes one move' : fault === 'speech' ? 'reads the cursor without waiting for a stalled speech read' : `terminates a stalled ${fault} and its subprocess`}`, { skip: process.platform === 'win32' }, async t => {
    const folder = mkdtempSync(join(tmpdir(), 'reader-capture-'));
    try {
      await withReaderTestProcesses(t, async () => {
        const events = join(folder, 'events');
        const pid = join(folder, 'pid');
        const preload = join(folder, 'native-stubs.cjs');
        writeFileSync(events, '');
        // Only OS boundaries are mocked; the worker uses the real pinned keyboard/client queue.
        writeFileSync(preload, `
          const { appendFileSync, writeFileSync } = require('node:fs');
          const { spawn } = require('node:child_process');
          const fault = ${JSON.stringify(fault)};
          const stalled = () => new Promise(() => {
            const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
            writeFileSync(${JSON.stringify(pid)}, String(child.pid));
          });
          require(${JSON.stringify(join(lib, 'macOS/sendKeys/sendKeys.js'))}).sendKeys = async (actual) => {
            const assert = require('node:assert/strict');
            assert.notEqual(${JSON.stringify(command)}, 'read', 'observing an unread cursor must not send a key');
            const commands = require(${JSON.stringify(join(lib, 'macOS/VoiceOver/keyCodeCommands.js'))}).keyCodeCommands;
            const key = { focus: 'moveCursorToKeyboardFocus', top: 'moveToAreaTop', interact: 'interactWithItem', next: 'moveToNext' }[${JSON.stringify(command)}];
            assert.deepEqual(actual, commands[key], 'the requested reader command must reach the OS boundary');
            appendFileSync(${JSON.stringify(events)}, 'move\\n');
            if (fault === 'crash') { stalled(); throw new Error('injected command crash'); }
            if (fault === 'command') await stalled();
          };
          require(${JSON.stringify(join(lib, 'macOS/VoiceOver/itemText.js'))}).itemText = async () => {
            if (fault === 'item') await stalled();
            return 'Unique page probe button';
          };
          require(${JSON.stringify(join(lib, 'macOS/VoiceOver/lastSpokenPhrase.js'))}).lastSpokenPhrase = async () => {
            appendFileSync(${JSON.stringify(events)}, 'speech\\n');
            if (fault === 'speech') await stalled();
            return 'Probe';
          };
        `);
        let cleaned = false;
        const driver = pageEntryDriver({
          evaluate: async (_fn, value) => { if (typeof value === 'string') cleaned = true; },
          locator: () => ({ focus: async () => {} }),
        }, { navigateToWebContent: async () => {} }, 'chromium', async () => {}, async remaining => {
          const output = await runProbeProcess(['--require', preload, worker, String(remaining), command], remaining);
          return parseProbeOutput(output);
        });
        // Only the cursor text decides: a speech read that never answers is never waited for.
        if (fault === 'none' || fault === 'speech') {
          await driver.prepare();
          const started = performance.now();
          await driver.move(15_000);
          const took = Math.round(performance.now() - started);
          assert.equal(await driver.read(), 'Unique page probe button');
          const steps = driver.steps();
          assert.deepEqual(steps.map(s => `${s.step}:${s.phase}`), command === 'read'
            ? ['load:end', 'item:begin', 'item:end']
            : ['load:end', 'keys:begin', 'keys:end', 'item:begin', 'item:end']);
          assert.equal(steps.at(-1).reads, 1);
          assert.ok(steps.every(s => Number.isInteger(s.ms) && s.ms >= 0));
          assert.ok(!existsSync(pid), 'no stalled native read was reached');
          t.diagnostic(`${command} ${fault}: cursor read in ${took} ms; steps ${JSON.stringify(steps)}`);
          await driver.cleanup();
        } else {
          const boundary = reachedBoundary(pid);
          // Only the supervisor's clock is controlled. The real pinned queue and its
          // subprocess still execute, crash and get reaped as they do in production.
          t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
          const terminations = [];
          const kill = process.kill;
          t.mock.method(process, 'kill', function (target, signal) {
            if (target < 0 && signal === 'SIGKILL') terminations.push(Date.now());
            return kill.call(process, target, signal);
          });
          let settled = false;
          const result = enterReaderPage(driver, { timeout: 1500 }).finally(() => { settled = true; });
          const rejected = assert.rejects(result, error => {
            assert.equal(error.name, 'ReaderEntryError');
            assert.match(error.record.error, fault === 'crash' ? /Reader capture exited 1/ : /Reader cursor capture exceeded 1500 ms/);
            assert.equal(error.record.status, 'failed');
            // The record names the step that was running when the capture was cut or crashed.
            const steps = error.record.failedSteps.map(s => `${s.step}:${s.phase}`);
            assert.equal(steps.at(-1), `${cutStep[fault]}:begin`, JSON.stringify(steps));
            assert.ok(!steps.includes(`${cutStep[fault]}:end`));
            return true;
          });
          // Observe secondary assertion failures even when an earlier assertion wins.
          rejected.catch(() => {});
          try {
            await Promise.race([
              boundary.ready,
              rejected.then(() => assert.ok(existsSync(pid), 'capture exited before reaching the native stub')),
            ]);
            assert.ok(existsSync(pid), 'the stalled native boundary must actually have been reached');
            if (fault !== 'crash') {
              assert.equal(settled, false, 'preparation must not consume the capture deadline');
              assert.deepEqual(terminations, [], 'preparation must not terminate the capture');
              t.mock.timers.tick(1499);
              await Promise.resolve();
              assert.equal(settled, false, 'the capture must remain pending before its deadline');
              assert.deepEqual(terminations, [], 'no termination signal may be sent before the deadline');
              t.mock.timers.tick(1);
              assert.deepEqual(terminations, [1500], 'termination must start exactly at the deadline');
            }
            await rejected;
          } finally {
            boundary.close();
            t.mock.timers.reset();
            // The outer real-clock guard reaps the group on any assertion failure.
            // Do not await the result of the possibly broken fake timer here.
          }
          const query = spawnSync('ps', ['-p', processId(pid), '-o', 'stat='], { encoding: 'utf8' });
          assert.ifError(query.error);
          assert.equal(query.signal, null);
          assert.ok(query.status === 0 || query.status === 1, `process query failed: ${query.stderr}`);
          assert.equal(query.stderr.trim(), '');
          const status = query.stdout.trim();
          assert.ok(query.status === 1 ? status === '' : status.startsWith('Z'), `native subprocess remains alive: ${status}`);
        }
        assert.equal(cleaned, true);
        // Exactly one command, no queued retry after cleanup, and no spoken-phrase read at all.
        assert.equal(readFileSync(events, 'utf8'), command === 'read' ? '' : 'move\n',
          'one key for a move, none for observation, and no speech read');
      });
    } finally { rmSync(folder, { recursive: true }); }
  });
}

test('capture output keeps its step lines and ignores a line cut off by the deadline', () => {
  const output = '{"step":"load","phase":"end","ms":40,"processMs":30}\n{"step":"keys","phase":"begin","ms":40}\n{"step":"keys","pha';
  assert.deepEqual(parseProbeOutput(output), { steps: [{ step: 'load', phase: 'end', ms: 40, processMs: 30 }, { step: 'keys', phase: 'begin', ms: 40 }], item: undefined });
  assert.equal(parseProbeOutput('{"step":"item","phase":"end","ms":9}\n{"item":"Reader entry 1 button"}\n').item, 'Reader entry 1 button');
});
