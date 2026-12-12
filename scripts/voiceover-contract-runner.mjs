import { spawn } from 'node:child_process';

// Both discovery and the reporting assertions keep their existing 30 s limit.
export function runReaderContract(args, clock = globalThis) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let stderr = '';
    let started = false;
    let failure;
    const expire = phase => {
      failure ??= new Error(`Reader reporting ${phase} exceeded 30000 ms: ${stderr}`);
      if (process.platform === 'win32') child.kill();
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') failure ??= error; } }
    };
    // Discovery and worker preparation do not spend the reporting contract's
    // unchanged 30 s execution budget. Both phases have their own bounded wait.
    let timer = clock.setTimeout(() => expire('preparation'), 30_000);
    child.on('message', message => {
      if (started || message?.type !== 'reader-contract-started') return;
      started = true;
      clock.clearTimeout(timer);
      timer = clock.setTimeout(() => expire('execution'), 30_000);
    });
    child.stdout.resume();
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
    child.on('error', error => { failure ??= error; });
    child.on('close', status => {
      clock.clearTimeout(timer);
      if (failure) reject(failure);
      else if (!started) reject(new Error(`Reader reporting never reached a test: ${stderr}`));
      else resolve({ status, stderr });
    });
  });
}
