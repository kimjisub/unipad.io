import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/voiceover.yml', import.meta.url), 'utf8');
const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };

test('hosted suites prevent System Events idle exit before sending reader commands', () => {
  const [suite, isolated] = workflow.split('  isolated-state:');
  assert.ok(suite.indexOf('run: node scripts/voiceover-host.mjs') > suite.indexOf('- name: Build'));
  assert.ok(suite.indexOf('run: node scripts/voiceover-host.mjs') < suite.indexOf('- name: Read the English repeated refusal'));
  assert.match(isolated, /working-directory: tools\n\s+run: node scripts\/voiceover-host\.mjs/);
  assert.ok(isolated.indexOf('run: node scripts/voiceover-host.mjs') < isolated.indexOf('- name: Read only the English state test'));
  assert.match(suite, /'scripts\/voiceover-host\*'/);
});

test('host preparation records the prior idle setting and verifies zero without reader commands', async () => {
  const { prepareSystemEvents } = await import('./voiceover-host.mjs');
  const calls = [];
  const result = await prepareSystemEvents({ platform: 'darwin', env: hosted, execute: async (...args) => {
    calls.push(args);
    return { stdout: '300\n0\n' };
  } });
  assert.deepEqual(result, { originalQuitDelaySeconds: 300, quitDelaySeconds: 0 });
  assert.equal(calls.length, 1);
  const [file, args, options] = calls[0];
  assert.equal(file, 'osascript');
  assert.deepEqual(args.slice(0, 1), ['-e']);
  assert.match(args[1], /tell application "System Events"/);
  assert.match(args[1], /set quit delay to 0/);
  assert.doesNotMatch(args[1], /keystroke|key code|VoiceOver|activate|quit\n/);
  assert.equal(options.timeout, 5000);
  assert.equal(options.maxBuffer, 4096);
  assert.equal(options.killSignal, 'SIGKILL');
});

test('host preparation refuses local, self hosted and non macOS execution before a command', async () => {
  const { prepareSystemEvents } = await import('./voiceover-host.mjs');
  for (const options of [
    { platform: 'linux', env: hosted },
    { platform: 'darwin', env: {} },
    { platform: 'darwin', env: { ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' } },
    { platform: 'darwin', env: { ...hosted, VOICEOVER_DRY: '1' } },
  ]) {
    await assert.rejects(prepareSystemEvents({ ...options, execute: () => assert.fail('must not send an Apple event') }), /disposable hosted macOS/);
  }
});

test('a failed or unverified host setting fails once without recovery or retries', async () => {
  const { prepareSystemEvents } = await import('./voiceover-host.mjs');
  const failure = new Error('Connection is invalid. (-609)');
  let calls = 0;
  await assert.rejects(prepareSystemEvents({ platform: 'darwin', env: hosted, execute: async () => {
    calls++;
    throw failure;
  } }), error => error === failure);
  assert.equal(calls, 1);
  for (const stdout of ['300\n300', 'private output', '300\n0\nextra', '-1\n0']) {
    await assert.rejects(prepareSystemEvents({ platform: 'darwin', env: hosted, execute: async () => ({ stdout }) }), /not verified/);
  }
});
