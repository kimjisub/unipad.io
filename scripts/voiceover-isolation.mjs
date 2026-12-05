import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertCurrentBuild } from './build-source.mjs';

export const selector = 'audio start notice read by VoiceOver \\(en-US\\).*VoiceOver reads each state';
export const testArguments = ['exec', 'playwright', 'test', '--config', 'playwright.voiceover.config.ts',
  '--project=chromium', '--grep', selector, '--retries=0'];
const title = 'VoiceOver reads each state, its buttons and stays in the notice';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const save = (dir, name, value) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n');

function selectedTests(report, parents = []) {
  return (report.suites ?? []).flatMap(suite => {
    const titles = [...parents, suite.title];
    return [...(suite.specs ?? []).flatMap(spec => (spec.tests ?? []).map(test => ({ ...test,
      title: spec.title, titles }))), ...selectedTests(suite, titles)];
  });
}
function singleTest(report) {
  const tests = selectedTests(report);
  if (tests.length !== 1 || tests[0].projectName !== 'chromium' || tests[0].title !== title ||
    !tests[0].titles.includes('audio start notice read by VoiceOver (en-US)')) {
    throw new Error('Expected exactly the Chromium English state test');
  }
  return tests[0];
}

// All subprocess arguments are fixed. Inputs select only a full commit, never shell commands.
export function runIsolation({ cwd = process.cwd(), evidenceDir, env = process.env,
  platform = process.platform, execute = spawnSync } = {}) {
  mkdirSync(evidenceDir, { recursive: true });
  let testExitCode;
  let result = {};
  try {
    if (platform !== 'darwin' || env.GITHUB_ACTIONS !== 'true' || env.VOICEOVER_DRY !== undefined) {
      throw new Error('Real VoiceOver isolation requires a hosted Mac without VOICEOVER_DRY');
    }
    if (!/^[0-9a-f]{40}$/.test(env.SOURCE_SHA ?? '') || env.SOURCE_SHA?.length !== 40 ||
      !/^[0-9a-f]{40}$/.test(env.WORKFLOW_SHA ?? '')) throw new Error('Expected full lowercase commit SHAs');
    const sourceSha = git(cwd, 'rev-parse', 'HEAD');
    if (sourceSha !== env.SOURCE_SHA) throw new Error('Checked-out source differs from the requested commit');
    if (git(cwd, 'status', '--porcelain')) throw new Error('Source checkout is not clean');
    // Source commits before the real VoiceOver suite have no config to select the test from.
    if (!existsSync(join(cwd, 'playwright.voiceover.config.ts'))) {
      throw new Error('Unsupported source commit: it has no playwright.voiceover.config.ts');
    }
    assertCurrentBuild(cwd);
    const childEnv = { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: join(evidenceDir, 'results.json'),
      PLAYWRIGHT_HTML_OUTPUT_DIR: join(evidenceDir, 'report') };
    const args = [...testArguments, '--output', join(evidenceDir, 'output'), '--reporter=list,json,html'];
    const execution = { sourceSha, workflowSha: env.WORKFLOW_SHA, workflowRef: env.WORKFLOW_REF,
      runUrl: env.RUN_URL, node: process.version, imageVersion: env.ImageVersion,
      arguments: args, dryRun: false };
    save(evidenceDir, 'execution.json', execution);
    // --list collects tests without launching the screen reader or the app server.
    const listingEnv = { ...childEnv };
    delete listingEnv.PLAYWRIGHT_JSON_OUTPUT_FILE;
    delete listingEnv.PLAYWRIGHT_JSON_OUTPUT_NAME;
    delete listingEnv.PLAYWRIGHT_JSON_OUTPUT_DIR;
    const listing = execute('pnpm', [...testArguments, '--list', '--reporter=json'], {
      cwd, env: listingEnv, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    });
    writeFileSync(join(evidenceDir, 'selection-stderr.txt'), listing.stderr ?? '');
    if (listing.error || listing.status !== 0) throw new Error('Could not list the isolated test', { cause: listing.error });
    const selection = JSON.parse(listing.stdout);
    save(evidenceDir, 'selection.json', selection);
    singleTest(selection);
    save(evidenceDir, 'execution.json', { ...execution, selectedTests: 1 });
    assertCurrentBuild(cwd);
    const run = execute('pnpm', args, { cwd, env: childEnv, stdio: 'inherit' });
    testExitCode = run.status ?? 1;
    result = { testExitCode, signal: run.signal, realVoiceOver: false };
    if (run.error) throw new Error('Could not start the isolated test', { cause: run.error });
    const report = JSON.parse(readFileSync(join(evidenceDir, 'results.json'), 'utf8'));
    const selected = singleTest(report);
    const attempts = selected.results ?? [];
    result = { ...result, attempts: attempts.length, passed: attempts.filter(a => a.status === 'passed').length,
      durationsMs: attempts.map(a => a.duration), results: attempts };
    if (attempts.length !== 1 || attempts[0].retry !== 0) throw new Error('Expected one attempt without retries');
    if (testExitCode !== 0 || attempts[0].status !== 'passed') throw new Error('Isolated test failed');
    const spoken = attempts[0].attachments?.find(a => a.name === 'voiceover-chromium-en-US.json');
    if (!spoken?.path && !spoken?.body) throw new Error('Missing spoken VoiceOver evidence');
    const log = JSON.parse(spoken.body ? Buffer.from(spoken.body, 'base64').toString('utf8')
      : readFileSync(resolve(cwd, spoken.path), 'utf8'));
    if (log.dryRun !== false || log.browser !== 'chromium' || log.locale !== 'en-US' || !log.fullSpokenLog?.length) {
      throw new Error('Missing real English Chromium VoiceOver speech');
    }
    result.realVoiceOver = true;
    assertCurrentBuild(cwd);
    save(evidenceDir, 'exit.json', { ...result, exitCode: 0 });
    console.log(`Isolated VoiceOver: ${result.passed}/${result.attempts} passed; ${result.durationsMs.join(', ')} ms; exit 0`);
    return 0;
  } catch (error) {
    const exitCode = testExitCode || 1;
    save(evidenceDir, 'exit.json', { ...result, testExitCode, exitCode, error: String(error) });
    console.error(error);
    return exitCode;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runIsolation({ evidenceDir: resolve(process.env.ISOLATION_EVIDENCE_DIR) });
}
