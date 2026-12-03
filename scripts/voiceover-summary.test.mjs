import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

function summarize(attempts) {
  const folder = mkdtempSync(join(process.env.PAPERCLIP_SCRATCH_DIR ?? tmpdir(), 'reader-summary-'));
  try {
    const report = { errors: [], suites: [{ specs: [{ title: 'Notice', tests: [{ projectName: 'webkit', results: attempts.map(([status, phase], retry) => ({
      status, retry, duration: 12, attachments: [{ name: 'reader-attempt', body: Buffer.from(JSON.stringify({ phase })).toString('base64') }],
    })) }] }] }] };
    const path = join(folder, 'results.json');
    writeFileSync(path, JSON.stringify(report));
    return spawnSync(process.execPath, ['scripts/voiceover-summary.mjs', path], { encoding: 'utf8' });
  } finally { rmSync(folder, { recursive: true }); }
}

test('a normal first attempt exits zero', () => {
  const result = summarize([['passed', 'app-check']]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /first-attempt passes 1; retry passes 0; failed 0/);
});

for (const phase of ['reader-entry', 'app-check']) {
  test(`${phase} fails with a nonzero exit and its original classification`, () => {
    const result = summarize([['failed', phase]]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(`phase: ${phase}`));
  });
}

test('a retry-only pass stays visible and exits nonzero', () => {
  const result = summarize([['failed', 'reader-entry'], ['passed', 'app-check']]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /first-attempt passes 0; retry passes 1; failed 0/);
  assert.match(result.stdout, /attempt 1; failed/);
  assert.match(result.stdout, /attempt 2; passed/);
});

test('an interrupted or absent attempt cannot pass', () => {
  for (const attempts of [[], [['interrupted', 'reader-entry']]]) {
    const result = summarize(attempts);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /incomplete 1/);
  }
});


test('workflow summary pipelines retain the failing summary exit code', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync('.github/workflows/voiceover.yml', 'utf8');
  for (const name of ['Read the English repeated refusal alone on WebKit', 'Report every attempt and reject retry-only passes']) {
    const step = workflow.split(`- name: ${name}\n`)[1].split('\n      - name:')[0];
    assert.match(step, /shell: bash/, 'explicit bash enables pipefail for tee');
  }
});
