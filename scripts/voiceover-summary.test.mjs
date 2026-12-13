import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const body = value => Buffer.from(JSON.stringify(value)).toString('base64');
const at = seconds => new Date(Date.UTC(2026, 11, 7, 0, 0, seconds)).toISOString();

/** Runner preparation as the job runs it: first, in worker 0, before the measured test. */
function preparation(status = 'passed', { workerIndex = 0, startTime = at(0), session } = {}) {
  return { title: 'runner preparation: VoiceOver and this browser read a blank page', tags: ['runner-preparation'], tests: [{ projectName: 'webkit', results: [{
    status, retry: 0, duration: 4000, workerIndex, startTime, errors: status === 'passed' ? [] : [{ message: 'Runner preparation: VoiceOver did not read a blank page in this browser' }],
    attachments: [{ name: 'runner-preparation', body: body({ browserVersion: '26.6', workerStartToPageReadyMs: 2100, preparation: {
      status: status === 'passed' ? 'ready' : 'failed', voiceOverStarts: [{ ms: 14800, error: 'Error: VoiceOver could not be started' }, { ms: 3100 }],
      entries: [{ status: status === 'passed' ? 'entered' : 'failed', elapsedMs: 6200, prepareMs: 3400, observations: [{ elapsedMs: 6200, item: status === 'passed' ? 'Reader entry 1a2b3c4d button' : 'Runner preparation web content' }] }],
    }, session }) }],
  }] }] };
}

const entered = { elapsedMs: 4100, prepareMs: 400, observations: [{ elapsedMs: 4100, item: 'Reader entry 1a2b3c4d button', steps: [
  { step: 'load', phase: 'end', ms: 60, processMs: 40 }, { step: 'keys', phase: 'begin', ms: 60 }, { step: 'keys', phase: 'end', ms: 410 },
  { step: 'item', phase: 'begin', ms: 410 }, { step: 'item', phase: 'end', ms: 600, reads: 1 },
] }] };

function summarize(attempts, { prepared = [preparation()], measuredWorker = 0, entry = entered, session = { action: 'reuse', atMs: 30000, ms: 40, running: true }, errors = [], files = {} } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'reader-summary-'));
  try {
    const report = { errors, suites: [{ specs: [...prepared, { title: 'Notice', tags: [], tests: [{ projectName: 'webkit', results: attempts.map(([status, phase, { errors: attemptErrors, cost } = {}], retry) => ({
      status, retry, duration: 12, workerIndex: measuredWorker + retry, startTime: at(10 + retry * 10), ...(attemptErrors ? { errors: attemptErrors } : {}),
      attachments: [{ name: 'reader-observation', body: body({ phase }) }, { name: 'reader-entry', body: body(entry) }, { name: 'reader-session', body: body({ event: session }) },
        ...(cost ? [{ name: 'reader-cost', body: body(cost) }] : [])],
    })) }] }] }] };
    const path = join(folder, 'results.json');
    writeFileSync(path, JSON.stringify(report));
    for (const [name, value] of Object.entries(files)) {
      mkdirSync(join(folder, dirname(name)), { recursive: true });
      writeFileSync(join(folder, name), JSON.stringify(value));
    }
    return spawnSync(process.execPath, ['scripts/voiceover-summary.mjs', path], { encoding: 'utf8' });
  } finally { rmSync(folder, { recursive: true }); }
}

test('a normal first attempt exits zero', () => {
  const result = summarize([['passed', 'app-check']]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /first-attempt passes 1; retry passes 0; failed 0/);
  assert.match(result.stdout, /Runner preparation: passed 1; failed 0/);
  assert.match(result.stdout, /first measured test \(Notice\) started 6000 ms after runner preparation ended, in the same worker/);
  assert.match(result.stdout, /attempt 1; passed; 12 ms; worker 0; reader: reuse 40 ms \(running\); entry: 4100 ms \(prepare 400 ms\); capture load done at 60 ms, keys done at 410 ms, item done at 600 ms/);
});

test('runner preparation records its VoiceOver starts, browser and entry apart from the measured tests', () => {
  const result = summarize([['passed', 'app-check']]);
  assert.match(result.stdout, /webkit: runner preparation \(.*\); attempt 1; passed; 4000 ms; worker 0; browser 26.6 ready 2100 ms after the worker started; VoiceOver start 14800 ms failed, 3100 ms; entry 6200 ms \(prepare 3400 ms\) entered reading "Reader entry 1a2b3c4d button"; VoiceOver kept running for this worker's measured tests/);
  assert.doesNotMatch(result.stdout, /webkit: Notice;.*runner/);
});

test('a failed runner preparation fails the job under its own name and leaves measured results as they are', () => {
  const result = summarize([['passed', 'app-check']], { prepared: [preparation('failed')] });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Runner preparation: passed 0; failed 1/);
  assert.match(result.stdout, /runner preparation \(.*\); attempt 1; failed;.*reading "Runner preparation web content"/);
  // The measured test keeps its own first-attempt pass: preparation is never counted as a measured failure.
  assert.match(result.stdout, /VoiceOver: first-attempt passes 1; retry passes 0; failed 0; incomplete 0/);
  assert.match(result.stderr, /::error title=Runner preparation::VoiceOver runner preparation passed 0, failed 1/);
});

test('a measured failure after a passed preparation stays a measured failure', () => {
  const result = summarize([['failed', 'reader-entry']]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Runner preparation: passed 1; failed 0/);
  assert.match(result.stdout, /first-attempt passes 0; retry passes 0; failed 1/);
  assert.doesNotMatch(result.stderr, /Runner preparation/);
});

test('a job without runner preparation cannot pass', () => {
  const result = summarize([['passed', 'app-check']], { prepared: [] });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Runner preparation: passed 0; failed 0/);
});

test('preparation in another worker than the first measured test cannot pass', () => {
  const result = summarize([['passed', 'app-check']], { measuredWorker: 1 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /NOT in the same worker/);
  assert.match(result.stdout, /webkit: runner preparation did not precede the first measured test in its browser/);
});

test('preparation that ran after the first measured test cannot pass', () => {
  const result = summarize([['passed', 'app-check']], { prepared: [preparation('passed', { startTime: at(20) })] });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /did not precede the first measured test/);
});

for (const phase of ['reader-entry', 'app-check']) {
  test(`${phase} fails with a nonzero exit and its original classification`, () => {
    const result = summarize([['failed', phase]]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(`phase: ${phase}`));
  });
}

test('a reading that ran out of time reports the time limit first and the state and step it stopped in', () => {
  const cost = {
    totalMs: 291000,
    current: { state: 'failed', part: 'walk-back', step: 3, steps: 8, startedMs: 280000 },
    byPart: { change: { ms: 24600, count: 6 }, 'walk-back': { ms: 130000, count: 5, steps: 35, emptySteps: 12, emptyMs: 70000, calls: 129 } },
  };
  const errors = [{ message: 'Test timeout of 300000ms exceeded.' }, { message: 'Error: VoiceOver not running' }];
  const result = summarize([['timedOut', 'app-check', { errors, cost }]]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /attempt 1; timedOut; .*observed phase: app-check; reading 291000 ms, stopped in failed walk-back step 3\/8 280000 ms in: change 24600 ms x6, walk-back 130000 ms x5 \(35 steps, 12 empty taking 70000 ms, 129 calls\); errors: Test timeout of 300000ms exceeded.; Error: VoiceOver not running/);
  assert.match(result.stdout, /first-attempt passes 0; retry passes 0; failed 1/);
});

test('a finished reading reports its cost without a stopping point', () => {
  const cost = { totalMs: 250000, byPart: { refocus: { ms: 10200, count: 5 } } };
  const result = summarize([['passed', 'app-check', { cost }]]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /observed phase: app-check; reading 250000 ms, finished: refocus 10200 ms x5; errors: $/m);
});

test('a retry-only pass stays visible and exits nonzero', () => {
  const result = summarize([['failed', 'reader-entry'], ['passed', 'app-check']]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /first-attempt passes 0; retry passes 1; failed 0/);
  assert.match(result.stdout, /attempt 1; failed/);
  assert.match(result.stdout, /attempt 2; passed/);
});

test('an interrupted or absent attempt cannot pass', () => {
  for (const attempts of [[], [['interrupted', 'reader-entry']]]) {
    const result = summarize(attempts);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /incomplete 1/);
  }
});


test('workflow summary pipelines retain the failing summary exit code', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync('.github/workflows/voiceover.yml', 'utf8');
  for (const name of ['Read the English repeated refusal alone on WebKit', 'Report every attempt and reject retry-only passes']) {
    const step = workflow.split(`- name: ${name}\n`)[1].split('\n      - name:')[0];
    assert.match(step, /shell: bash/, 'explicit bash enables pipefail for tee');
  }
});

test('a start that failed is shown with every cause and as its own phase', () => {
  const result = summarize([['failed', 'reader-start']], {
    entry: null,
    session: { action: 'start', atMs: 0, ms: 12087, error: 'Error: VoiceOver cannot be started <- Error: spawnSync /usr/bin/osascript ETIMEDOUT' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /reader: start 12087 ms failed: Error: VoiceOver cannot be started <- Error: spawnSync \/usr\/bin\/osascript ETIMEDOUT; entry: unrecorded; observed phase: reader-start/);
});

test('a capture cut at its deadline names the step it was still running', () => {
  const result = summarize([['failed', 'reader-entry']], { entry: { status: 'failed', elapsedMs: 17981, prepareMs: 2889, observations: [], error: 'Error: Reader cursor capture exceeded 13400 ms', failedSteps: [
    { step: 'load', phase: 'end', ms: 70, processMs: 45 }, { step: 'keys', phase: 'begin', ms: 70 }, { step: 'keys', phase: 'end', ms: 520 }, { step: 'item', phase: 'begin', ms: 520 },
  ] } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /entry: 17981 ms \(prepare 2889 ms\); capture load done at 70 ms, keys done at 520 ms, item still running from 520 ms; observed phase: reader-entry/);
});

test("each worker's VoiceOver record and a failed stop outside every test are reported, and the stop fails the job", () => {
  const stop = { action: 'stop', atMs: 410000, ms: 31000, running: true, error: 'ReaderSessionError: VoiceOver was still running after it was stopped' };
  const result = summarize([['passed', 'app-check']], {
    errors: [{ message: 'ReaderSessionError: VoiceOver was still running after it was stopped' }],
    files: { 'output/voiceover-session-webkit-worker0.json': { project: 'webkit', workerIndex: 0, events: [{ action: 'start', atMs: 10, ms: 3100 }, { action: 'reuse', atMs: 30000, ms: 40, running: true }, stop] } },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /webkit: worker 0 VoiceOver: start 3100 ms at 10 ms, reuse 40 ms \(running\) at 30000 ms, stop 31000 ms \(running\) failed: ReaderSessionError: VoiceOver was still running after it was stopped at 410000 ms/);
  assert.match(result.stdout, /Outside any test \(worker setup or teardown\): ReaderSessionError: VoiceOver was still running/);
  // The measured test keeps its own first-attempt pass.
  assert.match(result.stdout, /first-attempt passes 1; retry passes 0; failed 0/);
});

test('a confirmed stop leaves a passing job passing', () => {
  const result = summarize([['passed', 'app-check']], {
    files: { 'voiceover-session-webkit-worker0.json': { project: 'webkit', workerIndex: 0, events: [{ action: 'start', atMs: 10, ms: 3100 }, { action: 'stop', atMs: 90000, ms: 1200, running: false }] } },
  });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /webkit: worker 0 VoiceOver: start 3100 ms at 10 ms, stop 1200 ms \(not running\) at 90000 ms/);
});

test('preparation that moves its reader out of the browser records that move', () => {
  const session = [{ action: 'start', atMs: 10, ms: 3100 }, { action: 'park', atMs: 9000, ms: 300, running: true }];
  const result = summarize([['passed', 'app-check']], { prepared: [preparation('passed', { session })] });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /runner preparation .*; VoiceOver kept running for this worker's measured tests, after park 300 ms \(running\); errors:/);
});
