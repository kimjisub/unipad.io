'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  parseUniPack,
  SoundEngine,
  AUTO_PLAY_INPUT,
  fingerGoingDown,
  LedRunner,
  AutoPlayRunner,
  ChannelManager,
  Channel,
  MidiConnection,
  Recorder,
  getPadForKeyCode,
  getChainKey,
  argbToRgba,
  loadThemeFromZip,
  getDefaultTheme,
  releaseThemeUrls,
  getSettings,
  setSetting,
} from '@/lib/unipack';
import { PlaybackTicker } from '@/lib/unipack/PlaybackTicker';
import { autoPlayMap } from '@/lib/unipack/AutoPlayMapper';
import { saveChainOrigins } from '@/lib/unipack/autoPlayChainOrigin';
import { readLegacyAutoPlaySnapshot } from '@/lib/unipack/parser';
import { refreshOriginalAutoPlay, restoreOriginalChainOrigins } from '@/lib/unipack/storedAutoPlay';
import { changeChain, ledPushToNum } from '@/lib/unipack/chainChange';
import { PlayerHolds } from '@/lib/unipack/PlayerHolds';
import { LOGO_FUNCTION_KEY, type MidiConnectResult } from '@/lib/unipack/MidiConnection';
import { createAudioInspector } from '@/lib/unipack/audioInspectionWorker';
import { releaseArrayBuffer } from '@/lib/unipack/bufferLifetime';
import { allSoundsFailed, soundsFailedToLoad, type SoundLoadReport } from '@/lib/unipack/soundLoading';
import { prepareAudioContext } from '@/lib/unipack/audioOutput';
import { AudioStartRequests, type AudioStartIntent, type AudioStartNotice } from './audioStart';
import { PlayUsageTracker, type PadInputSource } from '@/lib/analytics/usageEvents';
import { logAnalyticsEvent } from '@/lib/analytics/logAnalyticsEvent';
import type {
  UniPackData,
  LedRunnerListener,
  AutoPlayListener,
  MidiControllerListener,
  LaunchpadProfile,
  MidiConnectionStatus,
  ThemeAssets,
  AutoPlay,
  AutoPlayElement,
  StoredAutoPlay,
} from '@/lib/unipack';

const CHAIN_INDEX_OFFSET = 8;
const CIRCLE_ARRAY_SIZE = 32;
/** The open option panel shows its settings on the top row and its volume on the chain column. */
const OPTION_PANEL_LED_COUNT = CHAIN_INDEX_OFFSET + 8;
// What holds a pad, so a release ends only its own press (screen pointers name themselves in PadGrid,
// auto play uses AUTO_PLAY_INPUT).
const MIDI_INPUT = 'midi';
/** Holds a connection made with no pack open, from the settings; a pack opened later makes its own. */
const IDLE_CONTROLLER: MidiControllerListener = { onPadTouch() {}, onChainTouch() {}, onFunctionKey() {} };
const keyInput = (code: string) => `key-${code}`;

/** Runs `run` in a later task. Unlike timers, port messages are not throttled on hidden pages. */
function inNextTask(run: () => void): void {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    run();
  };
  channel.port2.postMessage(null);
}

/** A round button or the logo shows its highest-priority light on the launchpad (Android's
 *  setLedLaunchpadChain), so pack lights stay off them outside Pro light mode as on Android and iOS. */
function roundLedCode(cm: ChannelManager, index: number): number {
  return cm.get(-1, index)?.code ?? 0;
}

/** A pad shows its highest-priority light on the launchpad, as on screen (Android's setLedLaunchpad). */
function padLedCode(cm: ChannelManager, x: number, y: number): number {
  return cm.get(x, y)?.code ?? 0;
}

export interface PadState {
  color: string;
  pressed: boolean;
  /** True when PRESSED channel is the winning (highest-priority) channel */
  pressedIsWinning: boolean;
  guide: boolean;
  guideTargetWallTimeMs: number | null;
}

export interface EngineState {
  loaded: boolean;
  loading: boolean;
  loadProgress: number;
  loadPhase: string;
  unipack: UniPackData | null;
  chain: number;
  padStates: PadState[][];
  chainStates: { color: string; active: boolean; guide?: boolean }[];
  errors: string[];
  /**
   * The sounds the open pack could not load, by cause; null when every used sound loaded. When all of
   * them failed the pack is not opened and this stays to explain why.
   */
  soundLoadReport: SoundLoadReport | null;
  midiConnected: boolean;
  midiInputName: string | null;
  midiOutputName: string | null;
  midiRequestedProfile: LaunchpadProfile;
  midiResolvedProfile: Exclude<LaunchpadProfile, 'auto'>;

  feedbackLight: boolean;
  ledEnabled: boolean;
  autoPlayEnabled: boolean;
  autoPlayPlaying: boolean;
  autoPlayControlsVisible: boolean;
  autoPlayProgress: number;
  autoPlayTotal: number;
  volumeLevel: number;
  practiceMode: boolean;
  stepPractice: boolean;
  recording: boolean;
  hideUI: boolean;
  watermark: boolean;
  /** Off: a finger stays on the pad it went down on. On: it plays each pad it is drawn onto. */
  slideMode: boolean;
  traceLog: boolean;
  traceLogStyle: TraceLogStyle;
  traceLogSequence: { x: number; y: number }[][];
  proLightMode: boolean;
  criticalError: boolean;
  theme: ThemeAssets;
  autoMappingActive: boolean;
  autoMappingProgress: number;
  autoMappingTotal: number;
  autoPlayRestoring: boolean;
  /** The pack has an earlier autoPlay that restoring would bring back. */
  autoPlayBackupAvailable: boolean;
}

export type PlayMode = 'none' | 'autoPlay' | 'guidePlay' | 'stepPractice';

function playModeOf(s: Pick<EngineState, 'autoPlayEnabled' | 'practiceMode' | 'stepPractice'>): PlayMode {
  return !s.autoPlayEnabled ? 'none'
    : !s.practiceMode ? 'autoPlay'
    : !s.stepPractice ? 'guidePlay'
    : 'stepPractice';
}

/** Stores a pack's new autoPlay and its backup; resolves only once both are written. */
export type PersistAutoPlay = (autoPlay: StoredAutoPlay) => Promise<void>;

/**
 * `saved`: stored and now playing. `failed`: not stored, the pack keeps the autoPlay it had.
 * `cancelled`: nothing was done, because the pack was closed or another change was running.
 */
export type AutoPlayEditResult = 'saved' | 'failed' | 'cancelled';

/** How the trace is drawn: the tap order as numbers on each pad, or a line through dots. */
export type TraceLogStyle = 'numbers' | 'lines';

/** A pad the player pressed, and whether the press played a decoded sound. */
export type PlayerPadListener = (x: number, y: number, source: PadInputSource, sounded: boolean) => void;

const MAX_VOLUME_LEVEL = 7;

/** Saved playing choices. Only a choice the player makes is written; a missing one keeps its default. */
type PlayPreferenceKey = 'volumeLevel' | 'watermark' | 'slideMode' | 'traceLogStyle';
const PLAY_PREFERENCE_KEYS: readonly PlayPreferenceKey[] = ['volumeLevel', 'watermark', 'slideMode', 'traceLogStyle'];

const clampVolumeLevel = (level: number) => Math.max(0, Math.min(MAX_VOLUME_LEVEL, level));
const parseBoolean = (value: string | null) => (value === 'true' ? true : value === 'false' ? false : null);
const parseVolumeLevel = (value: string | null) => {
  const level = value === null ? NaN : Number(value);
  return Number.isFinite(level) ? clampVolumeLevel(level) : null;
};
const parseTraceLogStyle = (value: string | null): TraceLogStyle | null => (
  value === 'numbers' || value === 'lines' ? value : null
);

const LED_RED_DIM = 1;
const LED_RED = 3;
const LED_RED_BRIGHT = 5;
const LED_WARM = 11;
const LED_ORANGE = 17;
const LED_YELLOW = 19;
const LED_BLUE = 40;
const LED_LAVENDER = 43;
const LED_CYAN = 52;
const LED_LIGHT_BLUE = 55;
const LED_GREEN = 61;

/** The watermark's lights on the top row's buttons 5 to 8, as Android's refreshWatermark. */
const WATERMARK_LEDS: ReadonlyArray<[number, number]> = [[4, LED_GREEN], [5, LED_BLUE], [6, LED_GREEN], [7, LED_BLUE]];

/** The watermark and the selected chain's light show on the round buttons only while the
 *  watermark is on and the option panel is closed, as Android's refreshWatermark. */
function setRoundLightsVisible(cm: ChannelManager, visible: boolean): void {
  cm.setCirIgnore(Channel.UI_UNIPAD, !visible);
  cm.setCirIgnore(Channel.CHAIN, !visible);
}

export function useUniPadEngine() {
  const [state, setState] = useState<EngineState>({
    loaded: false,
    loading: false,
    loadProgress: 0,
    loadPhase: '',
    unipack: null,
    chain: 0,
    padStates: [],
    chainStates: [],
    errors: [],
    soundLoadReport: null,
    midiConnected: false,
    midiInputName: null,
    midiOutputName: null,
    midiRequestedProfile: 'auto',
    midiResolvedProfile: 'none',
    feedbackLight: true,
    ledEnabled: true,
    autoPlayEnabled: false,
    autoPlayPlaying: false,
    autoPlayControlsVisible: false,
    autoPlayProgress: 0,
    autoPlayTotal: 0,
    volumeLevel: MAX_VOLUME_LEVEL,
    practiceMode: false,
    stepPractice: false,
    recording: false,
    hideUI: false,
    watermark: true,
    slideMode: false,
    traceLog: false,
    traceLogStyle: 'numbers',
    traceLogSequence: [],
    proLightMode: false,
    criticalError: false,
    theme: getDefaultTheme(),
    autoMappingActive: false,
    autoMappingProgress: 0,
    autoMappingTotal: 0,
    autoPlayRestoring: false,
    autoPlayBackupAvailable: false,
  });

  const playMode = playModeOf(state);

  const soundEngineRef = useRef<SoundEngine | null>(null);
  const playbackTicker = useRef<PlaybackTicker | null>(null);
  playbackTicker.current ??= new PlaybackTicker();
  const ledRunnerRef = useRef<LedRunner | null>(null);
  const autoPlayRunnerRef = useRef<AutoPlayRunner | null>(null);
  const channelManagerRef = useRef<ChannelManager | null>(null);
  const midiRef = useRef<MidiConnection | null>(null);
  const recorderRef = useRef<Recorder>(new Recorder());
  const [usageTracker] = useState(() => new PlayUsageTracker(logAnalyticsEvent));
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const wakeLockRequestRef = useRef<Promise<WakeLockSentinel> | null>(null);
  const chainRef = useRef(0);
  const unipackRef = useRef<UniPackData | null>(null);
  const autoPlayBackupRef = useRef<AutoPlayElement[] | null>(null);
  const autoPlayEditingRef = useRef(false);
  const padStatesRef = useRef<PadState[][]>([]);
  const chainStatesRef = useRef<{ color: string; active: boolean; guide?: boolean }[]>([]);
  const feedbackLightRef = useRef(true);
  const watermarkRef = useRef(true);
  // Read once per visit. A choice made in this visit is newer than anything the read returns.
  const playPreferencesReadRef = useRef<Promise<void> | null>(null);
  const chosenPlayPreferencesRef = useRef(new Set<PlayPreferenceKey>());
  const traceLogRef = useRef(false);
  const traceLogSequenceRef = useRef<{ x: number; y: number }[][]>([]);
  // physical key code -> pad it is holding down ("x,y"), so the release goes to the same pad
  // even if Shift changed in between
  const pressedKeysRef = useRef(new Map<string, [number, number]>());
  const playerHoldsRef = useRef(new PlayerHolds());
  const autoPlayPadsRef = useRef(new Set<string>());
  // pad held on a controller ("x,y") -> the pad, released when its own release can no longer come
  const controllerPadsRef = useRef(new Map<string, [number, number]>());
  // A dialog over the player owns the keyboard; see setKeyboardBlocked.
  const keyboardBlockedRef = useRef(false);
  // While the audio start indicator shows, pads light without sound and other player input is held,
  // but its own preparation keeps running.
  const [audioStart, setAudioStart] = useState<AudioStartNotice | null>(null);
  const audioStartHostRef = useRef<{
    activate: () => Promise<boolean>;
    commit: (intent: AudioStartIntent) => void;
    shown: () => void;
    halt: () => void;
    updated: () => void;
  } | null>(null);
  // A first touch on pads whose audio does not run yet only prepares the audio (see screenPadTouchOn).
  // The screen pointers held back from the pads, each until it is done with them.
  const primingInputsRef = useRef(new Set<string>());
  // From that first touch until its preparation is over and every pointer held back is done; touches
  // meanwhile are held back too. `requested` once its lift asked for the audio (or another start did).
  const touchPrimingRef = useRef<{ requested: boolean } | null>(null);
  const [audioStartRequests] = useState(() => new AudioStartRequests({
    now: () => performance.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    activate: () => audioStartHostRef.current?.activate() ?? Promise.resolve(false),
    commit: intent => audioStartHostRef.current?.commit(intent),
    shown: () => audioStartHostRef.current?.shown(),
    halt: () => audioStartHostRef.current?.halt(),
    update: notice => {
      setAudioStart(notice);
      audioStartHostRef.current?.updated();
    },
  }));
  const audioStartShown = useCallback(() => audioStartRequests.blocking, [audioStartRequests]);
  /** A dialog covers the player, or the audio start indicator shows: a press neither prepares nor
   *  resumes the audio (see userPadTouchOn for what it still does beside the indicator). */
  const playerInputHeld = useCallback(() => keyboardBlockedRef.current || audioStartShown(), [audioStartShown]);
  const interruptedRef = useRef(false);
  // Step practice reached by pausing guide play, whose Play continues the guide even after an interruption.
  const pausedGuideRef = useRef(false);
  const interruptionRevisionRef = useRef(0);
  // Each unload ends the pack load in progress; see loadUniPack.
  const loadRevisionRef = useRef(0);
  const interruptPlaybackRef = useRef<() => void>(() => {});
  const cyclePlayModeRef = useRef<(() => void) | null>(null);
  const toggleAutoPlayRef = useRef<() => void>(() => {});
  const toggleFeedbackLightRef = useRef<() => void>(() => {});
  const toggleLedRef = useRef<() => void>(() => {});
  const toggleHideUiRef = useRef<() => void>(() => {});
  const toggleWatermarkRef = useRef<() => void>(() => {});
  const toggleTraceLogRef = useRef<() => void>(() => {});
  const toggleProLightModeRef = useRef<() => void>(() => {});
  const setVolumeLevelRef = useRef<(level: number) => void>(() => {});
  const midiProfileRef = useRef<LaunchpadProfile>('auto');
  const midiListenerRef = useRef<MidiControllerListener | null>(null);
  const autoPlayListenerRef = useRef<AutoPlayListener | null>(null);
  const volumeLevelRef = useRef(MAX_VOLUME_LEVEL);
  const stateRef = useRef(state);
  // The option panel covers the pads and takes the Launchpad's buttons; hand input plays no pad meanwhile.
  const optionPanelOpenRef = useRef(false);
  const midiToggleOptionPanelRef = useRef<(() => void) | null>(null);
  const midiQuitRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const requestScreenWakeLock = useCallback(() => {
    const pack = unipackRef.current;
    if (!pack || document.hidden || keyboardBlockedRef.current || wakeLockRef.current || wakeLockRequestRef.current) return;
    const pending = navigator.wakeLock?.request('screen');
    if (!pending) return;
    // Audio authorization can change while this request is pending without invalidating the screen lock.
    // Only a replaced request, pack lifecycle or current screen coverage makes its reply obsolete.
    wakeLockRequestRef.current = pending;
    void pending.then(lock => {
      if (wakeLockRequestRef.current !== pending || pack !== unipackRef.current || document.hidden || keyboardBlockedRef.current) {
        void lock.release().catch(() => {});
        return;
      }
      wakeLockRef.current = lock;
      lock.addEventListener?.('release', () => { if (wakeLockRef.current === lock) wakeLockRef.current = null; });
    }).catch(() => {}).finally(() => {
      if (wakeLockRequestRef.current === pending) wakeLockRequestRef.current = null;
    });
  }, []);

  const syncMidiFunctionLeds = useCallback(() => {
    const midi = midiRef.current;
    if (!midi || !midi.connected) return;

    const current = stateRef.current;
    const cm = channelManagerRef.current;
    const topBar = new Array<number>(8).fill(0);
    if (!optionPanelOpenRef.current || current.hideUI) {
      for (let i = 0; i < 8; i++) {
        topBar[i] = cm ? roundLedCode(cm, i) : 0;
      }
    } else if (!current.hideUI) {
      const unipack = unipackRef.current;
      const sq = unipack?.info.squareButton ?? true;
      // Android: locked 상태면 LED 0 (squareButton=false이거나 기능 미존재)
      topBar[0] = sq ? (current.feedbackLight ? LED_RED : LED_RED_DIM) : 0;
      topBar[1] = (sq && (unipack?.keyLedExist ?? false)) ? (current.ledEnabled ? LED_CYAN : LED_LIGHT_BLUE) : 0;
      topBar[2] = (sq && (unipack?.autoPlayExist ?? false)) ? (current.autoPlayEnabled ? LED_ORANGE : LED_YELLOW) : 0;
      topBar[4] = current.hideUI ? LED_RED : LED_RED_DIM;
      topBar[5] = current.watermark ? LED_GREEN : LED_WARM;
      topBar[6] = current.proLightMode ? LED_BLUE : LED_LAVENDER;
      topBar[7] = LED_RED_BRIGHT;
    }

    for (let i = 0; i < 8; i++) {
      midi.sendFunctionKeyLed(i, topBar[i] ?? 0);
    }

    const volumeLevel = volumeLevelRef.current;
    const volumeRangeStart = 7 - volumeLevel;
    for (let i = 0; i < 8; i++) {
      const c = i + CHAIN_INDEX_OFFSET;
      if (optionPanelOpenRef.current && !current.hideUI) {
        midi.sendFunctionKeyLed(c, volumeLevel > 0 && i >= volumeRangeStart ? LED_BLUE : 0);
      } else {
        midi.sendFunctionKeyLed(c, cm ? roundLedCode(cm, c) : 0);
      }
    }
  }, []);

  const syncMidiStateToDevice = useCallback(() => {
    const midi = midiRef.current;
    const unipack = unipackRef.current;
    const cm = channelManagerRef.current;
    if (!midi || !unipack || !cm || !midi.connected) return;

    for (let x = 0; x < unipack.info.buttonX; x++) {
      for (let y = 0; y < unipack.info.buttonY; y++) {
        midi.sendPadLed(x, y, padLedCode(cm, x, y));
      }
    }
    // The ring is addressed by circle index 0..31 (Android redrawAllLaunchpadLeds); the CHAIN
    // channel writes at c + CHAIN_INDEX_OFFSET, so reading chain indices found nothing.
    for (let i = 0; i < CIRCLE_ARRAY_SIZE; i++) {
      midi.sendFunctionKeyLed(i, roundLedCode(cm, i));
    }
    midi.sendFunctionKeyLed(LOGO_FUNCTION_KEY, roundLedCode(cm, LOGO_FUNCTION_KEY));
    syncMidiFunctionLeds();
  }, [syncMidiFunctionLeds]);

  useEffect(() => {
    syncMidiFunctionLeds();
  }, [
    syncMidiFunctionLeds,
    state.feedbackLight,
    state.ledEnabled,
    state.autoPlayEnabled,
    state.hideUI,
    state.watermark,
    state.traceLog,
    state.proLightMode,
    state.volumeLevel,
    state.midiConnected,
  ]);
  const applyMidiStatus = useCallback((status: MidiConnectionStatus) => {
    if (status.connected) {
      syncMidiStateToDevice();
    }
    setState((prev) => ({
      ...prev,
      midiConnected: status.connected,
      midiInputName: status.inputName,
      midiOutputName: status.outputName,
      midiRequestedProfile: status.requestedProfile,
      midiResolvedProfile: status.resolvedProfile,
    }));
  }, [syncMidiStateToDevice]);

  /** Draws a pad's highest-priority light on screen and sends the same light to the launchpad,
   *  as Android's setLedPad; every change to a pad's channels goes through here. */
  const refreshPad = useCallback((x: number, y: number) => {
    const cm = channelManagerRef.current;
    if (!cm) return;
    const item = cm.get(x, y);
    if (padStatesRef.current[x]?.[y]) {
      padStatesRef.current[x][y] = {
        ...padStatesRef.current[x][y],
        color: item ? argbToRgba(item.color) : 'transparent',
        pressedIsWinning: item?.channel === Channel.PRESSED,
      };
    }
    midiRef.current?.sendPadLed(x, y, padLedCode(cm, x, y));
  }, []);

  const updateChainVisual = useCallback((c: number) => {
    const cm = channelManagerRef.current;
    if (!cm) return;
    // The watermark lights only the launchpad, as Android's setLedUIChain draws nothing for it.
    const winner = cm.get(-1, c);
    const item = winner?.channel === Channel.UI_UNIPAD ? null : winner;
    if (chainStatesRef.current[c]) {
      chainStatesRef.current[c] = {
        ...chainStatesRef.current[c],
        color: item ? argbToRgba(item.color) : 'transparent',
        active: c === chainRef.current,
      };
    }
  }, []);

  /** Draws a round button's highest-priority light on screen and sends the same light to the
   *  launchpad, as Android's setLedChain; every change to a round button's channels goes through
   *  here. The open option panel keeps its buttons until syncMidiFunctionLeds redraws them. */
  const refreshChain = useCallback((c: number) => {
    const cm = channelManagerRef.current;
    if (!cm) return;
    updateChainVisual(c);
    if (optionPanelOpenRef.current && !stateRef.current.hideUI && c < OPTION_PANEL_LED_COUNT) return;
    midiRef.current?.sendFunctionKeyLed(c, roundLedCode(cm, c));
  }, [updateChainVisual]);

  const flushVisualState = useCallback(() => {
    setState((prev) => {
      const chains = chainStatesRef.current;
      // A pad-only light must not pull unchanged chain bars into a synchronous commit.
      const sameChains = prev.chainStates.length === chains.length && chains.every((chain, i) => {
        const previous = prev.chainStates[i];
        return chain.color === previous.color && chain.active === previous.active && chain.guide === previous.guide;
      });
      return {
        ...prev,
        padStates: padStatesRef.current.map((row) => row.map((p) => ({ ...p }))),
        chainStates: sameChains ? prev.chainStates : chains.map((chain) => ({ ...chain })),
      };
    });
  }, []);

  const visualFlushRef = useRef<object | null>(null);
  /** The light and controller cleanup an interruption leaves for the next task. */
  const pendingInterruptionClearRef = useRef<(() => void) | null>(null);
  const scheduleFlush = useCallback(() => {
    if (visualFlushRef.current !== null) return;
    const pending = {};
    visualFlushRef.current = pending;
    // Batch a runner tick's lights, then commit in this microtask. A concurrent React
    // render can otherwise wait for another browser task while sound keeps playing.
    queueMicrotask(() => {
      if (visualFlushRef.current !== pending) return;
      visualFlushRef.current = null;
      // Lights released later in an interrupted task (held pads, keys) are drawn by its cleanup.
      if (pendingInterruptionClearRef.current) return;
      flushSync(flushVisualState);
    });
  }, [flushVisualState]);

  /** Redraws every round button and the logo after a channel is shown or hidden on them, as
   *  Android's chainBtnsRefresh: the selected chain from the ninth on sits on the bottom and left
   *  columns, and pack lights can sit on any of them. */
  const refreshAllChains = useCallback(() => {
    // chainStates holds circle indices (the selected chain sits at c + CHAIN_INDEX_OFFSET), so a
    // loop over chain indices refreshed the top row and left the chain bar stale.
    for (let i = 0; i < CIRCLE_ARRAY_SIZE; i++) {
      refreshChain(i);
    }
    refreshChain(LOGO_FUNCTION_KEY);
    scheduleFlush();
  }, [refreshChain, scheduleFlush]);

  const applyChainSelectionVisibility = useCallback(() => {
    const cm = channelManagerRef.current;
    if (cm) {
      setRoundLightsVisible(cm, !optionPanelOpenRef.current && watermarkRef.current);
      refreshAllChains();
    }
    syncMidiFunctionLeds();
  }, [refreshAllChains, syncMidiFunctionLeds]);

  useEffect(() => {
    applyChainSelectionVisibility();
  }, [applyChainSelectionVisibility, state.watermark]);

  const setChain = useCallback((c: number) => {
    const unipack = unipackRef.current;
    if (!unipack) return;
    const next = changeChain(unipack, c, soundEngineRef.current);
    if (next === null) return;
    c = next;

    const prevChain = chainRef.current;
    chainRef.current = c;

    recorderRef.current.recordChain(c);

    const cm = channelManagerRef.current;
    if (cm) {
      cm.remove(-1, prevChain + CHAIN_INDEX_OFFSET, Channel.CHAIN);
      cm.add(-1, c + CHAIN_INDEX_OFFSET, Channel.CHAIN, -1, 3);
      refreshChain(prevChain + CHAIN_INDEX_OFFSET);
      refreshChain(c + CHAIN_INDEX_OFFSET);
    }

    setState((prev) => ({ ...prev, chain: c }));
    scheduleFlush();
  }, [refreshChain, scheduleFlush]);

  /** The player's chain choice, from the screen, the keyboard or the Launchpad. While the audio start
   *  indicator shows, it is held like every control but the pads. */
  const selectChain = useCallback((c: number) => {
    const unipack = unipackRef.current;
    if (!unipack || !Number.isInteger(c) || c < 0 || c >= unipack.info.chain || audioStartShown()) return;
    soundEngineRef.current?.cancelPendingChainChanges();
    setChain(c);
  }, [setChain, audioStartShown]);

  const applyVolumeLevel = useCallback((level: number) => {
    const next = clampVolumeLevel(level);
    volumeLevelRef.current = next;
    soundEngineRef.current?.setVolume(next, MAX_VOLUME_LEVEL);
    setState((prev) => ({ ...prev, volumeLevel: next }));
  }, []);

  const applyWatermark = useCallback((enabled: boolean) => {
    watermarkRef.current = enabled;
    setState((prev) => ({ ...prev, watermark: enabled }));
  }, []);

  const readPlayPreferences = useCallback(() => {
    playPreferencesReadRef.current ??= getSettings(PLAY_PREFERENCE_KEYS)
      .catch(() => new Map<string, string | null>())
      .then((results) => {
        const saved = (key: PlayPreferenceKey) => {
          if (chosenPlayPreferencesRef.current.has(key)) return null;
          return results.get(key) ?? null;
        };
        const volumeLevel = parseVolumeLevel(saved('volumeLevel'));
        if (volumeLevel !== null) applyVolumeLevel(volumeLevel);
        const watermark = parseBoolean(saved('watermark'));
        if (watermark !== null) applyWatermark(watermark);
        const slideMode = parseBoolean(saved('slideMode'));
        const traceLogStyle = parseTraceLogStyle(saved('traceLogStyle'));
        setState((prev) => ({
          ...prev,
          slideMode: slideMode ?? prev.slideMode,
          traceLogStyle: traceLogStyle ?? prev.traceLogStyle,
        }));
      });
    return playPreferencesReadRef.current;
  }, [applyVolumeLevel, applyWatermark]);

  const choosePlayPreference = useCallback((key: PlayPreferenceKey, value: string) => {
    chosenPlayPreferencesRef.current.add(key);
    setSetting(key, value).catch(() => {});
  }, []);

  /** `input` names what holds the pad (a pointer, a key, the Launchpad, auto-play); see SoundEngine.soundOn. */
  const padTouchOn = useCallback((x: number, y: number, input?: string, eventAt = performance.now(), sounds = true) => {
    if (document.hidden || keyboardBlockedRef.current) return;
    // After an interruption only the song waits for Play: the player's presses sound, but they
    // neither complete a practice step nor let autoplay press.
    const interrupted = interruptedRef.current;
    if (interrupted && input === AUTO_PLAY_INPUT) return;
    const se = soundEngineRef.current;
    const lr = ledRunnerRef.current;
    const cm = channelManagerRef.current;

    // A press that plays nothing (beside the audio start indicator) only lights: it completes no
    // step, its lights change no chain, it moves neither the pad's sound nor its light on to the
    // next (they stay a pair), and it is neither recorded nor traced, so a recording never plays
    // what was not heard.
    if (autoPlayRunnerRef.current?.stepMode && !interrupted && sounds) {
      autoPlayRunnerRef.current.stepPadPressed(x, y);
    }

    // Each contact owns its sound and pack lights; only the pressed overlay shares holds.
    if (input === AUTO_PLAY_INPUT) autoPlayPadsRef.current.add(`${x},${y}`);
    if (sounds) se?.soundOn(x, y, input);
    lr?.eventOn(x, y, eventAt, input, { lightOnly: !sounds });
    // A recording keeps presses only (see Recorder.exportAsAutoPlay), so a release needs no such care.
    if (sounds) recorderRef.current.recordOn(x, y);

    if (traceLogRef.current && sounds) {
      const chain = chainRef.current;
      const seq = traceLogSequenceRef.current[chain];
      if (seq) {
        seq.push({ x, y });
        setState((prev) => ({
          ...prev,
          traceLogSequence: traceLogSequenceRef.current.map((s) => [...s]),
        }));
      }
    }

    if (cm && feedbackLightRef.current) {
      cm.add(x, y, Channel.PRESSED, -1, 3);
      refreshPad(x, y);
    }

    if (padStatesRef.current[x]?.[y]) {
      padStatesRef.current[x][y] = { ...padStatesRef.current[x][y], pressed: true };
    }

    scheduleFlush();
  }, [refreshPad, scheduleFlush]);

  /** Told of every pad the player presses, by screen, keyboard or Launchpad, and whether that press
   *  played a decoded sound; never of autoplay. */
  const playerPadListenerRef = useRef<PlayerPadListener | null>(null);
  const setPlayerPadListener = useCallback((listener: PlayerPadListener | null) => {
    playerPadListenerRef.current = listener;
  }, []);

  /** A pad pressed by the player; autoplay presses pads through `padTouchOn` directly. While the audio
   *  start indicator shows, the press lights at once but plays no sound, then or later: the output is
   *  not running, and a sound started now would play when it does. Once the audio runs, a new press plays. */
  const userPadTouchOn = useCallback((x: number, y: number, source: PadInputSource, input: string) => {
    if (document.hidden || keyboardBlockedRef.current) return;
    // An interruption stops the light runner even while autoplay waits, so a press starts it again.
    if (stateRef.current.ledEnabled) ledRunnerRef.current?.launch();
    usageTracker.padPressed(source);
    playerHoldsRef.current.press(x, y);
    const sounds = !audioStartShown();
    // Read before the press moves the pad on to its next sound; a press beside the indicator plays none.
    const sounded = sounds && (soundEngineRef.current?.nextSoundReady(x, y) ?? false);
    padTouchOn(x, y, input, undefined, sounds);
    // After the sound has started, so a listener never delays it.
    playerPadListenerRef.current?.(x, y, source, sounded);
  }, [usageTracker, padTouchOn, audioStartShown]);

  /** Ends the first touch's hold once its pointers are done and its preparation is no longer waited on. */
  const settleTouchPriming = useCallback(() => {
    const priming = touchPrimingRef.current;
    if (priming && primingInputsRef.current.size === 0
      && (!priming.requested || audioStartRequests.intent?.kind !== 'touch')) {
      touchPrimingRef.current = null;
    }
    // The press itself does not ask for the audio while a start or the first touch's lift will.
    const sound = soundEngineRef.current;
    if (sound) sound.holdGestureResume = audioStartRequests.active || touchPrimingRef.current !== null;
  }, [audioStartRequests]);

  /** A touch on pads whose audio has not run since the pack opened without a tap (its address opened
   *  directly, a reload, a shared pack opening itself): Android Chrome cannot start it as a finger goes
   *  down and Safari only as a short tap ends, so a first press there was late or silent. Audio that
   *  ran and was stopped (a hidden page, lost focus) resumes without a tap and plays as before, and so
   *  does a press while Firefox is still starting the audio of a pack a tap opened. */
  const needsTouchPriming = useCallback(() => {
    const sound = soundEngineRef.current;
    return sound !== null && !document.hidden && !playerInputHeld() && !audioStartRequests.active
      && sound.context.state !== 'running' && !sound.hasRun && !sound.startingFromTap
      && (unipackRef.current?.soundCount ?? 0) > 0;
  }, [playerInputHeld, audioStartRequests]);

  /** A pad pressed on screen, by touch, pen or mouse. A touch while the audio does not run is held
   *  back: it plays nothing and its lift prepares the audio. Fingers down meanwhile are held back with
   *  it, and once all are lifted the next new touch plays. Mouse presses play as before. */
  const screenPadTouchOn = useCallback((x: number, y: number, input: string, pointerType: string) => {
    const held = primingInputsRef.current;
    // A held-back finger sliding onto another pad stays held back.
    if (held.has(input)) return;
    if ((pointerType === 'touch' || pointerType === 'pen') && (touchPrimingRef.current || needsTouchPriming())) {
      touchPrimingRef.current ??= { requested: false };
      held.add(input);
      settleTouchPriming();
      return;
    }
    userPadTouchOn(x, y, 'screen', input);
  }, [userPadTouchOn, needsTouchPriming, settleTouchPriming]);

  /** Without `input`, every press of the pad is released. */
  const padTouchOff = useCallback((x: number, y: number, input?: string, eventAt = performance.now()) => {
    const se = soundEngineRef.current;
    const lr = ledRunnerRef.current;
    const cm = channelManagerRef.current;

    if (input === AUTO_PLAY_INPUT || input === undefined) autoPlayPadsRef.current.delete(`${x},${y}`);
    se?.soundOff(x, y, input);
    lr?.eventOff(x, y, eventAt, input);
    recorderRef.current.recordOff(x, y);

    if (playerHoldsRef.current.isHeld(x, y) || autoPlayPadsRef.current.has(`${x},${y}`)) return;

    // A pad pressed with the press light off has nothing to clear on the launchpad.
    if (cm?.remove(x, y, Channel.PRESSED)) refreshPad(x, y);

    if (padStatesRef.current[x]?.[y]) {
      padStatesRef.current[x][y] = {
        ...padStatesRef.current[x][y],
        pressed: false,
        pressedIsWinning: false,
      };
    }

    scheduleFlush();
  }, [refreshPad, scheduleFlush]);

  /** Releases only this player contact; auto-play owns its presses independently. */
  const userPadTouchOff = useCallback((x: number, y: number, input: string) => {
    playerHoldsRef.current.release(x, y);
    padTouchOff(x, y, input);
  }, [padTouchOff]);

  const releaseKeyboardPads = useCallback(() => {
    for (const [code, pad] of pressedKeysRef.current) userPadTouchOff(pad[0], pad[1], keyInput(code));
    pressedKeysRef.current.clear();
  }, [userPadTouchOff]);

  /** A controller sends no release for the pads it holds once it is disconnected, unplugged or its
   *  option panel takes its pads, and after a change of model its releases are read as other pads,
   *  so they are released here. */
  const releaseControllerPads = useCallback(() => {
    for (const [x, y] of controllerPadsRef.current.values()) userPadTouchOff(x, y, MIDI_INPUT);
    controllerPadsRef.current.clear();
  }, [userPadTouchOff]);

  /** The connection reports its status whenever a controller comes or goes, one of several too, and
   *  when the model changes, so the pads held before are released. */
  const applyControllerStatus = useCallback((status: MidiConnectionStatus) => {
    if (status.releaseHeldPads !== false) releaseControllerPads();
    applyMidiStatus(status);
  }, [releaseControllerPads, applyMidiStatus]);

  /** Runs the cleanup an interruption left for a later task now, before playback is restored. */
  const settleInterruption = useCallback(() => {
    const clear = pendingInterruptionClearRef.current;
    pendingInterruptionClearRef.current = null;
    clear?.();
  }, []);

  /** While a dialog is open its keys (Space on a button, typing, clicks on its text leaving focus on
   *  the body) must not play pads, switch chains or toggle auto-play behind it. Pads held when it
   *  opens are released, since their keyup may land in the dialog. */
  const setKeyboardBlocked = useCallback((blocked: boolean) => {
    keyboardBlockedRef.current = blocked;
    if (blocked) interruptPlaybackRef.current();
    else if (!document.hidden) {
      settleInterruption();
      void soundEngineRef.current?.setSuspended(false).catch(() => {});
      requestScreenWakeLock();
      syncMidiStateToDevice();
    }
  }, [settleInterruption, requestScreenWakeLock, syncMidiStateToDevice]);

  // Keyboard input handler
  useEffect(() => {
    const unipack = unipackRef.current;
    if (!unipack || !state.loaded) return;

    const { buttonX, buttonY } = unipack.info;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || keyboardBlockedRef.current) return;
      // Alt/Ctrl/Meta chords belong to PlayPage's shortcuts (alt+a = autoPlay); on Windows/Linux
      // Alt+A still reports key 'a' and used to press pad [2,0] as well.
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const optionPanelOpen = optionPanelOpenRef.current;

      // Chain switching
      const chainIdx = getChainKey(e.key);
      if (!optionPanelOpen && chainIdx !== null && chainIdx < (unipackRef.current?.info.chain ?? 0)) {
        // Held beside the audio start indicator (see selectChain), and the key keeps its browser default.
        if (audioStartShown()) return;
        e.preventDefault();
        selectChain(chainIdx);
        return;
      }

      // Space = toggle AutoPlay
      if (e.key === ' ') {
        // While the audio start indicator shows, Space starts nothing; on its own buttons it presses them.
        if (audioStartShown()) return;
        e.preventDefault();
        toggleAutoPlayRef.current();
        return;
      }
      if (optionPanelOpen) return;

      const pad = getPadForKeyCode(e.code, e.shiftKey, buttonX, buttonY);
      if (pad && !pressedKeysRef.current.has(e.code)) {
        e.preventDefault();
        pressedKeysRef.current.set(e.code, pad);
        userPadTouchOn(pad[0], pad[1], 'keyboard', keyInput(e.code));
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const pad = pressedKeysRef.current.get(e.code);
      if (pad) {
        pressedKeysRef.current.delete(e.code);
        userPadTouchOff(pad[0], pad[1], keyInput(e.code));
      }
    };

    // Alt-Tab or a hidden tab swallows the keyup; without this the pad (and an infinite-loop
    // sample) stayed on.
    const handleBlur = () => releaseKeyboardPads();
    const handleVisibility = () => { if (document.hidden) releaseKeyboardPads(); };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      releaseKeyboardPads();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [state.loaded, userPadTouchOn, releaseKeyboardPads, userPadTouchOff, selectChain, audioStartShown]);

  /** Releases auto-play across all chains, even where the player still holds the same pad. */
  const padInit = useCallback(() => {
    const unipack = unipackRef.current;
    if (!unipack) return;
    for (let x = 0; x < unipack.info.buttonX; x++) {
      for (let y = 0; y < unipack.info.buttonY; y++) padTouchOff(x, y, AUTO_PLAY_INPUT);
    }
  }, [padTouchOff]);

  const ledInit = useCallback((input?: string) => {
    const unipack = unipackRef.current;
    const lr = ledRunnerRef.current;
    const cm = channelManagerRef.current;
    if (!unipack || !cm) return;
    if (input !== undefined) {
      lr?.clearInput(input);
      return;
    }
    for (let x = 0; x < unipack.info.buttonX; x++) {
      for (let y = 0; y < unipack.info.buttonY; y++) {
        if (lr) lr.eventOff(x, y);
        cm.remove(x, y, Channel.LED);
        refreshPad(x, y);
      }
    }
    const chainLedCount = Math.max(unipack.info.chain, 36);
    for (let c = 0; c < chainLedCount; c++) {
      if (lr) lr.eventOff(-1, c);
      cm.remove(-1, c, Channel.LED);
      refreshChain(c);
    }
    scheduleFlush();
  }, [refreshPad, refreshChain, scheduleFlush]);

  const autoPlayRemoveGuide = useCallback(() => {
    const unipack = unipackRef.current;
    const cm = channelManagerRef.current;
    if (!unipack || !cm) return;
    for (let x = 0; x < unipack.info.buttonX; x++) {
      for (let y = 0; y < unipack.info.buttonY; y++) {
        cm.remove(x, y, Channel.GUIDE);
        refreshPad(x, y);
        if (padStatesRef.current[x]?.[y]) {
          padStatesRef.current[x][y] = {
            ...padStatesRef.current[x][y],
            guide: false,
            guideTargetWallTimeMs: null,
          };
        }
      }
    }
    const cirLedCount = Math.max(unipack.info.chain + CHAIN_INDEX_OFFSET, 36);
    for (let cirIdx = 0; cirIdx < cirLedCount; cirIdx++) {
      cm.remove(-1, cirIdx, Channel.GUIDE);
      if (chainStatesRef.current[cirIdx]) {
        chainStatesRef.current[cirIdx] = { ...chainStatesRef.current[cirIdx], guide: false };
      }
      refreshChain(cirIdx);
    }
    scheduleFlush();
  }, [refreshPad, refreshChain, scheduleFlush]);

  /** Clears what an interruption left on the screen and the controller. */
  const clearInterruptedOutput = useCallback(() => {
    autoPlayRunnerRef.current?.clearGuideOutput();
    ledRunnerRef.current?.stop();
    playerHoldsRef.current.clear();
    pressedKeysRef.current.clear();
    controllerPadsRef.current.clear();
    const pack = unipackRef.current;
    if (pack) for (let x = 0; x < pack.info.buttonX; x++) {
      for (let y = 0; y < pack.info.buttonY; y++) padTouchOff(x, y);
    }
    ledInit();
    autoPlayRemoveGuide();
    setState(prev => ({ ...prev, autoPlayPlaying: false }));
    midiRef.current?.clearAllLeds();
  }, [padTouchOff, ledInit, autoPlayRemoveGuide]);

  /** Stops sound, autoplay, lights and the screen lock; Play or a press restores the audio later. */
  const haltPlayback = useCallback(() => {
    const interruptedAt = performance.now();
    interruptedRef.current = true;
    interruptionRevisionRef.current++;
    const sound = soundEngineRef.current;
    // Mute first, before callbacks or rendering can delay the request.
    void sound?.setSuspended(true).catch(() => {});
    sound?.stopAll();
    autoPlayRunnerRef.current?.setSuspended(true, 0, interruptedAt);
    wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
    // Firefox passes audio changes to its audio thread only when the current task ends, so this task
    // stops at the mute and the lights are cleared in the next one. Autoplay is frozen meanwhile.
    if (pendingInterruptionClearRef.current) return;
    pendingInterruptionClearRef.current = clearInterruptedOutput;
    inNextTask(settleInterruption);
  }, [clearInterruptedOutput, settleInterruption]);

  /** A hidden page, lost focus, a dialog or the output stopping: a start still being prepared is dropped too. */
  const interruptPlayback = useCallback(() => {
    // Fingers still down stay held back until they lift, but the next new touch is judged afresh.
    touchPrimingRef.current = null;
    audioStartRequests.abandon();
    settleTouchPriming();
    haltPlayback();
  }, [audioStartRequests, haltPlayback, settleTouchPriming]);
  interruptPlaybackRef.current = interruptPlayback;

  /** The indicator appears: what the player holds and any sound still waiting on the output end now. */
  const quiesceForAudioStart = useCallback(() => {
    soundEngineRef.current?.stopAll();
    if (autoPlayRunnerRef.current?.active && !interruptedRef.current) {
      releaseKeyboardPads();
      releaseControllerPads();
    } else {
      clearInterruptedOutput();
    }
  }, [clearInterruptedOutput, releaseKeyboardPads, releaseControllerPads]);

  /** Starts preparing the audio for a start the player asked for; see AudioStartRequests. */
  const requestAudioStart = useCallback((intent: AudioStartIntent) => {
    if (document.hidden || keyboardBlockedRef.current || !soundEngineRef.current) return;
    audioStartRequests.request(intent);
  }, [audioStartRequests]);

  /** A held-back finger never pressed, so its release is not one either (a recording keeps no lone release). */
  const screenPadTouchOff = useCallback((x: number, y: number, input: string) => {
    if (primingInputsRef.current.has(input)) return;
    userPadTouchOff(x, y, input);
  }, [userPadTouchOff]);

  /** A screen pointer is done with the pads. The first held-back finger's lift asks for the audio,
   *  synchronously inside the lift, the only moment both Android Chrome and Safari allow it. */
  const screenPointerEnd = useCallback((input: string, lifted: boolean) => {
    if (!primingInputsRef.current.delete(input)) return;
    const priming = touchPrimingRef.current;
    if (priming && lifted && !priming.requested) {
      priming.requested = true;
      // A start asked for meanwhile already prepares the audio; asking again would replace it.
      if (!audioStartRequests.active) requestAudioStart({ kind: 'touch' });
    }
    settleTouchPriming();
  }, [audioStartRequests, requestAudioStart, settleTouchPriming]);

  /** The first touch's preparation finished: nothing starts; the next new touch plays. */
  const touchAudioReady = useCallback(() => {
    if (!autoPlayRunnerRef.current?.active) interruptedRef.current = false;
  }, []);

  const activatePlaybackAudio = useCallback(async () => {
    settleInterruption();
    if (document.hidden || keyboardBlockedRef.current) return false;
    const revision = ++interruptionRevisionRef.current;
    const sound = soundEngineRef.current;
    if (!sound) return false;
    try { await sound.setSuspended(false); } catch { return false; }
    const ready = revision === interruptionRevisionRef.current && sound === soundEngineRef.current &&
      !document.hidden && !keyboardBlockedRef.current && sound.context.state === 'running';
    if (ready) requestScreenWakeLock();
    return ready;
  }, [settleInterruption, requestScreenWakeLock]);

  const applyModeFlags = useCallback((runner: InstanceType<typeof AutoPlayRunner>, targetMode: PlayMode) => {
    if (targetMode === 'autoPlay' || targetMode === 'guidePlay') {
      autoPlayRemoveGuide();
      runner.play(targetMode === 'guidePlay');
    } else if (targetMode === 'stepPractice') {
      runner.practiceGuide = true;
      runner.playmode = false;
      runner.stepMode = true;
    }
  }, [autoPlayRemoveGuide]);

  const stopPlayMode = useCallback(() => {
    const runner = autoPlayRunnerRef.current;
    if (!runner) return;
    const unipack = unipackRef.current;
    pausedGuideRef.current = false;
    interruptionRevisionRef.current++;
    runner.practiceGuide = false;
    runner.stepMode = false;
    runner.resetStepState();
    runner.pause();
    if (runner.active) runner.stop();
    padInit();
    ledInit(AUTO_PLAY_INPUT);
    autoPlayRemoveGuide();
    const feedback = !unipack?.keyLedExist;
    feedbackLightRef.current = feedback;
    setState((s) => ({
      ...s,
      autoPlayEnabled: false, autoPlayPlaying: false, autoPlayControlsVisible: false,
      autoPlayProgress: 0, practiceMode: false,
      ledEnabled: unipack?.keyLedExist ? true : s.ledEnabled,
      feedbackLight: feedback,
    }));
  }, [padInit, ledInit, autoPlayRemoveGuide]);

  /** Enters `mode` once its audio runs; see requestAudioStart. */
  const startPlayMode = useCallback((mode: Exclude<PlayMode, 'none'>) => {
    const runner = autoPlayRunnerRef.current;
    if (!runner) return;
    const unipack = unipackRef.current;
    const prev = stateRef.current;
    pausedGuideRef.current = false;
    interruptedRef.current = false;
    runner.setSuspended(false);
    ledRunnerRef.current?.setSuspended(false);
    if (prev.ledEnabled) ledRunnerRef.current?.launch();

    const isPractice = mode === 'guidePlay' || mode === 'stepPractice';
    const isPlaying = mode !== 'stepPractice';

    if (!runner.active) {
      applyModeFlags(runner, mode);
      runner.launch();
      if (unipack?.keyLedExist) {
        feedbackLightRef.current = false;
        if (!prev.ledEnabled) ledRunnerRef.current?.launch();
      } else {
        feedbackLightRef.current = true;
      }
      setState((s) => ({
        ...s,
        autoPlayEnabled: true, autoPlayPlaying: isPlaying,
        autoPlayControlsVisible: unipack?.info.squareButton ?? false,
        practiceMode: isPractice, stepPractice: mode === 'stepPractice',
        ledEnabled: unipack?.keyLedExist ? true : s.ledEnabled,
        feedbackLight: !unipack?.keyLedExist,
      }));
    } else {
      // Guide and step practice do not press pads, so autoplay would never release what it holds.
      if (!prev.practiceMode) padInit();
      applyModeFlags(runner, mode);
      setState((s) => ({ ...s, autoPlayPlaying: isPlaying, practiceMode: isPractice, stepPractice: mode === 'stepPractice' }));
    }
  }, [padInit, applyModeFlags]);

  const switchPlayMode = useCallback((targetMode: PlayMode) => {
    if (!autoPlayRunnerRef.current) return;
    const currentMode = playModeOf(stateRef.current);
    const mode = targetMode === currentMode ? 'none' : targetMode;
    if (mode === 'autoPlay') usageTracker.autoplayStarted();
    if (mode === 'none') {
      // Turning the mode off also drops a start still being prepared, so its reply starts nothing.
      audioStartRequests.cancel();
      stopPlayMode();
      return;
    }
    requestAudioStart({ kind: 'mode', mode });
  }, [usageTracker, audioStartRequests, stopPlayMode, requestAudioStart]);
  toggleAutoPlayRef.current = () => switchPlayMode('autoPlay');

  /** none -> autoPlay -> guidePlay -> stepPractice -> none, as Android's cyclePlayMode. */
  const cyclePlayMode = useCallback(() => {
    const current = playModeOf(stateRef.current);
    const next: PlayMode = current === 'none' ? 'autoPlay'
      : current === 'autoPlay' ? 'guidePlay'
      : current === 'guidePlay' ? 'stepPractice'
      : 'none';
    switchPlayMode(next === 'none' ? current : next);
  }, [switchPlayMode]);
  cyclePlayModeRef.current = cyclePlayMode;

  /** Play after a pause or an interruption, once its audio runs; the song continues where it stopped. */
  const resumePlayback = useCallback(() => {
    const runner = autoPlayRunnerRef.current;
    const unipack = unipackRef.current;
    if (!runner || !runner.active) return;
    if (interruptedRef.current) {
      interruptedRef.current = false;
      runner.setSuspended(false);
      if (!runner.isPlaying && (!runner.stepMode || pausedGuideRef.current)) runner.play();
      pausedGuideRef.current = false;
      ledRunnerRef.current?.setSuspended(false);
      runner.restoreGuideOutput();
      syncMidiStateToDevice();
      if (stateRef.current.ledEnabled) ledRunnerRef.current?.launch();
      setState(prev => ({ ...prev, autoPlayPlaying: runner.isPlaying, stepPractice: prev.stepPractice && runner.stepMode }));
      return;
    }
    if (runner.isPlaying) return;
    pausedGuideRef.current = false;
    autoPlayRemoveGuide();
    padInit();
    ledInit(AUTO_PLAY_INPUT);
    runner.play();
    if (unipack?.keyLedExist) {
      feedbackLightRef.current = false;
      if (!stateRef.current.ledEnabled) ledRunnerRef.current?.launch();
    } else {
      feedbackLightRef.current = true;
    }
    setState((prev) => ({
      ...prev,
      autoPlayPlaying: true,
      stepPractice: false,
      ledEnabled: unipack?.keyLedExist ? true : prev.ledEnabled,
      feedbackLight: !unipack?.keyLedExist,
    }));
  }, [padInit, ledInit, autoPlayRemoveGuide, syncMidiStateToDevice]);

  const autoPlayPlayPause = useCallback(() => {
    const runner = autoPlayRunnerRef.current;
    if (!runner || !runner.active) return;
    if (interruptedRef.current || !runner.isPlaying) {
      requestAudioStart({ kind: 'resume' });
      return;
    }
    audioStartRequests.cancel();
    runner.pause();
    padInit();
    ledInit(AUTO_PLAY_INPUT);
    autoPlayRemoveGuide();
    if (stateRef.current.practiceMode) {
      runner.stepMode = true;
      pausedGuideRef.current = true;
    }
    setState((prev) => ({ ...prev, autoPlayPlaying: false, stepPractice: prev.practiceMode }));
  }, [padInit, ledInit, autoPlayRemoveGuide, requestAudioStart, audioStartRequests]);

  audioStartHostRef.current = {
    activate: activatePlaybackAudio,
    commit: intent => (intent.kind === 'mode' ? startPlayMode(intent.mode)
      : intent.kind === 'resume' ? resumePlayback() : touchAudioReady()),
    shown: quiesceForAudioStart,
    halt: haltPlayback,
    updated: settleTouchPriming,
  };

  const autoPlayPrev = useCallback(() => {
    padInit();
    ledInit(AUTO_PLAY_INPUT);
    autoPlayRemoveGuide();
    autoPlayRunnerRef.current?.progressOffset(-40);
  }, [padInit, ledInit, autoPlayRemoveGuide]);

  const autoPlayNext = useCallback(() => {
    padInit();
    ledInit(AUTO_PLAY_INPUT);
    autoPlayRemoveGuide();
    autoPlayRunnerRef.current?.progressOffset(40);
  }, [padInit, ledInit, autoPlayRemoveGuide]);

  /** Lets go of the open pack's audio, runners, controller and screen lock; the state is the caller's. */
  const releasePack = useCallback(() => {
    // Fingers held back stay so until the pads let them go: their release is no press in the next pack.
    touchPrimingRef.current = null;
    audioStartRequests.abandon();
    settleTouchPriming();
    pendingInterruptionClearRef.current = null;
    interruptionRevisionRef.current++;
    interruptedRef.current = false;
    pausedGuideRef.current = false;
    soundEngineRef.current?.destroy();
    playerHoldsRef.current.clear();
    autoPlayPadsRef.current.clear();
    pressedKeysRef.current.clear();
    recorderRef.current = new Recorder();
    traceLogRef.current = false;
    traceLogSequenceRef.current = [];
    autoPlayListenerRef.current = null;
    chainRef.current = 0;
    controllerPadsRef.current.clear();
    ledRunnerRef.current?.stop();
    autoPlayRunnerRef.current?.stop();
    wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
    wakeLockRequestRef.current = null;
    soundEngineRef.current = null;
    ledRunnerRef.current = null;
    autoPlayRunnerRef.current = null;
    channelManagerRef.current = null;
    unipackRef.current = null;
    autoPlayBackupRef.current = null;
    midiRef.current?.release();
    midiRef.current = null;
    midiListenerRef.current = null;
  }, [audioStartRequests, settleTouchPriming]);

  const unload = useCallback(() => {
    usageTracker.unloaded();
    loadRevisionRef.current++;
    releasePack();
    setState((prev) => {
      if (prev.theme) releaseThemeUrls(prev.theme);
      return {
        ...prev,
        autoPlayEnabled: false,
        autoPlayPlaying: false,
        autoPlayControlsVisible: false,
        autoPlayProgress: 0,
        autoPlayTotal: 0,
        practiceMode: false,
        stepPractice: false,
        proLightMode: false,
        recording: false,
        traceLog: false,
        traceLogSequence: [],
        autoMappingActive: false,
        autoMappingProgress: 0,
        autoMappingTotal: 0,
        autoPlayRestoring: false,
        autoPlayBackupAvailable: false,
        hideUI: false,
        chain: 0,
        loaded: false,
        loading: false,
        unipack: null,
        padStates: [],
        chainStates: [],
        errors: [],
        soundLoadReport: null,
        midiConnected: false,
        midiInputName: null,
        midiOutputName: null,
        midiRequestedProfile: midiProfileRef.current,
        midiResolvedProfile: 'none',
        theme: getDefaultTheme(),
      };
    });
  }, [usageTracker, releasePack]);

  /**
   * Opens a pack; `savedAutoPlay` is the autoPlay stored for it, played in place of the archive's.
   * Resolves false when the pack could not be opened; the reason is left in `errors`. Resolves null
   * when a later load or a quit replaced this one: the player belongs to that, so leave it alone.
   * `releaseArchive` consumes the bytes after parsing. Callers that save must read the File again.
   */
  const loadUniPack = useCallback(async (zipData: ArrayBuffer, savedAutoPlay?: StoredAutoPlay, options: { releaseArchive?: boolean } = {}): Promise<boolean | null> => {
    unload();
    // A later load or a quit unloads this one, and that unload already destroyed the sound engine
    // this load made. Going on would set up a second pack whose keyboard and timers nobody owns.
    const revision = loadRevisionRef.current;
    const superseded = () => revision !== loadRevisionRef.current;
    const playPreferences = readPlayPreferences();

    setState((prev) => ({ ...prev, loading: true, loadProgress: 0, loadPhase: 'Reading archive...', errors: [], soundLoadReport: null }));

    try {
      let unipack: UniPackData;
      let applicableAutoPlay = savedAutoPlay;
      try {
        unipack = await parseUniPack(zipData, (phase) => {
          if (!superseded()) setState((prev) => ({ ...prev, loadPhase: phase }));
        });
        if (savedAutoPlay && savedAutoPlay.timingVersion !== 1 && unipack.autoPlay && !superseded()) {
          const legacy = await readLegacyAutoPlaySnapshot(zipData, unipack);
          if (legacy) applicableAutoPlay = refreshOriginalAutoPlay(savedAutoPlay, unipack.autoPlay.elements, legacy.elements);
        }
        if (applicableAutoPlay && unipack.autoPlay) {
          restoreOriginalChainOrigins(applicableAutoPlay.current, unipack.autoPlay.elements);
          restoreOriginalChainOrigins(applicableAutoPlay.backup, unipack.autoPlay.elements);
        }
      } finally {
        // The extracted sounds own their bytes. Release before inspection makes its copies.
        if (options.releaseArchive) releaseArrayBuffer(zipData);
      }
      // Nothing plays before a lowered volume is known: opening a pack must not raise it.
      await playPreferences;
      if (superseded()) return null;
      if (applicableAutoPlay && unipack.autoPlay) unipack.autoPlay = { elements: applicableAutoPlay.current };
      autoPlayBackupRef.current = applicableAutoPlay && unipack.autoPlay ? applicableAutoPlay.backup : null;
      unipackRef.current = unipack;

      const { buttonX, buttonY, chain: chainCount } = unipack.info;

      padStatesRef.current = Array.from({ length: buttonX }, () =>
        Array.from({ length: buttonY }, () => ({
          color: 'transparent',
          pressed: false,
          pressedIsWinning: false,
          guide: false,
          guideTargetWallTimeMs: null,
        })),
      );
      chainStatesRef.current = Array.from({ length: CIRCLE_ARRAY_SIZE }, (_, i) => ({
        color: 'transparent',
        active: i === CHAIN_INDEX_OFFSET,
        guide: false,
      }));

      traceLogSequenceRef.current = Array.from({ length: chainCount }, () => []);

      const cm = new ChannelManager(buttonX, buttonY);
      channelManagerRef.current = cm;
      chainRef.current = 0;
      cm.add(-1, CHAIN_INDEX_OFFSET, Channel.CHAIN, -1, 3);
      for (const [c, code] of WATERMARK_LEDS) cm.add(-1, c, Channel.UI_UNIPAD, -1, code);
      setRoundLightsVisible(cm, !optionPanelOpenRef.current && watermarkRef.current);
      // Android: proLightMode defaults to false → LED channel ignored on chain buttons
      cm.setCirIgnore(Channel.LED, true);

      setState((prev) => ({ ...prev, loadPhase: 'Loading audio...' }));

      const soundEngine = new SoundEngine(
        unipack,
        () => chainRef.current,
        setChain,
        (loaded, total) => {
          if (superseded()) return;
          setState((prev) => ({
            ...prev,
            loadProgress: Math.round((loaded / total) * 100),
            loadPhase: `Loading audio... (${loaded}/${total})`,
          }));
        },
      );
      soundEngineRef.current = soundEngine;
      const inspector = createAudioInspector();
      let soundReport: SoundLoadReport;
      try {
        soundReport = await soundEngine.load(inspector);
      } finally {
        inspector.close();
      }
      if (superseded()) return null;
      if (allSoundsFailed(soundReport)) {
        // Nothing would sound, so the player does not open; the report says why and offers a retry.
        console.error('Failed to load UniPack: none of its sounds loaded', soundReport.failures);
        usageTracker.packLoadFailed();
        releasePack();
        setState((prev) => ({ ...prev, loading: false, soundLoadReport: soundReport }));
        return false;
      }
      soundEngine.setVolume(volumeLevelRef.current, MAX_VOLUME_LEVEL);

      soundEngine.onInterrupted = () => interruptPlaybackRef.current();

      const ledListener: LedRunnerListener = {
        onPadLedTurnOn: (x: number, y: number, color: number, velocity: number) => {
          cm.add(x, y, Channel.LED, color, velocity);
          refreshPad(x, y);
          scheduleFlush();
        },
        onPadLedTurnOff: (x: number, y: number) => {
          cm.remove(x, y, Channel.LED);
          refreshPad(x, y);
          scheduleFlush();
        },
        // `c` is a circle index (keyLed `o * n`), which Android sends with sendFunctionKeyLed;
        // sendChainLed added 8 and dropped indices above 7.
        onChainLedTurnOn: (c: number, color: number, velocity: number) => {
          cm.add(-1, c, Channel.LED, color, velocity);
          refreshChain(c);
          scheduleFlush();
        },
        onChainLedTurnOff: (c: number) => {
          cm.remove(-1, c, Channel.LED);
          refreshChain(c);
          scheduleFlush();
        },
      };

      const ledRunner = new LedRunner(
        unipack,
        ledListener,
        () => chainRef.current,
        setChain,
        playbackTicker.current!,
      );
      ledRunner.setSuspended(document.hidden);
      ledRunnerRef.current = ledRunner;

      if (unipack.keyLedExist) {
        ledRunner.launch();
      }

      if (unipack.autoPlayExist && unipack.autoPlay) {
        const autoPlayListener: AutoPlayListener = {
          onStart: () => {
            const startingMode = playModeOf(stateRef.current);

            if (startingMode === 'stepPractice') {
              autoPlayRunnerRef.current?.pause();
              if (autoPlayRunnerRef.current) {
                autoPlayRunnerRef.current.stepMode = true;
              }
            }

            setState((prev) => ({
              ...prev,
              autoPlayControlsVisible: unipack.info.squareButton,
              autoPlayProgress: 0,
              autoPlayTotal: unipack.autoPlay?.elements.length ?? 0,
              autoPlayPlaying: startingMode === 'stepPractice' ? false : prev.autoPlayPlaying,
            }));
          },
          onPadTouchOn: (x: number, y: number, pressedAt: number) => {
            padTouchOn(x, y, AUTO_PLAY_INPUT, pressedAt);
          },
          onPadTouchOff: (x: number, y: number, releasedAt: number) => { padTouchOff(x, y, AUTO_PLAY_INPUT, releasedAt); },
          onChainChange: (c: number) => { setChain(c); },
          onGuidePadOn: (x: number, y: number, targetWallTimeMs: number) => {
            cm.add(x, y, Channel.GUIDE, -1, 17);
            refreshPad(x, y);
            if (padStatesRef.current[x]?.[y]) {
              padStatesRef.current[x][y] = {
                ...padStatesRef.current[x][y],
                guide: true,
                guideTargetWallTimeMs: targetWallTimeMs,
              };
            }
            scheduleFlush();
          },
          onGuidePadOff: (x: number, y: number) => {
            cm.remove(x, y, Channel.GUIDE);
            refreshPad(x, y);
            if (padStatesRef.current[x]?.[y]) {
              padStatesRef.current[x][y] = {
                ...padStatesRef.current[x][y],
                guide: false,
                guideTargetWallTimeMs: null,
              };
            }
            scheduleFlush();
          },
          // The countdown ramp goes to the launchpad only, as on Android; writing it into the
          // GUIDE channel faded the on-screen guide pad from orange to white and green.
          onGuideLedUpdate: (x: number, y: number, velocity: number) => {
            midiRef.current?.sendPadLed(x, y, velocity);
          },
          onGuideChainOn: (c: number) => {
            const cirIdx = c + CHAIN_INDEX_OFFSET;
            cm.add(-1, cirIdx, Channel.GUIDE, -1, 17);
            if (chainStatesRef.current[cirIdx]) {
              chainStatesRef.current[cirIdx] = { ...chainStatesRef.current[cirIdx], guide: true };
            }
            refreshChain(cirIdx);
            scheduleFlush();
          },
          onRemoveGuide: () => {
            autoPlayRemoveGuide();
          },
          onProgressUpdate: (progress: number) => {
            setState((prev) => ({ ...prev, autoPlayProgress: progress }));
          },
          onEnd: () => {
            pausedGuideRef.current = false;
            if (autoPlayRunnerRef.current) {
              autoPlayRunnerRef.current.practiceGuide = false;
              // stepMode stayed on, so pad presses were still consumed as step input.
              autoPlayRunnerRef.current.stepMode = false;
              autoPlayRunnerRef.current.resetStepState();
            }
            for (let x = 0; x < unipack.info.buttonX; x++) {
              for (let y = 0; y < unipack.info.buttonY; y++) padTouchOff(x, y, AUTO_PLAY_INPUT);
            }
            autoPlayRemoveGuide();
            const feedback = !unipack.keyLedExist;
            feedbackLightRef.current = feedback;
            setState((prev) => ({
              ...prev,
              autoPlayEnabled: false,
              autoPlayPlaying: false,
              autoPlayControlsVisible: false,
              autoPlayProgress: 0,
              practiceMode: false,
              stepPractice: false,
              ledEnabled: unipack.keyLedExist ? true : prev.ledEnabled,
              feedbackLight: feedback,
            }));
            if (unipack.keyLedExist) ledRunnerRef.current?.launch();
          },
        };

        const soundPushToNum = (c: number, x: number, y: number, num: number) => {
          soundEngine.soundPushToNum(c, x, y, num);
        };

        autoPlayListenerRef.current = autoPlayListener;
        const autoPlayRunner = new AutoPlayRunner(
          unipack,
          autoPlayListener,
          () => chainRef.current,
          setChain,
          soundPushToNum,
          (c, x, y, num) => ledPushToNum(unipack, c, x, y, num),
          playbackTicker.current!,
        );
        autoPlayRunner.setSuspended(document.hidden);
        autoPlayRunnerRef.current = autoPlayRunner;

        setState((prev) => ({
          ...prev,
          autoPlayTotal: unipack.autoPlay!.elements.length,
        }));
      }

      // Android initSetting(): keyLedExist에 따라 초기 상태 설정
      const initFeedbackLight = !unipack.keyLedExist;
      const initLedEnabled = unipack.keyLedExist;
      feedbackLightRef.current = initFeedbackLight;

      setState((prev) => {
        if (prev.theme) releaseThemeUrls(prev.theme);
        return {
          ...prev,
          loaded: true,
          loading: false,
          loadPhase: '',
          unipack,
          autoPlayBackupAvailable: autoPlayBackupRef.current !== null,
          chain: 0,
          padStates: padStatesRef.current.map((row) => row.map((p) => ({ ...p }))),
          chainStates: chainStatesRef.current.map((c) => ({ ...c })),
          errors: unipack.errors,
          soundLoadReport: soundReport.failures.length > 0 ? soundReport : null,
          criticalError: false,
          traceLogSequence: traceLogSequenceRef.current.map((seq) => [...seq]),
          feedbackLight: initFeedbackLight,
          ledEnabled: initLedEnabled,
          midiConnected: false,
          midiInputName: null,
          midiOutputName: null,
          midiRequestedProfile: midiProfileRef.current,
          midiResolvedProfile: 'none',
          theme: getDefaultTheme(),
        };
      });

      if (soundsFailedToLoad(soundReport)) usageTracker.packLoadPartlyFailed();
      else usageTracker.packLoadSucceeded();

      requestScreenWakeLock();

      // Opening a pack never shows the browser's device prompt; only the connect button asks. A
      // browser that already granted the devices reconnects here without asking.
      const midi = new MidiConnection();
      midiRef.current = midi;
      const midiListener: MidiControllerListener = {
        onPadTouch: (x: number, y: number, pressed: boolean) => {
          if (optionPanelOpenRef.current) return;
          const info = unipackRef.current?.info;
          if (!info || x < 0 || y < 0 || x >= info.buttonX || y >= info.buttonY) return;
          const pads = controllerPadsRef.current;
          const key = `${x},${y}`;
          if (pressed) {
            // A press without a release in between replaces the first, as in the sound engine.
            if (pads.has(key)) userPadTouchOff(x, y, MIDI_INPUT);
            pads.set(key, [x, y]);
            userPadTouchOn(x, y, 'midi', MIDI_INPUT);
          } else if (pads.delete(key)) {
            userPadTouchOff(x, y, MIDI_INPUT);
          }
        },
        onChainTouch: (c: number) => {
          if (optionPanelOpenRef.current) return;
          selectChain(c);
        },
        onResync: syncMidiStateToDevice,
        onFunctionKey: (key: number) => {
          if (audioStartShown()) return;
          if (!optionPanelOpenRef.current) {
            switch (key) {
              case 0: toggleFeedbackLightRef.current(); break;
              case 1: toggleLedRef.current(); break;
              // Cycles none -> autoPlay -> guidePlay -> stepPractice like Android/iOS; it used to
              // toggle autoPlay only, so the hardware could never reach guide or step practice.
              case 2: cyclePlayModeRef.current?.(); break;
              case 3: midiToggleOptionPanelRef.current?.(); break;
              case 4:
              case 5:
              case 6:
              case 7:
                toggleWatermarkRef.current();
                break;
            }
            return;
          }

          switch (key) {
            case 0: toggleFeedbackLightRef.current(); break;
            case 1: toggleLedRef.current(); break;
            case 2: cyclePlayModeRef.current?.(); break;
            case 3: midiToggleOptionPanelRef.current?.(); break;
            case 4: toggleHideUiRef.current(); break;
            case 5: toggleWatermarkRef.current(); break;
            case 6: toggleProLightModeRef.current(); break;
            case 7: midiQuitRef.current?.(); break;
            case 8:
            case 9:
            case 10:
            case 11:
            case 12:
            case 13:
            case 14:
            case 15:
              setVolumeLevelRef.current(15 - key);
              break;
          }
        },
      };
      midiListenerRef.current = midiListener;
      void midi.reconnectIfAllowed(midiListener, {
        profile: midiProfileRef.current,
        onStatusChange: status => { if (midiRef.current === midi) applyControllerStatus(status); },
      });
      return true;
    } catch (err) {
      if (superseded()) return null;
      console.error('Failed to load UniPack:', err);
      usageTracker.packLoadFailed();
      // A pack that did not open must not keep its audio or count as open for the screen lock.
      releasePack();
      setState((prev) => ({
        ...prev,
        loading: false,
        criticalError: true,
        errors: [err instanceof Error ? err.message : String(err)],
      }));
      return false;
    }
  }, [
    unload,
    releasePack,
    audioStartShown,
    readPlayPreferences,
    setChain,
    selectChain,
    usageTracker,
    padTouchOn,
    userPadTouchOn,
    userPadTouchOff,
    padTouchOff,
    refreshPad,
    refreshChain,
    scheduleFlush,
    autoPlayRemoveGuide,
    applyControllerStatus,
    requestScreenWakeLock,
    syncMidiStateToDevice,
  ]);

  const applyFeedbackLight = useCallback((enabled: boolean) => {
    if (feedbackLightRef.current !== enabled) padInit();
    feedbackLightRef.current = enabled;
    setState((prev) => ({ ...prev, feedbackLight: enabled }));
  }, [padInit]);

  /** Not saved: each pack opens, and each auto-play ends, with the pack's own rule (light off
   *  when the pack has its own lights), so a choice lasts until then. */
  const setFeedbackLight = applyFeedbackLight;

  const toggleFeedbackLight = useCallback(() => {
    setFeedbackLight(!feedbackLightRef.current);
  }, [setFeedbackLight]);
  toggleFeedbackLightRef.current = toggleFeedbackLight;

  const setVolumeLevel = useCallback((level: number) => {
    applyVolumeLevel(level);
    choosePlayPreference('volumeLevel', String(volumeLevelRef.current));
  }, [applyVolumeLevel, choosePlayPreference]);
  setVolumeLevelRef.current = setVolumeLevel;

  const toggleLed = useCallback(() => {
    const lr = ledRunnerRef.current;
    const cm = channelManagerRef.current;
    if (!lr || !cm) return;

    setState((prev) => {
      const newEnabled = !prev.ledEnabled;
      if (newEnabled) {
        lr.launch();
      } else {
        lr.stop();
        ledInit();
      }
      return { ...prev, ledEnabled: newEnabled };
    });
  }, [ledInit]);
  toggleLedRef.current = toggleLed;

  const toggleRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder.recording) {
      recorder.stop();
      const autoPlayText = recorder.exportAsAutoPlay();
      // Android: 클립보드에 복사 + 파일 다운로드
      navigator.clipboard?.writeText(autoPlayText).catch(() => {});
      const blob = new Blob([autoPlayText], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'autoPlay';
      // Firefox needs the anchor in the document, and revoking synchronously after click() let
      // Firefox/Safari abort the download before it started.
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
      }, 0);
      setState((prev) => ({ ...prev, recording: false }));
    } else {
      recorder.start(chainRef.current);
      setState((prev) => ({ ...prev, recording: true }));
    }
  }, []);

  const toggleHideUI = useCallback(() => {
    setState((prev) => ({ ...prev, hideUI: !prev.hideUI }));
  }, []);
  toggleHideUiRef.current = toggleHideUI;

  const setWatermark = useCallback((enabled: boolean) => {
    applyWatermark(enabled);
    choosePlayPreference('watermark', String(enabled));
  }, [applyWatermark, choosePlayPreference]);

  const toggleWatermark = useCallback(() => {
    setWatermark(!watermarkRef.current);
  }, [setWatermark]);
  toggleWatermarkRef.current = toggleWatermark;

  const setSlideMode = useCallback((enabled: boolean) => {
    setState((prev) => ({ ...prev, slideMode: enabled }));
    choosePlayPreference('slideMode', String(enabled));
  }, [choosePlayPreference]);

  const setTraceLogStyle = useCallback((style: TraceLogStyle) => {
    setState((prev) => ({ ...prev, traceLogStyle: style }));
    choosePlayPreference('traceLogStyle', style);
  }, [choosePlayPreference]);

  const toggleProLightMode = useCallback(() => {
    const cm = channelManagerRef.current;
    setState((prev) => {
      const next = !prev.proLightMode;
      if (cm) {
        cm.setCirIgnore(Channel.LED, !next);
        refreshAllChains();
      }
      return { ...prev, proLightMode: next };
    });
  }, [refreshAllChains]);
  toggleProLightModeRef.current = toggleProLightMode;

  const toggleTraceLog = useCallback(() => {
    setState((prev) => {
      const next = !prev.traceLog;
      traceLogRef.current = next;
      return { ...prev, traceLog: next };
    });
  }, []);
  toggleTraceLogRef.current = toggleTraceLog;

  const clearTraceLog = useCallback(() => {
    const unipack = unipackRef.current;
    if (!unipack) return;
    const { chain: chainCount } = unipack.info;
    traceLogSequenceRef.current = Array.from({ length: chainCount }, () => []);
    setState((prev) => ({
      ...prev,
      traceLogSequence: traceLogSequenceRef.current.map((seq) => [...seq]),
    }));
  }, []);

  const setMidiProfile = useCallback((profile: LaunchpadProfile) => {
    midiProfileRef.current = profile;
    // Applied at once as on Android and iOS; the connection then reports the model now in use
    // through applyControllerStatus, which releases the pads held before and redraws the board on
    // the device.
    midiRef.current?.setProfile(profile);
    setState((prev) => ({
      ...prev,
      midiRequestedProfile: profile,
    }));
  }, []);

  const midiForConnecting = useCallback(() => {
    const midi = midiRef.current ?? new MidiConnection();
    midiRef.current = midi;
    const options = {
      profile: midiProfileRef.current,
      onStatusChange: (status: MidiConnectionStatus) => { if (midiRef.current === midi) applyControllerStatus(status); },
    };
    return { midi, listener: midiListenerRef.current ?? IDLE_CONTROLLER, options };
  }, [applyControllerStatus]);

  const connectMidi = useCallback(async (): Promise<MidiConnectResult> => {
    const { midi, listener, options } = midiForConnecting();
    const result = await midi.connect(listener, options);
    if (midiRef.current !== midi) return 'superseded';
    return result;
  }, [midiForConnecting]);

  /** Connects devices the browser already allowed, without its prompt, unless one is connected. */
  const reconnectMidi = useCallback(async () => {
    if (midiRef.current?.connected) return;
    const { midi, listener, options } = midiForConnecting();
    await midi.reconnectIfAllowed(listener, options);
  }, [midiForConnecting]);

  const disconnectMidi = useCallback(() => {
    releaseControllerPads();
    midiRef.current?.disconnect();
    setState((prev) => ({
      ...prev,
      midiConnected: false,
      midiInputName: null,
      midiOutputName: null,
      midiResolvedProfile: 'none',
    }));
  }, [releaseControllerPads]);

  const setMidiUiContext = useCallback((context: {
    optionPanelOpen: boolean;
    onToggleOptionPanel?: (() => void) | null;
    onQuit?: (() => void) | null;
  }) => {
    // Opening the panel lets go of what the hands hold; those keys and buttons play again only
    // once released, since their releases are no longer tracked.
    if (context.optionPanelOpen && !optionPanelOpenRef.current) {
      releaseControllerPads();
      releaseKeyboardPads();
    }
    optionPanelOpenRef.current = context.optionPanelOpen;
    midiToggleOptionPanelRef.current = context.onToggleOptionPanel ?? null;
    midiQuitRef.current = context.onQuit ?? null;
    applyChainSelectionVisibility();
  }, [applyChainSelectionVisibility, releaseControllerPads, releaseKeyboardPads]);

  const loadTheme = useCallback(async (zipData: ArrayBuffer, isCurrent: () => boolean = () => true) => {
    const revision = loadRevisionRef.current;
    const superseded = () => revision !== loadRevisionRef.current || !isCurrent();
    try {
      const theme = await loadThemeFromZip(zipData);
      if (superseded()) {
        releaseThemeUrls(theme);
        return;
      }
      setState((prev) => {
        if (prev.theme) releaseThemeUrls(prev.theme);
        return { ...prev, theme };
      });
    } catch (err) {
      if (superseded()) return;
      console.error('Failed to load theme:', err);
      const defaultTheme = getDefaultTheme();
      setState((prev) => {
        if (prev.theme) releaseThemeUrls(prev.theme);
        return { ...prev, theme: defaultTheme };
      });
      throw err;
    }
  }, []);

  /** Plays `autoPlay` from now on, keeping its backup for restoring. */
  const installAutoPlay = useCallback((unipack: UniPackData, autoPlay: StoredAutoPlay) => {
    unipack.autoPlay = { elements: autoPlay.current };
    autoPlayBackupRef.current = autoPlay.backup;

    const runner = autoPlayRunnerRef.current;
    const listener = autoPlayListenerRef.current;
    const soundEngine = soundEngineRef.current;
    if (runner && listener && soundEngine) {
      runner.stop();
      const newRunner = new AutoPlayRunner(
        unipack,
        listener,
        () => chainRef.current,
        setChain,
        (c, x, y, num) => soundEngine.soundPushToNum(c, x, y, num),
        (c, x, y, num) => ledPushToNum(unipack, c, x, y, num),
        playbackTicker.current!,
      );
      newRunner.setSuspended(document.hidden);
      autoPlayRunnerRef.current = newRunner;
    }

    setState((prev) => ({
      ...prev,
      unipack,
      autoPlayTotal: autoPlay.current.length,
      autoPlayProgress: 0,
      autoPlayBackupAvailable: true,
    }));
  }, [setChain]);

  /**
   * Replaces the open pack's autoPlay with what `next` makes of it. Playback stops first and one
   * change runs at a time. The new autoPlay is used only after `persist` stored it, so a failed
   * save leaves the pack playing the autoPlay it had.
   */
  const editAutoPlay = useCallback(async (
    next: (unipack: UniPackData, autoPlay: AutoPlay) => Promise<StoredAutoPlay | null>,
    persist: PersistAutoPlay,
    busy: 'autoMappingActive' | 'autoPlayRestoring',
  ): Promise<AutoPlayEditResult> => {
    const unipack = unipackRef.current;
    const autoPlay = unipack?.autoPlay;
    if (!unipack || !autoPlay || autoPlayEditingRef.current) return 'cancelled';
    autoPlayEditingRef.current = true;
    setState((prev) => ({ ...prev, [busy]: true }));
    try {
      if (stateRef.current.autoPlayEnabled) await switchPlayMode(playModeOf(stateRef.current));
      const edited = await next(unipack, autoPlay);
      if (!edited || unipackRef.current !== unipack) return 'cancelled';
      await persist(edited);
      if (unipackRef.current !== unipack) return 'cancelled';
      installAutoPlay(unipack, edited);
      return 'saved';
    } catch (error) {
      console.error('Saving the autoPlay failed:', error);
      return 'failed';
    } finally {
      autoPlayEditingRef.current = false;
      setState((prev) => ({ ...prev, [busy]: false }));
    }
  }, [switchPlayMode, installAutoPlay]);

  /** Auto mapping: the current autoPlay becomes the backup of the mapped one. */
  const startAutoMapping = useCallback((persist: PersistAutoPlay) => editAutoPlay(async (unipack, autoPlay) => {
    setState((prev) => ({ ...prev, autoMappingProgress: 0, autoMappingTotal: 0 }));
    const mapped = await new Promise<AutoPlay>((resolve, reject) => autoPlayMap(autoPlay, unipack.soundTable, {
      onStart: () => {},
      onGetWorkSize: (size) => setState((prev) => ({ ...prev, autoMappingTotal: size })),
      onProgress: (progress) => setState((prev) => ({ ...prev, autoMappingProgress: progress })),
      onDone: resolve,
      onError: reject,
    }));
    return { current: mapped.elements, backup: saveChainOrigins(autoPlay.elements), timingVersion: 1 };
  }, persist, 'autoMappingActive'), [editAutoPlay]);

  /** Swaps the current autoPlay with its backup, so restoring again swaps them back. */
  const restoreAutoPlay = useCallback((persist: PersistAutoPlay) => editAutoPlay(async (_unipack, autoPlay) => {
    const backup = autoPlayBackupRef.current;
    return backup ? { current: saveChainOrigins(backup), backup: saveChainOrigins(autoPlay.elements), timingVersion: 1 } : null;
  }, persist, 'autoPlayRestoring'), [editAutoPlay]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) interruptPlayback();
      else {
        settleInterruption();
        ledRunnerRef.current?.setSuspended(false);
        requestScreenWakeLock();
        // Restoring an audio connection never releases the sequencer or restores old sources.
        void soundEngineRef.current?.setSuspended(false).catch(() => {});
        syncMidiStateToDevice();
      }
    };
    const handleBlur = () => interruptPlayback();
    // A page being left runs no later task, so its lights and the controller are cleared at once.
    const handlePageHide = () => {
      interruptPlayback();
      settleInterruption();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const restoreVisibleAudio = (event: Event) => {
      settleInterruption();
      const sound = soundEngineRef.current;
      // Audio that never ran starts only as the finger lifts; audio that ran resumes as it goes down.
      if (fingerGoingDown(event) && !sound?.hasRun) return;
      // A start being prepared, or a first touch whose lift will, already asks for the audio; a press
      // must not add a second request.
      if (document.hidden || playerInputHeld() || audioStartRequests.active || touchPrimingRef.current
        || !interruptedRef.current) return;
      const revision = interruptionRevisionRef.current;
      requestScreenWakeLock();
      syncMidiStateToDevice();
      if (!sound) return;
      void sound.setSuspended(false).then(() => {
        if (sound !== soundEngineRef.current || revision !== interruptionRevisionRef.current || document.hidden || keyboardBlockedRef.current) return;
        if (sound.context.state !== 'running') sound.stopAll();
        else if (!autoPlayRunnerRef.current?.active) interruptedRef.current = false;
      }).catch(() => {
        if (sound === soundEngineRef.current && revision === interruptionRevisionRef.current) sound.stopAll();
      });
    };
    const handleFocus = restoreVisibleAudio;
    for (const type of ['pointerdown', 'touchend', 'keydown'] as const) {
      document.addEventListener(type, restoreVisibleAudio, { capture: true, passive: true });
    }

    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('pagehide', handlePageHide);
    const revisionRef = interruptionRevisionRef;
    return () => {
      settleInterruption();
      revisionRef.current++;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      for (const type of ['pointerdown', 'touchend', 'keydown'] as const) {
        document.removeEventListener(type, restoreVisibleAudio, { capture: true });
      }
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [interruptPlayback, settleInterruption, requestScreenWakeLock, syncMidiStateToDevice, playerInputHeld, audioStartRequests]);

  useEffect(() => {
    const revisionRef = loadRevisionRef;
    return () => {
      revisionRef.current++;
      audioStartRequests.abandon();
      soundEngineRef.current?.destroy();
      ledRunnerRef.current?.stop();
      autoPlayRunnerRef.current?.stop();
      midiRef.current?.release();
      wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
      wakeLockRequestRef.current = null;
      visualFlushRef.current = null;
    };
  }, [audioStartRequests]);

  return {
    state,
    loadUniPack,
    unload,
    padTouchOn: screenPadTouchOn,
    padTouchOff: screenPadTouchOff,
    pointerEnd: screenPointerEnd,
    setChain: selectChain,
    playMode,
    switchPlayMode,
    autoPlayPlayPause,
    audioStart,
    retryAudioStart: () => audioStartRequests.retry(),
    cancelAudioStart: () => audioStartRequests.cancel(),
    autoPlayPrev,
    autoPlayNext,
    toggleFeedbackLight,
    setFeedbackLight,
    toggleLed,
    toggleRecording,
    toggleHideUI,
    toggleWatermark,
    setWatermark,
    readPlayPreferences,
    setSlideMode,
    toggleTraceLog,
    setTraceLogStyle,
    clearTraceLog,
    toggleProLightMode,
    loadTheme,
    setMidiProfile,
    connectMidi,
    reconnectMidi,
    disconnectMidi,
    setMidiUiContext,
    setKeyboardBlocked,
    setVolumeLevel,
    /** Call synchronously from the tap that opens a pack, so that pack plays from its first press;
     *  `fromTap` false where a pack opens without one (see `prepareAudioContext`). */
    prepareAudio: (fromTap: boolean) => {
      prepareAudioContext(fromTap);
      return soundEngineRef.current?.resume();
    },
    startAutoMapping,
    restoreAutoPlay,
    setPlayerPadListener,
  };
}
