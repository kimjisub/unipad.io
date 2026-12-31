'use client';

import { beginStoreDownloadReport, retryStoreDownloadReports } from '@/lib/downloadAccounting';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { AnimatePresence } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { useWindowKeyDown } from '@/hooks/useWindowKeyDown';
import { useUniPadEngine, type PlayMode } from './useUniPadEngine';
import { PadGrid } from './PadGrid';
import { ChainBar } from './ChainBar';
import { ControlPanel } from './ControlPanel';
import { OptionPanel } from './OptionPanel';
import { packCover } from '@/lib/unipack/packCover';
import { MainScreen, ConfirmDialog } from './MainScreen';
import { StoreModal } from './StoreModal';
import { SkinImage } from './SkinImage';
import { LaunchpadSettingsModal } from './LaunchpadSettingsModal';
import { PackErrorDialog } from './PackErrorDialog';
import { ProblemMark } from './ProblemDialog';
import { SoundLoadNotice } from './SoundLoadNotice';
import { AudioStartNotice } from './AudioStartNotice';
import { usePackFolders } from './usePackFolders';
import { playMenuTitle } from './packTitle';
import { PlayToast, type PlayToastAction, type PlayToastNotice } from './PlayToast';
import { markPlayStarted, PLAY_OPEN_FAILED_ID, PLAY_OPEN_RETRY_ATTRIBUTE, PLAY_OPENING_ID } from './playOpenWatchdog';
import { toastDurationMs } from './toastDuration';
import { allSoundsFailed } from '@/lib/unipack/soundLoading';
import { besidePadsWidth, fitPadUnit, padGroupOffsetX, menuSideWidth } from './padGroupOffset';
import { describeStoreError } from './storeError';
import {
  readUniPackMetadata,
  packDisplayTitle,
  packNameFromFileName,
  saveUniPack,
  saveStoreUniPack,
  getUniPack,
  listUniPacks,
  deleteUniPack,
  updateUniPackLastOpened,
  saveUniPackAutoPlay,
  saveUniPackCover,
  toggleUniPackBookmark,
  saveTheme,
  getTheme,
  listThemes,
  deleteTheme,
  setSetting,
  getSetting,
} from '@/lib/unipack';
import {
  downloadStoreItem,
  fetchStoreItemsResult,
  getStoreYoutubeSearchUrl,
  runStoreDownloadStep,
  storeDownloadFailParams,
  subscribeStoreCount,
  subscribeStoreItems,
  type StoreItem,
} from '@/lib/store';
import type { StoredUniPack, StoredTheme, StoredAutoPlay } from '@/lib/unipack';
import { isLaunchpadProfile, type LaunchpadProfile } from '@/lib/unipack/MidiProfiles';
import type { MidiConnectResult } from '@/lib/unipack/MidiConnection';
import { hasZipEndRecord } from '@/lib/unipack/zipPreflight';
import { logAnalyticsEvent } from '@/lib/analytics/logAnalyticsEvent';
import { FirstPadGuide } from './FirstPadGuide';
import { firstPadWithSound } from './firstPadTarget';
import { sendHeldPress, tabStorage } from '@/lib/analytics/homeStartClicks';
import { useVisibleHeightFallback } from '@/hooks/useVisibleHeightFallback';
import { FULL_SCREEN_HEIGHT } from './screenHeight';

// A previous page can still have an IndexedDB write in flight after navigation. Keep successful
// pack records in order across page instances as well as across opens on the same page.
let lastPackWrite: Promise<void> = Promise.resolve();

const PACK_QUERY_KEY = 'pack';
const CODE_QUERY_KEY = 'code';
const MIDI_PROFILE_SETTING_KEY = 'midiProfile';

/** The bottom notice for each way a connection attempt ends; a superseded attempt says nothing. */
const MIDI_CONNECT_NOTICES = {
  connected: 'midiConnected',
  connectedWithoutSysEx: 'midiConnectedWithoutControl',
  noDevice: 'midiNoDevice',
  denied: 'midiDenied',
  unsupported: 'midiUnsupported',
  failed: 'midiFailed',
  superseded: null,
} as const satisfies Record<MidiConnectResult, string | null>;

const CHAIN_INDEX_OFFSET = 8;
const CIRCLE_ARRAY_SIZE = 32;
// Reserve a left strip so the floating ControlPanel never overlaps the pad grid.
// Mirrors the right-side chrome strip used on Android/iOS, just on the opposite edge
// to preserve the existing web layout.
// This is the minimum; the strip grows to the panel's rendered width (labels vary by locale).
const CHROME_STRIP_WIDTH = 96;
/** Set once the first-play guide ended or was closed; after that it starts only from the menu. */
const FIRST_PLAY_GUIDE_SETTING_KEY = 'firstPlayGuide';

const stopPress = (e: { stopPropagation: () => void }) => e.stopPropagation();
// The pads and chains of the player screen (the chains themselves hold their choices; see
// useUniPadEngine's selectChain) and the audio start indicator, which keep taking presses beside it.
const PRESSED_BESIDE_AUDIO_START = '[data-player-stage], [data-audio-start-notice]';

export function PlayPage() {
  const t = useTranslations('play.player');
  const tIssues = useTranslations('play.packIssues');
  const tSound = useTranslations('play.soundLoad');
  const tToast = useTranslations('play.toast');
  const tCommon = useTranslations('play.common');
  const tStore = useTranslations('play.store');
  useVisibleHeightFallback();
  const {
    state,
    loadUniPack,
    unload,
    padTouchOn,
    padTouchOff,
    pointerEnd,
    setChain,
    playMode,
    switchPlayMode,
    autoPlayPlayPause,
    audioStart,
    retryAudioStart,
    cancelAudioStart,
    autoPlayPrev,
    autoPlayNext,
    toggleFeedbackLight,
    toggleLed,
    toggleRecording,
    toggleHideUI,
    toggleWatermark,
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
    prepareAudio,
    startAutoMapping,
    restoreAutoPlay,
    setPlayerPadListener,
  } = useUniPadEngine();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const themeInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [savedPacks, setSavedPacks] = useState<StoredUniPack[]>([]);
  const [savedThemes, setSavedThemes] = useState<StoredTheme[]>([]);
  const [activeThemeId, setActiveThemeId] = useState<string | null>(null);
  const [restoringFromStorage, setRestoringFromStorage] = useState(true);
  const [optionPanelOpen, setOptionPanelOpen] = useState(false);
  const [storeOpen, setStoreOpen] = useState(false);
  /**
   * The first-play guide: "Play now" in the downloaded pack's row, then one outlined pad. It starts
   * from the empty screen's Get a pack for someone new, ends at the first pad that sounds, at autoplay
   * or when the menu's First-play guide is pressed again, and is then remembered so it does not come
   * back on its own.
   */
  const [firstRun, setFirstRun] = useState(false);
  /** The guide as it stands now, for a download that started before it was closed. */
  const firstRunRef = useRef(firstRun);
  useEffect(() => { firstRunRef.current = firstRun; }, [firstRun]);
  /** The pad part of the guide shown again from the menu, over the pack already open. */
  const [padGuideReplay, setPadGuideReplay] = useState(false);
  /**
   * True only when storage was read and holds no pack and no sign of earlier play: a pack ever
   * opened leaves lastUniPackId (emptied, not removed, when it is deleted). Unknown counts as earlier.
   */
  const [guideForNewcomer, setGuideForNewcomer] = useState(false);
  const endFirstRun = useCallback(() => {
    setFirstRun(false);
    setPadGuideReplay(false);
    setGuideForNewcomer(false);
    // Playing never waits for this: a failed write only means the guide may be offered again.
    setSetting(FIRST_PLAY_GUIDE_SETTING_KEY, 'done').catch(() => {});
  }, []);
  const [storeLoading, setStoreLoading] = useState(false);
  const [storeError, setStoreError] = useState<string | null>(null);
  const [storeWarning, setStoreWarning] = useState<string | null>(null);
  const [storeItems, setStoreItems] = useState<StoreItem[]>([]);
  const [downloadingStoreCode, setDownloadingStoreCode] = useState<string | null>(null);
  const [storeDownloadCancellable, setStoreDownloadCancellable] = useState(false);
  const [failedStoreCode, setFailedStoreCode] = useState<string | null>(null);
  const [failedStoreReason, setFailedStoreReason] = useState<string | null>(null);
  const [canceledStoreCode, setCanceledStoreCode] = useState<string | null>(null);
  const [preferredStoreCode, setPreferredStoreCode] = useState<string | null>(null);
  const [storeProgress, setStoreProgress] = useState(0);
  const [storeCount, setStoreCount] = useState(0);
  const [hasStoreUpdate, setHasStoreUpdate] = useState(false);
  const storeVisitedRef = useRef(false);
  const [toast, setToast] = useState<PlayToastNotice | null>(null);
  // Match the rendered notice directly; clearing it also restores the hint rows.
  const shortcutHintsHidden = toast !== null;
  /** The autoPlay change waiting for the user to confirm it. */
  const [pendingAutoPlayEdit, setPendingAutoPlayEdit] = useState<'map' | 'restore' | null>(null);

  /**
   * The store item a `?code=` link wants to install, held while the user decides.
   *
   * The link used to go straight from the store lookup into the download, so any
   * page able to navigate here could make the app fetch and unpack a file with no
   * say from the person at the keyboard. The lookup has already returned by the
   * time this is set, which is why the question can name the pack.
   */
  const [pendingShareItem, setPendingShareItem] = useState<StoreItem | null>(null);
  const [errorDialogShown, setErrorDialogShown] = useState(false);
  const [midiConnecting, setMidiConnecting] = useState(false);
  const [launchpadSettingsOpen, setLaunchpadSettingsOpen] = useState(false);
  const [lastPlayedPackId, setLastPlayedPackId] = useState<string | null>(null);
  const [loadingPackTitle, setLoadingPackTitle] = useState<string | null>(null);
  const centerStageRef = useRef<HTMLDivElement | null>(null);
  const [centerStageSize, setCenterStageSize] = useState({ width: 0, height: 0 });
  const [chromeStripWidth, setChromeStripWidth] = useState(CHROME_STRIP_WIDTH);
  const observeChromeStrip = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      setChromeStripWidth(Math.max(CHROME_STRIP_WIDTH, Math.ceil(node.getBoundingClientRect().width)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [hiddenStageSize, setHiddenStageSize] = useState({ width: 0, height: 0 });
  const observeHiddenStage = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setHiddenStageSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The browser's text size: the audio start indicator and the menu's columns are sized in rem and need room to match.
  const [rootFontSize, setRootFontSize] = useState(16);
  const [windowWidth, setWindowWidth] = useState(0);
  useLayoutEffect(() => {
    // Pages without styles (the unit tests' stand-in) keep 16.
    const read = () => {
      setRootFontSize(typeof getComputedStyle === 'function'
        ? parseFloat(getComputedStyle(document.documentElement).fontSize) || 16 : 16);
      setWindowWidth(window.innerWidth);
    };
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  const prevRecordingRef = useRef(false);
  const prevRecordingPackRef = useRef(state.unipack);
  const currentPackIdRef = useRef<string | null>(null);
  const storeUnsubscribeRef = useRef<(() => void) | null>(null);
  const storeItemsRef = useRef<StoreItem[]>([]);
  const toastTimerRef = useRef<number | null>(null);
  /** The message on screen, so a caller can take down only the notice it put up. */
  const toastMessageRef = useRef<string | null>(null);
  /** Whether the notice on screen carries a button (Undo). */
  const undoToastShownRef = useRef(false);
  /** Whether a finished autoPlay edit may offer Undo now: see `runAutoPlayEdit`. */
  const undoAllowedRef = useRef(false);
  const storeDownloadAbortRef = useRef<AbortController | null>(null);
  const triedUrlPackRestoreRef = useRef(false);
  const packOpenRevisionRef = useRef(0);
  const fileImportRequestRef = useRef<object | null>(null);
  /** The stored pack a retry after failed sounds opens again. */
  const [retryPackId, setRetryPackId] = useState<string | null>(null);
  const [soundDetailsOpen, setSoundDetailsOpen] = useState(false);
  // From here on the loading screen never turns into "couldn't open the player".
  useEffect(() => { markPlayStarted(); }, []);
  useEffect(() => {
    const revisionRef = packOpenRevisionRef;
    return () => { revisionRef.current++; };
  }, []);

  const rememberPack = useCallback((id: string, isCurrent: () => boolean) => {
    lastPackWrite = lastPackWrite.catch(() => {}).then(async () => {
      if (isCurrent()) await setSetting('lastUniPackId', id);
    });
    // Remembering an open is best effort, independent of its address, theme and result.
    void lastPackWrite.catch(error => console.warn('Could not remember the opened pack.', error));
  }, []);

  // With no pack open the address names none, not even the shared link that opened one: either would open it again.
  const syncPackUrl = useCallback((packId: string | null) => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (packId) {
      url.searchParams.set(PACK_QUERY_KEY, packId);
    } else {
      url.searchParams.delete(PACK_QUERY_KEY);
      url.searchParams.delete(CODE_QUERY_KEY);
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const beginPackOpen = useCallback(() => {
    const revision = ++packOpenRevisionRef.current;
    triedUrlPackRestoreRef.current = true;
    // Invalidate a decode already in the engine before waiting for storage or file reads.
    unload();
    currentPackIdRef.current = null;
    setLoadingPackTitle(null);
    syncPackUrl(null);
    return () => revision === packOpenRevisionRef.current;
  }, [unload, syncPackUrl]);

  const getPackIdFromUrl = useCallback((): string | null => {
    if (typeof window === 'undefined') return null;
    const value = new URLSearchParams(window.location.search).get(PACK_QUERY_KEY);
    return value?.trim() || null;
  }, []);

  const hideToast = useCallback(() => {
    setToast(null);
    toastMessageRef.current = null;
    undoToastShownRef.current = false;
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const showToast = useCallback((message: string, action?: PlayToastAction, durationMs = toastDurationMs(message, Boolean(action))) => {
    setToast({ message, action });
    toastMessageRef.current = message;
    undoToastShownRef.current = Boolean(action);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastMessageRef.current = null;
      undoToastShownRef.current = false;
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  /** An offer to undo a folder change ends with the list it was made in. */
  const dropUndoToast = useCallback(() => {
    if (undoToastShownRef.current) hideToast();
  }, [hideToast]);
  // A page kept by the browser for its Back button must not bring an old offer back.
  useEffect(() => {
    window.addEventListener('pagehide', dropUndoToast);
    return () => window.removeEventListener('pagehide', dropUndoToast);
  }, [dropUndoToast]);
  const folders = usePackFolders({ onLeaveView: dropUndoToast });
  const showNewPack = folders.showNewPack;
  const showFolderNotice = useCallback((message: string, action?: PlayToastAction, durationMs = toastDurationMs(message, Boolean(action))) => {
    const deadline = Date.now() + durationMs;
    let pressed = false;
    showToast(message, action && {
      label: action.label,
      onPress: () => {
        // Timers stop while a computer sleeps, so the notice can outlive its time.
        if (pressed || Date.now() > deadline) { hideToast(); return; }
        pressed = true;
        hideToast();
        action.onPress();
      },
    }, durationMs);
  }, [showToast, hideToast]);

  /** Take down a notice that no longer holds, unless another one has replaced it already. */
  const dismissToast = useCallback(
    (message: string) => {
      if (toastMessageRef.current === message) hideToast();
    },
    [hideToast],
  );

  const trackStoreEvent = useCallback((name: string, params?: Record<string, string | number | boolean>) => {
    logAnalyticsEvent(name, params);
  }, []);

  /** Reads the saved packs and themes; null when storage could not be read. */
  const refreshLists = useCallback(async () => {
    try {
      const [packs, themes] = await Promise.all([listUniPacks(), listThemes()]);
      setSavedPacks(packs);
      setSavedThemes(themes);
      return { packs, themes };
    } catch {
      /* IndexedDB unavailable */
      return null;
    }
  }, []);

  // 첫 화면의 웹 연주 누름은 첫 화면이 사라지기 전에 보내지 못할 수 있어, 남겨 둔 것을 여기서 한 번 보낸다.
  useEffect(() => {
    sendHeldPress(tabStorage(window), (name) => logAnalyticsEvent(name));
  }, []);

  // 페이지 로드 시 목록만 불러오기 (자동 재생 하지 않음)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const lists = await refreshLists();
        const themes = lists?.themes ?? [];
        // The list marks the saved theme a pack opens with; a deleted theme leaves only its setting.
        const savedThemeId = await getSetting('lastThemeId');
        if (!cancelled && savedThemeId && themes.some((theme) => theme.id === savedThemeId)) {
          setActiveThemeId(savedThemeId);
        }
        const savedMidiProfile = await getSetting(MIDI_PROFILE_SETTING_KEY);
        if (isLaunchpadProfile(savedMidiProfile)) {
          setMidiProfile(savedMidiProfile);
        }
        const savedLastPackId = await getSetting('lastUniPackId');
        if (!cancelled && savedLastPackId) setLastPlayedPackId(savedLastPackId);
        const guideRecord = await getSetting(FIRST_PLAY_GUIDE_SETTING_KEY);
        if (!cancelled) {
          setGuideForNewcomer(lists?.packs.length === 0 && savedLastPackId === null && guideRecord === null);
        }
      } catch {
        /* storage unavailable */
      }
      if (!cancelled) setRestoringFromStorage(false);
    })();
    return () => { cancelled = true; };
  }, [refreshLists, setMidiProfile]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    // Store metadata must never hold up local packs, even while Firebase is initializing.
    (async () => {
      let updateVersion = 0;
      let receivedLiveCount = false;
      const updateCount = async (count: number, fromCache: boolean) => {
        if (cancelled) return;
        const version = ++updateVersion;
        setStoreCount(count);
        const firstLiveCount = !fromCache && !receivedLiveCount;
        if (!fromCache) receivedLiveCount = true;
        // A visit before the first live count has already acknowledged that store.
        if (firstLiveCount && storeVisitedRef.current) {
          await setSetting('prevStoreCount', String(count)).catch(() => {});
          if (!cancelled && version === updateVersion) setHasStoreUpdate(false);
          return;
        }
        const prev = Number(await getSetting('prevStoreCount').catch(() => null) ?? '0');
        if (!cancelled && version === updateVersion) {
          setHasStoreUpdate(count > prev && !(fromCache && storeVisitedRef.current));
        }
      };
      const unsub = await subscribeStoreCount(updateCount);
      if (cancelled) unsub();
      else unsubscribe = unsub;
    })().catch(() => {
      // Keep the cached count when Firebase is unavailable.
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    storeItemsRef.current = storeItems;
  }, [storeItems]);

  useEffect(() => {
    if (!downloadingStoreCode) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [downloadingStoreCode]);

  // Partial warnings stay on the stage as a status, without interrupting the performance.
  useEffect(() => {
    setErrorDialogShown(state.criticalError && state.errors.length > 0);
  }, [state.loaded, state.criticalError, state.errors]);

  const applyLastTheme = useCallback(async (isCurrent: () => boolean) => {
    const lastThemeId = await getSetting('lastThemeId');
    if (!isCurrent() || !lastThemeId) return;
    const theme = await getTheme(lastThemeId);
    if (!isCurrent() || !theme) return;
    setActiveThemeId(lastThemeId);
    try {
      // Decoding the theme also waits; the engine must check before applying its result.
      await loadTheme(theme.zipData, isCurrent);
    } catch {
      if (!isCurrent()) return;
      showToast(tToast('themeFailed'));
      setActiveThemeId(null);
      await setSetting('lastThemeId', '');
    }
  }, [loadTheme, showToast, tToast]);

  const checkImportArchive = useCallback(async (file: File, invalidMessage: 'notUniPackFile' | 'notThemeFile') => {
    try {
      if (await hasZipEndRecord(file)) return true;
      showToast(tToast(invalidMessage));
    } catch {
      showToast(tToast('fileReadFailed'));
    }
    return false;
  }, [showToast, tToast]);

  const handleImportFile = useCallback(
    async (file: File) => {
      const request = {};
      fileImportRequestRef.current = request;
      const revision = packOpenRevisionRef.current;
      if (!await checkImportArchive(file, 'notUniPackFile')) return;
      // A footer read must not reopen a player the user quit or replaced while it waited.
      const isCurrent = fileImportRequestRef.current === request && revision === packOpenRevisionRef.current
        ? beginPackOpen() : () => false;
      if (isCurrent()) setRetryPackId(null);
      dropUndoToast();
      // Not a tap here: the import button's own tap already prepared the audio, and a dropped file has none.
      await prepareAudio(false);
      let buffer: ArrayBuffer;
      try {
        buffer = await file.arrayBuffer();
      } catch {
        showToast(tToast('fileReadFailed'));
        return;
      }
      // Until this import is saved, an auto mapping has no stored pack to go to.
      if (isCurrent()) currentPackIdRef.current = null;
      // Cancel opening the player, not importing the file into the library.
      const opened = isCurrent() ? await loadUniPack(buffer, undefined, { releaseArchive: true }) : null;
      if (isCurrent() && opened === false) {
        // Failed imports clear their own address; a replaced import owns no player state.
        currentPackIdRef.current = null;
        syncPackUrl(null);
      }

      // Parsing has consumed the first read. Keep the File, then read again only after decoding
      // so the archive does not overlap the decoder's temporary memory. Older browsers may retain it.
      let archive = buffer;
      if (archive.byteLength === 0) {
        try {
          archive = await file.arrayBuffer();
        } catch {
          // The decoded pack can still play even when the source file is no longer readable.
          if (isCurrent()) showToast(tToast('installFailed'));
          return;
        }
      }
      try {
        // Keep a readable imported archive in the library even if another open replaced it.
        const parsed = await readUniPackMetadata(archive);
        const id = await saveUniPack(archive, {
          ...parsed.info,
          fileName: packNameFromFileName(file.name),
          keyLedExist: parsed.keyLedExist,
          autoPlayExist: parsed.autoPlayExist,
          soundCount: parsed.soundCount,
          ledCount: parsed.ledCount,
          cover: parsed.cover,
        });
        // A retry reopens the imported pack from the library.
        if (isCurrent()) setRetryPackId(id);
        showNewPack();
        await refreshLists();
        if (!isCurrent() || opened !== true) return;
        currentPackIdRef.current = id;
        syncPackUrl(id);
        await applyLastTheme(isCurrent);
        rememberPack(id, isCurrent);
      } catch {
        /* storage error */
      }
    },
    [beginPackOpen, loadUniPack, prepareAudio, refreshLists, syncPackUrl, rememberPack, applyLastTheme, checkImportArchive, showToast, tToast, showNewPack, dropUndoToast],
  );

  const handleImportThemeFile = useCallback(
    async (file: File) => {
      if (!await checkImportArchive(file, 'notThemeFile')) return;
      let buffer: ArrayBuffer;
      try {
        buffer = await file.arrayBuffer();
      } catch {
        showToast(tToast('fileReadFailed'));
        return;
      }
      try {
        if (state.loaded) {
          await loadTheme(buffer);
        }

        const { loadThemeFromZip } = await import('@/lib/unipack');
        const parsed = await loadThemeFromZip(buffer.slice(0));
        const id = await saveTheme(buffer, parsed.metadata);
        setActiveThemeId(id);
        await setSetting('lastThemeId', id);
        await refreshLists();
      } catch {
        showToast(tToast('themeFailed'));
        setActiveThemeId(null);
        await setSetting('lastThemeId', '').catch(() => {});
      }
    },
    [loadTheme, refreshLists, state.loaded, showToast, tToast, checkImportArchive],
  );

  /** Opens a saved pack; `fromTap` when the player's tap or key opened it, not an address or a link. */
  const handlePlay = useCallback(
    async (id: string, fromTap: boolean): Promise<boolean | null> => {
      const isCurrent = beginPackOpen();
      setRetryPackId(id);
      try {
        await prepareAudio(fromTap);
        if (!isCurrent()) return null;
        const pack = await getUniPack(id);
        if (!isCurrent()) return null;
        if (!pack) return false;
        setLoadingPackTitle(packDisplayTitle(pack));
        // Recent-open history is best effort; a slow or failed write must not prevent playback.
        void updateUniPackLastOpened(id).catch(error => console.warn('Could not save recent pack history.', error));
        const opened = await loadUniPack(pack.zipData, pack.autoPlay, { releaseArchive: true });
        if (!isCurrent() || opened === null) return null;
        if (opened === false) {
          currentPackIdRef.current = null;
          syncPackUrl(null);
          return false;
        }
        currentPackIdRef.current = id;
        syncPackUrl(id);
        await applyLastTheme(isCurrent);
        rememberPack(id, isCurrent);
        return isCurrent() ? true : null;
      } catch {
        return isCurrent() ? false : null;
      }
    },
    [beginPackOpen, loadUniPack, prepareAudio, syncPackUrl, rememberPack, applyLastTheme],
  );

  const getCodeFromUrl = useCallback((): string | null => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get(CODE_QUERY_KEY)?.trim() || null;
  }, []);

  // Restore from ?pack=<localId> URL parameter, decided once when the page opens. Later addresses come
  // from this page itself and must not reopen a pack that closed or failed.
  const decidedUrlPackRestoreRef = useRef(false);
  useEffect(() => {
    if (restoringFromStorage || decidedUrlPackRestoreRef.current) return;
    decidedUrlPackRestoreRef.current = true;
    if (state.loaded || state.loading || triedUrlPackRestoreRef.current) return;
    const packId = getPackIdFromUrl();
    if (!packId) return;

    triedUrlPackRestoreRef.current = true;
    handlePlay(packId, false).then((ok) => {
      if (ok === false) syncPackUrl(null);
    }).catch(() => {
      syncPackUrl(null);
    });
  }, [getPackIdFromUrl, handlePlay, restoringFromStorage, state.loaded, state.loading, syncPackUrl]);

  const handleDeletePack = useCallback(
    async (id: string) => {
      await deleteUniPack(id);
      if (currentPackIdRef.current === id) {
        await setSetting('lastUniPackId', '');
        syncPackUrl(null);
      }
      await refreshLists();
    },
    [refreshLists, syncPackUrl],
  );

  const handleDeleteTheme = useCallback(
    async (id: string) => {
      await deleteTheme(id);
      if (activeThemeId === id) {
        setActiveThemeId(null);
        await setSetting('lastThemeId', '');
      }
      await refreshLists();
    },
    [activeThemeId, refreshLists],
  );

  const handleApplyTheme = useCallback(
    async (id: string) => {
      try {
        const theme = await getTheme(id);
        if (!theme) return;
        setActiveThemeId(id);
        await setSetting('lastThemeId', id);
        if (state.loaded) {
          try {
            await loadTheme(theme.zipData);
          } catch {
            showToast(tToast('themeFailed'));
            setActiveThemeId(null);
            await setSetting('lastThemeId', '');
          }
        }
        await refreshLists();
      } catch {
        showToast(tToast('themeFailed'));
      }
    },
    [loadTheme, refreshLists, showToast, tToast, state.loaded],
  );

  const handleClearTheme = useCallback(
    async () => {
      setActiveThemeId(null);
      await setSetting('lastThemeId', '');
      await refreshLists();
    },
    [refreshLists],
  );

  const handleToggleBookmark = useCallback(
    async (id: string) => {
      // Keep the displayed state in sync with storage even if the bookmark write is rolled back.
      await toggleUniPackBookmark(id).catch(error => console.warn('Could not save the pack bookmark.', error));
      await refreshLists();
    },
    [refreshLists],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer.files[0];
      if (file) handleImportFile(file);
    },
    [handleImportFile],
  );

  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) handleImportFile(file);
      e.target.value = '';
    },
    [handleImportFile],
  );

  const handleThemeInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) handleImportThemeFile(file);
      e.target.value = '';
    },
    [handleImportThemeFile],
  );

  // Android: back toggles option menu, quit exits to main
  const handleBack = useCallback(() => {
    if (optionPanelOpen) {
      setOptionPanelOpen(false);
    } else {
      setOptionPanelOpen(true);
    }
  }, [optionPanelOpen]);

  const handleQuit = useCallback(() => {
    packOpenRevisionRef.current++;
    setRetryPackId(null);
    setOptionPanelOpen(false);
    // A guide asked for again from the menu belongs to the pack that was open.
    setPadGuideReplay(false);
    const packId = currentPackIdRef.current;
    if (packId) setLastPlayedPackId(packId);
    setLoadingPackTitle(null);
    unload();
    // Packs saved before covers get theirs from the pack already in memory; the archive is not read again.
    try {
      if (packId && state.unipack && savedPacks.some((pack) => pack.id === packId && !pack.cover)) {
        saveUniPackCover(packId, packCover(state.unipack)).catch(() => {});
      }
    } catch {
      // A cover is only a picture; leaving the pack never waits for one.
    }
    currentPackIdRef.current = null;
    syncPackUrl(null);
    refreshLists();
  }, [unload, refreshLists, syncPackUrl, savedPacks, state.unipack]);

  useEffect(() => {
    setMidiUiContext({
      optionPanelOpen,
      onToggleOptionPanel: () => setOptionPanelOpen((prev) => !prev),
      onQuit: handleQuit,
    });
  }, [handleQuit, optionPanelOpen, setMidiUiContext]);


  // Android: show "Copied" toast when recording stops
  useEffect(() => {
    const samePack = prevRecordingPackRef.current === state.unipack;
    if (prevRecordingRef.current && !state.recording && samePack && state.loaded) {
      showToast(tToast('copied'));
    }
    prevRecordingRef.current = state.recording;
    prevRecordingPackRef.current = state.unipack;
  }, [state.loaded, state.recording, state.unipack, showToast, tToast]);

  // A partial sound failure stays available from the status and menu until the pack is reopened.
  const soundReport = state.soundLoadReport;
  const soundLoadFailed = soundReport !== null && allSoundsFailed(soundReport);
  const soundNoticeShown = soundReport !== null && !state.loading
    && (state.loaded || soundLoadFailed);
  const packProblemLabel = state.errors.length > 0 ? tIssues('title', { count: state.errors.length }) : '';
  const soundProblemLabel = soundNoticeShown ? tSound('title', { count: soundReport.failures.length }) : '';
  const problemLabel = [packProblemLabel, soundProblemLabel].filter(Boolean).join(', ');

  // Dialogs over the player own the keyboard: only Escape (to close them) reaches the player.
  const dialogOpen = launchpadSettingsOpen || (errorDialogShown && state.errors.length > 0) || pendingShareItem !== null
    || pendingAutoPlayEdit !== null || (soundNoticeShown && (soundLoadFailed || soundDetailsOpen));
  useEffect(() => setKeyboardBlocked(dialogOpen), [dialogOpen, setKeyboardBlocked]);

  // The audio start indicator holds the player's shortcuts without the interruption dialogs cause,
  // which would cancel its own preparation; see useUniPadEngine's requestAudioStart.
  const audioStartShown = audioStart?.visible ?? false;

  // The pad the guide outlines: the one nearest the centre that sounds in this chain. A chain without
  // one shows no outline until the player switches to a chain that has one.
  const firstPadTarget = (firstRun || padGuideReplay) && state.loaded && state.unipack
    ? firstPadWithSound(state.unipack.soundTable, state.chain, state.unipack.info.buttonX, state.unipack.info.buttonY)
    : null;
  /** The guide has an outline to show; the menu's First-play guide then ends it instead. */
  const firstPadGuideActive = firstPadTarget !== null;
  // The outline never shows over a sound problem, a dialog or a start that is still preparing: the
  // sound notice and the audio start notice come first, and the outline waits for them. It stands over
  // the pads and takes no room of its own, so the pads never move when it comes or goes.
  const firstPadGuideShown = firstPadGuideActive && !state.loading && !optionPanelOpen
    && !state.hideUI && !dialogOpen && !audioStartShown && !soundLoadFailed;
  const firstPad = firstPadGuideShown ? firstPadTarget : null;
  const firstPadGuideRef = useRef({ shown: false });
  useEffect(() => {
    firstPadGuideRef.current = { shown: firstPadGuideShown };
  }, [firstPadGuideShown]);
  // Every pad the player presses — screen, keyboard or Launchpad — ends the guide if it sounds.
  useEffect(() => {
    setPlayerPadListener((x, y, source, sounded) => {
      if (firstPadGuideRef.current.shown && sounded) endFirstRun();
    });
    return () => setPlayerPadListener(null);
  }, [setPlayerPadListener, endFirstRun]);
  // Autoplay shows how the pack goes on its own, so the guide has nothing left to show.
  // It ends the guide as it starts; asking for the guide again from the menu while it plays shows it.
  const autoPlayWasPlayingRef = useRef(state.autoPlayPlaying);
  useEffect(() => {
    const started = state.autoPlayPlaying && !autoPlayWasPlayingRef.current;
    autoPlayWasPlayingRef.current = state.autoPlayPlaying;
    if (started && (firstRun || padGuideReplay) && state.loaded) endFirstRun();
  }, [state.autoPlayPlaying, firstRun, padGuideReplay, state.loaded, endFirstRun]);
  // The start or Play button that asked for the audio, for focus to return to.
  const audioStartOpenerRef = useRef<HTMLElement | null>(null);
  // WebKit does not focus a clicked button, so the click itself names it while its handlers run.
  const clickedButtonRef = useRef<HTMLElement | null>(null);
  const rotateHintRef = useRef<HTMLParagraphElement>(null);
  const playerTitleRef = useRef<HTMLHeadingElement>(null);
  const rememberAudioStartOpener = useCallback(() => {
    if (audioStart) return;
    const active = document.activeElement;
    audioStartOpenerRef.current = clickedButtonRef.current
      ?? (active instanceof HTMLElement && active !== document.body ? active : null);
  }, [audioStart]);
  const handleSwitchPlayMode = useCallback((mode: PlayMode) => {
    rememberAudioStartOpener();
    switchPlayMode(mode);
  }, [rememberAudioStartOpener, switchPlayMode]);
  const handleAutoPlayPlayPause = useCallback(() => {
    rememberAudioStartOpener();
    autoPlayPlayPause();
  }, [rememberAudioStartOpener, autoPlayPlayPause]);
  // A first touch on the pads asked, not a button.
  useEffect(() => {
    if (audioStart?.intent.kind === 'touch') audioStartOpenerRef.current = null;
  }, [audioStart]);
  /** The button that asked, or what stands in for it when it is gone or covered by the rotate hint. */
  const audioStartReturnTarget = useCallback(() => {
    const hint = rotateHintRef.current;
    if (hint && hint.getClientRects().length > 0) return hint;
    const opener = audioStartOpenerRef.current;
    if (opener?.isConnected && opener.getClientRects().length > 0) return opener;
    return playerTitleRef.current;
  }, []);

  // Keyboard shortcuts: Escape for overlays, Backtick for function key shortcuts
  useWindowKeyDown((e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      // Escape belongs to the audio start indicator while it shows: it cancels or dismisses, and focus
      // on its buttons goes back to what asked.
      if (audioStartShown) {
        cancelAudioStart();
        return;
      }
      (document.activeElement as HTMLElement)?.blur?.();
      if (soundNoticeShown && soundDetailsOpen) {
        setSoundDetailsOpen(false);
      } else if (soundLoadFailed) {
        return;
      } else if (errorDialogShown) {
        if (!state.criticalError) setErrorDialogShown(false);
      } else if (launchpadSettingsOpen) {
        setLaunchpadSettingsOpen(false);
      } else if (state.hideUI) {
        toggleHideUI();
      } else if (optionPanelOpen) {
        setOptionPanelOpen(false);
      } else {
        setOptionPanelOpen(true);
      }
      return;
    }
    if (dialogOpen || audioStartShown) return;

    // Android function key equivalents (Backtick + number)
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      switch (e.key) {
        case 'f': e.preventDefault(); toggleFeedbackLight(); break;
        case 'l': e.preventDefault(); toggleLed(); break;
        case 'a': e.preventDefault(); handleSwitchPlayMode('autoPlay'); break;
        case 'o': e.preventDefault(); setOptionPanelOpen((prev) => !prev); break;
        case 'h': e.preventDefault(); toggleHideUI(); break;
        case 'w': e.preventDefault(); toggleWatermark(); break;
        case 'p': e.preventDefault(); toggleProLightMode(); break;
        case 'r': e.preventDefault(); toggleRecording(); break;
      }
    }
  }, { enabled: state.loaded });
  // The pack list's settings open the same dialog. The key is spent, so it does not close them as well.
  useWindowKeyDown((e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    setLaunchpadSettingsOpen(false);
  }, { enabled: !state.loaded && launchpadSettingsOpen });

  useEffect(() => {
    const base = 'UniPad Web Player';
    const title = state.unipack?.info.title;
    document.title = title ? `${title} | ${base}` : base;
    return () => { document.title = base; };
  }, [state.unipack?.info.title]);

  // Android: sensorLandscape orientation lock
  useEffect(() => {
    if (!state.loaded) return;
    const orientation = screen.orientation as ScreenOrientation & { lock?: (type: string) => Promise<void>; unlock?: () => void };
    if (orientation?.lock) {
      orientation.lock('landscape').catch(() => {});
      return () => { orientation.unlock?.(); };
    }
  }, [state.loaded]);

  const handleConnectMidi = useCallback(async () => {
    if (midiConnecting) return;
    if (typeof navigator.requestMIDIAccess !== 'function') {
      showToast(tToast('midiUnsupported'));
      return;
    }
    setMidiConnecting(true);
    try {
      const notice = MIDI_CONNECT_NOTICES[await connectMidi()];
      if (notice) showToast(tToast(notice));
    } catch {
      showToast(tToast('midiFailed'));
    } finally {
      setMidiConnecting(false);
    }
  }, [connectMidi, midiConnecting, showToast, tToast]);

  const handleDisconnectMidi = useCallback(() => {
    disconnectMidi();
    showToast(tToast('midiDisconnected'));
  }, [disconnectMidi, showToast, tToast]);

  const handleChangeMidiProfile = useCallback((profile: LaunchpadProfile) => {
    setMidiProfile(profile);
    setSetting(MIDI_PROFILE_SETTING_KEY, profile).catch(() => {});
  }, [setMidiProfile]);

  const loadStoreItems = useCallback(async () => {
    setStoreLoading(true);
    setStoreError(null);
    setStoreWarning(null);
    try {
      const { items, fromCache } = await fetchStoreItemsResult();
      setStoreItems(items);
      if (fromCache) {
        if (items.length) setStoreWarning(tStore('connectionFailed'));
        else setStoreError(tStore('connectionFailed'));
      } else if (items.length === 0) {
        setStoreWarning(tStore('connectionFailed'));
      }
    } catch {
      setStoreError(tStore('connectionFailed'));
    } finally {
      setStoreLoading(false);
    }
  }, [tStore]);

  const handleOpenStore = useCallback(() => {
    storeVisitedRef.current = true;
    dropUndoToast();
    setStoreOpen(true);
    setStoreLoading(true);
    setStoreError(null);
    setStoreWarning(null);
    setHasStoreUpdate(false);
    setSetting('prevStoreCount', String(storeCount)).catch(() => {});
    trackStoreEvent('store_open', { store_count: storeCount });
    loadStoreItems();
  }, [dropUndoToast, loadStoreItems, storeCount, trackStoreEvent]);

  useEffect(() => {
    if (!storeOpen) {
      storeUnsubscribeRef.current?.();
      storeUnsubscribeRef.current = null;
      return;
    }

    let cancelled = false;
    subscribeStoreItems(
      (items) => {
        if (cancelled) return;
        setStoreItems(items);
        setStoreWarning(null);
        setStoreError(current => current === tStore('connectionFailed') ? null : current);
        setStoreLoading(false);
      },
      () => {
        if (cancelled) return;
        // The failure's own English wording is not for people; the store says it cannot connect.
        setStoreWarning(tStore('connectionFailed'));
        if (storeItemsRef.current.length === 0) {
          setStoreError(tStore('connectionFailed'));
        }
        setStoreLoading(false);
      },
    ).then((unsub) => {
      if (cancelled) {
        unsub();
        return;
      }
      storeUnsubscribeRef.current = unsub;
    }).catch(() => {
      if (cancelled) return;
      setStoreError(tStore('connectionFailed'));
      setStoreLoading(false);
    });

    return () => {
      cancelled = true;
      storeUnsubscribeRef.current?.();
      storeUnsubscribeRef.current = null;
    };
  }, [storeOpen, tStore]);

  useEffect(() => {
    retryStoreDownloadReports();
    window.addEventListener('focus', retryStoreDownloadReports);
    window.addEventListener('online', retryStoreDownloadReports);
    document.addEventListener('visibilitychange', retryStoreDownloadReports);
    return () => {
      window.removeEventListener('focus', retryStoreDownloadReports);
      window.removeEventListener('online', retryStoreDownloadReports);
      document.removeEventListener('visibilitychange', retryStoreDownloadReports);
    };
  }, []);

  /** Downloads and saves a store pack; resolves true only when the pack was saved. */
  const handleDownloadStoreItem = useCallback(async (item: StoreItem): Promise<boolean> => {
    if (downloadingStoreCode) return false;

    setDownloadingStoreCode(item.code);
    setPreferredStoreCode(item.code);
    setFailedStoreCode(null);
    setFailedStoreReason(null);
    setCanceledStoreCode(null);
    setStoreProgress(0);
    setStoreError(null);
    const controller = new AbortController();
    storeDownloadAbortRef.current = controller;
    setStoreDownloadCancellable(true);

    try {
      trackStoreEvent('store_download_start', { code: item.code });
      const reportSaved = beginStoreDownloadReport(item.code, controller.signal);
      const zipData = await downloadStoreItem(item, (percent) => {
        setStoreProgress(percent);
      }, controller.signal);
      controller.signal.throwIfAborted();
      // Parsing and saving cannot be canceled. End cancellation before either starts.
      storeDownloadAbortRef.current = null;
      setStoreDownloadCancellable(false);
      const parsed = await runStoreDownloadStep('invalid_pack', () => readUniPackMetadata(zipData));

      await runStoreDownloadStep('storage', () => saveStoreUniPack(zipData, {
        ...parsed.info,
        keyLedExist: parsed.keyLedExist,
        autoPlayExist: parsed.autoPlayExist,
        soundCount: parsed.soundCount,
        ledCount: parsed.ledCount,
        cover: parsed.cover,
        storeCode: item.code,
      }));
      reportSaved();
      showNewPack();

      const lists = await refreshLists();
      await loadStoreItems();
      setStoreProgress(100);
      setPreferredStoreCode(item.code);
      trackStoreEvent('store_download_success', { code: item.code });
      // On the first-play path "Play now" appearing in the row shows it is done; a notice on top
      // would cover that button on a small screen, so it is left out there, but only when the row
      // can show it: a saved list that could not be read back leaves the notice as the only sign.
      // The guide is read as the save ends: one closed while the file arrived leaves the plain row.
      const rowShowsIt = firstRunRef.current && Boolean(lists?.packs.some((pack) => pack.storeCode === item.code));
      if (!rowShowsIt) showToast(tToast('downloaded', { title: item.title }));
      return true;
    } catch (error) {
      const { message, toastKey } = describeStoreError(error, controller.signal.aborted);
      setStoreOpen(true);
      const failParams = storeDownloadFailParams(error, controller.signal.aborted);
      if (failParams) {
        trackStoreEvent('store_download_fail', { code: item.code, message, ...failParams });
      }
      if (controller.signal.aborted) {
        // A cancel returns the row to Download, which shows it; only a failure offers Retry.
        setCanceledStoreCode(item.code);
      } else {
        // The translated reason stays in the failed row, apart from Retry, instead of a notice over the list.
        setFailedStoreCode(item.code);
        setFailedStoreReason(toastKey ? tToast(toastKey) : null);
      }
      return false;
    } finally {
      storeDownloadAbortRef.current = null;
      setStoreDownloadCancellable(false);
      setDownloadingStoreCode(null);
    }
  }, [downloadingStoreCode, loadStoreItems, refreshLists, showNewPack, showToast, tToast, trackStoreEvent]);

  /**
   * Carry out an install the person approved from a shared link.
   *
   * Split out of the `?code=` effect so the download has an owner other than
   * "whatever the URL said". The effect now only looks the pack up and asks.
   */
  const installSharedPack = useCallback(
    async (item: StoreItem) => {
      try {
        const downloading = tToast('downloadingPack', { title: item.title });
        showToast(downloading);
        if (!(await handleDownloadStoreItem(item))) {
          // The store row now shows the failure or the cancel; "Downloading" beside it would contradict it.
          dismissToast(downloading);
          return;
        }
        const updatedPacks = await listUniPacks();
        const newPack = updatedPacks.find((pk) => pk.storeCode === item.code);
        if (newPack) {
          await handlePlay(newPack.id, true);
        }
      } catch {
        showToast(tToast('installFailed'));
      }
    },
    [dismissToast, handleDownloadStoreItem, handlePlay, showToast, tToast],
  );

  const handleCancelStoreDownload = useCallback(() => {
    const controller = storeDownloadAbortRef.current;
    if (!controller) return;
    controller.abort();
    trackStoreEvent('store_download_cancel');
  }, [trackStoreEvent]);

  const handleRetryStoreItem = useCallback((item: StoreItem) => {
    void handleDownloadStoreItem(item);
  }, [handleDownloadStoreItem]);

  const handleStoreYoutube = useCallback((item: StoreItem) => {
    trackStoreEvent('store_youtube_click', { code: item.code });
    window.open(getStoreYoutubeSearchUrl(item), '_blank', 'noopener,noreferrer');
  }, [trackStoreEvent]);

  const handlePlayDownloadedStoreItem = useCallback((item: StoreItem) => {
    const pack = savedPacks.find((p) => p.storeCode === item.code);
    if (!pack) {
      // The row was drawn from a list that is out of date; reread it so the row offers the download again.
      showToast(tToast('downloadedPackMissing'));
      void refreshLists();
      return;
    }
    trackStoreEvent('store_play_downloaded', { code: item.code });
    setStoreOpen(false);
    handlePlay(pack.id, true);
  }, [savedPacks, showToast, tToast, trackStoreEvent, handlePlay, refreshLists]);

  const downloadedStoreCodes = useMemo(
    () => new Set(savedPacks.map((p) => p.storeCode).filter((code): code is string => Boolean(code))),
    [savedPacks],
  );

  const storeDownload = useMemo(() => {
    const item = storeItems.find(({ code }) => code === downloadingStoreCode);
    return item ? { code: item.code, title: item.title, progress: storeProgress } : null;
  }, [storeItems, downloadingStoreCode, storeProgress]);

  const downloadedPackIdByCode = useMemo(
    () => new Map(
      savedPacks
        .filter((p) => Boolean(p.storeCode))
        .map((p) => [p.storeCode as string, p.id]),
    ),
    [savedPacks],
  );

  // Android-style deep link: ?code=<shareCode> auto-downloads from store and plays
  const triedCodeRestoreRef = useRef(false);
  useEffect(() => {
    if (restoringFromStorage || state.loaded || state.loading) return;
    if (triedCodeRestoreRef.current) return;
    if (triedUrlPackRestoreRef.current) return;
    const shareCode = getCodeFromUrl();
    if (!shareCode) return;

    triedCodeRestoreRef.current = true;
    triedUrlPackRestoreRef.current = true;

    // If already downloaded, just play it
    const existingId = downloadedPackIdByCode.get(shareCode);
    if (existingId) {
      handlePlay(existingId, false);
      return;
    }

    // Auto-download from store
    (async () => {
      try {
        showToast(tToast('sharedPackDownloading'));
        const { items, fromCache } = await fetchStoreItemsResult();
        const item = items.find((i) => i.code === shareCode);
        if (!item && fromCache) {
          setPreferredStoreCode(shareCode);
          setStoreItems(items);
          setStoreError(tStore('connectionFailed'));
          setStoreOpen(true);
          return;
        }
        if (!item) {
          showToast(tToast('sharedPackMissing'));
          return;
        }
        setStoreItems(items);
        // Ask first. installSharedPack runs from the dialog, not from here.
        setPendingShareItem(item);
      } catch {
        showToast(tToast('sharedPackFailed'));
      }
    })();
  }, [getCodeFromUrl, handlePlay, handleDownloadStoreItem, restoringFromStorage, downloadedPackIdByCode, state.loaded, state.loading, showToast, tToast, tStore]);

  useLayoutEffect(() => {
    const target = centerStageRef.current;
    if (!target) return undefined;

    const syncSize = () => {
      const rect = target.getBoundingClientRect();
      setCenterStageSize((prev) => {
        const nextWidth = Math.round(rect.width);
        const nextHeight = Math.round(rect.height);
        if (prev.width === nextWidth && prev.height === nextHeight) return prev;
        return { width: nextWidth, height: nextHeight };
      });
    };
    syncSize();

    let observer: ResizeObserver | null = null;
    const onWindowResize = () => syncSize();
    window.addEventListener('resize', onWindowResize);

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => syncSize());
      observer.observe(target);
    }

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', onWindowResize);
    };
    // The menu narrows the stage: measured before paint, the pads and the menu's columns move in one frame.
  }, [state.loaded, state.hideUI, optionPanelOpen, state.unipack?.info.buttonX, state.unipack?.info.buttonY]);

  // Engine now uses circle indices directly (chainStates is CIRCLE_ARRAY_SIZE=32)
  const actualChainCount = state.unipack?.info.chain ?? 0;
  const visibleCircleCount = state.proLightMode ? CIRCLE_ARRAY_SIZE
    : Math.min(CIRCLE_ARRAY_SIZE, CHAIN_INDEX_OFFSET + actualChainCount);
  const currentCircleChain = state.chain + CHAIN_INDEX_OFFSET;
  const handleChainSelect = useCallback((circleIdx: number) => {
    if (circleIdx >= CHAIN_INDEX_OFFSET && circleIdx < CHAIN_INDEX_OFFSET + actualChainCount) {
      setChain(circleIdx - CHAIN_INDEX_OFFSET);
    }
  }, [setChain, actualChainCount]);

  // The archive the pack was opened from is never rewritten; the autoPlay is stored beside it.
  const persistAutoPlay = useCallback((autoPlay: StoredAutoPlay) => {
    const id = currentPackIdRef.current;
    return id ? saveUniPackAutoPlay(id, autoPlay) : Promise.reject(new Error('The pack is not saved in this browser.'));
  }, []);

  // Undo is raised from the menu, and pads take no presses while the menu is open. The button is
  // offered only while the menu is open with nothing over it, and goes away as soon as that ends or
  // another pack opens, so it never sits over a pad that plays, never acts behind a dialog asking
  // about the same autoPlay, and never swaps another pack's. The menu's restore row still swaps back.
  const undoAllowed = optionPanelOpen && !dialogOpen;
  useEffect(() => {
    undoAllowedRef.current = undoAllowed;
    if (!undoAllowed && undoToastShownRef.current) hideToast();
  }, [undoAllowed, hideToast]);
  useEffect(() => {
    if (undoToastShownRef.current) hideToast();
  }, [state.unipack, hideToast]);

  /**
   * Runs a confirmed auto mapping or restore and reports it in one line. A finished one offers
   * Undo, which swaps the autoPlay with its backup again right away: it takes back what was just
   * done, so it is not asked a second time. An edit can finish after the menu closed (a big pack,
   * slow storage); it is then reported without the button.
   */
  const runAutoPlayEdit = useCallback(async (edit: 'map' | 'restore') => {
    const packId = currentPackIdRef.current;
    const result = await (edit === 'map' ? startAutoMapping : restoreAutoPlay)(persistAutoPlay);
    if (result === 'saved') {
      const message = tToast(edit === 'map' ? 'autoPlayFitted' : 'autoPlayRestored');
      if (!undoAllowedRef.current || currentPackIdRef.current !== packId) {
        showToast(message);
        return;
      }
      // The button stays pressable while the notice fades out; it acts once.
      let pressed = false;
      showToast(message, {
        label: tToast('undo'),
        onPress: () => {
          if (pressed) return;
          pressed = true;
          hideToast();
          if (undoAllowedRef.current && currentPackIdRef.current === packId) void runAutoPlayEdit('restore');
        },
      });
    } else if (result === 'failed') showToast(tToast(edit === 'map' ? 'autoPlayFitFailed' : 'autoPlayRestoreFailed'));
  }, [startAutoMapping, restoreAutoPlay, persistAutoPlay, showToast, hideToast, tToast]);

  const confirmAutoPlayEdit = useCallback(() => {
    const edit = pendingAutoPlayEdit;
    setPendingAutoPlayEdit(null);
    if (edit) void runAutoPlayEdit(edit);
  }, [pendingAutoPlayEdit, runAutoPlayEdit]);

  const autoPlayEditDialog = pendingAutoPlayEdit && (
    <ConfirmDialog
      label={t(pendingAutoPlayEdit === 'map' ? 'confirmAutoMappingAriaLabel' : 'confirmRestoreAutoPlayAriaLabel')}
      message={t(pendingAutoPlayEdit === 'map' ? 'confirmAutoMapping' : 'confirmRestoreAutoPlay')}
      confirmText={t(pendingAutoPlayEdit === 'map' ? 'confirmAutoMappingAction' : 'confirmRestoreAutoPlayAction')}
      tone="primary"
      onConfirm={confirmAutoPlayEdit}
      onCancel={() => setPendingAutoPlayEdit(null)}
    />
  );

  const shareInstallDialog = pendingShareItem && (
    <ConfirmDialog
      label={t('confirmInstall', { title: pendingShareItem.title })}
      confirmText={tCommon('install')}
      tone="primary"
      message={t('confirmInstall', { title: pendingShareItem.title })}
      detail={pendingShareItem.producerName || undefined}
      onConfirm={() => {
        const item = pendingShareItem;
        setPendingShareItem(null);
        void prepareAudio(true);
        void installSharedPack(item);
      }}
      onCancel={() => {
        setPendingShareItem(null);
        showToast(tToast('installCancelled'));
      }}
    />
  );

  const dismissSoundNotice = () => {
    setSoundDetailsOpen(false);
  };
  const soundNotice = soundNoticeShown && (
    <SoundLoadNotice
      report={soundReport}
      failed={soundLoadFailed}
      canRetry={retryPackId !== null}
      detailsOpen={soundDetailsOpen}
      onDetailsOpenChange={setSoundDetailsOpen}
      onClose={() => {
        dismissSoundNotice();
        if (soundLoadFailed) handleQuit();
      }}
      onRetry={() => {
        if (!retryPackId) return;
        dismissSoundNotice();
        void handlePlay(retryPackId, true);
      }}
    />
  );

  // The same error dialog is needed when an import fails before the player is mounted.
  const errorDialog = errorDialogShown && state.errors.length > 0 && (
    <PackErrorDialog
      issues={state.unipack?.issues ?? []}
      critical={state.criticalError}
      onClose={() => {
        setErrorDialogShown(false);
        if (state.criticalError) handleQuit();
      }}
    />
  );

  const launchpadSettings = (
    <LaunchpadSettingsModal
      visible={launchpadSettingsOpen}
      midiConnected={state.midiConnected}
      midiInputName={state.midiInputName}
      midiOutputName={state.midiOutputName}
      requestedProfile={state.midiRequestedProfile}
      resolvedProfile={state.midiResolvedProfile}
      connecting={midiConnecting}
      onClose={() => { setLaunchpadSettingsOpen(false); (document.activeElement as HTMLElement)?.blur?.(); }}
      takesFocus={!state.loaded}
      onChangeProfile={handleChangeMidiProfile}
      onConnect={handleConnectMidi}
      onDisconnect={handleDisconnectMidi}
    />
  );

  // Loading spinner. The failure state beside it is shown by the page's head script
  // (playOpenWatchdog) when the app's scripts never start; React leaves both as sent.
  if (restoringFromStorage) {
    return (
      <div className={`${FULL_SCREEN_HEIGHT} flex flex-col items-center justify-center bg-black text-white`}>
        <div id={PLAY_OPENING_ID} suppressHydrationWarning>
          <div className="flex flex-col items-center gap-4">
            <div className="w-8 h-8 border-2 border-white/20 border-t-white/60 rounded-full animate-spin" />
            <p className="text-white/40 text-sm">{tCommon('loading')}</p>
          </div>
        </div>
        <div id={PLAY_OPEN_FAILED_ID} hidden suppressHydrationWarning>
          <div className="flex flex-col items-center gap-4 px-6 text-center">
            <p className="text-white/80 text-[0.9375rem]">{tCommon('openFailed')}</p>
            <button
              type="button"
              {...{ [PLAY_OPEN_RETRY_ATTRIBUTE]: '' }}
              className="min-h-[48px] rounded-[10px] border border-[#ff8f00] bg-[#ff8f00] px-[20px] py-[11px] text-[0.9375rem] font-[650] leading-[1.4] text-[#17120b]"
            >
              {tCommon('retry')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Main Screen (UniPack list)
  if (!state.loaded && !state.loading) {
    return (
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <MainScreen
          folders={folders}
          onFolderNotice={showFolderNotice}
          onRefreshPacks={refreshLists}
          savedPacks={savedPacks}
          savedThemes={savedThemes}
          activeThemeId={activeThemeId}
          lastPlayedPackId={lastPlayedPackId}
          keyboardDisabled={storeOpen || dialogOpen}
          shortcutHintsHidden={shortcutHintsHidden}
          onPlay={(id) => {
            dropUndoToast();
            return handlePlay(id, true);
          }}
          onOpenStore={() => {
            // Only Get a pack on the empty screen starts the guide; the list's Store is a plain visit.
            setFirstRun(false);
            handleOpenStore();
          }}
          onGetPack={() => {
            setFirstRun(guideForNewcomer);
            handleOpenStore();
          }}
          storeOpen={storeOpen}
          storeDownload={storeDownload}
          storeCount={storeCount}
          hasStoreUpdate={hasStoreUpdate}
          onImport={() => {
            void prepareAudio(true);
            fileInputRef.current?.click();
          }}
          onImportTheme={() => themeInputRef.current?.click()}
          onDeletePack={handleDeletePack}
          onDeleteTheme={handleDeleteTheme}
          onApplyTheme={handleApplyTheme}
          onClearTheme={handleClearTheme}
          onToggleBookmark={handleToggleBookmark}
          settings={{
            onOpen: () => {
              void reconnectMidi();
              return readPlayPreferences();
            },
            slideMode: state.slideMode,
            onSlideModeChange: setSlideMode,
            traceLogStyle: state.traceLogStyle,
            onTraceLogStyleChange: setTraceLogStyle,
            onShowFirstPlayGuide: (packId) => {
              setPadGuideReplay(true);
              void handlePlay(packId, true).then((opened) => { if (!opened) setPadGuideReplay(false); });
            },
            launchpadConnected: state.midiConnected,
            launchpadOpen: launchpadSettingsOpen,
            onOpenLaunchpad: () => setLaunchpadSettingsOpen(true),
          }}
        />
        {launchpadSettings}

        <StoreModal
          visible={storeOpen}
          besideLibrary={savedPacks.length > 0}
          shortcutHintsHidden={shortcutHintsHidden}
          loading={storeLoading}
          error={storeError}
          warning={storeWarning}
          items={storeItems}
          downloadedCodes={downloadedStoreCodes}
          downloadedPackIdByCode={downloadedPackIdByCode}
          downloadingCode={downloadingStoreCode}
          failedCode={failedStoreCode}
          failedReason={failedStoreReason}
          canceledCode={canceledStoreCode}
          downloadProgress={storeProgress}
          preferredCode={preferredStoreCode}
          firstRun={firstRun}
          onClose={() => {
            if (!downloadingStoreCode) {
              setStoreOpen(false);
              (document.activeElement as HTMLElement)?.blur?.();
            }
          }}
          onReload={loadStoreItems}
          onDownload={handleDownloadStoreItem}
          onRetryFailed={handleRetryStoreItem}
          onPlayDownloaded={handlePlayDownloadedStoreItem}
          onCancelDownload={storeDownloadCancellable ? handleCancelStoreDownload : undefined}
          onYoutube={handleStoreYoutube}
        />

        <AnimatePresence>{shareInstallDialog}</AnimatePresence>
        {errorDialog}
        {soundNotice}

        <PlayToast notice={toast} />

        {dragOver && (
          <div className="fixed inset-0 bg-blue-500/10 border-4 border-dashed border-blue-500/30 flex items-center justify-center z-50 pointer-events-none">
            <p className="text-white text-lg font-bold">{t('dropUniPack')}</p>
          </div>
        )}

        {/* Binary document types enable unregistered .uni files on iPadOS without a media-source menu; archive bytes are validated on import. */}
        <input ref={fileInputRef} type="file" accept=".zip,.uni,application/zip,application/octet-stream" data-unipack-import="" className="hidden" onChange={handleFileInput} />
        <input ref={themeInputRef} type="file" accept=".zip" className="hidden" onChange={handleThemeInput} />
      </div>
    );
  }

  // Loading screen (Android style: semi-transparent overlay with cyan progress)
  if (state.loading) {
    return (
      <div className={`${FULL_SCREEN_HEIGHT} flex items-center justify-center bg-black text-white`}>
        <div className="bg-black/60 rounded-2xl px-6 py-5 w-[280px] flex flex-col items-center gap-3">
          {loadingPackTitle && (
            <p className="text-xs text-white/50 truncate max-w-full">{loadingPackTitle}</p>
          )}
          <p className="text-sm text-white/80">{state.loadPhase || 'Loading...'}</p>
          <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-200"
              style={{
                width: `${state.loadProgress}%`,
                backgroundColor: '#4FC3F7',
              }}
            />
          </div>
          <p className="text-xs text-white/40">{state.loadProgress}%</p>
        </div>
      </div>
    );
  }

  const { unipack, theme } = state;
  const showRightChainBar = state.proLightMode || actualChainCount > 1;
  // Android shows the bottom row and the left column as soon as the pack needs them; chains 9-24
  // were unreachable on screen without pro light mode.
  const showLeftChainBar = state.proLightMode || actualChainCount > 16;
  const showTopChainBar = state.proLightMode;
  const showBottomChainBar = state.proLightMode || actualChainCount > 8;

  const chainAreaSlotsV = showRightChainBar ? Math.max(unipack?.info.buttonX ?? 1, 1) : 0;
  const chainAreaSlotsH = Math.max(unipack?.info.buttonY ?? 1, 1);
  const overlayGap = 8;
  const stageInsetTop = overlayGap;
  const stageInsetLeft = overlayGap;
  const stageInsetRight = overlayGap;
  const stageInsetBottom = overlayGap;
  const screenHeight = stageInsetTop + centerStageSize.height + stageInsetBottom;
  // Where the rotate hint stands (a phone held upright) the menu takes the whole screen; elsewhere its
  // columns stand beside the pads.
  const menuSide = optionPanelOpen && !(windowWidth < 600 && windowWidth < screenHeight) ? menuSideWidth(windowWidth, rootFontSize) : null;
  const stageMetrics = (() => {
    if (!unipack) {
      return {
        totalWidth: 0,
        totalHeight: 0,
        padWidth: 0,
        padHeight: 0,
        chainWidth: 0,
        leftChainWidth: 0,
        topChainHeight: 0,
        bottomChainHeight: 0,
      };
    }

    const cw = centerStageSize.width;
    const ch = centerStageSize.height;
    if (cw <= 0 || ch <= 0) {
      return {
        totalWidth: 0,
        totalHeight: 0,
        padWidth: 0,
        padHeight: 0,
        chainWidth: 0,
        leftChainWidth: 0,
        topChainHeight: 0,
        bottomChainHeight: 0,
      };
    }

    const padCols = unipack.info.buttonY;
    const padRows = unipack.info.buttonX;
    const rightChainCols = showRightChainBar ? 1 : 0;
    const leftChainCols = showLeftChainBar ? 1 : 0;
    const topChainRows = showTopChainBar ? 1 : 0;
    const bottomChainRows = showBottomChainBar ? 1 : 0;
    const unit = fitPadUnit(cw, ch, padCols + rightChainCols + leftChainCols, padRows + topChainRows + bottomChainRows);
    const padHeight = unit * padRows;
    const padWidth = unit * padCols;
    const rightChainWidth = showRightChainBar ? unit : 0;
    const leftChainWidth = showLeftChainBar ? unit : 0;
    const topChainHeight = showTopChainBar ? unit : 0;
    const bottomChainHeight = showBottomChainBar ? unit : 0;
    return {
      totalWidth: padWidth + rightChainWidth + leftChainWidth,
      totalHeight: padHeight + topChainHeight + bottomChainHeight,
      padWidth,
      padHeight,
      chainWidth: rightChainWidth,
      leftChainWidth,
      topChainHeight,
      bottomChainHeight,
    };
  })();
  const stageLeft = menuSide ?? stageInsetLeft + chromeStripWidth;
  const stageRight = menuSide ?? stageInsetRight;
  const padGroupLeft = padGroupOffsetX({
    screenWidth: stageLeft + centerStageSize.width + stageRight,
    stageLeft,
    stageWidth: centerStageSize.width,
    padWidth: stageMetrics.padWidth,
    leftChainWidth: stageMetrics.leftChainWidth,
    rightChainWidth: stageMetrics.chainWidth,
  });
  const menuColumns = menuSide === null ? null : {
    left: stageLeft + padGroupLeft,
    right: stageRight + centerStageSize.width - padGroupLeft - stageMetrics.totalWidth,
  };
  if (!unipack) return null;

  // In the free column right of the pads, in either layout: Alt+A starts autoplay with the controls hidden too.
  // maxHeight: from below what the column holds above it (the logo) to the screen's bottom margin.
  // padsWidth: from the right margin to the left edge of the space the pads may take, never over the controls.
  const audioStartNotice = (maxWidth: number, maxHeight: number, padsWidth: number) => audioStartShown && audioStart && (
    <AudioStartNotice notice={audioStart} onRetry={retryAudioStart} onCancel={cancelAudioStart} returnFocusTarget={audioStartReturnTarget}
      maxWidth={maxWidth} maxHeight={maxHeight} padsWidth={padsWidth} rem={rootFontSize} />
  );
  const audioStartTop = theme.customLogo && !optionPanelOpen ? 16 + 90 + 8 : 16;
  const audioStartPadsWidth = centerStageSize.width + stageRight - 16 - (menuColumns?.right ?? 0);
  // Beside the audio start indicator only the pads respond (lit, silent) and the chains are held (see
  // useUniPadEngine's selectChain): everything else on the player screen (the controls, the menu, a
  // notice's button) takes no press or change, as their shortcuts take none, but keeps focus, which a
  // failure may move to Try again and closing hands back. A held click names no button that asked.
  const holdBesideAudioStart = (e: SyntheticEvent) => {
    if (!audioStartShown || (e.target as Element).closest?.(PRESSED_BESIDE_AUDIO_START)) return false;
    e.stopPropagation();
    return true;
  };
  const heldBesideAudioStart = audioStartShown ? { onClickCapture: stopPress, onPointerDownCapture: stopPress } : undefined;

  // Hide UI mode: hides control panels, keeps pad grid and chain bars
  if (state.hideUI) {
    // Both sides reserve a chain column when either side shows one, so the pad grid stays on the
    // screen's centre line, where the full layout puts it, instead of shifting by half a column.
    const hiddenSideCols = showLeftChainBar || showRightChainBar ? 1 : 0;
    const hiddenTotalCols = unipack.info.buttonY + hiddenSideCols * 2;
    const hiddenTotalRows = unipack.info.buttonX + (showTopChainBar ? 1 : 0) + (showBottomChainBar ? 1 : 0);
    const hiddenUnit = fitPadUnit(hiddenStageSize.width, hiddenStageSize.height, hiddenTotalCols, hiddenTotalRows);
    const hiddenSideFlex = `0 0 ${hiddenUnit * hiddenSideCols}px`;
    const hiddenPadFlex = `0 0 ${hiddenUnit * unipack.info.buttonY}px`;
    return (
      <>
      <div
        className={`${FULL_SCREEN_HEIGHT} flex items-center justify-center overflow-hidden`}
        style={{
          backgroundColor: '#000000',
          backgroundImage: theme.playbg ? `url(${theme.playbg})` : undefined,
          backgroundSize: 'auto 100%',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
        }}
        onClick={audioStartShown ? undefined : toggleHideUI}
      >
        {audioStartShown && (
          // Its presses do not show the controls.
          <div className="fixed top-4 right-4 z-30 flex flex-col items-end pointer-events-none" onClick={(e) => e.stopPropagation()}>
            {audioStartNotice(besidePadsWidth({
              screenWidth: hiddenStageSize.width + 16,
              padGroupRight: (hiddenStageSize.width + 16 + hiddenUnit * hiddenTotalCols) / 2,
              padGroupTop: (hiddenStageSize.height + 16 - hiddenUnit * hiddenTotalRows) / 2,
              reservedTop: 16,
              rem: rootFontSize,
            }), hiddenStageSize.height - 16, hiddenStageSize.width - 16)}
          </div>
        )}
        {/* Menu button in hideUI mode */}
        <button
          {...heldBesideAudioStart}
          className="absolute z-30 p-4 pointer-events-auto"
          style={{ bottom: '16px', right: '16px' }}
          onClick={(e) => { e.stopPropagation(); handleBack(); }}
          aria-label={t('menu')}
        >
          <svg className="w-8 h-8 text-white/70" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <div ref={observeHiddenStage} className="w-full h-full flex items-center justify-center p-2">
          <div
            className="flex flex-col"
            style={{ width: `${hiddenUnit * hiddenTotalCols}px`, height: `${hiddenUnit * hiddenTotalRows}px` }}
          >
            {showTopChainBar && (
              <div style={{ display: 'flex', flex: `0 0 ${hiddenUnit}px` }}>
                <div style={{ flex: hiddenSideFlex }} />
                <div style={{ flex: hiddenPadFlex, height: '100%' }}>
                  <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsH}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    orientation="horizontal"
                    rangeStart={0}
                    rangeEnd={8}
                    onChainSelect={handleChainSelect}
                  />
                </div>
                <div style={{ flex: hiddenSideFlex }} />
              </div>
            )}
            <div className="flex" style={{ flex: `0 0 ${hiddenUnit * unipack.info.buttonX}px` }}>
              {hiddenSideCols > 0 && (
                <div className="h-full" style={{ flex: hiddenSideFlex }}>
                  {showLeftChainBar && <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsV}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    rangeStart={24}
                    rangeEnd={32}
                    reversed
                    onChainSelect={handleChainSelect}
                  />}
                </div>
              )}
              <div className="h-full" style={{ flex: hiddenPadFlex }}>
                <PadGrid
                  buttonX={unipack.info.buttonX}
                  buttonY={unipack.info.buttonY}
                  padStates={state.padStates}
                  squareButton={unipack.info.squareButton}
                  theme={theme}
                  traceLogSequence={state.traceLogSequence[state.chain]}
                  traceLogStyle={state.traceLogStyle}
                  slideMode={state.slideMode}
                  inputBlocked={optionPanelOpen}
                  onPadDown={padTouchOn}
                  onPadUp={padTouchOff}
                  onPointerEnd={pointerEnd}
                />
              </div>
              {hiddenSideCols > 0 && (
                <div className="h-full" style={{ flex: hiddenSideFlex }}>
                  {showRightChainBar && <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsV}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    rangeStart={8}
                    rangeEnd={16}
                    onChainSelect={handleChainSelect}
                  />}
                </div>
              )}
            </div>
            {showBottomChainBar && (
              <div style={{ display: 'flex', flex: `0 0 ${hiddenUnit}px` }}>
                <div style={{ flex: hiddenSideFlex }} />
                <div style={{ flex: hiddenPadFlex, height: '100%' }}>
                  <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsH}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    orientation="horizontal"
                    rangeStart={16}
                    rangeEnd={24}
                    reversed
                    onChainSelect={handleChainSelect}
                  />
                </div>
                <div style={{ flex: hiddenSideFlex }} />
              </div>
            )}
          </div>
        </div>
      </div>
      </>
    );
  }

  // Player screen: [Controls LEFT] [PAD GRID center] [CHAINS RIGHT]
  return (
    <>
    <div
      onClickCapture={(e) => { clickedButtonRef.current = holdBesideAudioStart(e) ? null : (e.target as Element).closest('button'); }}
      onClick={() => { clickedButtonRef.current = null; }}
      onPointerDownCapture={holdBesideAudioStart}
      onChangeCapture={holdBesideAudioStart}
      className={`relative ${FULL_SCREEN_HEIGHT} text-white overflow-hidden animate-[fadeIn_300ms_ease-out]`}
      style={{
        backgroundColor: '#000000',
        backgroundImage: theme.playbg ? `url(${theme.playbg})` : undefined,
        backgroundSize: 'auto 100%',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      }}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <h1 ref={playerTitleRef} tabIndex={-1} className="sr-only">{playMenuTitle(unipack.info.title)}</h1>

      {/* Top-left status indicators (minimal, Android-like) */}
      <div className={`absolute top-0 left-0 px-3 pt-2 pointer-events-none ${problemLabel && !dialogOpen && !optionPanelOpen ? 'z-30 max-[599px]:portrait:z-[100]' : 'z-30'} ${optionPanelOpen ? 'opacity-0' : ''}`}>
        <div className="flex items-center gap-2 pointer-events-auto">
          {state.midiConnected && (
            <button
              className="px-2 py-1 rounded-md text-[10px] border border-emerald-400/40 text-emerald-300 bg-emerald-500/10 backdrop-blur-md"
              onClick={() => setLaunchpadSettingsOpen(true)}
              aria-label={t('launchpadSettings')}
            >
              {t('midiOn')}
            </button>
          )}
          {state.practiceMode && (
            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] text-green-400 bg-green-500/15 backdrop-blur-md">
              <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
              {t('practice')}
            </span>
          )}
          {state.recording && (
            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] text-red-400 bg-red-500/15 backdrop-blur-md">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
              {t('rec')}
            </span>
          )}
          {(state.errors.length > 0 || soundNoticeShown) && (
            <button className="min-w-11 min-h-11 flex items-center justify-center rounded-lg hover:bg-white/10"
              onClick={() => {
                if (state.errors.length > 0 && soundNoticeShown) setOptionPanelOpen(true);
                else if (state.errors.length > 0) setErrorDialogShown(true);
                else setSoundDetailsOpen(true);
              }}
              aria-label={problemLabel} data-pack-problems>
              <ProblemMark />
            </button>
          )}
        </div>
      </div>

      {/* Chrome strip on the left: Menu + quick controls + transport.
          Replaces the bottom-right Menu (which used to overlap the corner pad)
          and consolidates the previously-floating ControlPanel into a reserved
          left strip so it cannot underlap the pad grid. */}
      {!optionPanelOpen && (
        <div
          className="absolute left-0 z-20 pointer-events-auto flex items-start justify-center overflow-y-auto"
          ref={observeChromeStrip}
          style={{
            top: '50%',
            transform: 'translateY(-50%)',
            minWidth: `${CHROME_STRIP_WIDTH}px`,
            maxHeight: 'calc(100% - 16px)',
          }}
        >
          <ControlPanel
            panelBgColor="rgba(0,0,0,0.35)"
            problemLabel={problemLabel || undefined}
            squareButton={unipack.info.squareButton}
            keyLedExist={unipack.keyLedExist}
            feedbackLight={state.feedbackLight}
            ledEnabled={state.ledEnabled}
            autoPlayControlsVisible={state.autoPlayControlsVisible}
            autoPlayExist={unipack.autoPlayExist}
            recording={state.recording}
            traceLog={state.traceLog}
            playMode={playMode}
            autoPlayPlaying={state.autoPlayPlaying}
            autoPlayProgress={state.autoPlayProgress}
            autoPlayTotal={state.autoPlayTotal}
            themeColors={theme.colors}
            onOpenMenu={handleBack}
            onToggleFeedbackLight={toggleFeedbackLight}
            onToggleLed={toggleLed}
            onSwitchPlayMode={handleSwitchPlayMode}
            onAutoPlayPlayPause={handleAutoPlayPlayPause}
            pendingStart={audioStart?.phase === 'preparing' ? audioStart.intent : null}
            onAutoPlayPrev={autoPlayPrev}
            onAutoPlayNext={autoPlayNext}
            onToggleRecording={toggleRecording}
            onToggleTraceLog={toggleTraceLog}
            onClearTraceLog={clearTraceLog}
          />
        </div>
      )}

      {/* Center safe area: the area to the right of the left chrome strip. Reserving
          the strip's measured width on the left guarantees the floating ControlPanel
          never overlaps the pads; within it the pad grid sits on the screen's centre. */}
      <div
        data-player-stage=""
        className="absolute z-10 min-w-0"
        ref={centerStageRef}
        style={{
          top: `${stageInsetTop}px`,
          left: `${stageInsetLeft + chromeStripWidth}px`,
          right: `${stageInsetRight}px`,
          bottom: `${stageInsetBottom}px`,
          ...(menuSide !== null && { left: `${menuSide}px`, right: `${menuSide}px` }),
        }}
      >
        <div className="flex h-full items-center min-w-0">
          <div
            className="flex flex-col min-w-0"
            style={{
              marginLeft: `${padGroupLeft}px`,
              width: stageMetrics.totalWidth > 0 ? `${stageMetrics.totalWidth}px` : undefined,
              height: stageMetrics.totalHeight > 0 ? `${stageMetrics.totalHeight}px` : undefined,
            }}
          >
            {/* Top chain bar: chains 0-7 (horizontal) */}
            {showTopChainBar && (
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <div style={{ width: stageMetrics.leftChainWidth > 0 ? `${stageMetrics.leftChainWidth}px` : undefined }} />
                <div
                  style={{
                    width: stageMetrics.padWidth > 0 ? `${stageMetrics.padWidth}px` : undefined,
                    height: stageMetrics.topChainHeight > 0 ? `${stageMetrics.topChainHeight}px` : undefined,
                  }}
                >
                  <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsH}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={!optionPanelOpen && state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    orientation="horizontal"
                    rangeStart={0}
                    rangeEnd={8}
                    onChainSelect={handleChainSelect}
                  />
                </div>
                <div style={{ width: stageMetrics.chainWidth > 0 ? `${stageMetrics.chainWidth}px` : undefined }} />
              </div>
            )}
            {/* Middle row: left chain + pad grid + right chain */}
            <div style={{ display: 'flex', alignItems: 'center' }}>
              {/* Left chain bar: chains 24-31 reversed */}
              {showLeftChainBar && (
                <div
                  className="max-h-full overflow-hidden"
                  style={{
                    width: stageMetrics.leftChainWidth > 0 ? `${stageMetrics.leftChainWidth}px` : undefined,
                    height: stageMetrics.padHeight > 0 ? `${stageMetrics.padHeight}px` : undefined,
                  }}
                >
                  <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsV}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={!optionPanelOpen && state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    rangeStart={24}
                    rangeEnd={32}
                    reversed
                    onChainSelect={handleChainSelect}
                  />
                </div>
              )}
              <div
                className="max-h-full"
                style={{
                  width: stageMetrics.padWidth > 0 ? `${stageMetrics.padWidth}px` : undefined,
                  height: stageMetrics.padHeight > 0 ? `${stageMetrics.padHeight}px` : undefined,
                }}
              >
                <PadGrid
                  buttonX={unipack.info.buttonX}
                  buttonY={unipack.info.buttonY}
                  padStates={state.padStates}
                  squareButton={unipack.info.squareButton}
                  theme={theme}
                  traceLogSequence={state.traceLogSequence[state.chain]}
                  traceLogStyle={state.traceLogStyle}
                  slideMode={state.slideMode}
                  inputBlocked={optionPanelOpen}
                  onPadDown={padTouchOn}
                  onPadUp={padTouchOff}
                  onPointerEnd={pointerEnd}
                />
              </div>
              {/* Right chain bar: chains 8-15 */}
              {showRightChainBar && (
                <div
                  className="max-h-full overflow-hidden"
                  style={{
                    width: stageMetrics.chainWidth > 0 ? `${stageMetrics.chainWidth}px` : undefined,
                    height: stageMetrics.padHeight > 0 ? `${stageMetrics.padHeight}px` : undefined,
                  }}
                >
                  <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsV}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={!optionPanelOpen && state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    rangeStart={8}
                    rangeEnd={16}
                    onChainSelect={handleChainSelect}
                  />
                </div>
              )}
            </div>
            {/* Bottom chain bar: chains 16-23 reversed (horizontal) */}
            {showBottomChainBar && (
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <div style={{ width: stageMetrics.leftChainWidth > 0 ? `${stageMetrics.leftChainWidth}px` : undefined }} />
                <div
                  style={{
                    width: stageMetrics.padWidth > 0 ? `${stageMetrics.padWidth}px` : undefined,
                    height: stageMetrics.bottomChainHeight > 0 ? `${stageMetrics.bottomChainHeight}px` : undefined,
                  }}
                >
                  <ChainBar
                    chainCount={visibleCircleCount}
                    slotCount={chainAreaSlotsH}
                    chainStates={state.chainStates}
                    currentChain={currentCircleChain}
                    showSelectedState={!optionPanelOpen && state.watermark}
                    theme={theme}
                    proLightMode={state.proLightMode}
                    orientation="horizontal"
                    rangeStart={16}
                    rangeEnd={24}
                    reversed
                    onChainSelect={handleChainSelect}
                  />
                </div>
                <div style={{ width: stageMetrics.chainWidth > 0 ? `${stageMetrics.chainWidth}px` : undefined }} />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Custom logo (Android: TopEnd, 16dp padding, 90dp width) */}
      {/* Android and iOS draw the skin's logo unconditionally; it used to disappear with the watermark. */}
      {/* Under it, in the free column right of the pads, the audio start indicator, as in the apps' approved design. */}
      <div
        className="fixed z-30 flex flex-col items-end gap-2 pointer-events-none"
        style={{ top: '16px', right: `${(menuColumns?.right ?? 0) + 16}px` }}
      >
        {theme.customLogo && !optionPanelOpen && (
          <SkinImage src={theme.customLogo} className="pointer-events-none" style={{ width: '90px' }} />
        )}
        {/* The open menu fills the columns beside the pads, so there the indicator goes over the pads. */}
        {audioStartNotice(menuColumns ? audioStartPadsWidth : besidePadsWidth({
          screenWidth: stageLeft + centerStageSize.width + stageRight,
          padGroupRight: stageLeft + padGroupLeft + stageMetrics.totalWidth,
          padGroupTop: stageInsetTop + Math.max(0, (centerStageSize.height - stageMetrics.totalHeight) / 2),
          // A skin's logo may be as tall as it is wide.
          reservedTop: audioStartTop,
          rem: rootFontSize,
        }),
        screenHeight - audioStartTop - 16,
        audioStartPadsWidth)}
      </div>

      {/* The menu: its columns stand beside the pads, which stay in view */}
      <OptionPanel
        visible={optionPanelOpen}
        columns={menuColumns}
        compact={screenHeight < 30 * rootFontSize}
        problems={[
          ...(state.errors.length > 0 ? [{ label: packProblemLabel, onOpen: () => { setOptionPanelOpen(false); setErrorDialogShown(true); } }] : []),
          ...(soundNoticeShown ? [{ label: soundProblemLabel, onOpen: () => { setOptionPanelOpen(false); setSoundDetailsOpen(true); } }] : []),
        ]}
        unipackInfo={unipack.info}
        keyLedExist={unipack.keyLedExist}
        autoPlayExists={unipack.autoPlayExist}
        theme={theme}
        feedbackLight={state.feedbackLight}
        ledEnabled={state.ledEnabled}
        playMode={playMode}
        recording={state.recording}
        hideUI={state.hideUI}
        watermark={state.watermark}
        slideMode={state.slideMode}
        traceLog={state.traceLog}
        traceLogStyle={state.traceLogStyle}
        proLightMode={state.proLightMode}
        midiConnected={state.midiConnected}
        midiConnecting={midiConnecting}
        onToggleFeedbackLight={toggleFeedbackLight}
        onToggleLed={toggleLed}
        onSwitchPlayMode={handleSwitchPlayMode}
        onStartAutoMapping={() => setPendingAutoPlayEdit('map')}
        autoMappingActive={state.autoMappingActive}
        autoMappingProgress={state.autoMappingProgress}
        autoMappingTotal={state.autoMappingTotal}
        onRestoreAutoPlay={() => setPendingAutoPlayEdit('restore')}
        autoPlayRestoring={state.autoPlayRestoring}
        autoPlayBackupAvailable={state.autoPlayBackupAvailable}
        onToggleRecording={toggleRecording}
        onToggleHideUI={toggleHideUI}
        onToggleWatermark={toggleWatermark}
        onToggleSlideMode={() => setSlideMode(!state.slideMode)}
        onToggleTraceLog={toggleTraceLog}
        onTraceLogStyleChange={setTraceLogStyle}
        onClearTraceLog={clearTraceLog}
        onToggleProLightMode={toggleProLightMode}
        volumeLevel={state.volumeLevel}
        onVolumeChange={setVolumeLevel}
        onConnectMidi={handleConnectMidi}
        onOpenLaunchpadSettings={() => { setOptionPanelOpen(false); setLaunchpadSettingsOpen(true); }}
        firstPlayGuideOn={firstPadGuideActive}
        onShowFirstPlayGuide={() => {
          setOptionPanelOpen(false);
          // Pressed again while the outline is up, it ends the guide; otherwise it shows the outline.
          if (firstPadGuideActive) endFirstRun();
          else setPadGuideReplay(true);
        }}
        onClose={() => { setOptionPanelOpen(false); (document.activeElement as HTMLElement)?.blur?.(); }}
        onQuit={handleQuit}
      />

      {launchpadSettings}

      {/* Drag overlay */}
      {dragOver && (
        <div className="fixed inset-0 bg-blue-500/10 border-4 border-dashed border-blue-500/30 flex items-center justify-center z-50 pointer-events-none">
          <p className="text-white text-lg font-bold">{t('dropUniPack')}</p>
        </div>
      )}

      {errorDialog}
      {soundNotice}
      {firstPad && <FirstPadGuide target={firstPad} />}

      <AnimatePresence>{autoPlayEditDialog}</AnimatePresence>
      <AnimatePresence>{shareInstallDialog}</AnimatePresence>

      <PlayToast notice={toast} leftInset={menuColumns?.left} rightInset={menuColumns?.right} />

      {/* Problem status opens above the rotate hint; its lists and menu replace the hint. */}
      {!dialogOpen && !optionPanelOpen && <div className="fixed inset-0 z-[90] bg-black/90 flex-col items-center justify-center gap-4 text-white hidden max-[599px]:portrait:flex">
        <svg className="w-12 h-12 text-white/60 animate-[spin_2s_ease-in-out_infinite]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
        <p ref={rotateHintRef} tabIndex={-1} className="text-sm text-white/70">{t('rotateToLandscape')}</p>
      </div>}

      {/* Binary document types enable unregistered .uni files on iPadOS without a media-source menu; archive bytes are validated on import. */}
      <input ref={fileInputRef} type="file" accept=".zip,.uni,application/zip,application/octet-stream" data-unipack-import="" className="hidden" onChange={handleFileInput} />
      <input ref={themeInputRef} type="file" accept=".zip" className="hidden" onChange={handleThemeInput} />
    </div>
    </>
  );
}
