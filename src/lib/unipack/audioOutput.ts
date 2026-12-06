/** WebKit's Audio Session API, not yet in TypeScript's DOM types. */
interface AudioSessionNavigator {
  audioSession: { type: 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record' };
}

/**
 * Safari plays Web Audio in the "ambient" session by default, which the iPhone's silent switch
 * mutes. "playback" plays through it, as the iOS app does; it can also pause audio another app
 * is playing. Browsers without the API are left as they are.
 */
function requestPlaybackAudioSession(): void {
  if (typeof navigator === 'undefined' || !('audioSession' in navigator)) return;
  try {
    (navigator as Navigator & AudioSessionNavigator).audioSession.type = 'playback';
  } catch {
    console.warn('Failed to set the audio session to playback');
  }
}

function createAudioContext(): AudioContext {
  requestPlaybackAudioSession();
  return new AudioContext({ latencyHint: 'interactive', sampleRate: 44100 });
}

interface PreparedContext {
  context: AudioContext;
  /** The suspension that parks the started context until a pack takes it. */
  parking: Promise<void> | null;
  /** The tap started the context: it resumes later without another tap. */
  started: boolean;
}

let prepared: PreparedContext | null = null;
/** Firefox: a tap opened the next pack, and its context starts without another one. */
let tappedWithoutContext = false;

/**
 * Safari on iPhone and iPad starts an AudioContext only inside a tap or a click: not when a touch
 * begins and not when a long press ends. A pack's sounds are set up after its file is read, outside
 * the tap that opened it, and a context created there stays silent until the player's first short
 * tap. Call this synchronously from the tap that opens a pack (before any await): it starts the
 * context the next pack takes and parks it suspended until then. A context started once in a tap
 * resumes later without one.
 *
 * `fromTap` is false for a pack that opens without one (its address restored after a reload, a
 * shared code opening a pack already saved, a dropped file): nothing then tells the next pack that
 * Firefox will start its audio, and a call without a tap leaves an earlier tap's mark in place.
 */
export function prepareAudioContext(fromTap: boolean): void {
  if (typeof AudioContext === 'undefined') return;
  // Firefox retains the opening click's activation across file reads. Let the pack start its
  // context once: warming and parking it here adds an unnecessary native stop/restart.
  // Firefox on iOS identifies as FxiOS and uses WebKit, so it still needs the tap preparation.
  if (typeof navigator !== 'undefined' && /\bFirefox\//.test(navigator.userAgent)) {
    // A tap that opens no pack (the file chooser cancelled, a file refused) leaves its mark for the
    // next pack opened in this page. Firefox lets a page start audio once a tap has activated it, so
    // that pack starts its output by itself anyway; the time limit in `SoundEngine` covers the rest.
    if (fromTap) tappedWithoutContext = true;
    return;
  }
  const entry = prepared ??= { context: createAudioContext(), parking: null, started: false };
  const { context } = entry;
  if (context.state === 'running') return;
  void context.resume().then(() => {
    if (context.state === 'running') entry.started = true;
    if (prepared === entry) entry.parking = context.suspend().catch(() => {});
  }, () => {});
}

/**
 * The context a pack's sounds play through: the one a tap prepared, or a new one. `ready` settles
 * once a parking suspension still in flight has finished, so a resume requested after it sticks.
 * `started` once the tap that prepared it started it. `tapStarts` when a tap opened the pack in
 * Firefox, which prepares nothing: the pack's own first resume starts the new context without
 * another tap.
 */
export function takeAudioContext(): { context: AudioContext; ready: Promise<void> | null; started: boolean; tapStarts: boolean } {
  const entry = prepared;
  const tapStarts = tappedWithoutContext;
  prepared = null;
  tappedWithoutContext = false;
  if (!entry) return { context: createAudioContext(), ready: null, started: false, tapStarts };
  return { context: entry.context, ready: entry.parking, started: entry.started, tapStarts: false };
}
