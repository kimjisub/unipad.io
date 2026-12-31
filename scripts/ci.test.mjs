import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const setupAction = './.github/actions/setup-web';
const playbackFiles = ['play.spec.ts', 'multi-touch.spec.ts', 'pad-layout.spec.ts', 'rectangular-pad-layout.spec.ts', 'large-text.spec.ts', 'home.spec.ts'];

// The text of one job in the workflow, up to the next job at the same indentation.
function job(workflow, id) {
  const start = workflow.indexOf(`\n  ${id}:\n`);
  assert.ok(start >= 0, `job ${id} must exist`);
  const end = workflow.slice(start + 1).search(/\n {2}[\w-]+:\n/);
  return end < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + end);
}

test('pull requests run the same complete verification sequence documented for local use', () => {
  const workflow = read('.github/workflows/ci.yml');
  const readme = read('README.md');
  const checks = job(workflow, 'checks');
  const commands = ['pnpm exec tsc --noEmit', 'pnpm lint', 'pnpm test', 'pnpm build'];
  assert.match(workflow, /pull_request:/);
  assert.match(checks, /name: Web checks/);
  assert.match(workflow, /contents: read/);
  assert.doesNotMatch(workflow, /secrets\.|continue-on-error|pull_request_target/);
  assert.match(read(`${setupAction}/action.yml`), /run: pnpm install --frozen-lockfile/);
  assert.ok(readme.includes('pnpm install --frozen-lockfile'), 'pnpm install --frozen-lockfile must be documented');
  let position = checks.indexOf(`uses: ${setupAction}`);
  assert.ok(position >= 0, 'dependencies must be installed first');
  for (const command of commands) {
    const next = checks.indexOf(`run: ${command}`);
    assert.ok(next > position, `${command} must run in order`);
    assert.ok(readme.includes(command), `${command} must be documented`);
    position = next;
  }
});

test('the aggregate test command includes all existing test formats and tooling checks', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  assert.ok(scripts.test, 'pnpm test must be available');
  assert.ok(scripts.test.includes('tsc -p tsconfig.test.json'));
  const config = JSON.parse(readFileSync(new URL('tsconfig.test.json', root), 'utf8'));
  assert.deepEqual(config.include, ['src/**/*.test.ts', 'src/**/*.test.tsx']);
  for (const pattern of ['.next/cache/unit-test/**/*.test.js', 'src/**/*.test.mjs', 'scripts/*.test.mjs']) {
    assert.ok(scripts.test.includes(pattern), `missing ${pattern}`);
  }
});

test('Linux runs playback, offline, sound, multi-touch and layout tests in Chromium, apart from Web checks', () => {
  const workflow = read('.github/workflows/ci.yml');
  const readme = read('README.md');
  const browser = job(workflow, 'browser-playback');
  const command = browser.split('\n').find(line => /^\s+run: pnpm test:e2e --project=chromium\s/.test(line));
  assert.ok(command, 'Browser playback tests must have a Chromium test command');
  const files = command.trim().split(/\s+/).slice(4);
  assert.deepEqual(files, [
    'e2e/play.spec.ts',
    'e2e/offline-play.spec.ts',
    'e2e/sound-formats.spec.ts',
    'e2e/socket-failure-record.spec.ts',
    ...playbackFiles.filter(file => file !== 'play.spec.ts').map(file => `e2e/${file}`),
    'e2e/notice-placement.spec.ts',
    'e2e/viewport-units.spec.ts',
    'e2e/pack-folders.spec.ts',
  ], 'Browser playback tests must run all twelve spec files in order');
  const description = readme.match(/\*\*Browser playback tests\*\* job\b([\s\S]*?)\bin Chromium;/);
  assert.ok(description, 'README must describe the Browser playback tests job');
  const documentedFiles = [...description[1].matchAll(/`(e2e\/[^`]+\.spec\.ts)`/g)].map(match => match[1]);
  assert.deepEqual(documentedFiles, files, 'README must list the Browser playback tests spec files in execution order');
  for (const spec of files) assert.ok(read(spec), `${spec} must exist`);
  assert.doesNotMatch(job(workflow, 'checks'), /playwright|test:e2e/);
  assert.match(browser, /runs-on: ubuntu-24\.04/);
  assert.match(browser, /timeout-minutes: 20/);
  assert.doesNotMatch(browser, /--with-deps|install-deps|apt-get|apt install/, 'playback setup must not depend on Ubuntu package downloads');
  assert.match(browser, /NEXT_PUBLIC_FIREBASE_DATABASE_URL: 'https:\/\/unipad-browser-test\.firebaseio\.com'/);
  const steps = [
    `uses: ${setupAction}`,
    'run: pnpm exec playwright install chromium',
    'run: pnpm build',
    command.trim(),
    'uses: actions/upload-artifact@',
  ];
  let position = -1;
  for (const step of steps) {
    const next = browser.indexOf(step);
    assert.ok(next > position, `${step} must run in order`);
    position = next;
  }
  assert.match(browser, /if: failure\(\)\n\s+uses: actions\/upload-artifact@/);
  for (const folder of ['playwright-report/', 'test-results/']) assert.ok(browser.includes(folder), `${folder} must be uploaded`);
  assert.ok(readme.indexOf('pnpm test:e2e') > readme.indexOf('pnpm build'));
});

test('Windows runs the shared playback tests with the shared setup', async () => {
  const windows = read('.github/workflows/playback-windows.yml');
  assert.match(windows, /runs-on: windows-2025/);
  assert.ok(windows.includes(`uses: ${setupAction}`), 'Windows must use the shared setup');
  const matrices = [...windows.matchAll(/'(\[\{"project":[^']+\])'/g)].map(([, json]) => JSON.parse(json));
  const normal = matrices.find(jobs => jobs.some(job => job.project === 'chromium'));
  assert.ok(normal, 'the normal Windows matrix must exist');
  const jobs = normal.map(({ project, shard, shards }) => `${project} ${shard}/${shards}`);
  // Firefox alone needs about 11 of the 15 minutes for these tests, so it runs them in two halves.
  assert.deepEqual(jobs, ['chromium 1/1', 'chrome 1/1', 'msedge 1/1', 'firefox 1/2', 'firefox 2/2', 'firefox-grid 1/1']);
  assert.match(windows, /name: Windows playback \(\$\{\{ matrix\.project \}\}\$\{\{ matrix\.shards > 1 && format\(' \{0\}\/\{1\}', matrix\.shard, matrix\.shards\) \|\| '' \}\}/);
  assert.match(windows, /name: windows-playback-\$\{\{ matrix\.project \}\}\$\{\{ matrix\.shards > 1 && format\('-\{0\}-of-\{1\}', matrix\.shard, matrix\.shards\) \|\| '' \}\}/, 'each job must upload its results under its own name');
  assert.match(windows, /name: Install Firefox\n\s+if: startsWith\(matrix\.project, 'firefox'\)\n\s+run: pnpm exec playwright install firefox/);
  assert.doesNotMatch(windows, /pnpm install/);
  const command = windows.split('\n').find(line => line.trim().startsWith('pnpm exec playwright test e2e/play.spec.ts'))?.trim();
  assert.ok(command, 'Windows playback test command must exist');
  for (const file of playbackFiles) assert.ok(command.includes(`e2e/${file}`), `Windows must run ${file}`);
  assert.ok(command.endsWith('--project=${{ matrix.project }} --shard=${{ matrix.shard }}/${{ matrix.shards }}'), 'each job must run its share of the tests');
  const { windowsPlaybackTests } = await import('../playwright.config.ts');
  assert.deepEqual(windowsPlaybackTests, playbackFiles);
  assert.doesNotMatch(windows, /continue-on-error|secrets\.|pull_request_target/);
});

test('the optional Firefox comparison repeats both native audio paths equally without hiding failures', () => {
  const windows = read('.github/workflows/playback-windows.yml');
  const comparison = [...windows.matchAll(/'(\[\{"project":[^']+\])'/g)].map(([, json]) => JSON.parse(json)).find(jobs => jobs.every(job => job.audio));
  assert.deepEqual(comparison, [
    { project: 'firefox-grid', shard: 1, shards: 1, audio: 'page' },
    { project: 'firefox-grid', shard: 1, shards: 1, audio: 'broker' },
  ]);
  assert.match(windows, /E2E_FIREFOX_AUDIO_PROCESS: \$\{\{ matrix\.audio/);
  assert.match(windows, /pnpm exec playwright test e2e\/rectangular-pad-layout.spec.ts --project=firefox-grid --grep 'phone: 8x8' --repeat-each=5/);
  const artifact = windows.split('\n').find(line => line.trim().startsWith('name: windows-playback-'));
  assert.match(artifact, /matrix\.audio && format\('-audio-\{0\}', matrix\.audio\)/);
  assert.match(windows, /exit \$LASTEXITCODE/);
  assert.doesNotMatch(windows, /--retries|continue-on-error/);
});

test('Windows gives the browsers a verified audio output before the playback tests', () => {
  const windows = read('.github/workflows/playback-windows.yml');
  const audio = windows.indexOf('name: Add a virtual audio output');
  assert.ok(audio >= 0, 'Windows must add an audio output: hosted runners have none and Firefox then never starts Web Audio');
  assert.ok(audio < windows.indexOf('pnpm exec playwright test'), 'the audio output must exist before the tests start');
  const step = windows.slice(audio, windows.indexOf('\n      - ', audio));
  assert.match(step, /Get-FileHash .* -Algorithm SHA256\)\.Hash -ne '[0-9A-F]{64}'/, 'the downloaded driver must match a recorded SHA-256');
  assert.match(step, /Start-Service audiosrv/);
  assert.match(step, /throw 'No audio output device is available'/);
});

test('WebKit and Firefox projects cover each shared playback file once', async () => {
  const { default: config } = await import('../playwright.config.ts');
  for (const engine of ['webkit', 'firefox']) {
    const projects = config.projects.filter(project => project.name === engine || project.name === `${engine}-grid`);
    for (const file of playbackFiles) {
      assert.equal(projects.filter(project => project.testMatch.includes(file)).length, 1, `${engine} must run ${file} in exactly one project`);
    }
  }
  const grid = config.projects.find(project => project.name === 'firefox-grid');
  assert.deepEqual(grid.testMatch, ['rectangular-pad-layout.spec.ts'], 'only stationary grid cases may use the native motion preference');
  const normal = config.projects.find(project => project.name === 'firefox');
  assert.equal(normal.use.launchOptions.firefoxUserPrefs['ui.prefersReducedMotion'], undefined, 'ordinary Firefox must keep the host native motion preference');
});

test('lint skips the browser failure evidence that a local browser test run leaves behind', async () => {
  const eslint = new ESLint({ cwd: fileURLToPath(root) });
  for (const folder of ['test-results/', 'playwright-report/', 'voiceover-isolated/']) {
    assert.ok(await eslint.isPathIgnored(`${folder}trace/assets/index.js`), `pnpm lint must skip ${folder}`);
  }
});

test('Web checks audits only changed dependencies, and Dependency advisories audits main daily', () => {
  const workflow = read('.github/workflows/ci.yml');
  const checks = job(workflow, 'checks');
  const triggers = workflow.slice(0, workflow.indexOf('\npermissions:'));
  assert.doesNotMatch(triggers, /paths(-ignore)?:/, 'Web checks is required, so its triggers must not filter by path');
  assert.match(checks, /uses: actions\/checkout@\S+ # v[\d.]+\n {8}with:\n {10}fetch-depth: 2\n/, 'the audit compares HEAD with its parent');
  const audit = checks.slice(checks.indexOf('- name: Audit production dependencies'), checks.indexOf('- name: Type check'));
  assert.ok(checks.indexOf(`uses: ${setupAction}`) < checks.indexOf('- name: Audit production dependencies'));
  assert.match(audit, /if node scripts\/dependency-audit-skip\.mjs; then\n\s+exit 0\n\s+fi\n\s+pnpm audit --prod\n/);
  assert.match(checks, /Dependency advisories/);

  const advisories = read('.github/workflows/dependency-advisories.yml');
  assert.match(advisories, /^name: Dependency advisories\n/);
  assert.match(advisories, /\n {2}schedule:\n {4}- cron: '\d+ \d+ \* \* \*'\n/, 'runs once a day');
  assert.match(advisories, /\n {2}workflow_dispatch:\n/);
  for (const event of ['pull_request', 'push']) {
    const start = advisories.indexOf(`\n  ${event}:\n`);
    assert.ok(start >= 0, `${event} must trigger it`);
    const block = advisories.slice(start + 1, start + 1 + advisories.slice(start + 1).search(/\n {2}\w|\n\n/));
    for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
      assert.ok(block.includes(`      - ${file}\n`), `${event} must run on ${file}`);
    }
  }
  assert.match(advisories, /\n {6}- uses: \.\/\.github\/actions\/setup-web\n {6}- name: Audit production dependencies\n {8}run: pnpm audit --prod\n/);
  assert.doesNotMatch(advisories, /secrets\.|continue-on-error|pull_request_target|run: .*--json/);
  const { pnpm } = JSON.parse(read('package.json'));
  for (const cve of pnpm.auditConfig.ignoreCves) {
    assert.ok(advisories.includes(cve), `${cve} must keep its reason beside the daily audit`);
  }
});
