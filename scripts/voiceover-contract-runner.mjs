import { spawn } from 'node:child_process';

// Startup and execution are separately bounded at 30 s each (up to 60 s total).
export function runReaderContract(args, clock = globalThis) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let stderr = '';
    let started = false;
    let failure;
    let closed = false;
    const expire = phase => {
      failure ??= new Error(`Reader reporting ${phase} exceeded 30000 ms: ${stderr}`);
      if (process.platform === 'win32') child.kill();
      else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') {
            clock.clearTimeout(timer);
            failure = new AggregateError([failure, error], 'Reader reporting timeout; process group cleanup failed');
            reject(failure);
          }
        }
      }
    };
    // Startup ends when the first test begins. Later test starts do not renew
    // the execution deadline, and no failed or closed runner can restart it.
    let timer = clock.setTimeout(() => expire('preparation'), 30_000);
    child.on('message', message => {
      if (closed || failure || started || message?.type !== 'reader-contract-started') return;
      started = true;
      clock.clearTimeout(timer);
      timer = clock.setTimeout(() => expire('execution'), 30_000);
    });
    child.stdout.resume();
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
    child.on('error', error => { failure ??= error; });
    child.on('close', status => {
      closed = true;
      clock.clearTimeout(timer);
      if (failure) reject(failure);
      else if (!started) reject(new Error(`Reader reporting never reached a test: ${stderr}`));
      else resolve({ status, stderr });
    });
  });
}
