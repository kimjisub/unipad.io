import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2] ?? 'test-results/results.json', 'utf8'));
const counts = { firstPass: 0, retryPass: 0, failed: 0, incomplete: 0 };
// Runner preparation is reported under its own name and never counted as a measured test.
const preparation = { passed: 0, failed: 0 };
const problems = [];
const prepared = [];
const measured = [];

function attachment(result, name) {
  const found = result.attachments?.find(a => a.name === name);
  return found?.body ? JSON.parse(Buffer.from(found.body, 'base64').toString())
    : found?.path ? JSON.parse(readFileSync(found.path, 'utf8')) : null;
}

const ms = value => value === undefined ? '?' : `${value} ms`;

/** Where an unfinished reading stood when it stopped, and what each kind of part cost. */
function readingCost(record) {
  if (!record) return '';
  const now = record.current;
  const where = now
    ? `stopped in ${now.state} ${now.part}${now.steps === undefined ? '' : ` step ${now.step}/${now.steps}`} ${now.startedMs} ms in`
      + (now.error ? ` (first failure there: ${now.error.split('\n')[0]})` : '')
    : 'finished';
  const parts = Object.entries(record.byPart ?? {}).map(([part, sum]) => `${part} ${sum.ms} ms x${sum.count}`
    + (sum.steps === undefined ? '' : ` (${sum.steps} steps, ${sum.emptySteps} empty taking ${sum.emptyMs} ms${sum.calls === undefined ? '' : `, ${sum.calls} calls`})`));
  return `; reading ${record.totalMs} ms, ${where}: ${parts.join(', ')}`;
}
const lastItem = entry => JSON.stringify(entry?.observations?.at(-1)?.item ?? '');

function collect(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        (spec.tags?.includes('runner-preparation') ? prepared : measured).push({ spec, test });
      }
    }
    collect(suite.suites ?? []);
  }
}
collect(report.suites);

for (const { spec, test } of prepared) {
  const results = test.results ?? [];
  if (results.length === 1 && results[0].status === 'passed') preparation.passed++;
  else preparation.failed++;
  for (const result of results) {
    const record = attachment(result, 'runner-preparation');
    const prep = record?.preparation;
    const starts = prep?.voiceOverStarts ?? [];
    const entries = prep?.entries ?? [];
    console.log(`${test.projectName}: runner preparation (${spec.title}); attempt ${result.retry + 1}; ${result.status}; ${result.duration} ms; worker ${result.workerIndex}; `
      + `browser ${record?.browserVersion ?? '?'} ready ${ms(record?.workerStartToPageReadyMs)} after the worker started; `
      + `VoiceOver start ${starts.map(s => ms(s.ms) + (s.error ? ' failed' : '')).join(', ') || 'not reached'}; `
      + `entry ${entries.map(e => `${ms(e.elapsedMs)} (prepare ${ms(e.prepareMs)}) ${e.status} reading ${lastItem(e)}`).join(', ') || 'not reached'}; `
      + `stop ${ms(prep?.stop?.ms)}${prep?.stop?.error ? ' failed' : ''}; errors: ${(result.errors ?? []).map(e => e.message).join('; ')}`);
  }
}

for (const { spec, test } of measured) {
  const results = test.results ?? [];
  const last = results.at(-1);
  if (!last || results.some(r => ['skipped', 'interrupted'].includes(r.status))) counts.incomplete++;
  else if (last.status !== 'passed') counts.failed++;
  else if (results.length > 1 || last.retry > 0) counts.retryPass++;
  else counts.firstPass++;
  for (const result of results) {
    const attempt = attachment(result, 'reader-observation');
    const entry = attachment(result, 'reader-entry');
    console.log(`${test.projectName}: ${spec.title}; attempt ${result.retry + 1}; ${result.status}; ${result.duration} ms; worker ${result.workerIndex}; `
      + `entry: ${entry ? `${ms(entry.elapsedMs)} (prepare ${ms(entry.prepareMs)})` : 'unrecorded'}; observed phase: ${attempt?.phase ?? 'unrecorded'}`
      + `${readingCost(attachment(result, 'reader-cost'))}; errors: ${(result.errors ?? []).map(e => e.message).join('; ')}`);
  }
}

// The first measured test must start after a passed preparation, in the same worker and browser.
for (const project of new Set(measured.map(({ test }) => test.projectName))) {
  const ready = prepared.filter(({ test }) => test.projectName === project)
    .flatMap(({ test }) => test.results ?? []).find(r => r.status === 'passed');
  if (!ready) continue;
  const first = measured.filter(({ test }) => test.projectName === project)
    .flatMap(({ spec, test }) => (test.results ?? []).map(result => ({ spec, result })))
    .sort((a, b) => Date.parse(a.result.startTime) - Date.parse(b.result.startTime))[0];
  if (!first) continue;
  const gap = Date.parse(first.result.startTime) - (Date.parse(ready.startTime) + ready.duration);
  const sameWorker = first.result.workerIndex === ready.workerIndex;
  console.log(`${project}: first measured test (${first.spec.title}) started ${gap} ms after runner preparation ended, ${sameWorker ? 'in the same' : 'NOT in the same'} worker and browser.`);
  if (!sameWorker || gap < 0) problems.push(`${project}: runner preparation did not precede the first measured test in its browser`);
}

console.log(`Runner preparation: passed ${preparation.passed}; failed ${preparation.failed}.`);
console.log(`VoiceOver: first-attempt passes ${counts.firstPass}; retry passes ${counts.retryPass}; failed ${counts.failed}; incomplete ${counts.incomplete}.`);
for (const problem of problems) console.log(problem);
// A named annotation on the run, so a runner that was never ready is not read as a measured test.
if (preparation.failed || !preparation.passed) console.error(`::error title=Runner preparation::VoiceOver runner preparation passed ${preparation.passed}, failed ${preparation.failed}`);
for (const problem of problems) console.error(`::error title=Runner preparation::${problem}`);
// Keep retry evidence, but never let a retry-only pass make this check green.
if (counts.retryPass || counts.failed || counts.incomplete || report.errors?.length || !counts.firstPass) process.exitCode = 1;
// A runner that could not be prepared fails the job under its own name.
if (preparation.failed || !preparation.passed || problems.length) process.exitCode = 1;
