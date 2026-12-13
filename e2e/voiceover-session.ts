/**
 * One VoiceOver for a whole test worker, instead of quitting and starting it again for every test.
 *
 * Guidepup's own fixture starts VoiceOver before each test and quits it after. On hosted Macs the
 * start request then failed after earlier tests had passed in the same job (its `osascript` start
 * request timed out twice), while the first start of the job had worked. Here VoiceOver starts once,
 * when the worker's first test needs it, and quits when the worker ends: after the last test, or
 * after a failed test, since Playwright replaces a worker whose test failed.
 *
 * What one test leaves behind is cleared before the next: the spoken and item logs are emptied and
 * each test opens its own page, into which it must move VoiceOver's cursor and prove, by reading a
 * marker placed in that page, that the cursor is there (`enterReaderPage`). A VoiceOver found not
 * running between tests fails that test; it is never started again silently.
 *
 * Firefox is the exception: there a VoiceOver kept running after a page closed stopped answering
 * the next test's cursor commands, so each Firefox test starts its own and quits it before its page
 * closes (`readerRestartEachTest` in `./voiceover-session-fixture.ts`). The start request takes about
 * as long as Guidepup's 5 s limit on hosted Macs, so a start can still fail there; it fails as
 * `reader-start` with its cause.
 *
 * Nothing here imports the native driver, so the lifecycle can be checked without a screen reader.
 */

/** What the session needs from the screen reader. */
export interface NativeReader {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Whether a VoiceOver process exists, read from the process table, not asked of VoiceOver. */
  running(): Promise<boolean>;
  /** Empties what earlier tests left in the driver's spoken and item logs. */
  reset(): Promise<void>;
}

export interface SessionEvent {
  action: 'start' | 'reuse' | 'stop';
  /** When it began, from the session's creation. */
  atMs: number;
  ms: number;
  /** For reuse and stop: whether a VoiceOver process existed afterwards. */
  running?: boolean;
  error?: string;
}

/** An error with each of its causes, outermost first, so a wrapped `osascript` failure stays visible. */
export function describeError(error: unknown) {
  const parts: string[] = [];
  for (let current = error, depth = 0; current !== undefined && depth < 6; depth++) {
    parts.push(current instanceof Error ? `${current.name}: ${current.message}` : String(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  return parts.join(' <- ');
}

export class ReaderSessionError extends Error {
  constructor(message: string, public event: SessionEvent, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ReaderSessionError';
  }
}

export type ReaderSession = ReturnType<typeof readerSession>;

export function readerSession(native: NativeReader, now: () => number = Date.now) {
  const created = now();
  const events: SessionEvent[] = [];
  let started = false;

  async function step(action: SessionEvent['action'], run: (event: SessionEvent) => Promise<void>) {
    const begin = now();
    const event: SessionEvent = { action, atMs: begin - created, ms: 0 };
    events.push(event);
    try {
      await run(event);
    } catch (error) {
      event.error = describeError(error);
      throw error;
    } finally {
      event.ms = now() - begin;
    }
    return event;
  }

  return {
    events,
    get started() { return started; },
    /** Starts VoiceOver for the worker's first test; for each later test, checks it still runs and clears its logs. */
    async open(): Promise<SessionEvent> {
      if (!started) return step('start', async () => { await native.start(); started = true; });
      return step('reuse', async event => {
        event.running = await native.running();
        if (!event.running) {
          started = false;
          throw new ReaderSessionError('VoiceOver stopped after an earlier test in this worker', event);
        }
        await native.reset();
      });
    },
    /** Quits VoiceOver and confirms from the process table that it has quit. A failure is thrown, never dropped. */
    async close(): Promise<SessionEvent | undefined> {
      if (!started) return undefined;
      return step('stop', async event => {
        let failure: unknown;
        try { await native.stop(); } catch (error) { failure = error; }
        // Read after the stop whether it failed or not: the first failure stays the reported one.
        try { event.running = await native.running(); } catch (error) { failure ??= error; }
        started = event.running !== false;
        if (failure) throw failure;
        if (event.running) throw new ReaderSessionError('VoiceOver was still running after it was stopped', event);
      });
    },
  };
}

/** A reader that only remembers whether it runs: the session's steps without a screen reader. */
export function idleReader(): NativeReader {
  let running = false;
  return {
    start: async () => { running = true; },
    stop: async () => { running = false; },
    running: async () => running,
    reset: async () => {},
  };
}
