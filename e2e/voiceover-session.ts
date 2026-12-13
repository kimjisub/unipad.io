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
 * Firefox needs one more step. There a VoiceOver kept running while a test's page closed stopped
 * answering the next test's cursor command or cursor read. Quitting and starting VoiceOver for each
 * Firefox test avoided that, but then a start request hung past Guidepup's 5 s limit in one of 35
 * Firefox starts on hosted Macs, failing a measured test as `reader-start`. So Firefox also keeps one
 * VoiceOver, and before each page closes it is moved out of the browser (`park`, by bringing Finder
 * to the front), so VoiceOver is not reading the window being closed
 * (`readerParkEachTest` in `./voiceover-session-fixture.ts`).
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
  /** Moves VoiceOver out of the browser, before a test's page closes, keeping it running. */
  park(): Promise<void>;
}

export interface SessionEvent {
  action: 'start' | 'reuse' | 'park' | 'stop';
  /** When it began, from the session's creation. */
  atMs: number;
  ms: number;
  /** For reuse, park and stop: whether a VoiceOver process existed afterwards. */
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
    /**
     * Moves VoiceOver out of the browser before this test's page closes, and confirms from the process
     * table that it still runs. A failure is thrown, never dropped.
     */
    async park(): Promise<SessionEvent | undefined> {
      if (!started) return undefined;
      return step('park', async event => {
        let failure: unknown;
        try { await native.park(); } catch (error) { failure = error; }
        try { event.running = await native.running(); } catch (error) { failure ??= error; }
        if (failure) throw failure;
        if (!event.running) {
          started = false;
          throw new ReaderSessionError('VoiceOver stopped while it was moved out of the browser', event);
        }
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
    park: async () => {},
  };
}
