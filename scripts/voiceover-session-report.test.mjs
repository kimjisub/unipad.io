import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runReaderContract } from './voiceover-contract-runner.mjs';

const decode = attachment => JSON.parse(attachment.body ? Buffer.from(attachment.body, 'base64').toString() : readFileSync(attachment.path, 'utf8'));

for (const lastStopFails of [false, true]) test(`the real test runner keeps each first reason through a normal run, a failed start, a cursor delay and a failed stop${lastStopFails ? ', and a failed stop after the last passed test' : ''}`, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'reader-session-contract-'));
  try {
    const reportPath = join(folder, 'results.json');
    const configPath = join(folder, 'config.json');
    const reporterPath = join(folder, 'ready-reporter.cjs');
    const statePath = join(folder, 'voiceover.json');
    // The second start fails as starts did on hosted runners; the second stop fails, and in one run the last too.
    const stopFails = lastStopFails ? [2, 3] : [2];
    writeFileSync(statePath, JSON.stringify({ running: false, starts: 0, stops: 0, resets: 0, startFails: [2], stopFails }));
    writeFileSync(reporterPath, `module.exports = class {
      onTestBegin() { process.send({ type: 'reader-contract-started' }); }
    };`);
    writeFileSync(configPath, JSON.stringify({
      testDir: resolve('e2e'), testMatch: 'voiceover-session.contract.ts', retries: 0, workers: 1,
      reporter: [[reporterPath], ['json', { outputFile: reportPath }]], outputDir: join(folder, 'output'),
    }));
    process.env.READER_CONTRACT_STATE = statePath;
    let run;
    try {
      run = await runReaderContract([fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test', '-c', configPath]);
    } finally { delete process.env.READER_CONTRACT_STATE; }
    assert.equal(run.status, 1, run.stderr);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const attempts = report.suites[0].specs.map(spec => {
      const result = spec.tests[0].results[0];
      const find = name => result.attachments.find(a => a.name === name);
      return {
        title: spec.title, status: result.status, worker: result.workerIndex, errors: result.errors.map(e => e.message).join('\n'),
        phase: decode(find('reader-observation')).phase, session: decode(find('reader-session')).event,
        entry: find('reader-entry') && decode(find('reader-entry')),
      };
    });
    t.diagnostic(JSON.stringify(attempts.map(a => [a.title, a.status, a.phase, a.worker, a.session.action, a.session.error ?? ''])));
    assert.deepEqual(attempts.map(a => [a.status, a.phase, a.session.action]), [
      ['passed', 'app-check', 'start'],
      ['passed', 'app-check', 'reuse'],
      ['failed', 'app-check', 'reuse'],
      ['failed', 'reader-start', 'start'],
      ['failed', 'reader-entry', 'start'],
      ['passed', 'app-check', 'start'],
    ]);
    // A failed test ends its worker; the next test is in a new worker with a new reader.
    assert.deepEqual(attempts.map(a => a.worker), [0, 0, 0, 1, 2, 3]);
    assert.match(attempts[2].errors, /injected application assertion failure/);
    // The failed start keeps every cause, and nothing of a page or an app is blamed.
    assert.equal(attempts[3].session.error, 'Error: VoiceOver cannot be started <- Error: VoiceOver cannot be started <- Error: spawnSync /usr/bin/osascript ETIMEDOUT');
    assert.match(attempts[3].errors, /VoiceOver cannot be started/);
    assert.doesNotMatch(attempts[3].errors, /unreachable/);
    // The delayed capture is cut at the entry limit and names the step it was in.
    assert.match(attempts[4].errors, /VoiceOver did not confirm its cursor inside this page/);
    assert.match(attempts[4].entry.error, /Reader cursor capture exceeded \d+ ms/);
    assert.deepEqual(attempts[4].entry.failedSteps.map(s => `${s.step}:${s.phase}`), ['load:end', 'keys:begin', 'keys:end', 'item:begin']);
    // The stop that failed after the failed test is that test's second error: its first reason stays first.
    const fifth = report.suites[0].specs[4].tests[0].results[0].errors.map(e => e.message);
    assert.equal(fifth.length, 2, JSON.stringify(fifth));
    assert.match(fifth[0], /VoiceOver did not confirm its cursor inside this page/);
    assert.match(fifth[1], /VoiceOver did not quit/);
    // A stop that fails after the last, passed test fails the run outside every test; that test stays passed.
    assert.equal(report.errors.length, lastStopFails ? 1 : 0, JSON.stringify(report.errors));
    if (lastStopFails) assert.match(report.errors[0].message, /VoiceOver did not quit/);
    assert.equal(attempts[5].status, 'passed');
    // Each worker's record: started once, stopped and confirmed, or the stop's failure with VoiceOver still running.
    const sessions = Object.fromEntries(readdirSync(join(folder, 'output')).filter(name => /^voiceover-session-.*\.json$/.test(name))
      .map(name => { const record = JSON.parse(readFileSync(join(folder, 'output', name), 'utf8')); return [record.workerIndex, record.events.map(e => [e.action, e.running ?? null, e.error ?? null])]; }));
    assert.deepEqual(sessions, {
      0: [['start', null, null], ['reuse', true, null], ['reuse', true, null], ['stop', false, null]],
      1: [['start', null, 'Error: VoiceOver cannot be started <- Error: VoiceOver cannot be started <- Error: spawnSync /usr/bin/osascript ETIMEDOUT']],
      2: [['start', null, null], ['stop', true, 'Error: VoiceOver did not quit']],
      3: [['start', null, null], lastStopFails ? ['stop', true, 'Error: VoiceOver did not quit'] : ['stop', false, null]],
    });
    // Four starts, three stops; nothing left running at the end unless the last stop failed.
    assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { running: lastStopFails, starts: 4, stops: 3, resets: 2, startFails: [2], stopFails });
    const summary = spawnSync(process.execPath, ['scripts/voiceover-summary.mjs', reportPath], { encoding: 'utf8' });
    t.diagnostic(summary.stdout);
    assert.equal(summary.status, 1);
    assert.match(summary.stdout, /first-attempt passes 3; retry passes 0; failed 3/);
    assert.match(summary.stdout, /reader: start \d+ ms failed: Error: VoiceOver cannot be started <- .*osascript ETIMEDOUT; entry: unrecorded; observed phase: reader-start/);
    assert.match(summary.stdout, /capture load done at \d+ ms, keys done at \d+ ms, item still running from \d+ ms; observed phase: reader-entry/);
    assert.match(summary.stdout, /worker 2 VoiceOver: start \d+ ms at \d+ ms, stop \d+ ms \(running\) failed: Error: VoiceOver did not quit/);
    if (lastStopFails) assert.match(summary.stdout, /Outside any test \(worker setup or teardown\): .*VoiceOver did not quit/);
    else assert.doesNotMatch(summary.stdout, /Outside any test/);
    assert.match(summary.stdout, /a cursor capture delay, then the stop fails; attempt 1; failed;.*errors: ReaderEntryError: VoiceOver did not confirm its cursor inside this page[^]*VoiceOver did not quit/);
  } finally { rmSync(folder, { recursive: true }); }
});

test('a reader quit after each test: each test starts its own, a failed quit fails that test as its own phase, the next starts afresh', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'reader-restart-contract-'));
  try {
    const reportPath = join(folder, 'results.json');
    const configPath = join(folder, 'config.json');
    const reporterPath = join(folder, 'ready-reporter.cjs');
    const statePath = join(folder, 'voiceover.json');
    // The second quit (after the second test) fails.
    writeFileSync(statePath, JSON.stringify({ running: false, starts: 0, stops: 0, resets: 0, startFails: [], stopFails: [2] }));
    writeFileSync(reporterPath, `module.exports = class {
      onTestBegin() { process.send({ type: 'reader-contract-started' }); }
    };`);
    writeFileSync(configPath, JSON.stringify({
      testDir: resolve('e2e'), testMatch: 'voiceover-session-restart.contract.ts', retries: 0, workers: 1,
      reporter: [[reporterPath], ['json', { outputFile: reportPath }]], outputDir: join(folder, 'output'),
    }));
    process.env.READER_CONTRACT_STATE = statePath;
    let run;
    try {
      run = await runReaderContract([fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test', '-c', configPath]);
    } finally { delete process.env.READER_CONTRACT_STATE; }
    assert.equal(run.status, 1, run.stderr);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const attempts = report.suites[0].specs.map(spec => {
      const result = spec.tests[0].results[0];
      const find = name => result.attachments.find(a => a.name === name);
      return { status: result.status, worker: result.workerIndex, errors: result.errors.map(e => e.message), phase: decode(find('reader-observation')).phase,
        start: decode(find('reader-session')).event, stop: decode(find('reader-session-stop')).event };
    });
    t.diagnostic(JSON.stringify(attempts.map(a => [a.status, a.phase, a.worker, a.start.action, a.stop.action, a.stop.running, a.stop.error ?? ''])));
    assert.deepEqual(attempts.map(a => [a.status, a.phase, a.worker, a.start.action, a.stop.action, a.stop.running]), [
      ['passed', 'app-check', 0, 'start', 'stop', false],
      ['failed', 'app-check', 0, 'start', 'stop', true],
      ['passed', 'app-check', 1, 'start', 'stop', false],
    ]);
    // The failed quit is the second test's own error, and nothing outside the tests.
    assert.equal(attempts[1].errors.length, 1);
    assert.match(attempts[1].errors[0], /VoiceOver did not quit/);
    assert.equal(attempts[1].stop.error, 'Error: VoiceOver did not quit');
    assert.equal(report.errors.length, 0, JSON.stringify(report.errors));
    // The worker that failed to quit its reader quits it again when it ends, and confirms it.
    const sessions = Object.fromEntries(readdirSync(join(folder, 'output')).filter(name => /^voiceover-session-.*\.json$/.test(name))
      .map(name => { const record = JSON.parse(readFileSync(join(folder, 'output', name), 'utf8')); return [record.workerIndex, record.events.map(e => [e.action, e.running ?? null, e.error ?? null])]; }));
    assert.deepEqual(sessions, {
      0: [['start', null, null], ['stop', false, null], ['start', null, null], ['stop', true, 'Error: VoiceOver did not quit'], ['stop', false, null]],
      1: [['start', null, null], ['stop', false, null]],
    });
    assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { running: false, starts: 3, stops: 4, resets: 0, startFails: [], stopFails: [2] });
    const summary = spawnSync(process.execPath, ['scripts/voiceover-summary.mjs', reportPath], { encoding: 'utf8' });
    t.diagnostic(summary.stdout);
    assert.equal(summary.status, 1);
    assert.match(summary.stdout, /first-attempt passes 2; retry passes 0; failed 1/);
    assert.match(summary.stdout, /reader: start \d+ ms, then stop \d+ ms \(running\) failed: Error: VoiceOver did not quit; entry: .*; observed phase: reader-stop \(after app-check\)/);
    assert.match(summary.stdout, /reader: start \d+ ms, then stop \d+ ms \(not running\); entry:/);
  } finally { rmSync(folder, { recursive: true }); }
});
