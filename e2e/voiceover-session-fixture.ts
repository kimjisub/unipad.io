import { test as base } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readerSession, type NativeReader, type ReaderSession, type SessionEvent } from './voiceover-session';

/**
 * `readerSession`: one screen reader per worker, quit (and its quitting confirmed) when the worker
 * ends; a failed quit fails the run as a worker teardown error, apart from every test's own result.
 * `readerStart`: starts it for the worker's first test, or checks and clears it for a later one, and
 * attaches what it did as `reader-session`. A test that needs the reader depends on `readerStart`.
 * `readerParkEachTest`: when each test ends, before the test's page closes, move the reader out of
 * the browser and confirm it still runs; the next test uses it as any later test does. A failed move
 * is that test's own error, after any error the test already had, recorded as `reader-session-park`.
 * The page closes after this step because a test that uses the reader asks for its page first (the
 * `voiceOver` fixture in `./voiceover-test.ts`).
 */
export function readerSessionTest(createNative: () => NativeReader) {
  return base.extend<{ readerStart: SessionEvent; readerParkEachTest: boolean }, { readerSession: ReaderSession }>({
    readerParkEachTest: [false, { option: true }],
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
    readerStart: async ({ readerSession, readerParkEachTest }, provide, info) => {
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
      if (!readerParkEachTest) return;
      try {
        await readerSession.park();
      } finally {
        await info.attach('reader-session-park', {
          body: JSON.stringify({ workerIndex: info.workerIndex, event: readerSession.events.at(-1) }, null, 2),
          contentType: 'application/json',
        });
      }
    },
  });
}
