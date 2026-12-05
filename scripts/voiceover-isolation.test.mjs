import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordBuild, sourceState } from './build-source.mjs';

const workflow = readFileSync(new URL('../.github/workflows/voiceover.yml', import.meta.url), 'utf8');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test('a pinned isolated run has its own job and leaves the complete suite intact', () => {
  assert.match(workflow, /isolated_source_sha:/);
  assert.match(workflow, /if: inputs\.isolated_source_sha == ''/);
  assert.match(workflow, /if: inputs\.isolated_source_sha != ''/);
  assert.match(workflow, /browser: \[chromium, webkit, firefox\]/);
  assert.match(workflow, /ref: \$\{\{ inputs\.isolated_source_sha \}\}/);
  assert.match(workflow, /ref: \$\{\{ github\.workflow_sha \}\}\n\s+path: tools\n/);
  assert.match(workflow, /ref: \$\{\{ inputs\.isolated_source_sha \}\}\n\s+path: source\n/);
  assert.match(workflow, /run: node \.\.\/tools\/scripts\/voiceover-isolation\.mjs/);
  // Repeated isolated runs never share a cancel group with each other or with a suite run.
  assert.match(workflow, /group: voiceover-.*github\.event_name.*format\('isolated-\{0\}', github\.run_id\)/);
  assert.doesNotMatch(workflow, /continue-on-error|secrets\.|pull_request_target/);
});

test('the isolated runner preserves one real attempt, exact source and failure evidence', async t => {
  const { runIsolation, testArguments, selector } = await import('./voiceover-isolation.mjs');
  const cwd = mkdtempSync(join(tmpdir(), 'voiceover-isolation-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  writeFileSync(join(cwd, '.gitignore'), '.next/\n');
  writeFileSync(join(cwd, 'source.txt'), 'original');
  writeFileSync(join(cwd, 'playwright.voiceover.config.ts'), 'export default {};\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-m', 'test: source');
  mkdirSync(join(cwd, '.next'));
  recordBuild(sourceState(cwd), cwd);
  const sha = git(cwd, 'rev-parse', 'HEAD');
  const evidenceDir = join(cwd, '.next/evidence');
  const title = 'VoiceOver reads each state, its buttons and stays in the notice';
  const report = results => ({ suites: [{ title: 'audio start notice read by VoiceOver (en-US)',
    specs: [{ title, tests: [{ projectName: 'chromium', results }] }] }] });
  const listing = report([]);
  const env = { SOURCE_SHA: sha, WORKFLOW_SHA: 'f'.repeat(40), GITHUB_ACTIONS: 'true' };
  let calls;
  function execute(command, args, options) {
    calls.push({ command, args, env: options.env });
    if (args.includes('--list')) {
      assert.equal(options.env.PLAYWRIGHT_JSON_OUTPUT_FILE, undefined);
      return { status: 0, stdout: JSON.stringify(listing), stderr: '' };
    }
    const spoken = join(evidenceDir, 'spoken.json');
    writeFileSync(spoken, JSON.stringify({ dryRun: false, locale: 'en-US', browser: 'chromium', fullSpokenLog: ['Preparing audio'] }));
    writeFileSync(options.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report([{ retry: 0, status: 'passed', duration: 1234,
      attachments: [{ name: 'voiceover-chromium-en-US.json', path: spoken }] }])));
    return { status: 0 };
  }
  async function run(overrides = {}) {
    calls = [];
    rmSync(evidenceDir, { recursive: true, force: true });
    return runIsolation({ cwd, evidenceDir, env, platform: 'darwin', execute, ...overrides });
  }
  assert.equal(await run(), 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args.slice(0, testArguments.length), testArguments);
  assert.equal(selector, 'audio start notice read by VoiceOver \\(en-US\\).*VoiceOver reads each state');
  assert.equal(calls[1].env.VOICEOVER_DRY, undefined);
  let evidence = JSON.parse(readFileSync(join(evidenceDir, 'execution.json')));
  assert.equal(evidence.sourceSha, sha);
  assert.equal(evidence.workflowSha, 'f'.repeat(40));
  assert.equal(evidence.selectedTests, 1);
  evidence = JSON.parse(readFileSync(join(evidenceDir, 'exit.json')));
  assert.equal(evidence.realVoiceOver, true);
  assert.equal(evidence.passed, 1);
  assert.equal(evidence.attempts, 1);
  assert.deepEqual(evidence.durationsMs, [1234]);

  for (const source of ['main', 'A'.repeat(40), sha + '\n', '0'.repeat(40), '$(touch unsafe)']) {
    assert.equal(await run({ env: { ...env, SOURCE_SHA: source } }), 1);
    assert.equal(calls.length, 0);
  }
  for (const overrides of [{ env: { ...env, VOICEOVER_DRY: '1' } }, { platform: 'linux' }, { env: { ...env, GITHUB_ACTIONS: '' } }]) {
    assert.equal(await run(overrides), 1);
    assert.equal(calls.length, 0);
  }
  writeFileSync(join(cwd, 'source.txt'), 'edited after build');
  assert.equal(await run(), 1);
  assert.equal(calls.length, 0);
  writeFileSync(join(cwd, 'source.txt'), 'original');

  // A source commit from before the VoiceOver suite is named as unsupported, not as a stale build.
  git(cwd, 'rm', '-q', 'playwright.voiceover.config.ts');
  git(cwd, 'commit', '-q', '-m', 'test: older source');
  recordBuild(sourceState(cwd), cwd);
  assert.equal(await run({ env: { ...env, SOURCE_SHA: git(cwd, 'rev-parse', 'HEAD') } }), 1);
  assert.equal(calls.length, 0);
  assert.match(JSON.parse(readFileSync(join(evidenceDir, 'exit.json'))).error, /Unsupported source commit/);
  git(cwd, 'checkout', '-q', sha);
  recordBuild(sourceState(cwd), cwd);

  const goodExecute = execute;
  for (const count of [0, 2]) {
    assert.equal(await run({ execute: (command, args) => {
      if (!args.includes('--list')) assert.fail('must reject selection before starting VoiceOver');
      const selected = structuredClone(listing);
      selected.suites[0].specs = Array(count).fill(listing.suites[0].specs[0]);
      return { status: 0, stdout: JSON.stringify(selected) };
    } }), 1);
  }
  assert.equal(await run({ execute: (command, args, options) => {
    const outcome = goodExecute(command, args, options);
    if (!args.includes('--list')) {
      const path = options.env.PLAYWRIGHT_JSON_OUTPUT_FILE;
      const actual = JSON.parse(readFileSync(path));
      actual.suites[0].specs[0].tests[0].results[0].attachments = [{
        name: 'voiceover-chromium-en-US.json',
        body: Buffer.from(readFileSync(join(evidenceDir, 'spoken.json'))).toString('base64'),
      }];
      writeFileSync(path, JSON.stringify(actual));
    }
    return outcome;
  } }), 0);

  for (const failure of ['start', 'cleanup']) {
    assert.equal(await run({ execute: (command, args, options) => {
      if (args.includes('--list')) return goodExecute(command, args, options);
      writeFileSync(options.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report([
        { status: 'failed', retry: 0, duration: 14571, errors: [{ message: `${failure} failed` }] },
      ])));
      return { status: 7 };
    } }), 7);
    assert.equal(JSON.parse(readFileSync(join(evidenceDir, 'exit.json'))).testExitCode, 7);
  }
  // pnpm itself failing to start is recorded as that cause, not as a missing report.
  assert.equal(await run({ execute: (command, args, options) => args.includes('--list')
    ? goodExecute(command, args, options) : { status: null, error: new Error('spawn pnpm ENOENT') } }), 1);
  assert.match(JSON.parse(readFileSync(join(evidenceDir, 'exit.json'))).error, /Could not start the isolated test/);
  for (const bad of ['missing-report', 'dry', 'retry', 'wrong-title']) {
    assert.equal(await run({ execute: (command, args, options) => {
      const result = goodExecute(command, args, options);
      if (args.includes('--list')) return result;
      const path = options.env.PLAYWRIGHT_JSON_OUTPUT_FILE;
      const actual = JSON.parse(readFileSync(path));
      if (bad === 'missing-report') rmSync(path);
      if (bad === 'dry') writeFileSync(join(evidenceDir, 'spoken.json'), JSON.stringify({ dryRun: true }));
      if (bad === 'retry') actual.suites[0].specs[0].tests[0].results.push({ status: 'passed', retry: 1 });
      if (bad === 'wrong-title') actual.suites[0].specs[0].title = 'Other test';
      if (bad !== 'missing-report') writeFileSync(path, JSON.stringify(actual));
      return result;
    } }), 1);
  }
});

test('the fixed selector collects exactly one real test without starting VoiceOver', async () => {
  const { testArguments } = await import('./voiceover-isolation.mjs');
  // The runner's own arguments after `pnpm exec playwright`; the list reporter writes no results file.
  assert.deepEqual(testArguments.slice(0, 3), ['exec', 'playwright', 'test']);
  const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', ...testArguments.slice(2),
    '--list', '--reporter=list'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Total: 1 test in 1 file/);
});
