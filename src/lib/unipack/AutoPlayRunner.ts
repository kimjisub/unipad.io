import type { PlaybackTicker } from './PlaybackTicker';
import { AutoPlay, UniPackData } from './types';

export interface AutoPlayListener {
  onStart(): void;
  onPadTouchOn(x: number, y: number, pressedAt: number): void;
  onPadTouchOff(x: number, y: number, releasedAt: number): void;
  onChainChange(c: number): void;
  onGuidePadOn(x: number, y: number, targetWallTimeMs: number): void;
  onGuidePadOff(x: number, y: number): void;
  onGuideLedUpdate(x: number, y: number, velocity: number): void;
  onGuideChainOn(c: number): void;
  onRemoveGuide(): void;
  onProgressUpdate(progress: number): void;
  onEnd(): void;
}

interface GuideEvent {
  index: number;
  timeMs: number;
  x: number;
  y: number;
  chain: number;
}

const LOOP_INTERVAL_MS = 1;
const GUIDE_LOOKAHEAD_MS = 800;
const GUIDE_LED_UPDATE_INTERVAL_MS = 50;
const GUIDE_VELOCITIES = [1, 2, 3, 21];

export class AutoPlayRunner {
  private unipack: UniPackData;
  private listener: AutoPlayListener;
  private chainValue: () => number;
  private soundPushToNum: (c: number, x: number, y: number, num: number) => void;
  private ledPushToNum: (c: number, x: number, y: number, num: number) => void;

  private playing = true;
  private pausedAt: number | null = null;

  get playmode(): boolean { return this.playing; }
  set playmode(playing: boolean) {
    if (this.playing === playing) return;
    const now = this.suspendedAt ?? performance.now();
    if (!playing) {
      // Settle the timed chain wait before step practice can clear its state.
      this.settleChainWait(now);
      this.pausedAt = now;
      this.beforeStartPlaying = true;
    } else if (this.pausedAt !== null) {
      const pausedMs = now - this.pausedAt;
      this.startTime += pausedMs;
      if (this.waitStartTime !== null) this.waitStartTime += pausedMs;
      this.activeGuides.forEach((target, key) => this.activeGuides.set(key, target + pausedMs));
      this.pausedAt = null;
      this.beforeStartPlaying = true;
    }
    this.playing = playing;
  }
  beforeStartPlaying = true;
  practiceGuide = false;
  stepMode = false;
  progress = 0;

  private rafId: number | null = null;
  active = false;

  private guideTimelineSource: AutoPlay | null | undefined;
  private guideTimelineCache: GuideEvent[] = [];
  private guideIndex = 0;
  private waitingForChain = -1;
  private chainGuidePending = false;
  // Step scans have no song clock to freeze; only timed guides start a wait clock.
  private waitStartTime: number | null = null;
  // Song time at which a note on another chain enters the lookahead, kept while cues of this chain
  // are still shown. Choosing that chain resumes the song here, so the note keeps its usual lead.
  // It comes from the note, not the tick, so a late tick or a redraw of the shown cues gives the same value.
  private chainLookaheadSongMs: number | null = null;
  private activeGuides = new Map<number, number>();
  private lastGuideUpdateMs = 0;

  private delayAccum = 0;
  private startTime = 0;
  private suspendedAt: number | null = null;
  // Starting, resuming, seeking and switching modes re-render the play screen before the next tick
  // runs. If the song clock passed the time it restarts from meanwhile, that tick holds it back to
  // that time, so the render time never shortens the gap after the next note. Starting and seeking
  // restart from the next line; resuming restarts from the next note, so a wait the song was already
  // in keeps its written length even when a release or another wait comes first.
  // A numeric restart keeps paused guide time, even when unprocessed notes are already overdue.
  private clockPending: 'nextLine' | 'nextNote' | number | null = null;

  // Step mode state
  private stepPendingPads = new Set<number>();
  private skippedStepLines = new Set<number>();
  private preserveStepPresses = false;
  private restoringStepGuides = false;
  private pressedKeysQueue: { key: number; chain: number }[] = [];
  private stepScanned = false;
  private stepConsumedInput = false;
  private stepStartProgress = 0;
  private stepGroupEnd: number | null = null;
  private stepScanOrigin: number | null = null;
  private stepChainValue = -1;

  constructor(
    unipack: UniPackData,
    listener: AutoPlayListener,
    chainValue: () => number,
    _setChain: (c: number) => void,
    soundPushToNum: (c: number, x: number, y: number, num: number) => void,
    ledPushToNum: (c: number, x: number, y: number, num: number) => void,
    private ticker?: PlaybackTicker,
  ) {
    this.unipack = unipack;
    this.listener = listener;
    this.chainValue = chainValue;
    this.soundPushToNum = soundPushToNum;
    this.ledPushToNum = ledPushToNum;
  }

  /** Timed guides of the current script. Auto-mapping replaces the pack's script in place. */
  private get guideTimeline(): GuideEvent[] {
    const autoPlay = this.unipack.autoPlay;
    if (autoPlay !== this.guideTimelineSource) {
      this.guideTimelineSource = autoPlay;
      this.guideTimelineCache = autoPlay ? this.buildGuideTimeline(autoPlay) : [];
    }
    return this.guideTimelineCache;
  }

  private guideKey(x: number, y: number): number {
    return x * 256 + y;
  }

  private buildGuideTimeline(autoPlay: AutoPlay): GuideEvent[] {
    const events: GuideEvent[] = [];
    let time = 0;
    for (const [index, element] of autoPlay.elements.entries()) {
      if (element.type === 'delay') {
        time += element.delay;
      } else if (element.type === 'on') {
        events.push({ index, timeMs: time, x: element.x, y: element.y, chain: element.currChain });
      }
    }
    return events;
  }

  private schedule(run: () => void): number {
    return this.ticker?.request(run, LOOP_INTERVAL_MS, 0) ?? window.setTimeout(run, LOOP_INTERVAL_MS);
  }

  launch(): void {
    if (this.active) return;
    this.active = true;
    this.setProgress(0);
    this.skippedStepLines.clear();
    this.preserveStepPresses = false;
    this.restoringStepGuides = false;
    this.listener.onStart();

    const autoPlay = this.unipack.autoPlay;
    if (!autoPlay) {
      this.active = false;
      return;
    }

    if (this.practiceGuide) {
      this.guideIndex = 0;
      this.clearChainWait();
      this.activeGuides.clear();
    }

    this.delayAccum = 0;
    this.startTime = performance.now();
    this.pausedAt = this.playmode ? null : this.startTime;
    if (this.suspendedAt !== null) this.suspendedAt = this.startTime;
    this.clockPending = 'nextLine';
    let prevPracticeGuide = this.practiceGuide;

    const loop = (): void => {
      if (!this.active) return;

      if (this.suspendedAt !== null) {
        this.rafId = this.schedule(loop);
        return;
      }

      const currTime = performance.now();

      if (this.playmode && this.clockPending !== null) {
        const restartMs = typeof this.clockPending === 'number' ? this.clockPending
          : this.clockPending === 'nextNote' ? this.nextNoteTimeMs(autoPlay) : this.delayAccum;
        this.clockPending = null;
        const pastDueMs = currTime - this.startTime - restartMs;
        // A normally scheduled first tick already belongs to the requested song clock.
        // Only a late render restarts it; including the normal timer interval adds a millisecond
        // to every trailing wait and disagrees with the written song duration.
        if (pastDueMs > LOOP_INTERVAL_MS) this.shiftClock(pastDueMs);
      }

      // Detect practice mode toggle
      if (this.practiceGuide !== prevPracticeGuide) {
        if (this.practiceGuide) {
          this.clearChainWait();
          this.restartGuideAtProgress();
        } else {
          this.turnOffActiveGuides();
          this.clearChainWait(currTime);
          this.listener.onRemoveGuide();
        }
        prevPracticeGuide = this.practiceGuide;
      }

      if (this.playmode) {
        this.doBeforeStartPlaying();
        if (this.practiceGuide && this.waitingForChain >= 0) {
          if (this.chainValue() === this.waitingForChain) {
            const resumeSongMs = this.chainLookaheadSongMs;
            this.clearChainWait(currTime);
            if (resumeSongMs !== null) this.startTime = currTime - resumeSongMs;
            this.chainGuidePending = true;
            this.listener.onRemoveGuide();
          }
        } else {
          // Guide lookahead
          if (this.practiceGuide) {
            const elapsed = currTime - this.startTime;
            while (this.guideIndex < this.guideTimeline.length) {
              const event = this.guideTimeline[this.guideIndex];
              if (this.skippedStepLines.has(event.index)) {
                this.guideIndex++;
                continue;
              }
              if (event.timeMs <= elapsed + GUIDE_LOOKAHEAD_MS) {
                if (event.chain !== this.chainValue()) {
                  // Finish the notes already shown on this chain before asking for the next one.
                  if (this.activeGuides.size > 0) {
                    this.chainLookaheadSongMs = Math.max(0, event.timeMs - GUIDE_LOOKAHEAD_MS);
                    break;
                  }
                  this.waitingForChain = event.chain;
                  this.waitStartTime = currTime;
                  this.turnOffActiveGuides();
                  this.listener.onRemoveGuide();
                  this.listener.onGuideChainOn(event.chain);
                  break;
                }
                const authoredTarget = this.startTime + event.timeMs;
                // A late tick or chain wait must still show a newly enabled note. This
                // visibility window does not change song time or later note deadlines.
                const overdue = (this.chainGuidePending && authoredTarget < currTime + GUIDE_LED_UPDATE_INTERVAL_MS) || (authoredTarget <= currTime &&
                  (this.restoringStepGuides || currTime - authoredTarget > LOOP_INTERVAL_MS));
                const targetWallTimeMs = overdue
                  ? Math.max(authoredTarget, currTime + GUIDE_LED_UPDATE_INTERVAL_MS) : authoredTarget;
                this.activeGuides.set(this.guideKey(event.x, event.y), targetWallTimeMs);
                this.listener.onGuidePadOn(event.x, event.y, targetWallTimeMs);
                // A chain chosen before the wait shows its note at the written time.
                this.chainLookaheadSongMs = null;
                if (overdue) {
                  this.listener.onGuideLedUpdate(event.x, event.y, GUIDE_VELOCITIES[GUIDE_VELOCITIES.length - 1]);
                }
                this.guideIndex++;
              } else {
                break;
              }
            }

            if (this.waitingForChain < 0) {
              this.restoringStepGuides = false;
              this.chainGuidePending = false;
            }

            // Guide expiration + LED brightness
            if (this.activeGuides.size > 0) {
              const throttle = currTime - this.lastGuideUpdateMs >= GUIDE_LED_UPDATE_INTERVAL_MS;
              const toRemove: number[] = [];
              this.activeGuides.forEach((targetMs, key) => {
                const gx = Math.floor(key / 256);
                const gy = key % 256;
                if (currTime >= targetMs) {
                  toRemove.push(key);
                  this.listener.onGuideLedUpdate(gx, gy, 0);
                  this.listener.onGuidePadOff(gx, gy);
                } else if (throttle) {
                  const remaining = targetMs - currTime;
                  const p = Math.min(1, Math.max(0, 1 - remaining / GUIDE_LOOKAHEAD_MS));
                  const idx = Math.min(GUIDE_VELOCITIES.length - 1, Math.max(0, Math.floor(p * GUIDE_VELOCITIES.length)));
                  this.listener.onGuideLedUpdate(gx, gy, GUIDE_VELOCITIES[idx]);
                }
              });
              for (const key of toRemove) {
                this.activeGuides.delete(key);
              }
              if (throttle) this.lastGuideUpdateMs = currTime;
            }
          }

          while (
            this.suspendedAt === null &&
            this.waitingForChain < 0 &&
            this.delayAccum <= currTime - this.startTime &&
            (!this.practiceGuide || this.guideIndex >= this.guideTimeline.length ||
              this.progress < this.guideTimeline[this.guideIndex].index) &&
            this.progress < autoPlay.elements.length
          ) {
            if (this.skippedStepLines.delete(this.progress)) {
              this.setProgress(this.progress + 1);
              continue;
            }
            const element = autoPlay.elements[this.progress];
            switch (element.type) {
              case 'on':
                if (!this.practiceGuide) {
                  if (this.chainValue() !== element.currChain) {
                    this.listener.onChainChange(element.currChain);
                  }
                  this.soundPushToNum(element.currChain, element.x, element.y, element.num);
                  this.ledPushToNum(element.currChain, element.x, element.y, element.num);
                  this.listener.onPadTouchOn(element.x, element.y, this.startTime + this.delayAccum);
                }
                break;
              case 'off':
                if (!this.practiceGuide) {
                  if (this.chainValue() !== element.currChain) {
                    this.listener.onChainChange(element.currChain);
                  }
                  this.listener.onPadTouchOff(element.x, element.y, this.startTime + this.delayAccum);
                }
                break;
              case 'delay':
                this.delayAccum += element.delay;
                break;
              case 'chain':
                if (!this.practiceGuide) {
                  this.listener.onChainChange(element.c);
                }
                break;
            }
            this.setProgress(this.progress + 1);
          }
        }
      } else {
        if (this.stepMode && this.practiceGuide) {
          // Pausing clears the screen even when a chain wait prevents another scan.
          if (this.waitingForChain >= 0) this.doBeforeStartPlaying();
          this.drainPressedKeys();

          const currentChain = this.chainValue();

          if (currentChain !== this.stepChainValue && this.stepChainValue >= 0) {
            if (this.stepScanned) {
              // Re-scan only unperformed members. A manual wormhole may move the
              // chain while the player is still completing this step group.
              const elements = autoPlay.elements;
              if (this.stepPendingPads.size > 0) this.stepGroupEnd ??= this.progress;
              for (let i = this.stepStartProgress; i < this.progress; i++) {
                const element = elements[i];
                if (element.type !== 'on' && element.type !== 'off') continue;
                if (!this.stepPendingPads.has(this.guideKey(element.x, element.y))) {
                  this.skippedStepLines.add(i);
                }
              }
              // Keep all authored gaps from the group's start, including those before a
              // performed member. Re-anchoring at the first pending pad enlarges the group.
              if (this.stepPendingPads.size > 0) this.setProgress(this.stepStartProgress);
              this.preserveStepPresses = true;
              this.stepPendingPads.clear();
              this.stepScanned = false;
            }
            this.clearChainWait();
          }
          this.stepChainValue = currentChain;

          let needsScan = false;

          if (this.waitingForChain >= 0) {
            if (currentChain === this.waitingForChain) {
              this.clearChainWait();
              needsScan = true;
            }
          } else {
            if (!this.stepScanned || this.stepPendingPads.size === 0) {
              needsScan = true;
            }
          }

          if (needsScan) {
            if (this.stepGroupEnd !== null && this.progress >= this.stepGroupEnd) this.stepGroupEnd = null;
            // Lines skipped for an earlier autoplay pass expire on entering practice. A quick
            // return from timed guidance must still remember performed chord members.
            if (!this.preserveStepPresses) this.skippedStepLines.clear();
            this.listener.onRemoveGuide();
            this.stepScanOrigin ??= this.progress;
            this.stepStartProgress = this.progress;
            this.stepScanNext(autoPlay);
            this.stepScanned = this.stepPendingPads.size > 0 || this.waitingForChain >= 0;
          }
        }

      }

      const awaitsLastStep = this.stepMode && this.practiceGuide && !this.playmode &&
        (this.stepPendingPads.size > 0 || this.waitingForChain >= 0);
      const stepping = this.stepMode && this.practiceGuide && !this.playmode;
      const awaitsFinalDelay = !(stepping && this.stepConsumedInput) && this.delayAccum > (this.pausedAt ?? currTime) - this.startTime;
      const awaitsGuide = this.playmode && this.practiceGuide && this.activeGuides.size > 0;
      if (this.suspendedAt !== null || this.progress < autoPlay.elements.length || awaitsLastStep || awaitsFinalDelay || awaitsGuide) {
        this.rafId = this.schedule(loop);
      } else {
        this.active = false;
        this.rafId = null;
        this.listener.onEnd();
      }
    };

    // Timers preserve sub-frame note timing; visibility suspension freezes the song clock.
    this.rafId = this.schedule(loop);
  }

  stop(): void {
    this.active = false;
    if (this.rafId !== null) {
      if (this.ticker) this.ticker.cancel(this.rafId);
      else window.clearTimeout(this.rafId);
      this.rafId = null;
    }
    this.activeGuides.clear();
    this.skippedStepLines.clear();
    this.restoringStepGuides = false;
    this.resetStepState();
  }

  /** Remove old guide output while preserving the next unprocessed command and practice group. */
  clearGuideOutput(): void {
    this.activeGuides.clear();
    this.guideIndex = this.guideIndexAtProgress();
    this.listener.onRemoveGuide();
  }

  restoreGuideOutput(): void {
    if (this.waitingForChain >= 0) this.listener.onGuideChainOn(this.waitingForChain);
    if (!this.stepMode) return;
    for (const key of this.stepPendingPads) {
      this.listener.onGuidePadOn(Math.floor(key / 256), key % 256, 0);
      this.listener.onGuideLedUpdate(Math.floor(key / 256), key % 256, GUIDE_VELOCITIES[GUIDE_VELOCITIES.length - 1]);
    }
  }

  /** Visibility is independent of playmode. Include samples rendered during native suspension
   *  without undoing a user's pause. A shared wallTimeMs keeps delayed callbacks on one boundary. */
  setSuspended(suspended: boolean, elapsedAudioMs = 0, wallTimeMs?: number): void {
    if (suspended) {
      this.suspendedAt ??= wallTimeMs ?? performance.now();
    } else if (this.suspendedAt !== null) {
      const hiddenMs = (wallTimeMs ?? performance.now()) - this.suspendedAt - elapsedAudioMs;
      this.suspendedAt = null;
      if (this.pausedAt !== null) this.pausedAt += hiddenMs;
      this.shiftClock(hiddenMs);
    }
  }

  /** Song time of the first note at or after the current position that autoplay will sound: the lines
   *  before it only release pads, change chains, wait or belong to pads pressed in step practice. */
  private nextNoteTimeMs(autoPlay: AutoPlay): number {
    let timeMs = this.delayAccum;
    for (let i = this.progress; i < autoPlay.elements.length; i++) {
      const element = autoPlay.elements[i];
      if (element.type === 'on' && !this.skippedStepLines.has(i)) break;
      if (element.type === 'delay') timeMs += element.delay;
    }
    return timeMs;
  }

  /** Moves the song and every wall-clock time derived from it later, shown guides included. A pending
   *  play or pause redraw clears the screen and draws every shown guide at its moved time itself. */
  private shiftClock(ms: number): void {
    this.startTime += ms;
    if (this.waitStartTime !== null) this.waitStartTime += ms;
    this.lastGuideUpdateMs += ms;
    this.activeGuides.forEach((targetMs, key) => {
      const target = targetMs + ms;
      this.activeGuides.set(key, target);
      if (this.playmode && this.practiceGuide && !this.beforeStartPlaying) {
        this.listener.onGuidePadOn(Math.floor(key / 256), key % 256, target);
      }
    });
  }

  private settleChainWait(now = this.pausedAt ?? this.suspendedAt ?? performance.now()): void {
    if (this.waitStartTime !== null) this.shiftClock(now - this.waitStartTime);
  }

  /** Settle a timed gate before any mode, chain or position change can discard it. */
  private clearChainWait(now?: number): void {
    this.chainGuidePending = false;
    this.chainLookaheadSongMs = null;
    this.settleChainWait(now);
    this.waitingForChain = -1;
    this.waitStartTime = null;
  }

  /** Both play controls and mode controls use the same step-exit and clock rules. */
  play(practiceGuide = this.practiceGuide): void {
    this.practiceGuide = practiceGuide;
    if (!practiceGuide) this.preserveStepPresses = false;
    const restoringStepGuide = practiceGuide && this.stepMode && this.stepScanOrigin !== null;
    const scannedPads = this.leaveStepPractice();
    // A step scan without pads has not advanced song time. In particular, leaving
    // paused practice for autoplay must preserve the remainder of the current delay.
    if (scannedPads && !restoringStepGuide) this.resyncToProgress();
    if (!this.playmode && !restoringStepGuide) this.clockPending ??= 'nextNote';
    this.playmode = true;
    this.beforeStartPlaying = true;
  }

  pause(): void {
    this.playmode = false;
  }

  get isPlaying(): boolean {
    return this.playmode;
  }

  resyncToProgress(): void {
    const autoPlay = this.unipack.autoPlay;
    if (!autoPlay) return;

    this.clearChainWait();
    let songTimeMs = 0;
    for (let i = 0; i < this.progress; i++) {
      const el = autoPlay.elements[i];
      if (el.type === 'delay') songTimeMs += el.delay;
    }

    const now = this.suspendedAt ?? performance.now();
    this.startTime = now - songTimeMs;
    if (this.pausedAt !== null) this.pausedAt = now;
    this.delayAccum = songTimeMs;
    this.clockPending = 'nextLine';

    if (this.practiceGuide) this.restartGuideAtProgress();
  }

  /** Timed guides continue from the first note at or after the current position. */
  private guideIndexAtProgress(): number {
    const idx = this.guideTimeline.findIndex((e) => e.index >= this.progress);
    return idx < 0 ? this.guideTimeline.length : idx;
  }

  private restartGuideAtProgress(): void {
    this.guideIndex = this.guideIndexAtProgress();
    this.turnOffActiveGuides();
    this.listener.onRemoveGuide();
  }

  private turnOffActiveGuides(): void {
    this.activeGuides.forEach((_val, key) => {
      this.listener.onGuideLedUpdate(Math.floor(key / 256), key % 256, 0);
    });
    this.activeGuides.clear();
  }

  progressOffset(offset: number): void {
    const autoPlay = this.unipack.autoPlay;
    const max = autoPlay ? autoPlay.elements.length : 0;
    this.skippedStepLines.clear();
    this.restoringStepGuides = false;
    this.preserveStepPresses = false;
    const target = this.progress + offset;
    this.setProgress(Math.max(0, Math.min(max, target)));
    this.resyncToProgress();
    if (this.stepMode) {
      this.resetStepState();
      this.listener.onRemoveGuide();
    }
  }

  /** Every progress write notifies: the seek bar froze during step practice because
   *  stepScanNext advanced the field directly. */
  private setProgress(value: number): void {
    this.progress = value;
    this.listener.onProgressUpdate(this.progress);
  }

  /** Only consumed pad lines advance step practice past the paused note. A scan can
   *  instead stop at a chain choice, after consuming only delays and chain lines.
   *  Include earlier completed groups, but exclude pads rewound by a chain change. */
  get hasScannedStepPads(): boolean {
    return this.stepRangeHasPads(this.stepScanOrigin);
  }

  private stepRangeHasPads(start: number | null): boolean {
    const elements = this.unipack.autoPlay?.elements;
    if (!elements || start === null) return false;
    for (let i = start; i < this.progress; i++) {
      if (elements[i].type === 'on') return true;
    }
    return false;
  }

  /** Both timed modes owe unpressed members of the shown group. Earlier completed
   *  groups and pressed members stay consumed; guide playback also preserves the song clock. */
  leaveStepPractice(): boolean {
    this.drainPressedKeys();
    const scannedPads = this.hasScannedStepPads;
    const skippedLines = new Set(this.skippedStepLines);
    let pendingStart: number | null = null;
    const elements = this.unipack.autoPlay?.elements;
    if (this.stepPendingPads.size > 0 && elements) {
      for (let i = this.stepStartProgress; i < this.progress; i++) {
        const element = elements[i];
        if (element.type !== 'on' && element.type !== 'off') continue;
        if (this.stepPendingPads.has(this.guideKey(element.x, element.y))) {
          if (element.type === 'on') pendingStart ??= i;
        } else if (pendingStart !== null) {
          skippedLines.add(i);
        }
      }
    }
    if (this.practiceGuide && this.stepScanOrigin !== null && elements) {
      let songTimeMs = 0;
      let lastPressedTimeMs: number | null = null;
      for (let i = 0; i < Math.max(this.progress, this.stepGroupEnd ?? 0); i++) {
        const element = elements[i];
        if (element.type === 'delay') songTimeMs += element.delay;
        if (this.stepConsumedInput && i >= this.stepScanOrigin && element.type === 'on' &&
          (this.skippedStepLines.has(i) || (i < this.progress &&
            (i < this.stepStartProgress || !this.stepPendingPads.has(this.guideKey(element.x, element.y)))))) {
          lastPressedTimeMs = songTimeMs;
        }
      }
      const restoredProgress = pendingStart ?? (this.stepRangeHasPads(this.stepStartProgress)
        ? this.progress : this.stepStartProgress);
      this.setProgress(restoredProgress);
      this.skippedStepLines = skippedLines;
      this.preserveStepPresses = true;
      this.restoringStepGuides = true;
      this.delayAccum = elements.slice(0, restoredProgress).reduce((time, element) =>
        time + (element.type === 'delay' ? element.delay : 0), 0);
      if (lastPressedTimeMs !== null) {
        // A performed step anchors the next written gap to resume. Merely offering a step
        // must instead keep the frozen song time, including an already-overdue note.
        const now = this.suspendedAt ?? performance.now();
        this.startTime = now - lastPressedTimeMs;
        this.pausedAt = now;
      }
      this.clearChainWait();
      // With no remaining guide, the trailing wait keeps counting from resume normally.
      this.clockPending = this.guideIndexAtProgress() < this.guideTimeline.length
        ? (this.pausedAt ?? this.suspendedAt ?? performance.now()) - this.startTime : null;
      this.stepMode = false;
      this.clearStepScan();
      this.restartGuideAtProgress();
      return scannedPads;
    } else if (pendingStart !== null) {
      this.skippedStepLines = skippedLines;
      this.setProgress(pendingStart);
    } else if (this.stepScanOrigin !== null) {
      const lastScanHasPads = this.stepRangeHasPads(this.stepStartProgress);
      if (!scannedPads) this.setProgress(this.stepScanOrigin);
      else if (!lastScanHasPads) this.setProgress(this.stepStartProgress);
    }
    // A timed chain prompt has a valid wait clock. Keep it until the chain is chosen,
    // including time spent rendering before the first resumed tick. Step scans instead
    // need a fresh guide and clock at their restored position.
    const preserveTimedChain = this.practiceGuide && this.stepScanOrigin === null;
    this.stepMode = false;
    this.clearStepScan();
    if (!preserveTimedChain) this.clearChainWait();
    return scannedPads;
  }

  resetStepState(): void {
    this.clearStepScan();
    this.clearChainWait();
  }

  private clearStepScan(): void {
    this.pressedKeysQueue.length = 0;
    this.stepPendingPads.clear();
    this.stepScanned = false;
    this.stepConsumedInput = false;
    this.stepStartProgress = 0;
    this.stepGroupEnd = null;
    this.stepScanOrigin = null;
    this.stepChainValue = -1;
  }

  stepPadPressed(x: number, y: number): void {
    this.pressedKeysQueue.push({ key: this.guideKey(x, y), chain: this.chainValue() });
  }

  private drainPressedKeys(): void {
    const keys = this.pressedKeysQueue.splice(0);
    const removedKeys: number[] = [];
    for (const { key, chain } of keys) {
      if (chain === this.stepChainValue && this.stepPendingPads.delete(key)) {
        removedKeys.push(key);
      }
    }
    if (removedKeys.length > 0) this.stepConsumedInput = true;
    for (const key of removedKeys) {
      this.listener.onGuideLedUpdate(Math.floor(key / 256), key % 256, 0);
      this.listener.onGuidePadOff(Math.floor(key / 256), key % 256);
    }
  }

  private static readonly STEP_GROUP_THRESHOLD_MS = 50;

  private stepScanNext(autoPlay: AutoPlay): void {
    const newPending = new Set<number>();
    let totalDelayMs = 0;

    scanLoop: while (this.progress < (this.stepGroupEnd ?? autoPlay.elements.length)) {
      if (this.preserveStepPresses && this.skippedStepLines.has(this.progress)) {
        this.setProgress(this.progress + 1);
        continue;
      }
      const element = autoPlay.elements[this.progress];
      switch (element.type) {
        case 'on': {
          if (this.chainValue() !== element.currChain) {
            if (newPending.size === 0) {
              this.waitingForChain = element.currChain;
              this.listener.onGuideChainOn(element.currChain);
            }
            break scanLoop;
          }
          const key = this.guideKey(element.x, element.y);
          newPending.add(key);
          this.listener.onGuidePadOn(element.x, element.y, 0);
          this.listener.onGuideLedUpdate(element.x, element.y, GUIDE_VELOCITIES[GUIDE_VELOCITIES.length - 1]);
          this.setProgress(this.progress + 1);
          break;
        }
        case 'off':
          this.setProgress(this.progress + 1);
          break;
        case 'delay':
          totalDelayMs += element.delay;
          if (newPending.size > 0 && totalDelayMs >= AutoPlayRunner.STEP_GROUP_THRESHOLD_MS) {
            break scanLoop;
          }
          this.setProgress(this.progress + 1);
          break;
        case 'chain':
          this.setProgress(this.progress + 1);
          break;
      }
    }

    this.stepPendingPads = newPending;
  }

  private doBeforeStartPlaying(): void {
    if (this.beforeStartPlaying) {
      this.beforeStartPlaying = false;
      this.listener.onRemoveGuide();
      // Play and pause controls clear the screen, including a chain gate that skips lookahead.
      if (this.practiceGuide) {
        if (this.waitingForChain >= 0 && this.chainValue() !== this.waitingForChain) {
          this.listener.onGuideChainOn(this.waitingForChain);
        }
        if (this.playmode) {
          this.activeGuides.forEach((target, key) => {
            this.listener.onGuidePadOn(Math.floor(key / 256), key % 256, target);
          });
        }
      }
    }
  }
}
