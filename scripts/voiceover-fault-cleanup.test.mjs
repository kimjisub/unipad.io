import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const scripts = new URL('./', import.meta.url);

function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, `fixture must replace exactly one ${before}`);
  return source.replace(before, after);
}

// Print ownership before any assertion can fail. The outer fixture watchdog can
// clean up even a regressed guard, and such an external kill never counts as pass.
const trackChildren = `
import { ChildProcess as TrackedChild } from 'node:child_process';
const trackedSpawn = TrackedChild.prototype.spawn;
TrackedChild.prototype.spawn = function (options) {
  const result = trackedSpawn.call(this, options);
  if (this.pid) process.stderr.write('READER_TEST_CHILD=' + JSON.stringify({ pid: this.pid, detached: options.detached }) + '\\n');
  return result;
};
`;

for (const scenario of ['late capture deadline', 'unrecognized runner start']) {
  test(`fault-test cleanup reports ${scenario} without external termination`, { skip: process.platform === 'win32' }, t => {
    const folder = mkdtempSync(join(tmpdir(), 'reader-fault-cleanup-'));
    let children = [];
    let fixturePid;
    try {
      symlinkSync(fileURLToPath(new URL('../node_modules', scripts)), join(folder, 'node_modules'), 'dir');
      const probe = scenario === 'late capture deadline';
      const name = probe ? 'voiceover-probe-process' : 'voiceover-contract-runner';
      const moduleName = probe ? '../e2e/voiceover-probe-process.ts' : './voiceover-contract-runner.mjs';
      let moduleSource = readFileSync(new URL(moduleName, scripts), 'utf8');
      moduleSource = probe
        ? replaceOnce(moduleSource, ')), timeout);', ')), 5000);')
        : replaceOnce(moduleSource, "message?.type !== 'reader-contract-started'", "message?.type !== 'unrecognized-start'");
      const modulePath = join(folder, probe ? 'probe.ts' : 'runner.mjs');
      writeFileSync(modulePath, moduleSource);
      let source = readFileSync(new URL(`${name}.test.mjs`, scripts), 'utf8');
      source = replaceOnce(source, `from '${moduleName}'`, `from '${pathToFileURL(modulePath).href}'`);
      // Keep every other module and worker bound to the actual checkout.
      source = source.replace(/(from |new URL\()'((?:\.\/|\.\.\/)[^']+)'/g,
        (_match, prefix, path) => `${prefix}'${new URL(path, scripts).href}'`);
      const fixture = join(folder, 'fault.test.mjs');
      writeFileSync(fixture, trackChildren + source);
      const env = { ...process.env };
      // A nested --test runner needs its own test context.
      delete env.NODE_TEST_CONTEXT;
      const started = performance.now();
      const result = spawnSync(process.execPath, [
        '--import', 'tsx', '--test', '--test-name-pattern',
        probe ? 'terminates a stalled command' : 'execution timeout kills', fixture,
      ], { env, detached: true, encoding: 'utf8', timeout: 40_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
      fixturePid = result.pid;
      const output = result.stdout + result.stderr;
      children = [...output.matchAll(/READER_TEST_CHILD=(\{[^\n]+\})/g)].map(match => JSON.parse(match[1]));
      assert.ifError(result.error);
      assert.equal(result.signal, null, output);
      assert.equal(result.status, 1, output);
      assert.match(output, probe ? /termination must start exactly at the deadline/ : /Reader test real-time watchdog exceeded 30000 ms/);
      assert.doesNotMatch(output, /Reader test process cleanup exceeded/);
      assert.ok(children.length > 0, 'the real fixture must have spawned its runner');
      // Read actual group members, including collectors whose leader already exited.
      const query = spawnSync('ps', ['-ax', '-o', 'pid=,pgid=,stat='], { encoding: 'utf8' });
      assert.ifError(query.error);
      assert.equal(query.status, 0, query.stderr);
      for (const child of children) {
        const alive = query.stdout.trim().split('\n').filter(line => {
          const [pid, group, state] = line.trim().split(/\s+/);
          return (child.detached ? Number(group) === child.pid : Number(pid) === child.pid) && !state.startsWith('Z');
        });
        assert.deepEqual(alive, [], `fixture left processes for ${child.pid}`);
      }
      t.diagnostic(`${scenario}: exit 1 without outer watchdog; ${children.length} owned process group(s) reaped in ${Math.round(performance.now() - started)} ms; pids=${children.map(child => child.pid).join(",")}`);
    } finally {
      // Fallback is only for a failed regression; it cannot make the test pass.
      for (const child of [...children, ...(fixturePid ? [{ pid: fixturePid, detached: true }] : [])]) {
        try { process.kill(child.detached ? -child.pid : child.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      rmSync(folder, { recursive: true });
    }
  });
}
