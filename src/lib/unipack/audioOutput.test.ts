import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { prepareAudioContext, takeAudioContext } from './audioOutput';
import { SoundEngine, TAP_START_LIMIT_MS } from './SoundEngine';
import { installAudioContext, parseWithLeds } from './testUtils';

/** Fails a wait that never ends instead of hanging the run; it is not a timing condition. */
const WAIT_LIMIT_MS = 10_000;

function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not happen`)), WAIT_LIMIT_MS);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

/**
 * Safari on iPhone and iPad: a context starts only inside a tap, and until then its resume stays
 * pending. Once started in a tap it resumes without one, a little later as the device starts.
 * With `holdParking` the first suspension waits until the test calls `releaseParking`.
 */
function installWebKitContext(t: TestContext, options: { holdParking?: boolean; lateStateChange?: boolean; stickyActivation?: boolean; stalledRestart?: boolean; userAgent?: string } = {}) {
  if (options.userAgent) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: options.userAgent } });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else Reflect.deleteProperty(globalThis, 'navigator');
    });
  }
  const made: WebKitContext[] = [];
  const page = { tapping: false };
  const parkingStarted = deferred();
  const parkingGate = deferred();
  if (!options.holdParking) parkingGate.resolve();
  const watchers: { context: WebKitContext; state: AudioContextState; reached: () => void }[] = [];

  class WebKitContext {
    state: AudioContextState = 'suspended';
    started = false;
    destination = {};
    onstatechange: (() => void) | null = null;
    constructor() { made.push(this); }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    async resume() {
      if (!this.started && !page.tapping && !options.stickyActivation) return new Promise<void>(() => {});
      if (this.started && options.stalledRestart) return new Promise<void>(() => {});
      if (this.started) await new Promise(done => setTimeout(done, 5));
      this.started = true;
      this.state = 'running';
      this.deliver('running');
    }
    async suspend() {
      parkingStarted.resolve();
      await parkingGate.promise;
      this.state = 'suspended';
      // The state change event is a task of its own, delivered after the promise's reactions.
      if (options.lateStateChange) setTimeout(() => this.deliver('suspended'), 0);
      else this.deliver('suspended');
    }
    close() { this.state = 'closed'; }
    private deliver(state: AudioContextState) {
      this.onstatechange?.();
      for (const watcher of watchers.filter(w => w.context === this && w.state === state)) {
        watchers.splice(watchers.indexOf(watcher), 1);
        watcher.reached();
      }
    }
  }
  // A context a test prepared but no pack took would otherwise be handed to the next test. After
  // hooks run in order, so this one runs while the stand-in context is still installed.
  t.after(() => {
    parkingGate.resolve();
    takeAudioContext().context.close();
  });
  installAudioContext(t, WebKitContext);

  const tap = (action: () => void) => {
    page.tapping = true;
    try { action(); } finally { page.tapping = false; }
  };
  /** Settles when `context` next delivers a change to `state`; register it before the change. */
  const nextChange = (context: WebKitContext, state: AudioContextState) => {
    const reached = new Promise<void>(done => { watchers.push({ context, state, reached: done }); });
    return within(reached, `the change to ${state}`);
  };
  return {
    made, tap, nextChange,
    parkingStarted: () => within(parkingStarted.promise, 'the parking suspension'),
    releaseParking: parkingGate.resolve,
  };
}

for (const userAgent of ['Safari/605.1.15', 'FxiOS/145.0 Mobile/15E148 Safari/605.1.15']) test(`a pack opened by a tap plays from its first press after file reads (${userAgent})`, async t => {
  const { made, tap, nextChange } = installWebKitContext(t, { userAgent });
  const pack = await parseWithLeds({});
  tap(() => prepareAudioContext(true));
  assert.equal(made.length, 1, 'the opening tap starts a context');
  assert.equal(made[0].state, 'running', 'started inside the tap');
  await nextChange(made[0], 'suspended');
  assert.equal(made[0].state, 'suspended', 'the started context waits suspended while the file is read');

  const running = nextChange(made[0], 'running');
  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  assert.equal(made.length, 1, 'the pack plays through the context the tap started');
  await running;
  assert.equal(engine.context.state, 'running', 'running before the first press, without another tap');
});

test('a pack taking the context while it is being parked does not report an interruption', async t => {
  const { made, tap, nextChange, parkingStarted, releaseParking } =
    installWebKitContext(t, { holdParking: true, lateStateChange: true });
  const pack = await parseWithLeds({});
  tap(() => prepareAudioContext(true));
  await parkingStarted();
  assert.equal(made[0].state, 'running', 'parking has started but not finished');

  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  let interruptions = 0;
  engine.onInterrupted = () => { interruptions++; };
  const parked = nextChange(made[0], 'suspended');
  const running = nextChange(made[0], 'running');
  releaseParking();
  await Promise.all([parked, running]);
  assert.equal(interruptions, 0, 'the parking suspension is ours, not an interruption');
  assert.equal(engine.context.state, 'running');
});

test('a context a tap started for a file that did not open is the one the next pack plays through', async t => {
  const { made, tap, nextChange } = installWebKitContext(t);
  const pack = await parseWithLeds({});
  // The import button's tap; the chosen file is then rejected, so no pack takes the context.
  tap(() => prepareAudioContext(true));
  await nextChange(made[0], 'suspended');

  tap(() => prepareAudioContext(true));
  assert.equal(made.length, 1, 'the next opening tap reuses the context left by the rejected file');
  await nextChange(made[0], 'suspended');

  const running = nextChange(made[0], 'running');
  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  assert.equal(made.length, 1, 'the pack plays through that context');
  await running;
  assert.equal(engine.context.state, 'running');
});

// Models the observed Firefox sequence: its first resume succeeds, parking succeeds, but the
// restart never settles. Firefox permits the initial start after the opening click's task.
test('Firefox opens a pack without depending on a parked output restarting', async t => {
  const { tap } = installWebKitContext(t, {
    userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/155.0',
    stickyActivation: true, stalledRestart: true,
  });
  const pack = await parseWithLeds({});
  tap(() => prepareAudioContext(true));
  // The file is read after the click, so preparation and any parking have settled first.
  await new Promise<void>(done => setImmediate(done));
  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  await new Promise<void>(done => setImmediate(done));
  assert.equal(engine.context.state, 'running', 'ready for the first pad without another click');
});

/**
 * Firefox, where the opening tap prepares nothing and the pack's own first resume starts its
 * context: each resume waits until the test answers it.
 */
function installFirefoxContext(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0' } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
  const replies: { run: boolean; settle: (outcome: 'run' | 'refuse') => void }[] = [];
  class FirefoxContext {
    state: AudioContextState = 'suspended';
    destination = {};
    onstatechange: (() => void) | null = null;
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    resume() {
      return new Promise<void>((resolve, reject) => {
        replies.push({ run: false, settle: outcome => {
          if (outcome === 'refuse') { reject(new Error('NotAllowedError')); return; }
          this.state = 'running';
          this.onstatechange?.();
          resolve();
        } });
      });
    }
    async suspend() { this.state = 'suspended'; }
    close() { this.state = 'closed'; }
  }
  installAudioContext(t, FirefoxContext);
  /** Answers the resumes asked so far and waits for their reactions. */
  const answer = async (outcome: 'run' | 'refuse') => {
    for (const reply of replies.splice(0)) reply.settle(outcome);
    await new Promise<void>(done => setImmediate(done));
  };
  return { replies, answer };
}

test('Firefox: a pack a tap opened is starting from that tap until its first resume settles', async t => {
  const { replies, answer } = installFirefoxContext(t);
  const pack = await parseWithLeds({});
  prepareAudioContext(true);
  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  assert.equal(replies.length, 1, 'the pack asks once to start its output');
  assert.equal(engine.context.state, 'suspended');
  assert.equal(engine.startingFromTap, true, 'a press while the output starts is not held to prepare it');
  await answer('run');
  assert.equal(engine.startingFromTap, false);
  assert.equal(engine.hasRun, true);
});

test('Firefox: a start a tap asked for that is refused leaves the output to the next tap', async t => {
  const { answer } = installFirefoxContext(t);
  const pack = await parseWithLeds({});
  prepareAudioContext(true);
  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  assert.equal(engine.startingFromTap, true);
  await answer('refuse');
  assert.equal(engine.startingFromTap, false, 'the first touch prepares the output again');
  assert.equal(engine.hasRun, false);
});

test('Firefox: a pack opened without a tap, or after the tap was taken, is not starting from a tap', async t => {
  const { answer } = installFirefoxContext(t);
  const pack = await parseWithLeds({});
  // The app prepares the audio on these paths too, saying no tap opened the pack.
  prepareAudioContext(false);
  const direct = new SoundEngine(pack, () => 0, () => {});
  t.after(() => direct.destroy());
  assert.equal(direct.startingFromTap, false, 'an address opened directly or a reload');

  prepareAudioContext(true);
  const tapped = new SoundEngine(pack, () => 0, () => {});
  t.after(() => tapped.destroy());
  const next = new SoundEngine(pack, () => 0, () => {});
  t.after(() => next.destroy());
  assert.equal(tapped.startingFromTap, true);
  assert.equal(next.startingFromTap, false, 'one tap counts for the one pack it opened');
  await answer('run');
});

test('Firefox: the file read after the import tap keeps that tap for its pack', async t => {
  const { answer } = installFirefoxContext(t);
  const pack = await parseWithLeds({});
  prepareAudioContext(true);
  // The chosen file is read later, outside the tap, and prepares the audio once more.
  prepareAudioContext(false);
  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  assert.equal(engine.startingFromTap, true);
  await answer('run');
});

test('Firefox: a start a tap asked for that is still pending after the limit leaves the output to the next tap', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { replies, answer } = installFirefoxContext(t);
  const pack = await parseWithLeds({});
  prepareAudioContext(true);
  const engine = new SoundEngine(pack, () => 0, () => {});
  t.after(() => engine.destroy());
  t.mock.timers.tick(TAP_START_LIMIT_MS - 1);
  assert.equal(engine.startingFromTap, true, 'still within the limit');
  t.mock.timers.tick(1);
  assert.equal(engine.startingFromTap, false, 'the first touch prepares the output again');
  assert.equal(replies.length, 1, 'the start is still pending');
  await answer('run');
  assert.equal(engine.startingFromTap, false);
});
