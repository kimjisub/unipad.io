import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

/** Kill and reap the entire capture process group before returning a timeout. */
export function runProbeProcess(args: string[], timeout: number): Promise<string> {
  if (process.platform === 'win32') throw new Error('VoiceOver entry requires a hosted Mac');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let failure: Error | undefined;
    const terminate = (error: Error) => {
      failure ??= error;
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== 'ESRCH') failure = new Error('Could not terminate reader capture', { cause });
        }
      }
    };
    const timer = setTimeout(() => terminate(new Error(`Reader cursor capture exceeded ${timeout} ms`)), timeout);
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.length > 64 * 1024) terminate(new Error('Reader capture output exceeded its limit'));
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
    child.on('error', error => { failure ??= error; });
    child.on('exit', code => {
      // A crashed worker must not leave collectors holding its output pipes open.
      if (code !== 0 && !failure) terminate(new Error(`Reader capture exited ${code}: ${stderr}`));
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`Reader capture exited ${code}: ${stderr}`));
      else resolve(stdout);
    });
  });
}

export type ReaderCursorCommand = 'focus' | 'top' | 'interact' | 'next';

export async function capturePageProbe(remaining: number): Promise<string> {
  return captureReaderCursor(remaining, 'focus');
}

/** Move the reader itself and capture its position within the caller's remaining deadline. */
export async function captureReaderCursor(remaining: number, command: ReaderCursorCommand): Promise<string> {
  const output = await runProbeProcess([resolve('e2e/voiceover-probe.mjs'), String(remaining), command], remaining);
  const record = JSON.parse(output);
  if (typeof record.item !== 'string') throw new Error('Reader capture did not return cursor text');
  return record.item;
}
