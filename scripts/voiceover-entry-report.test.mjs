import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the real test runner preserves entry and app failures, attempt records and exit codes', () => {
  const folder = mkdtempSync(join(process.env.PAPERCLIP_SCRATCH_DIR ?? tmpdir(), 'reader-contract-'));
  try {
    const reportPath = join(folder, 'results.json');
    const configPath = join(folder, 'config.json');
    writeFileSync(configPath, JSON.stringify({
      testDir: resolve('e2e'), testMatch: 'voiceover-entry.contract.ts', retries: 0, workers: 1,
      reporter: [['json', { outputFile: reportPath }]], outputDir: join(folder, 'output'),
    }));
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test', '-c', configPath], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 1, run.stderr);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const attempts = report.suites[0].specs.map(spec => {
      const result = spec.tests[0].results[0];
      const attachment = result.attachments.find(a => a.name === 'reader-attempt');
      return { status: result.status, ...JSON.parse(attachment.body ? Buffer.from(attachment.body, 'base64').toString() : readFileSync(attachment.path, 'utf8')) };
    });
    assert.deepEqual(attempts.map(a => [a.status, a.phase]), [['passed', 'app-check'], ['failed', 'reader-entry'], ['failed', 'app-check']]);
    assert.match(attempts[1].errors.join(), /VoiceOver did not confirm/);
    assert.match(attempts[2].errors.join(), /injected application assertion failure/);
    const summary = spawnSync(process.execPath, ['scripts/voiceover-summary.mjs', reportPath], { encoding: 'utf8' });
    assert.equal(summary.status, 1);
    assert.match(summary.stdout, /first-attempt passes 1; retry passes 0; failed 2/);
    assert.match(summary.stdout, /phase: reader-entry/);
    assert.match(summary.stdout, /phase: app-check/);
  } finally { rmSync(folder, { recursive: true }); }
});
