import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotReaderProcesses, hostedEntryDiagnostics } from '../e2e/voiceover-diagnostics.ts';

test('native snapshots retain only automation process ids, ages and states', async () => {
  const calls = [];
  const snapshot = await snapshotReaderProcesses(async (file, args) => {
    calls.push([file, args]);
    if (file === 'pgrep') return { code: 0, stdout: args[1] === 'VoiceOver' ? '21\n' : '34\n' };
    return { code: 0, stdout: `${args[1]} 1 09:12 Ss\n999 1 00:00 S\nnot process data PRIVATE_DATA\n` };
  });
  assert.equal(snapshot.processes.length, 2);
  assert.deepEqual(snapshot.processes.map(p => p.state), [
    [{ pid: 21, parentPid: 1, elapsed: '09:12', state: 'Ss' }],
    [{ pid: 34, parentPid: 1, elapsed: '09:12', state: 'Ss' }],
  ]);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_DATA|999/);
  assert.ok(calls.filter(c => c[0] === 'ps').every(c => c[1].at(-1) === 'pid=,ppid=,etime=,stat='));
});

test('missing automation processes remain absent without starting them', async () => {
  const commands = [];
  const snapshot = await snapshotReaderProcesses(async (file, args) => {
    commands.push(file); assert.deepEqual(args.slice(0, 1), ['-x']);
    return { code: 1, stdout: '' };
  });
  assert.deepEqual(commands, ['pgrep', 'pgrep']);
  assert.ok(snapshot.processes.every(p => p.pids.length === 0 && !p.error));
});

for (const code of ['ETIMEDOUT', 2]) {
  test(`a process lookup error (${code}) stays diagnostic and does not include command output`, async () => {
    const snapshot = await snapshotReaderProcesses(async () => ({ code, signal: 'SIGTERM', stdout: 'PRIVATE_DATA' }));
    assert.ok(snapshot.processes.every(p => p.error.includes(String(code))));
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_DATA/);
  });
}

test('a process that disappears between lookup and state is recorded as unreadable', async () => {
  const snapshot = await snapshotReaderProcesses(async file => file === 'pgrep'
    ? { code: 0, stdout: '21\n' } : { code: 1, stdout: 'PRIVATE_DATA' });
  assert.ok(snapshot.processes.every(p => p.error.includes('process state failed')));
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_DATA/);
});

test('dry runs never collect native diagnostics even if the hosted flag is present', () => {
  const before = { flag: process.env.VOICEOVER_DIAGNOSTICS, dry: process.env.VOICEOVER_DRY };
  try {
    process.env.VOICEOVER_DIAGNOSTICS = '1'; process.env.VOICEOVER_DRY = '1';
    assert.equal(hostedEntryDiagnostics(), undefined);
  } finally {
    for (const [key, value] of [['VOICEOVER_DIAGNOSTICS', before.flag], ['VOICEOVER_DRY', before.dry]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
