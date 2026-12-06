import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide, dependencyFiles } from './dependency-audit-skip.mjs';

const script = fileURLToPath(new URL('./dependency-audit-skip.mjs', import.meta.url));
const folders = [];
after(() => folders.forEach(folder => rmSync(folder, { recursive: true, force: true })));

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// A repository with one initial commit holding every dependency file, then one commit that
// writes the given files.
function repository(changes) {
  const cwd = mkdtempSync(join(tmpdir(), 'dependency-audit-skip-'));
  folders.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  for (const file of [...dependencyFiles, 'src/page.tsx']) write(cwd, file, 'initial\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'initial');
  for (const file of changes) write(cwd, file, 'changed\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'change');
  return cwd;
}

function write(cwd, file, text) {
  mkdirSync(join(cwd, file, '..'), { recursive: true });
  writeFileSync(join(cwd, file), text);
}

function run(cwd) {
  const result = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
  return { status: result.status, output: result.stdout.trim() };
}

test('a change that leaves the dependency files alone skips the audit with the reason logged', () => {
  const cwd = repository(['src/page.tsx', 'e2e/package.json', '.github/workflows/ci.yml']);
  const parent = git(cwd, 'rev-parse', 'HEAD^1');
  assert.deepEqual(decide(cwd), {
    skip: true,
    reason: `Skipped: this change touches none of package.json, pnpm-lock.yaml, pnpm-workspace.yaml (compared with ${parent.slice(0, 12)}); ` +
      'the Dependency advisories workflow audits main daily.',
  });
  const { status, output } = run(cwd);
  assert.equal(status, 0);
  assert.match(output, /^Skipped: this change touches none of /);
  assert.equal(output.split('\n').length, 1, 'the reason is one line');
});

for (const file of dependencyFiles) {
  test(`a change to ${file} runs the audit`, () => {
    const cwd = repository([file, 'src/page.tsx']);
    const result = decide(cwd);
    assert.equal(result.skip, false);
    assert.match(result.reason, new RegExp(`^Running the audit: this change touches ${file.replace('.', '\\.')} \\(compared with [0-9a-f]{12}\\)\\.$`));
    assert.equal(run(cwd).status, 1);
  });
}

test('a deleted dependency file runs the audit', () => {
  const cwd = repository([]);
  git(cwd, 'rm', '-q', 'pnpm-workspace.yaml');
  git(cwd, 'commit', '-q', '-m', 'remove workspace file');
  assert.equal(decide(cwd).skip, false);
});

test('a shallow checkout without the parent commit runs the audit', () => {
  const source = repository(['src/page.tsx']);
  const cwd = mkdtempSync(join(tmpdir(), 'dependency-audit-skip-shallow-'));
  folders.push(cwd);
  git(tmpdir(), 'clone', '-q', '--depth', '1', `file://${source}`, cwd);
  const result = decide(cwd);
  assert.equal(result.skip, false);
  assert.match(result.reason, /^Running the audit: the files changed against the parent commit could not be read/);
  const { status, output } = run(cwd);
  assert.equal(status, 1);
  assert.match(output, /^Running the audit: the files changed against the parent commit could not be read/);
});

test('a first commit, which has no parent, runs the audit', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dependency-audit-skip-root-'));
  folders.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  write(cwd, 'src/page.tsx', 'initial\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'initial');
  assert.equal(decide(cwd).skip, false);
});

test('outside a git repository the audit runs', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dependency-audit-skip-none-'));
  folders.push(cwd);
  assert.equal(decide(cwd).skip, false);
  assert.equal(run(cwd).status, 1);
});
