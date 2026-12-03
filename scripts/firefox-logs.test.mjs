import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { withFirefoxLogs, firefoxLogModules } from '../e2e/firefox-logs.ts';

function inLogDirectory(run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'firefox-logs-'));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('Windows diagnostics launch the native Firefox executable and keep its preferences', () => {
  inLogDirectory(dir => {
    const options = { executablePath: 'C:\\Firefox\\firefox.exe', firefoxUserPrefs: { 'media.volume_scale': '0.0' } };
    const logged = withFirefoxLogs(options, dir, 'win32');
    assert.equal(logged.executablePath, options.executablePath);
    assert.deepEqual(logged.firefoxUserPrefs, options.firefoxUserPrefs);
    assert.equal(logged.env.MOZ_LOG, firefoxLogModules);
    assert.equal(logged.env.MOZ_LOG_FILE, path.join(dir, 'firefox'));
  });
});

test('Windows diagnostics leave the bundled executable selection to Playwright', () => {
  inLogDirectory(dir => {
    assert.equal(withFirefoxLogs({}, dir, 'win32').executablePath, undefined);
  });
});

test('Unix diagnostics retain the stderr wrapper and the chosen native executable', () => {
  inLogDirectory(dir => {
    const logged = withFirefoxLogs({ executablePath: '/custom/firefox', env: { FIREFOX_TEST: 'keep' } }, dir, 'darwin');
    assert.equal(logged.executablePath, path.resolve('e2e/firefox-stderr.sh'));
    assert.equal(logged.env.E2E_FIREFOX_EXECUTABLE, '/custom/firefox');
    assert.equal(logged.env.E2E_FIREFOX_STDERR, path.join(dir, 'stderr.log'));
    assert.equal(logged.env.FIREFOX_TEST, 'keep');
  });
});
