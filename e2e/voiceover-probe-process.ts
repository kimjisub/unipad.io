import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

/** One step of the cursor capture as the capture process reported it: begun, and ended if it did. */
export interface ProbeStep { step: string; phase: 'begin' | 'end'; ms: number; [detail: string]: unknown }

/** A capture failure keeps the steps the capture reached, so a deadline names the step it cut. */
export class ProbeCaptureError extends Error {
  constructor(message: string, public steps: ProbeStep[], options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProbeCaptureError';
  }
}

/** The step lines and the final cursor text of a capture's output; a cut-off last line is ignored. */
export function parseProbeOutput(output: string): { steps: ProbeStep[]; item?: string } {
  const steps: ProbeStep[] = [];
  let item: string | undefined;
  for (const line of output.split('\n')) {
    let record: unknown;
    try { record = JSON.parse(line); } catch { continue; }
    if (!record || typeof record !== 'object') continue;
    if ('step' in record) steps.push(record as ProbeStep);
    else if (typeof (record as { item?: unknown }).item === 'string') item = (record as { item: string }).item;
  }
  return { steps, item };
}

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
      const steps = () => parseProbeOutput(stdout).steps;
      if (failure) reject(new ProbeCaptureError(failure.message, steps(), { cause: failure }));
      else if (code !== 0) reject(new ProbeCaptureError(`Reader capture exited ${code}: ${stderr}`, steps()));
      else resolve(stdout);
    });
  });
}

export type ReaderCursorCommand = 'focus' | 'top' | 'interact' | 'next' | 'read';

/** Move the reader itself and capture its position within the caller's remaining deadline, with each step's record. */
export async function captureReaderPosition(remaining: number, command: ReaderCursorCommand): Promise<{ item: string; steps: ProbeStep[] }> {
  const output = await runProbeProcess([resolve('e2e/voiceover-probe.mjs'), String(remaining), command], remaining);
  const { item, steps } = parseProbeOutput(output);
  if (typeof item !== 'string') throw new ProbeCaptureError('Reader capture did not return cursor text', steps);
  return { item, steps };
}

export function capturePageProbe(remaining: number) {
  return captureReaderPosition(remaining, 'focus');
}

/** Move the reader itself and capture its position within the caller's remaining deadline. */
export async function captureReaderCursor(remaining: number, command: ReaderCursorCommand): Promise<string> {
  return (await captureReaderPosition(remaining, command)).item;
}
