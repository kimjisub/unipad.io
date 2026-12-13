import { execFile } from 'node:child_process';

interface CommandResult { stdout: string; code: string | number | null; signal?: string | null }
type Run = (file: string, args: string[]) => Promise<CommandResult>;

const run: Run = (file, args) => new Promise(resolve => {
  execFile(file, args, { timeout: 1000, maxBuffer: 4096 }, (error, stdout) => {
    resolve({ stdout, code: error ? error.code ?? null : 0, signal: error?.signal });
  });
});

export interface ProcessSnapshot {
  at: string;
  processes: {
    name: string; pids: number[];
    state?: { pid: number; parentPid: number; elapsed: string; state: string }[];
    error?: string;
  }[];
}

export interface EntryDiagnostics {
  snapshot(): Promise<ProcessSnapshot>;
  note(event: { phase: 'prepare' | 'cursor'; event: 'begin' | 'end' | 'failed'; elapsedMs: number }): void;
}

/** Only the two automation processes: no command arguments, environment, speech or app content. */
export async function snapshotReaderProcesses(command: Run = run): Promise<ProcessSnapshot> {
  const processes = await Promise.all(['VoiceOver', 'System Events'].map(async name => {
    const found = await command('pgrep', ['-x', name]);
    const pids = found.code === 0 ? found.stdout.trim().split(/\s+/).filter(p => /^\d+$/.test(p)).map(Number) : [];
    if (found.code === 1) return { name, pids };
    if (found.code !== 0) return { name, pids, error: `process lookup failed (code ${found.code}, signal ${found.signal ?? 'none'})` };
    if (pids.length === 0) return { name, pids, error: 'process lookup returned no process ids' };
    const result = await command('ps', ['-p', pids.join(','), '-o', 'pid=,ppid=,etime=,stat=']);
    if (result.code !== 0) return { name, pids, error: `process state failed (code ${result.code}, signal ${result.signal ?? 'none'})` };
    const state = result.stdout.trim().split('\n').flatMap(line => {
      const fields = line.trim().match(/^(\d+)\s+(\d+)\s+([\d:-]+)\s+([A-Za-z+<>NsEXWILRTUZV-]+)$/);
      if (!fields || !pids.includes(Number(fields[1]))) return [];
      return [{ pid: Number(fields[1]), parentPid: Number(fields[2]), elapsed: fields[3], state: fields[4] }];
    });
    return { name, pids, state, ...(state.length !== pids.length && { error: 'process state incomplete' }) };
  }));
  return { at: new Date().toISOString(), processes };
}

/** Enabled on hosted VoiceOver jobs; never enables the reader or sends a recovery command. */
export function hostedEntryDiagnostics(): EntryDiagnostics | undefined {
  if (process.platform !== 'darwin' || process.env.VOICEOVER_DIAGNOSTICS !== '1' || process.env.VOICEOVER_DRY === '1') return;
  return {
    snapshot: () => snapshotReaderProcesses(),
    note: event => console.log(JSON.stringify({ type: 'reader-entry-step', ...event })),
  };
}
