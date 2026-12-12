import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runReaderContract } from './voiceover-contract-runner.mjs';

test('the real test runner preserves entry, app and teardown failures, attempt records and exit codes', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'reader-contract-'));
  try {
    const reportPath = join(folder, 'results.json');
    const configPath = join(folder, 'config.json');
    const reporterPath = join(folder, 'ready-reporter.cjs');
    writeFileSync(reporterPath, `module.exports = class {
      onTestBegin() { process.send({ type: 'reader-contract-started' }); }
    };`);
    writeFileSync(configPath, JSON.stringify({
      testDir: resolve('e2e'), testMatch: 'voiceover-entry.contract.ts', retries: 0, workers: 1,
      reporter: [[reporterPath], ['json', { outputFile: reportPath }]], outputDir: join(folder, 'output'),
    }));
    const run = await runReaderContract([fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test', '-c', configPath]);
    assert.equal(run.status, 1, run.stderr);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    assert.equal(report.errors.length, 0, JSON.stringify(report.errors));
    const attempts = report.suites[0].specs.map(spec => {
      const result = spec.tests[0].results[0];
      const attachment = result.attachments.find(a => a.name === 'reader-observation');
      const observation = JSON.parse(attachment.body ? Buffer.from(attachment.body, 'base64').toString() : readFileSync(attachment.path, 'utf8'));
      assert.equal(observation.stage, 'afterEach-before-fixture-teardown');
      assert.match(observation.finalResult, /Playwright JSON/);
      assert.equal(observation.testId, spec.id);
      assert.equal(observation.project, spec.tests[0].projectName);
      assert.equal(observation.retry, result.retry);
      for (const field of ['status', 'durationMs', 'errors']) assert.equal(field in observation, false);
      assert.ok(result.duration >= 0);
      return { status: result.status, duration: result.duration, errors: result.errors.map(e => e.message), ...observation };
    });
    assert.deepEqual(attempts.map(a => [a.status, a.phase]), [['passed', 'app-check'], ['failed', 'reader-entry'], ['failed', 'app-check'], ['failed', 'app-check']]);
    assert.match(attempts[1].errors.join(), /VoiceOver did not confirm/);
    assert.match(attempts[2].errors.join(), /injected application assertion failure/);
    assert.match(attempts[3].errors.join(), /injected fixture teardown failure/);
    assert.ok(attempts[3].duration >= 10, 'final duration includes the injected teardown delay');
    const summary = spawnSync(process.execPath, ['scripts/voiceover-summary.mjs', reportPath], { encoding: 'utf8' });
    assert.equal(summary.status, 1);
    assert.match(summary.stdout, /first-attempt passes 1; retry passes 0; failed 3/);
    assert.match(summary.stdout, /phase: reader-entry/);
    assert.match(summary.stdout, /phase: app-check/);
    assert.match(summary.stdout, /injected fixture teardown failure/);
  } finally { rmSync(folder, { recursive: true }); }
});
