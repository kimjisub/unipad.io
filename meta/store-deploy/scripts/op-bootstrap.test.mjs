import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('meta/store-deploy/scripts/op-bootstrap.sh');
// The first wording is what op printed on this machine; the second is the service-account error
// in 1Password's rate-limit documentation (hourly and daily limits alike).
const RATE_LIMITED = [
  '[ERROR] 2026/11/19 20:25:00 Too many requests. Your client has been rate-limited. Try again in 3600 seconds',
  "[ERROR] (429) Too Many Requests: You've reached the maximum number of this type of requests this account can make.",
];

// The script finds the app repositories four levels up, so it runs from a copy beside fake
// app folders, with a fake `op` that fails `vault list` or `item get` with the given message.
function run(t, platform, { vaultError = '', itemError = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'op-bootstrap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'web/meta/store-deploy/scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'unipad-android'));
  mkdirSync(join(root, 'unipad-ios'));
  copyFileSync(script, join(scripts, 'op-bootstrap.sh'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'op'), [
    '#!/bin/sh',
    'case "$1 $2" in',
    '  "vault list") [ -z "$FAKE_VAULT_ERROR" ] && exit 0; echo "$FAKE_VAULT_ERROR" >&2; exit 1 ;;',
    '  "item get") [ -z "$FAKE_ITEM_ERROR" ] && exit 0; echo "$FAKE_ITEM_ERROR" >&2; exit 1 ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n'));
  chmodSync(join(bin, 'op'), 0o755);
  return spawnSync('bash', [join(scripts, 'op-bootstrap.sh'), platform, 'deploy'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_VAULT_ERROR: vaultError, FAKE_ITEM_ERROR: itemError },
  });
}

for (const [i, message] of RATE_LIMITED.entries()) {
  test(`a rate-limited vault probe is reported as a request limit, not a locked app (wording ${i + 1})`, t => {
    const result = run(t, 'android', { vaultError: message });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /request limit/);
    assert.match(result.stderr, /Too many requests/i);
    assert.doesNotMatch(result.stderr, /Unlock/);
  });
}

test('a vault probe that fails for another reason keeps the sign-in hint and shows the CLI message', t => {
  const result = run(t, 'ios', { vaultError: '[ERROR] You are not currently signed in.' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unlock the 1Password desktop app/);
  assert.match(result.stderr, /not currently signed in/);
  assert.doesNotMatch(result.stderr, /request limit/);
});

for (const platform of ['android', 'ios']) {
  for (const [i, message] of RATE_LIMITED.entries()) {
    test(`a rate-limited ${platform} item read is not reported as a missing item (wording ${i + 1})`, t => {
      const result = run(t, platform, { itemError: message });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /request limit/);
      assert.match(result.stderr, /Too many requests/i);
      assert.doesNotMatch(result.stderr, /not found/);
    });
  }

  test(`a missing ${platform} item still explains how to create it`, t => {
    const result = run(t, platform, { itemError: `[ERROR] "UniPad" isn't an item in the "Deploy" vault.` });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not found/);
    assert.match(result.stderr, /isn't an item/);
  });
}

// The iOS key fields: a fake `op` that answers `op read op://<vault>/<item>/<field>` from FIELDS,
// logs every call, and answers `item get --fields ... --reveal` the way the store Mac's 1Password
// wrapper did on 2026-12-30 (the item's summary JSON instead of the field, exit 0).
const FIELDS = { key_id: 'KEYID12345', issuer_id: '00000000-1111-2222-3333-444444444444', key_p8_base64: 'LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0t' };
const SUMMARY = '{"id":"item1","title":"UniPad ASC API Key","vault":{"id":"vaultid9","name":"Agent"}}';

function runIos(t, { vault, readError = '', summary = SUMMARY } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'op-bootstrap-ios-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'web/meta/store-deploy/scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'unipad-android'));
  mkdirSync(join(root, 'unipad-ios'));
  copyFileSync(script, join(scripts, 'op-bootstrap.sh'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const log = join(root, 'op-calls.log');
  writeFileSync(join(bin, 'op'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$FAKE_LOG"',
    'case "$1 $2" in',
    '  "vault list") exit 0 ;;',
    '  "item get") printf "%s\\n" "$FAKE_SUMMARY"; exit 0 ;;',
    'esac',
    'if [ "$1" = read ]; then',
    '  [ -z "$FAKE_READ_ERROR" ] || { echo "$FAKE_READ_ERROR" >&2; exit 1; }',
    '  case "$2" in',
    `    "op://$FAKE_VAULT/UniPad ASC API Key/key_id") echo "${FIELDS.key_id}" ;;`,
    `    "op://$FAKE_VAULT/UniPad ASC API Key/issuer_id") echo "${FIELDS.issuer_id}" ;;`,
    `    "op://$FAKE_VAULT/UniPad ASC API Key/key_p8_base64") echo "${FIELDS.key_p8_base64}" ;;`,
    '    *) echo "[ERROR] could not read secret \'$2\'" >&2; exit 1 ;;',
    '  esac',
    '  exit 0',
    'fi',
    'exit 0',
    '',
  ].join('\n'));
  chmodSync(join(bin, 'op'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_SUMMARY: summary,
    FAKE_VAULT: vault ?? 'vaultid9', FAKE_READ_ERROR: readError };
  delete env.OP_VAULT;
  if (vault) env.OP_VAULT = vault;
  const result = spawnSync('bash', [join(scripts, 'op-bootstrap.sh'), 'ios', 'deploy'], { encoding: 'utf8', env });
  const envFile = join(root, 'unipad-ios/fastlane/.secrets/asc.env');
  return { result, envFile, calls: () => readFileSync(log, 'utf8') };
}

function sourced(envFile) {
  const out = spawnSync('bash', ['-c', 'source "$1" && printf "%s\\n%s\\n%s" "$ASC_KEY_ID" "$ASC_ISSUER_ID" "$ASC_KEY_B64"', '_', envFile], { encoding: 'utf8' });
  const [key_id, issuer_id, key_p8_base64] = out.stdout.split('\n');
  return { key_id, issuer_id, key_p8_base64 };
}

test('the iOS key fields are read with op read from the named vault, never from item get --fields', t => {
  const { result, envFile, calls } = runIos(t, { vault: 'Agent' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(sourced(envFile), FIELDS);
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  // Only the path reaches stdout.
  assert.equal(result.stdout.trim(), `source ${envFile}`);
  for (const value of Object.values(FIELDS)) assert.doesNotMatch(result.stdout + result.stderr, new RegExp(value));
  assert.doesNotMatch(calls(), /--fields/);
  assert.match(calls(), /^read op:\/\/Agent\/UniPad ASC API Key\/key_p8_base64$/m);
});

test('without OP_VAULT the iOS key fields are read from the vault the item is in', t => {
  const { result, envFile, calls } = runIos(t, {});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(sourced(envFile), FIELDS);
  assert.match(calls(), /^read op:\/\/vaultid9\/UniPad ASC API Key\/key_id$/m);
});

test('without OP_VAULT an item whose vault cannot be found stops with the OP_VAULT hint', t => {
  const { result, calls } = runIos(t, { summary: '{"id":"item1","title":"UniPad ASC API Key"}' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not find the vault of 1Password item 'UniPad ASC API Key'; set OP_VAULT/);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(calls(), /^read /m);
});

// The item JSON holds the field values; a malformed answer must not have them echoed by a parse error.
const LEAKY = `{"id":"item1","fields":[{"label":"key_p8_base64","value":"${FIELDS.key_p8_base64}"}],"vault":{"id":"vaultid9"}}`;
for (const [name, summary] of [
  ['text after the JSON', `${LEAKY} trailing`],
  ['a cut-off answer', LEAKY.slice(0, 75)],
  ['a warning before the JSON', `[WARN] update available ${LEAKY}`],
]) {
  test(`without OP_VAULT an unreadable item answer (${name}) stops with the OP_VAULT hint and shows no value`, t => {
    const { result, calls } = runIos(t, { summary });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /could not find the vault of 1Password item 'UniPad ASC API Key'; set OP_VAULT/);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stdout + result.stderr, /LS0tLS1CRUdJTi/);
    assert.doesNotMatch(calls(), /^read /m);
  });
}

test('a failed iOS field read stops with op\'s message and prints no source line', t => {
  const { result } = runIos(t, { vault: 'Agent', readError: '[ERROR] could not read secret: no such field' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no such field/);
  assert.equal(result.stdout, '');
});
