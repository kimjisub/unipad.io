import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';

// SIGKILL and a leader's close event can precede descendant exit on macOS.
// Wait for absence (or a zombie), including for the transient ?E exiting state.
// This only observes: a genuinely live descendant must still fail at the bound.
export async function waitForReaderTestExit(children, {
  query = () => spawnSync('ps', ['-ax', '-o', 'pid=,pgid=,stat='], { encoding: 'utf8' }),
  now = () => performance.now(),
  pause = setTimeout,
} = {}) {
  const deadline = now() + 30_000;
  for (;;) {
    const result = query();
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const remaining = result.stdout.trim().split('\n').filter(line => {
      const [pid, group, state] = line.trim().split(/\s+/);
      return children.some(child => child.detached ? Number(group) === child.pid : Number(pid) === child.pid)
        && !state?.startsWith('Z');
    });
    if (!remaining.length) return;
    assert.ok(now() < deadline, `fixture left processes after cleanup observation: ${remaining.join('; ')}`);
    await pause(50);
  }
}
