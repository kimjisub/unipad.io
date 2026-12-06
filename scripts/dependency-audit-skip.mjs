import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Decides whether Web checks may skip the dependency audit for the checked-out commit.
// A newly published advisory then fails only the daily Dependency advisories workflow,
// not every pull request that leaves the dependencies alone.
//
// It compares HEAD with its first parent: for a pull request that is the merge commit
// against the base branch, for a push to main the previous commit. Exit 0 means the audit
// may be skipped; any other exit, including a crash, means it must run, so a change list
// that cannot be read (shallow checkout, no parent) never skips the audit.

export const dependencyFiles = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export function decide(cwd = process.cwd()) {
  let base;
  let changed;
  try {
    base = git(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD^1^{commit}').trim();
    changed = git(cwd, 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD').split('\0').filter(Boolean);
  } catch (error) {
    const detail = String(error.stderr || error.message).trim().split('\n')[0];
    return { skip: false, reason: `Running the audit: the files changed against the parent commit could not be read${detail ? ` (${detail})` : ''}.` };
  }
  const touched = changed.filter(file => dependencyFiles.includes(file));
  if (touched.length) {
    return { skip: false, reason: `Running the audit: this change touches ${touched.join(', ')} (compared with ${base.slice(0, 12)}).` };
  }
  return {
    skip: true,
    reason: `Skipped: this change touches none of ${dependencyFiles.join(', ')} (compared with ${base.slice(0, 12)}); ` +
      'the Dependency advisories workflow audits main daily.',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { skip, reason } = decide();
  console.log(reason);
  process.exit(skip ? 0 : 1);
}
