import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { sourceState, recordBuild, assertCurrentBuild } from './build-source.mjs';
const { default: config } = await import('../playwright.config.ts');

const workflow = readFileSync(new URL('../.github/workflows/playback-windows.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sha = 'd6592f486822b4498219beda35e4f19aed523312';
const expectedArgs = ['exec', 'playwright', 'test', 'e2e/home.spec.ts', '--config=playwright.isolated.config.ts',
  '--project=firefox', '--grep', 'with analytics failing, the three start buttons still go to their destinations', '--repeat-each=5'];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// Execute the workflow's own scripts, so the tests also cover edits to the inline commands.
function step(name) {
  const marker = `      - name: ${name}\n`;
  assert.equal(workflow.split(marker).length, 2);
  return workflow.split(marker)[1].split('\n      - ')[0];
}
function script(name) {
  const body = step(name).split('        run: |\n')[1];
  assert.ok(body);
  return body.split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
}
const prepare = script('Prepare isolated evidence config');
const generatedConfig = prepare.match(/@'\n([\s\S]*?)\n'@ \| Set-Content playwright\.isolated\.config\.ts/)[1];

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'windows-isolation-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  writeFileSync(join(cwd, '.gitignore'), '.next/\n');
  writeFileSync(join(cwd, 'source.txt'), 'original\n');
  mkdirSync(join(cwd, '.github/workflows'), { recursive: true });
  writeFileSync(join(cwd, '.github/workflows/playback-windows.yml'), workflow);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '--no-gpg-sign', '-m', 'test: initial source');
  mkdirSync(join(cwd, '.next'));
  return cwd;
}

for (const [source, comparison, status] of [[sha, 'false', 0], ['main', 'false', 1], ['a'.repeat(39), 'false', 1],
  ['A'.repeat(40), 'false', 1], [sha + '\nmalformed', 'false', 1], [sha, 'true', 1]]) {
  test(`isolated_home_sha validation: ${JSON.stringify(source)}, comparison=${comparison}`, () => {
    const bash = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git/bin/bash.exe') : 'bash';
    const result = spawnSync(bash, ['-c', script('Validate isolated source selection')], {
      encoding: 'utf8', env: { ...process.env, SOURCE_SHA: source, COMPARISON: comparison, ISOLATED_CASE: 'home-analytics' },
    });
    assert.equal(result.status, status, result.error?.message || result.stderr);
  });
}

test('isolation checks out the requested source and selects only one Firefox job', () => {
  assert.match(workflow, /ref: \$\{\{ inputs\.isolated_home_sha \|\| github\.sha \}\}/);
  const matrix = workflow.match(/include: \$\{\{ fromJSON\(inputs\.isolated_home_sha && '([^']+)'/);
  assert.deepEqual(JSON.parse(matrix[1]), [{ project: 'firefox', shard: 1, shards: 1 }]);
  assert.ok(workflow.indexOf('name: Prepare isolated evidence config') < workflow.indexOf('name: Build\n'));
  assert.match(step('Test isolated workflow control paths'), /if: matrix\.project == 'chromium' \|\| inputs\.isolated_home_sha != ''/);
  assert.match(step('Test isolated workflow control paths'), /run: node --import tsx --test scripts\/windows-isolation\.test\.mjs/);
});

test('isolated playback can select the original phone edge failure without broadening the run', () => {
  assert.match(workflow, /isolated_case:\n[\s\S]*?type: choice[\s\S]*?default: home-analytics[\s\S]*?- multi-touch-edge/);
  const body = script('Check playback, multi-touch and layout');
  assert.match(body, /'multi-touch-edge'/);
  assert.match(body, /e2e\/multi-touch\.spec\.ts/);
  assert.match(body, /phone: multi-touch/);
  assert.match(body, /DOM pointer supplement/);
  assert.match(body, /I a finger held on the edge/);
  assert.match(body, /default \{ throw/);
});

test('the generated config changes only screenshot and trace retention', () => {
  const compiled = { exports: {} };
  const require = createRequire(import.meta.url);
  const javascript = ts.transpileModule(generatedConfig, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  runInNewContext(javascript, { exports: compiled.exports, require: id => id === './playwright.config'
    ? { __esModule: true, default: config } : require(id) });
  const isolated = compiled.exports.default;
  assert.equal(isolated.use.trace, 'on');
  assert.equal(isolated.use.screenshot, 'on');
  assert.deepEqual({ ...isolated, use: { ...isolated.use, trace: config.use.trace, screenshot: config.use.screenshot } }, require('@playwright/test').defineConfig(config, {}));
});

test('runner evidence is excluded without weakening the real source guard', t => {
  const cwd = fixture(t);
  recordBuild(sourceState(cwd), cwd);
  writeFileSync(join(cwd, 'playwright.isolated.config.ts'), generatedConfig);
  assert.throws(() => assertCurrentBuild(cwd), /Build source does not match/);
  // Read exactly the excludes used by the workflow; do not duplicate them in the fixture.
  const paths = [...prepare.matchAll(/'(\/[^']+)'/g)].map(match => match[1]);
  assert.deepEqual(paths, ['/playwright.isolated.config.ts', '/isolation-evidence/']);
  writeFileSync(join(cwd, git(cwd, 'rev-parse', '--git-path', 'info/exclude')), paths.join('\n') + '\n');
  mkdirSync(join(cwd, 'isolation-evidence'));
  writeFileSync(join(cwd, 'isolation-evidence/execution.json'), '{}');
  assert.doesNotThrow(() => assertCurrentBuild(cwd));
  writeFileSync(join(cwd, 'source.txt'), 'actual source change\n');
  assert.throws(() => assertCurrentBuild(cwd), /Build source does not match/);
});

function powershell(cwd, body, env = {}) {
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'\n" + body], { cwd, encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...env } });
  assert.ifError(result.error);
  return result;
}
function playback(cwd, requested, exitCode, failEvidence = false, isolatedCase = 'home-analytics') {
  const substitutions = { 'inputs.isolated_home_sha': requested, 'inputs.firefox_comparison': 'false',
    'github.workflow_sha': 'f'.repeat(40), 'github.workflow_ref': 'workflow-test', 'runner.os': 'Windows',
    'matrix.project': 'firefox', 'matrix.shard': '1', 'matrix.shards': '1' };
  const body = script('Check playback, multi-touch and layout').replace(/\$\{\{ ([\w.]+) \}\}/g, (_, key) => {
    assert.ok(key in substitutions, `unexpected workflow expression: ${key}`);
    return substitutions[key];
  });
  return powershell(cwd, `
    function pnpm {
      if ($args[0] -eq '--version') { '10.34.9'; return }
      ConvertTo-Json -InputObject @($args) | Set-Content invoked.json
      $global:LASTEXITCODE = ${exitCode}
      ${failEvidence ? "New-Item -ItemType Directory isolation-evidence/exit.json | Out-Null" : ''}
    }
    ${body}
  `, { ISOLATED_CASE: isolatedCase });
}

// PowerShell and its filesystem behavior are tested on the actual Windows CI runner.
// Local Macs still run validation, config equivalence and the real Git source guard above.
const windowsOnly = { skip: process.platform !== 'win32' && 'requires Windows PowerShell; runs in the Windows Chromium job' };
for (const [exitCode, failEvidence] of [[0, false], [7, false], [7, true], [0, true]]) {
  test(`PowerShell preserves test exit ${exitCode} with evidence-write failure=${failEvidence}`, windowsOnly, t => {
    const cwd = fixture(t);
    const prepared = powershell(cwd, prepare);
    assert.equal(prepared.status, 0, prepared.stderr);
    recordBuild(sourceState(cwd), cwd);
    const requested = git(cwd, 'rev-parse', 'HEAD');
    const result = playback(cwd, requested, exitCode, failEvidence);
    assert.equal(result.status, failEvidence && exitCode === 0 ? 1 : exitCode, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'invoked.json'), 'utf8')), expectedArgs);
    const evidence = JSON.parse(readFileSync(join(cwd, 'isolation-evidence/execution.json'), 'utf8'));
    assert.equal(evidence.sourceSha, requested);
    assert.equal(evidence.workflowSha, 'f'.repeat(40));
    assert.ok(evidence.command.endsWith('--repeat-each=5'));
    if (!failEvidence) assert.equal(JSON.parse(readFileSync(join(cwd, 'isolation-evidence/exit.json'), 'utf8')).exitCode, exitCode);
    rmSync(join(cwd, 'invoked.json'));
    assert.doesNotThrow(() => assertCurrentBuild(cwd));
    writeFileSync(join(cwd, 'source.txt'), 'changed after build\n');
    assert.throws(() => assertCurrentBuild(cwd), /Build source does not match/);
  });
}

test('PowerShell rejects a checkout mismatch before invoking any browser test', windowsOnly, t => {
  const cwd = fixture(t);
  assert.equal(powershell(cwd, prepare).status, 0);
  const result = playback(cwd, '0'.repeat(40), 0);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Checked-out source differs/);
  assert.equal(existsSync(join(cwd, 'invoked.json')), false);
  assert.equal(existsSync(join(cwd, 'isolation-evidence/exit.json')), false);
});

test('PowerShell preparation failure stops before test invocation', windowsOnly, t => {
  const cwd = fixture(t);
  // A directory at the config path makes the actual Set-Content preparation fail.
  mkdirSync(join(cwd, 'playwright.isolated.config.ts'));
  const result = powershell(cwd, prepare + '\n' + "Set-Content invoked.json 'should not run'");
  assert.equal(result.status, 1);
  assert.equal(existsSync(join(cwd, 'invoked.json')), false);
});

for (const [source, selectedCase, status] of [[sha, 'multi-touch-edge', 0], [sha, 'multi-touch-together', 0], [sha, 'playback-preferences', 0], [sha, 'midi-model', 0], ['', 'multi-touch-edge', 1], ['', 'playback-preferences', 1], ['', 'midi-model', 1], [sha, 'unknown', 1]]) {
  test(`isolated case validation: ${selectedCase}, source=${source}`, () => {
    const bash = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git/bin/bash.exe') : 'bash';
    const result = spawnSync(bash, ['-c', script('Validate isolated source selection')], {
      encoding: 'utf8', env: { ...process.env, SOURCE_SHA: source, COMPARISON: 'false', ISOLATED_CASE: selectedCase },
    });
    assert.equal(result.status, status, result.error?.message || result.stderr);
  });
}

test('PowerShell repeats only the selected phone edge case and records its exact arguments', windowsOnly, t => {
  const cwd = fixture(t);
  assert.equal(powershell(cwd, prepare).status, 0);
  recordBuild(sourceState(cwd), cwd);
  const requested = git(cwd, 'rev-parse', 'HEAD');
  const result = playback(cwd, requested, 0, false, 'multi-touch-edge');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const actual = JSON.parse(readFileSync(join(cwd, 'invoked.json'), 'utf8'));
  assert.deepEqual(actual, [...expectedArgs.slice(0, 3), 'e2e/multi-touch.spec.ts', ...expectedArgs.slice(4, 7),
    'phone: multi-touch \\(DOM pointer supplement\\).*I a finger held on the edge beside the pads makes no sound and leaves other fingers playing', '--repeat-each=5']);
  const evidence = JSON.parse(readFileSync(join(cwd, 'isolation-evidence/execution.json'), 'utf8'));
  assert.equal(evidence.isolatedCase, 'multi-touch-edge');
  assert.deepEqual(evidence.arguments, actual);
});

test('PowerShell rejects an unknown isolated case before test invocation', windowsOnly, t => {
  const cwd = fixture(t);
  assert.equal(powershell(cwd, prepare).status, 0);
  const result = playback(cwd, git(cwd, 'rev-parse', 'HEAD'), 0, false, 'unknown');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown isolated case/);
  assert.equal(existsSync(join(cwd, 'invoked.json')), false);
});

for (const selectedCase of ['multi-touch-edge', 'multi-touch-together', 'playback-preferences', 'midi-model']) test(`the workflow ${selectedCase} selector matches exactly one real Firefox test`, () => {
  const selection = script('Check playback, multi-touch and layout').match(new RegExp(`'${selectedCase}' \\{([\\s\\S]*?)\\n  \\}`))[1];
  const file = selection.match(/\$testFile = '([^']+)'/)[1];
  const title = selection.match(/\$testTitle = '([^']+)'/)[1];
  const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', file,
    '--project=firefox', '--grep', title, '--list'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  if (selectedCase === 'multi-touch-edge') assert.match(result.stdout, /phone: multi-touch \(DOM pointer supplement\) › I a finger held on the edge/);
  else if (selectedCase === 'multi-touch-together') assert.match(result.stdout, /phone: multi-touch \(DOM pointer supplement\) › A two pads pressed together/);
  else if (selectedCase === 'playback-preferences') assert.match(result.stdout, /pack opening reads all playback preferences/);
  else assert.match(result.stdout, /the matrix model is selectable and survives reload/);
  assert.match(result.stdout, /Total: 1 test in 1 file/);
});

test('PowerShell repeats only the matrix model persistence case', windowsOnly, t => {
  const cwd = fixture(t);
  assert.equal(powershell(cwd, prepare).status, 0);
  const result = playback(cwd, git(cwd, 'rev-parse', 'HEAD'), 0, false, 'midi-model');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const actual = JSON.parse(readFileSync(join(cwd, 'invoked.json'), 'utf8'));
  assert.deepEqual(actual, [...expectedArgs.slice(0, 3), 'e2e/play.spec.ts', ...expectedArgs.slice(4, 7),
    'the matrix model is selectable and survives reload$', '--repeat-each=5']);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'isolation-evidence/execution.json'), 'utf8')).arguments, actual);
});

test('PowerShell can repeat the held-open preference regression', windowsOnly, t => {
  const cwd = fixture(t);
  assert.equal(powershell(cwd, prepare).status, 0);
  const result = playback(cwd, git(cwd, 'rev-parse', 'HEAD'), 0, false, 'playback-preferences');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const actual = JSON.parse(readFileSync(join(cwd, 'invoked.json'), 'utf8'));
  assert.deepEqual(actual, [...expectedArgs.slice(0, 3), 'e2e/playback-settings.spec.ts', ...expectedArgs.slice(4, 7),
    'pack opening reads all playback preferences through one database connection', '--repeat-each=5']);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'isolation-evidence/execution.json'), 'utf8')).arguments, actual);
});
