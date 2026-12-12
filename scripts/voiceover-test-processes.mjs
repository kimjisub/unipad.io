import { ChildProcess } from 'node:child_process';
import * as timers from 'node:timers';

// Retain real functions before a test mocks the supervisor's clock or kill calls.
const realSetTimeout = timers.setTimeout;
const realClearTimeout = timers.clearTimeout;
const realKill = process.kill.bind(process);

function bounded(promise, message) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = realSetTimeout(() => reject(new Error(message)), 30_000);
  });
  return Promise.race([promise, deadline]).finally(() => realClearTimeout(timer));
}

// Observe the actual child handles without changing either supervisor's spawn API.
// The real watchdog and teardown work even when the timer under test never fires.
export async function withReaderTestProcesses(t, run) {
  const processes = [];
  const spawn = ChildProcess.prototype.spawn;
  const spawnMock = t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
    const result = spawn.call(this, options);
    if (this.pid) {
      const closed = new Promise(resolve => this.once('close', resolve));
      processes.push({ pid: this.pid, detached: options.detached, closed });
    }
    return result;
  });
  let value;
  let failure;
  try {
    value = await bounded(Promise.resolve().then(run), 'Reader test real-time watchdog exceeded 30000 ms');
  } catch (error) {
    failure = error;
  } finally {
    const cleanupErrors = [];
    // A closed group leader can still have live descendants. Reap its group too.
    for (const child of processes) {
      try { realKill(child.detached ? -child.pid : child.pid, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') cleanupErrors.push(error);
      }
    }
    try {
      await bounded(Promise.all(processes.map(child => child.closed)), 'Reader test process cleanup exceeded 30000 ms');
    } catch (error) {
      cleanupErrors.push(error);
    } finally {
      spawnMock.mock.restore();
    }
    if (cleanupErrors.length) {
      failure = new AggregateError(failure ? [failure, ...cleanupErrors] : cleanupErrors,
        failure ? failure.message : 'Reader test process cleanup failed');
    }
  }
  if (failure) throw failure;
  return value;
}
