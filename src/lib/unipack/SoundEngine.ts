import { Sound, NO_WORMHOLE, UniPackData } from './types';
import { PACK_AUDIO_LIMIT, selectAudio, type AudioSelection } from './audioSafety';
import { releaseArrayBuffer } from './bufferLifetime';
import {
  EMPTY_SOUND_LOAD_REPORT,
  INLINE_AUDIO_INSPECTOR,
  audioReferences,
  exclusionReason,
  isMemoryFailure,
  type AudioInspector,
  type SoundFailure,
  type SoundLoadReport,
} from './soundLoading';
import { takeAudioContext } from './audioOutput';
import { soundByNum } from './soundQueue';

/** Web-only decode scheduling; admission and its shared limits stay unchanged. */
const DECODE_BATCH_SIZE = 10;
const DECODE_BATCH_COST = PACK_AUDIO_LIMIT / BigInt(4);
/**
 * How long a press may play while the start a Firefox tap asked for is still pending. Firefox
 * honours that start at once (the tap activated the page); one still pending this long is not
 * coming, and the first touch prepares the output instead.
 */
export const TAP_START_LIMIT_MS = 3000;

/** The input name auto play holds pads with, apart from the player's pointers, keys and launchpad. */
export const AUTO_PLAY_INPUT = 'autoplay';

interface Press { key: string; node: AudioBufferSourceNode; infinite: boolean }
interface PendingChainChange {
  chain: number;
  remaining: number;
  dueAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * A finger or pen going down. Android Chrome and Safari start audio that never ran only as it lifts,
 * and the lift asks then (its touchend, or a first touch on the pads itself), so a request here only
 * comes first. Audio that ran resumes as the finger goes down, as before.
 */
export function fingerGoingDown(event: Event): boolean {
  return event.type === 'pointerdown' && 'pointerType' in event && (event as PointerEvent).pointerType !== 'mouse';
}

export class SoundEngine {
  private audioContext: AudioContext;
  private gainNode: GainNode;
  private bufferCache = new Map<string, AudioBuffer>();
  private activeNodes = new Map<string, AudioBufferSourceNode>();
  // Each press (a pad and the input holding it) owns the source selected at down time,
  // independently of the current chain and the (already advanced) sound sequence.
  // Pad "x-y" → input → presses, including earlier chains awaiting that input's release.
  private heldPresses = new Map<string, Map<string, Press[]>>();
  private chainValue: () => number;
  private setChain: (c: number) => void;
  private unipack: UniPackData;
  private loaded = false;
  private destroyed = false;
  private onLoadProgress?: (loaded: number, total: number) => void;
  private pendingChainChanges = new Set<PendingChainChange>();
  private chainChangesSuspended = false;
  private suspensionRevision = 0;
  private visibilitySuspended = false;
  private outputMuted = false;
  private volume = 1;
  onInterrupted: (() => void) | null = null;
  private pendingSuspensions = 0;
  private pendingResumptions = 0;
  private gestureResume: ((event: Event) => void) | null = null;
  /** A start the player asked for prepares the audio itself meanwhile; presses do not ask again. */
  holdGestureResume = false;
  private ran = false;
  /** Until when a press may play while the start a Firefox tap asked for is pending (`Date.now()`). */
  private tapStartUntil = 0;

  constructor(
    unipack: UniPackData,
    chainValue: () => number,
    setChain: (c: number) => void,
    onLoadProgress?: (loaded: number, total: number) => void,
  ) {
    this.unipack = unipack;
    this.chainValue = chainValue;
    this.setChain = setChain;
    this.onLoadProgress = onLoadProgress;

    const { context, ready, started, tapStarts } = takeAudioContext();
    this.audioContext = context;
    // A context the opening tap started has run, even while it is parked.
    this.ran = started || context.state === 'running';
    this.audioContext.onstatechange = () => {
      this.noteRunning();
      if (!this.visibilitySuspended && this.pendingSuspensions === 0 && this.pendingResumptions === 0 && this.audioContext.state !== 'running' && this.audioContext.state !== 'closed') {
        this.onInterrupted?.();
      }
    };
    this.gainNode = this.audioContext.createGain();
    this.gainNode.connect(this.audioContext.destination);

    // Without a context prepared by the opening tap, this one is created after several awaits (file
    // read, zip parse), outside the user-gesture window, so Safari and autoplay-policy Chrome start
    // it suspended. Resume on the next gesture until it is running.
    const start = () => (typeof document !== 'undefined' && document.hidden
      ? this.setSuspended(true) : this.resume());
    const starting = (ready ? this.afterParking(ready, start) : start()).catch(() => {});
    if (tapStarts) {
      this.tapStartUntil = Date.now() + TAP_START_LIMIT_MS;
      void starting.then(() => { this.tapStartUntil = 0; });
    }
    if (typeof document !== 'undefined') {
      const resumeOnGesture = (event: Event) => {
        if (this.visibilitySuspended || this.holdGestureResume || (fingerGoingDown(event) && !this.hasRun)) return;
        if (this.audioContext.state === 'running' || this.audioContext.state === 'closed') {
          this.removeGestureResume();
          return;
        }
        void this.resume().then(() => {
          if (this.audioContext.state === 'running') this.removeGestureResume();
        }).catch(() => {});
      };
      this.gestureResume = resumeOnGesture;
      for (const type of ['pointerdown', 'touchend', 'keydown'] as const) {
        document.addEventListener(type, resumeOnGesture, { capture: true, passive: true });
      }
    }
  }

  /** A prepared context's parking suspension is ours, not an interruption, even when its state
   *  change is delivered after the resume below has begun. */
  private async afterParking(parking: Promise<void>, start: () => Promise<void>): Promise<void> {
    this.pendingResumptions++;
    try {
      await parking;
      if (!this.destroyed) await start();
    } finally {
      this.pendingResumptions--;
    }
  }

  private removeGestureResume(): void {
    if (!this.gestureResume || typeof document === 'undefined') return;
    for (const type of ['pointerdown', 'touchend', 'keydown'] as const) {
      document.removeEventListener(type, this.gestureResume, { capture: true });
    }
    this.gestureResume = null;
  }

  setVolume(level: number, maxLevel: number = 7): void {
    this.volume = maxLevel > 0 ? level / maxLevel : 1;
    this.applyOutputVolume();
  }

  getVolume(maxLevel: number = 7): number {
    return Math.round(this.volume * maxLevel);
  }

  private applyOutputVolume(): void {
    this.gainNode.gain.value = this.outputMuted ? 0 : this.volume;
  }

  /**
   * Admits the pack's sound files under the shared limits, then decodes only the admitted ones. The
   * whole selection is made before any decoding, so a file that fails to decode keeps its reservation
   * and never lets a later file in. This consumes the pack's encoded sound buffers: excluded files are discarded before decoding,
   * and admitted files are discarded when their decode settles. A buffer listed under more than one file is not discarded.
   */
  async load(inspector: AudioInspector = INLINE_AUDIO_INSPECTOR): Promise<SoundLoadReport> {
    if (this.loaded || this.destroyed) return EMPTY_SOUND_LOAD_REPORT;

    const { soundTable, soundFiles, info } = this.unipack;
    // Parsed files own independent buffers; a buffer listed twice is left readable for its other file.
    const seen = new Set<ArrayBuffer>();
    const sharedBuffers = new Set<ArrayBuffer>();
    for (const bytes of soundFiles.values()) {
      if (seen.has(bytes)) sharedBuffers.add(bytes);
      seen.add(bytes);
    }
    seen.clear();
    const vorbisLengths = new Map<string, { frames: bigint; sampleRate: number }>();
    const plan = await selectAudio(
      audioReferences(this.unipack),
      { chains: info.chain, width: info.buttonX, height: info.buttonY },
      async identity => {
        const bytes = soundFiles.get(identity);
        if (!bytes) return { exclusion: 'READ_FAILURE' };
        const result = await inspector.inspect(bytes);
        if (result.exclusion === null && result.facts.format === 'ogg' && result.facts.vorbisEndTrimSafe)
          vorbisLengths.set(identity, result.facts);
        return result;
      },
    );
    // Worker copies are no longer needed; do not keep them alive during native decoding.
    inspector.close?.();
    if (this.destroyed) { soundFiles.clear(); return EMPTY_SOUND_LOAD_REPORT; }
    const order = new Map(plan.files.map(({ identity }, index) => [identity, index]));
    const failures: SoundFailure[] = [];
    const admitted: AudioSelection[] = [];
    for (const file of plan.files) {
      const { identity, exclusion } = file;
      if (exclusion === null) admitted.push(file);
      else failures.push({ file: identity, reason: exclusionReason(exclusion), exclusion });
    }

    const discardSound = (file: string, bytes = soundFiles.get(file)) => {
      soundFiles.delete(file);
      if (bytes && !sharedBuffers.has(bytes)) releaseArrayBuffer(bytes);
    };
    const selected = new Set(admitted.map(({ identity }) => identity));
    for (const file of soundFiles.keys()) {
      if (!selected.has(file)) discardSound(file);
    }

    const total = plan.files.length;
    let settled = failures.length;
    for (let i = 0; i < admitted.length;) {
      if (this.destroyed) { soundFiles.clear(); return EMPTY_SOUND_LOAD_REPORT; }
      let end = i;
      let cost = BigInt(0);
      while (end < admitted.length && end - i < DECODE_BATCH_SIZE) {
        const nextCost = admitted[end].cost;
        // A file larger than the batch budget still runs, by itself, and always advances the loop.
        if (end > i && cost + nextCost > DECODE_BATCH_COST) break;
        cost += nextCost;
        end++;
      }
      await Promise.all(
        admitted.slice(i, end).map(async ({ identity: file }) => {
          // destroy() clears the map while a native decode can still be pending.
          const bytes = soundFiles.get(file);
          let reason;
          try { reason = await this.decode(file, bytes, vorbisLengths.get(file)); }
          finally { discardSound(file, bytes); }
          if (reason) failures.push({ file, reason, exclusion: null });
          settled++;
          if (!this.destroyed) this.onLoadProgress?.(settled, total);
        }),
      );
      i = end;
    }
    soundFiles.clear();
    if (this.destroyed) return EMPTY_SOUND_LOAD_REPORT;

    for (let c = 0; c < info.chain; c++) {
      for (let x = 0; x < info.buttonX; x++) {
        for (let y = 0; y < info.buttonY; y++) {
          for (const sound of soundTable[c][x][y] ?? []) {
            sound.audioBuffer = this.bufferCache.get(sound.file) ?? null;
          }
        }
      }
    }

    this.loaded = true;
    failures.sort((a, b) => order.get(a.file)! - order.get(b.file)!);
    return {
      usedFiles: total,
      loadedFiles: this.bufferCache.size,
      failures,
      reservedCost: plan.reservedCost,
    };
  }

  /** Pass the original bytes; WebKit may copy them internally. The caller discards them on settlement. */
  private async decode(file: string, bytes: ArrayBuffer | undefined,
    vorbis?: { frames: bigint; sampleRate: number }): Promise<'decode' | 'memory' | null> {
    try {
      let buffer = await this.audioContext.decodeAudioData(bytes!);
      if (vorbis && !this.destroyed) {
        // Native decoders can keep padding beyond the final Vorbis granule. Convert the
        // inspected length to the output rate, rounding up to keep a partial output frame.
        const rate = BigInt(vorbis.sampleRate);
        const frames = Number((vorbis.frames * BigInt(buffer.sampleRate) + rate - BigInt(1)) / rate);
        if (frames > 0 && buffer.length > frames) {
          try {
            const trimmed = this.audioContext.createBuffer(buffer.numberOfChannels, frames, buffer.sampleRate);
            for (let channel = 0; channel < buffer.numberOfChannels; channel++)
              trimmed.copyToChannel(buffer.getChannelData(channel).subarray(0, frames), channel);
            buffer = trimmed;
          } catch (error) {
            // Keep playable native output if the optional padding copy cannot fit.
            if (!isMemoryFailure(error)) throw error;
          }
        }
      }
      if (!this.destroyed) this.bufferCache.set(file, buffer);
      return null;
    } catch (error) {
      console.warn(`Failed to decode audio: ${file}`, error);
      return isMemoryFailure(error) ? 'memory' : 'decode';
    }
  }

  async resume(): Promise<void> {
    if (!this.visibilitySuspended && this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
      this.noteRunning();
    }
  }

  /**
   * The output has run since this pack opened. Browsers resume such a context later without a new
   * gesture (after a hidden page or lost focus); one that never ran waits for the player's tap.
   */
  get hasRun(): boolean {
    this.noteRunning();
    return this.ran;
  }

  /**
   * A tap opened this pack and the first resume it asked for has not settled yet (Firefox, whose
   * opening tap lets the pack start its own context): the output is about to run without another
   * tap, so a press meanwhile plays as the output starts rather than being held to prepare it. A
   * start that settles without running, or is still pending after `TAP_START_LIMIT_MS`, leaves the
   * output to the player's next tap.
   */
  get startingFromTap(): boolean {
    return this.tapStartUntil !== 0 && Date.now() < this.tapStartUntil;
  }

  private noteRunning(): void {
    if (this.audioContext.state === 'running') this.ran = true;
  }

  /** Freeze existing sources and scheduled sample ends on the audio device's own clock. */
  async setSuspended(suspended: boolean): Promise<void> {
    // A ready connection needs no native permission round trip. Keep pending or muted transitions
    // on the acknowledged path below, including a resume requested before suspension completes.
    if (!suspended && !this.visibilitySuspended && !this.outputMuted && this.audioContext.state === 'running') return;
    this.noteRunning();
    this.visibilitySuspended = suspended;
    const revision = ++this.suspensionRevision;
    if (this.audioContext.state === 'closed') return;
    if (suspended) {
      // Native suspension is asynchronous. Silence output before waiting for its acknowledgement.
      this.outputMuted = true;
      this.applyOutputVolume();
      if (!this.chainChangesSuspended) {
        this.chainChangesSuspended = true;
        const now = performance.now();
        for (const change of this.pendingChainChanges) {
          if (change.timer !== null) clearTimeout(change.timer);
          change.timer = null;
          change.remaining = Math.max(0, change.dueAt - now);
        }
      }
      this.pendingSuspensions++;
      try { await this.audioContext.suspend(); }
      finally { this.pendingSuspensions--; }
    } else {
      // Always enqueue resume, even if an earlier suspend has not changed state yet.
      this.pendingResumptions++;
      try { await this.audioContext.resume(); }
      finally { this.pendingResumptions--; }
      this.noteRunning();
      if (revision !== this.suspensionRevision || this.audioContext.state !== 'running') return;
      this.outputMuted = false;
      this.applyOutputVolume();
      if (this.chainChangesSuspended) {
        this.chainChangesSuspended = false;
        for (const change of this.pendingChainChanges) this.scheduleChainChange(change);
      }
    }
  }

  private stopKey(chain: number, x: number, y: number): string {
    return `${chain}-${x}-${y}`;
  }

  private padPresses(x: number, y: number): Map<string, Press[]> {
    const padKey = `${x}-${y}`;
    let presses = this.heldPresses.get(padKey);
    if (!presses) {
      presses = new Map();
      this.heldPresses.set(padKey, presses);
    }
    return presses;
  }

  /**
   * `input` names what holds the pad (a pointer, a key); two inputs on one pad are two presses, so a
   * release stops the endless sound its own press started even after the chain changed in between.
   */
  soundOn(x: number, y: number, input = ''): void {
    const chain = this.chainValue();
    const key = this.stopKey(chain, x, y);
    const presses = this.padPresses(x, y);
    // Keep earlier chains reachable by this input's eventual release.

    // Stop currently playing sound for this pad
    const existing = this.activeNodes.get(key);
    if (existing) {
      try { existing.stop(); } catch { /* already stopped */ }
      this.activeNodes.delete(key);
    }

    const sound = this.soundGet(chain, x, y);
    if (!sound) return;
    // A sound that could not be decoded is silent, but the pad still moves on to its next sound and
    // follows its wormhole, so the rest of the pad's sequence plays as written.
    this.soundPush(chain, x, y);
    if (sound.wormhole !== NO_WORMHOLE && input !== AUTO_PLAY_INPUT) {
      const change: PendingChainChange = { chain: sound.wormhole, remaining: 100, dueAt: 0, timer: null };
      this.pendingChainChanges.add(change);
      if (!this.chainChangesSuspended) this.scheduleChainChange(change);
    }
    if (!sound.audioBuffer) return;

    const source = this.audioContext.createBufferSource();
    source.buffer = sound.audioBuffer;
    source.connect(this.gainNode);

    if (sound.loop === -1 || sound.loop > 0) source.loop = true;

    source.start(0);
    if (sound.loop > 0) {
      const stopTime = this.audioContext.currentTime + sound.audioBuffer.duration * (sound.loop + 1);
      source.stop(stopTime);
    }
    this.activeNodes.set(key, source);
    const press: Press = { key, node: source, infinite: sound.loop === -1 };
    presses.set(input, [...(presses.get(input) ?? []), press]);
    source.onended = () => this.forgetNode(presses, input, press);
  }

  /** Without `input`, every press of the pad is released. */
  soundOff(x: number, y: number, input?: string): void {
    const presses = this.padPresses(x, y);
    const released = input === undefined ? Array.from(presses.values()).flat() : (presses.get(input) ?? []);
    if (input === undefined) presses.clear();
    else presses.delete(input);
    for (const press of released) {
      if (!press?.infinite || this.activeNodes.get(press.key) !== press.node) continue;
      try { press.node.stop(); } catch { /* already stopped */ }
      this.activeNodes.delete(press.key);
    }
  }

  /** onended of an older node must not drop the newer node registered under the same key;
   *  it left an infinite-loop sample with nothing that could stop it. */
  private forgetNode(presses: Map<string, Press[]>, input: string, press: Press): void {
    if (this.activeNodes.get(press.key) === press.node) this.activeNodes.delete(press.key);
    const remaining = presses.get(input)?.filter(held => held !== press);
    if (remaining?.length) presses.set(input, remaining);
    else presses.delete(input);
  }

  /** Whether the pad's next press in the current chain plays a decoded sound; a press plays the first of its sounds. */
  nextSoundReady(x: number, y: number): boolean {
    return Boolean(this.soundGet(this.chainValue(), x, y)?.audioBuffer);
  }

  private soundGet(c: number, x: number, y: number): Sound | null {
    const sounds = this.unipack.soundTable[c]?.[x]?.[y];
    if (!sounds || sounds.length === 0) return null;
    return sounds[0];
  }

  private soundPush(c: number, x: number, y: number): void {
    const sounds = this.unipack.soundTable[c]?.[x]?.[y];
    if (!sounds || sounds.length <= 1) return;
    const first = sounds.shift()!;
    sounds.push(first);
  }

  soundGetForAutoPlay(c: number, x: number, y: number, num: number): Sound | null {
    return soundByNum(this.unipack.soundTable[c]?.[x]?.[y], num);
  }

  soundPushToNum(c: number, x: number, y: number, num: number): void {
    const sounds = this.unipack.soundTable[c]?.[x]?.[y];
    if (!sounds || sounds.length === 0) return;
    const targetNum = num % sounds.length;
    for (let i = 0; i < sounds.length; i++) {
      if (sounds[0].num === targetNum) break;
      const first = sounds.shift()!;
      sounds.push(first);
    }
  }

  private scheduleChainChange(change: PendingChainChange): void {
    change.dueAt = performance.now() + change.remaining;
    change.timer = setTimeout(() => {
      if (!this.pendingChainChanges.delete(change)) return;
      this.setChain(change.chain);
    }, change.remaining);
  }

  cancelPendingChainChanges(): void {
    for (const change of this.pendingChainChanges) {
      if (change.timer !== null) clearTimeout(change.timer);
    }
    this.pendingChainChanges.clear();
  }

  /** An interruption ends every source, including finite sounds that a pad release leaves playing. */
  stopAll(): void {
    this.cancelPendingChainChanges();
    this.activeNodes.forEach(node => {
      try { node.stop(); } catch { /* already stopped */ }
    });
    this.activeNodes.clear();
    this.heldPresses.clear();
  }

  destroy(): void {
    this.destroyed = true;
    this.bufferCache.clear();
    this.unipack.soundFiles.clear();
    this.suspensionRevision++;
    this.onInterrupted = null;
    this.audioContext.onstatechange = null;
    this.cancelPendingChainChanges();
    this.removeGestureResume();
    this.activeNodes.forEach((node) => {
      try { node.stop(); } catch { /* already stopped */ }
    });
    this.activeNodes.clear();
    this.heldPresses.clear();
    this.audioContext.close();
  }

  get context(): AudioContext {
    return this.audioContext;
  }
}
