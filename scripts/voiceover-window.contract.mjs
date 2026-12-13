// Runs e2e/voiceover-window.contract.ts in a headless Firefox (installed by the VoiceOver workflow's
// Firefox job; locally by `pnpm exec playwright install firefox`). Not part of `pnpm test`, which runs
// without browsers.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('a resized Firefox window opens in a browser of its own, closed with its test; other windows stay in the worker browser', t => {
  const folder = mkdtempSync(join(tmpdir(), 'reader-window-contract-'));
  try {
    const reportPath = join(folder, 'results.json');
    const configPath = join(folder, 'config.json');
    writeFileSync(configPath, JSON.stringify({
      testDir: resolve('e2e'), testMatch: 'voiceover-window.contract.ts', retries: 0, workers: 1, fullyParallel: false,
      reporter: [['list'], ['json', { outputFile: reportPath }]], outputDir: join(folder, 'output'),
      projects: [{ name: 'firefox', use: { browserName: 'firefox', headless: true, viewport: { width: 1280, height: 720 } } }],
    }));
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test', '-c', configPath], { encoding: 'utf8' });
    t.diagnostic(run.stdout);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const results = [];
    const walk = suites => suites.forEach(suite => {
      for (const spec of suite.specs ?? []) for (const result of spec.tests[0].results) results.push([spec.title, result.status, result.workerIndex, Date.parse(result.startTime)]);
      walk(suite.suites ?? []);
    });
    walk(report.suites);
    // In the order they ran, all four in one worker, so the worker browser is the same one throughout.
    assert.deepEqual(results.sort((a, b) => a[3] - b[3]).map(result => result.slice(0, 3)), [
      ['a window of the project size opens in the worker browser', 'passed', 0],
      ['opens in a browser of its own, with the test options', 'passed', 0],
      ['the earlier own browser was closed when its test ended', 'passed', 0],
      ['after resized windows, a window of the project size is back in the worker browser', 'passed', 0],
    ]);
  } finally { rmSync(folder, { recursive: true }); }
});
