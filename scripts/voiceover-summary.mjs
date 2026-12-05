import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2] ?? 'test-results/results.json', 'utf8'));
const counts = { firstPass: 0, retryPass: 0, failed: 0, incomplete: 0 };
function summarize(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        const results = test.results ?? [];
        const last = results.at(-1);
        if (!last || results.some(r => ['skipped', 'interrupted'].includes(r.status))) counts.incomplete++;
        else if (last.status !== 'passed') counts.failed++;
        else if (results.length > 1 || last.retry > 0) counts.retryPass++;
        else counts.firstPass++;
        for (const result of results) {
          const attachment = result.attachments?.find(a => a.name === 'reader-observation');
          const attempt = attachment?.body ? JSON.parse(Buffer.from(attachment.body, 'base64').toString())
            : attachment?.path ? JSON.parse(readFileSync(attachment.path, 'utf8')) : null;
          console.log(`${test.projectName}: ${spec.title}; attempt ${result.retry + 1}; ${result.status}; ${result.duration} ms; observed phase: ${attempt?.phase ?? 'unrecorded'}; errors: ${(result.errors ?? []).map(e => e.message).join('; ')}`);
        }
      }
    }
    summarize(suite.suites ?? []);
  }
}
summarize(report.suites);
console.log(`VoiceOver: first-attempt passes ${counts.firstPass}; retry passes ${counts.retryPass}; failed ${counts.failed}; incomplete ${counts.incomplete}.`);
// Keep retry evidence, but never let a retry-only pass make this check green.
if (counts.retryPass || counts.failed || counts.incomplete || report.errors?.length || !counts.firstPass) process.exitCode = 1;
