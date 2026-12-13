import { test as base } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readerSession, type NativeReader, type ReaderSession, type SessionEvent } from './voiceover-session';

/**
 * `readerSession`: one screen reader per worker, quit (and its quitting confirmed) when the worker
 * ends; a failed quit fails the run as a worker teardown error, apart from every test's own result.
 * `readerStart`: starts it for the worker's first test, or checks and clears it for a later one, and
 * attaches what it did as `reader-session`. A test that needs the reader depends on `readerStart`.
 * `readerRestartEachTest`: quit the reader when each test ends instead (and confirm it quit), before
 * the test's page closes, so the next test starts a new one. A failed quit is that test's own error,
 * recorded as `reader-session-stop`.
 */
export function readerSessionTest(createNative: () => NativeReader) {
  return base.extend<{ readerStart: SessionEvent; readerRestartEachTest: boolean }, { readerSession: ReaderSession }>({
    readerRestartEachTest: [false, { option: true }],
    readerSession: [async ({}, provide, worker) => {
      const session = readerSession(createNative());
      try {
        await provide(session);
      } finally {
        let failure: unknown;
        try { await session.close(); } catch (error) { failure = error; }
        // The worker's whole record, its stop included, beside the test results.
        await mkdir(worker.project.outputDir, { recursive: true });
        await writeFile(join(worker.project.outputDir, `voiceover-session-${worker.project.name}-worker${worker.workerIndex}.json`),
          JSON.stringify({ project: worker.project.name, workerIndex: worker.workerIndex, events: session.events }, null, 2));
        if (failure) throw failure;
      }
    }, { scope: 'worker', timeout: 90_000 }],
    readerStart: async ({ readerSession, readerRestartEachTest }, provide, info) => {
      info.annotations.push({ type: 'reader-start-requested' });
      const earlier = readerSession.events.length;
      let event: SessionEvent | undefined;
      try {
        event = await readerSession.open();
      } finally {
        await info.attach('reader-session', {
          body: JSON.stringify({ workerIndex: info.workerIndex, event: readerSession.events.at(-1), earlier: readerSession.events.slice(0, earlier) }, null, 2),
          contentType: 'application/json',
        });
      }
      info.annotations.push({ type: 'reader-started' });
      await provide(event);
      if (!readerRestartEachTest) return;
      try {
        await readerSession.close();
      } finally {
        await info.attach('reader-session-stop', {
          body: JSON.stringify({ workerIndex: info.workerIndex, event: readerSession.events.at(-1) }, null, 2),
          contentType: 'application/json',
        });
      }
    },
  });
}
