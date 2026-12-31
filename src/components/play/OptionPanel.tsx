'use client';

import { useRef, useState, useEffect, useLayoutEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import {
  ChevronDown, CirclePlay, Disc, EyeOff, Footprints, Grid3x3, Hand, Lightbulb, LoaderCircle, LogOut, PictureInPicture2, Pointer,
  SkipForward, SunMedium, TriangleAlert, Volume2, Waypoints, X, Zap, type LucideIcon,
} from 'lucide-react';
import type { UniPackInfo } from '@/lib/unipack/types';
import type { ThemeAssets } from '@/lib/unipack/ThemeManager';
import type { PlayMode, TraceLogStyle } from './useUniPadEngine';
import { playMenuTitle } from './packTitle';
import { menuAccent, optionPanelColors, panelInkChannels, type OptionPanelColors } from './optionPanelColors';
import { websiteUrl } from '@/lib/unipack/websiteUrl';

const VOLUME_MAX = 7;

/** The colours the menu's children read, focus ring included. */
const panelStyle = (colors: OptionPanelColors) => ({
  ['--ring' as string]: colors.ink,
  ['--panel-ink' as string]: colors.ink,
  ['--panel-ink-rgb' as string]: panelInkChannels(colors.ink),
  ['--panel-ink-secondary' as string]: colors.inkSecondary,
  ['--panel-control' as string]: colors.control,
  ['--panel-control-hover' as string]: colors.controlHover,
  ['--panel-control-ink' as string]: colors.controlInk,
  ['--panel-control-icon' as string]: colors.controlIcon,
  ['--panel-here' as string]: colors.here,
  ['--panel-on' as string]: colors.on,
  ['--panel-on-icon' as string]: colors.onIcon,
  ['--panel-slider-rest' as string]: colors.sliderRest,
});

const HOVER_FILL = 'transition-colors hover:bg-[color:var(--panel-control)] hover:text-[color:var(--panel-control-ink)]';
/** The secondary rows: smaller and fainter than the modes and toggles, still 44px tall. */
const QUIET_ROW = `flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm text-panel-ink-secondary ${HOVER_FILL}`;
/** Words stay whole where they fit; one longer than its column still breaks rather than spill. */
const WRAP = 'min-w-0 [overflow-wrap:anywhere] [word-break:keep-all]';

export interface MenuColumns {
  left: number;
  right: number;
}

interface OptionPanelProps {
  visible: boolean;
  /** Width in px of the columns beside the pads; null on a phone held upright, where the menu takes the screen. */
  columns?: MenuColumns | null;
  /** A short window: smaller toggles and rows, and only close and Quit stay outside the scrolling. */
  compact?: boolean;
  /** Problems of the open pack, each opening its list. */
  problems?: { label: string; onOpen: () => void }[];
  unipackInfo: UniPackInfo;
  keyLedExist: boolean;
  autoPlayExists: boolean;
  theme: ThemeAssets;
  feedbackLight: boolean;
  ledEnabled: boolean;
  /** Currently active play mode; `none` is free play. */
  playMode: PlayMode;

  recording: boolean;
  hideUI: boolean;
  watermark: boolean;
  slideMode: boolean;
  traceLog: boolean;
  traceLogStyle: TraceLogStyle;
  proLightMode: boolean;
  midiConnected: boolean;
  midiConnecting?: boolean;
  onToggleFeedbackLight: () => void;
  onToggleLed: () => void;
  /** Switches to a mode; the active mode again turns it off. */
  onSwitchPlayMode: (mode: PlayMode) => void;
  onStartAutoMapping: () => void;
  autoMappingActive: boolean;
  autoMappingProgress: number;
  autoMappingTotal: number;
  /** Swaps the autoPlay with the backup the last auto mapping or restore kept. */
  onRestoreAutoPlay: () => void;
  autoPlayRestoring: boolean;
  autoPlayBackupAvailable: boolean;
  onToggleRecording: () => void;
  onToggleHideUI: () => void;
  onToggleWatermark: () => void;
  onToggleSlideMode: () => void;
  onToggleTraceLog: () => void;
  onTraceLogStyleChange: (style: TraceLogStyle) => void;
  /** Clears the trace of every chain; long-pressing the trace switch does the same. */
  onClearTraceLog: () => void;
  onToggleProLightMode: () => void;
  volumeLevel: number;
  onVolumeChange: (level: number) => void;
  onConnectMidi: () => void;
  onOpenLaunchpadSettings: () => void;
  /** Shows the first-play guide again, or ends it when it is showing; changes no pack, chain or theme. */
  onShowFirstPlayGuide?: () => void;
  /** The first-play guide is showing its outline, so the button ends it. */
  firstPlayGuideOn?: boolean;
  onClose: () => void;
  onQuit: () => void;
}

export function OptionPanel({
  visible,
  columns = null,
  compact = false,
  problems = [],
  unipackInfo,
  keyLedExist,
  autoPlayExists,
  theme,
  feedbackLight,
  ledEnabled,
  playMode,

  recording,
  hideUI,
  watermark,
  slideMode,
  traceLog,
  traceLogStyle,
  proLightMode,
  midiConnected,
  midiConnecting = false,
  onToggleFeedbackLight,
  onToggleLed,
  onSwitchPlayMode,
  onStartAutoMapping,
  autoMappingActive,
  autoMappingProgress,
  autoMappingTotal,
  onRestoreAutoPlay,
  autoPlayRestoring,
  autoPlayBackupAvailable,
  onToggleRecording,
  onToggleHideUI,
  onToggleWatermark,
  onToggleSlideMode,
  onToggleTraceLog,
  onTraceLogStyleChange,
  onClearTraceLog,
  onToggleProLightMode,
  volumeLevel,
  onVolumeChange,
  onConnectMidi,
  onOpenLaunchpadSettings,
  onShowFirstPlayGuide,
  firstPlayGuideOn = false,
  onClose,
  onQuit,
}: OptionPanelProps) {
  const t = useTranslations('play.menu');
  const tCommon = useTranslations('play.common');
  const tMode = useTranslations('play.playMode');
  const website = useMemo(() => websiteUrl(unipackInfo.website), [unipackInfo.website]);
  const panelColors = useMemo(
    () => optionPanelColors(theme.colors.optionWindow, menuAccent(theme.colors.optionWindowCheckbox)),
    [theme.colors.optionWindow, theme.colors.optionWindowCheckbox],
  );
  const [mounted, setMounted] = useState(false);
  const closing = !visible;
  if (visible && !mounted) setMounted(true);
  // Closing gives the pads their place back at once; the menu fades out where it stood.
  const [shownColumns, setShownColumns] = useState(columns);
  if (visible && shownColumns !== columns) setShownColumns(columns);
  const [infoExpanded, setInfoExpanded] = useState(false);

  useEffect(() => {
    if (!visible && mounted) {
      const timer = setTimeout(() => setMounted(false), 250);
      return () => clearTimeout(timer);
    }
  }, [visible, mounted]);

  // Large text or a short window can leave the current mode below the fold of its column.
  const leftScrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = leftScrollRef.current;
    const current = area?.querySelector<HTMLElement>('[data-current-mode]');
    if (visible && area && current) area.scrollTop = Math.max(0, current.offsetTop + current.offsetHeight - area.clientHeight);
  }, [visible, shownColumns?.left, compact]);

  if (!mounted) return null;

  const squareButton = unipackInfo.squareButton;
  const showLed = squareButton && keyLedExist;
  const showAutoPlay = squareButton && autoPlayExists;
  const stacked = shownColumns === null;
  const columnClass = `flex bg-black/50 ${stacked ? 'min-h-0 w-full flex-1' : 'h-full shrink-0'}`;
  const columnInnerClass = `flex min-h-0 w-full flex-col ${compact || stacked ? 'p-2' : 'px-4 py-6'}`;
  const columnInnerStyle = { backgroundColor: panelColors.background };
  const modeClass = `flex w-full items-center gap-3.5 rounded-[0.875rem] px-3 py-1.5 text-left text-base ${compact ? 'min-h-[44px]' : 'min-h-[52px]'}`;

  const midiButton = (
    <button
      type="button"
      className={`flex min-h-[44px] w-full shrink-0 items-center justify-center gap-2 rounded-full bg-[color:var(--panel-control)] px-4 py-1.5 text-sm font-semibold text-[color:var(--panel-control-ink)] transition-colors hover:bg-[color:var(--panel-control-hover)] ${compact ? 'mt-1' : 'mt-3'}`}
      onClick={onConnectMidi}
      disabled={midiConnecting}
    >
      <Grid3x3 aria-hidden className={`h-5 w-5 shrink-0 ${midiConnected ? 'text-[color:var(--panel-here)]' : ''}`} />
      <span className={WRAP}>{midiConnecting ? t('midiConnecting') : (midiConnected ? t('midiConnected') : t('midiConnect'))}</span>
    </button>
  );

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('ariaLabel')}
        className={`fixed inset-0 z-50 flex justify-between ${stacked ? 'flex-col' : ''} ${closing ? 'animate-fade-out' : 'animate-fade-in'}`}
        style={panelStyle(panelColors)}
      >
        <div data-menu-column="left" className={columnClass} style={{ width: shownColumns?.left }}>
          <div className={columnInnerClass} style={columnInnerStyle}>
            <div className={`flex min-h-0 flex-1 flex-col ${stacked ? '' : 'max-w-[18.5rem]'}`}>
              <div ref={leftScrollRef} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:thin]">
                <div className={`shrink-0 ${stacked ? 'pr-12' : ''} ${compact ? 'pb-1' : 'pb-4'}`}>
                  <button
                    type="button"
                    className={`w-full rounded-xl px-3 py-1 text-left ${HOVER_FILL}`}
                    onClick={() => setInfoExpanded((v) => !v)}
                    aria-expanded={infoExpanded}
                    aria-label={t('togglePackInfo')}
                  >
                    <span className={`font-bold leading-snug text-panel-ink ${WRAP} ${compact ? 'text-base' : 'text-xl'} ${infoExpanded ? 'block' : compact ? 'line-clamp-1' : 'line-clamp-2'}`}>{playMenuTitle(unipackInfo.title)}</span>
                    <span className={`flex items-center gap-1 text-panel-ink-secondary ${compact ? 'text-xs' : 'text-sm'}`}>
                      <span className={infoExpanded ? WRAP : 'min-w-0 truncate'}>{unipackInfo.producerName}</span>
                      <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${infoExpanded ? 'rotate-180' : ''}`} />
                    </span>
                  </button>
                  {infoExpanded && (
                    <div>
                      <div className="flex flex-wrap gap-x-3 px-3 py-1 text-sm text-panel-ink-secondary">
                        <span>{unipackInfo.buttonX}×{unipackInfo.buttonY}</span>
                        <span>{t('chainCount', { count: unipackInfo.chain })}</span>
                      </div>
                      <a
                        href={`https://www.youtube.com/results?search_query=UniPad+${encodeURIComponent(unipackInfo.title)}+${encodeURIComponent(unipackInfo.producerName)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={QUIET_ROW}
                      >
                        {t('youtube')}
                      </a>
                      {website && (
                        <a href={website} target="_blank" rel="noopener noreferrer" className={QUIET_ROW}>{t('website')}</a>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 flex-col">
                  {PANEL_PLAY_MODES.filter(({ mode }) => mode === 'none' || showAutoPlay).map(({ mode, labelKey, Icon }) => {
                    const active = playMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        data-current-mode={active ? '' : undefined}
                        className={`${modeClass} ${active ? 'bg-[color:var(--panel-control)] font-semibold text-[color:var(--panel-control-ink)]' : `text-panel-ink-secondary ${HOVER_FILL}`}`}
                        aria-pressed={active}
                        aria-label={tMode('ariaLabel', { mode: tMode(labelKey) })}
                        onClick={() => {
                          // Free play is no mode: it turns the active one off.
                          if (mode !== 'none') onSwitchPlayMode(mode);
                          else if (!active) onSwitchPlayMode(playMode);
                          onClose();
                        }}
                      >
                        <Icon aria-hidden className={`h-6 w-6 shrink-0 ${active ? 'text-[color:var(--panel-here)]' : ''}`} />
                        <span className={WRAP}>{tMode(labelKey)}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-auto shrink-0 pt-4">
                  {problems.map(({ label, onOpen }) => (
                    <button key={label} type="button" className={QUIET_ROW} onClick={onOpen}>
                      <TriangleAlert aria-hidden className="h-5 w-5 shrink-0" />
                      <span className={WRAP}>{label}</span>
                    </button>
                  ))}
                  {onShowFirstPlayGuide && (
                    // Pressed again while the outline is up, it ends the guide.
                    <button type="button" className={QUIET_ROW} aria-pressed={firstPlayGuideOn} onClick={onShowFirstPlayGuide}>
                      <span className={WRAP}>{t('firstPlayGuide')}</span>
                    </button>
                  )}
                  {showAutoPlay && (
                    <button
                      type="button"
                      className={`${QUIET_ROW} justify-between disabled:opacity-50`}
                      onClick={onStartAutoMapping}
                      disabled={autoMappingActive || autoPlayRestoring}
                    >
                      <span className={WRAP}>
                        {autoMappingActive
                          ? t('autoMappingActive', { progress: autoMappingTotal > 0 ? `${autoMappingProgress}/${autoMappingTotal}` : '' })
                          : t('autoMapping')}
                      </span>
                      {autoMappingActive && <LoaderCircle aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />}
                    </button>
                  )}
                  {/* Only a pack with a backup (after an auto mapping) has something to restore. */}
                  {showAutoPlay && autoPlayBackupAvailable && (
                    <button
                      type="button"
                      className={`${QUIET_ROW} disabled:opacity-50`}
                      onClick={onRestoreAutoPlay}
                      disabled={autoMappingActive || autoPlayRestoring}
                    >
                      <span className={WRAP}>{autoPlayRestoring ? t('autoPlayRestoring') : t('restoreAutoPlay')}</span>
                    </button>
                  )}
                </div>
              </div>

              <button type="button" className={`${modeClass} shrink-0 text-panel-ink-secondary ${HOVER_FILL}`} onClick={onQuit}>
                <LogOut aria-hidden className="h-6 w-6 shrink-0" />
                <span className={WRAP}>{t('quit')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* The pads show here. As with the sheet's backdrop, a press closes the menu and plays nothing. */}
        {!stacked && <div className="min-w-0 flex-1" onClick={onClose} />}

        <div data-menu-column="right" className={columnClass} style={{ width: shownColumns?.right }}>
          <div className={columnInnerClass} style={columnInnerStyle}>
            <div className={`flex min-h-0 w-full flex-1 flex-col ${stacked ? '' : 'ml-auto max-w-[17rem]'}`}>
              <button
                type="button"
                className={`flex h-[44px] w-[44px] shrink-0 items-center justify-center self-end rounded-full text-panel-ink-secondary ${HOVER_FILL} ${stacked ? 'absolute right-2 top-2' : compact ? '' : 'mb-2'}`}
                onClick={onClose}
                aria-label={t('close')}
              >
                <X aria-hidden className="h-6 w-6" />
              </button>

              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:thin]">
                <div className={`grid shrink-0 pt-1 ${stacked ? 'grid-cols-4' : 'grid-cols-2'} ${compact ? 'gap-y-2' : 'gap-x-2 gap-y-3.5'}`}>
                  {showLed && <RoundToggle Icon={Lightbulb} label={t('led')} checked={ledEnabled} compact={compact} onChange={onToggleLed} />}
                  {squareButton && <RoundToggle Icon={Zap} label={t('feedbackLight')} checked={feedbackLight} compact={compact} onChange={onToggleFeedbackLight} />}
                  {squareButton && <RoundToggle Icon={Waypoints} label={t('traceLog')} checked={traceLog} compact={compact} onChange={onToggleTraceLog} onLongPress={onClearTraceLog} />}
                  {squareButton && <RoundToggle Icon={Disc} label={t('record')} checked={recording} compact={compact} onChange={onToggleRecording} />}
                  <RoundToggle Icon={EyeOff} label={t('hideUI')} checked={hideUI} compact={compact} onChange={onToggleHideUI} />
                  <RoundToggle Icon={PictureInPicture2} label={t('watermark')} checked={watermark} compact={compact} onChange={onToggleWatermark} />
                  <RoundToggle Icon={SunMedium} label={t('proLightMode')} checked={proLightMode} compact={compact} onChange={onToggleProLightMode} />
                  <RoundToggle Icon={Hand} label={t('slideMode')} checked={slideMode} compact={compact} onChange={onToggleSlideMode} />
                </div>

                <div className={`flex shrink-0 items-center gap-3 px-3 text-panel-ink-secondary ${compact ? 'mt-1' : 'mt-3'}`}>
                  <Volume2 aria-hidden className="h-6 w-6 shrink-0" />
                  <input
                    type="range"
                    min={0}
                    max={VOLUME_MAX}
                    step={1}
                    value={volumeLevel}
                    onChange={(e) => onVolumeChange(Number(e.target.value))}
                    aria-label={t('sectionVolume')}
                    className="menu-volume min-w-0 flex-1 cursor-pointer"
                    style={{ ['--volume-fill' as string]: `${(volumeLevel / VOLUME_MAX) * 100}%` }}
                  />
                </div>

                <div className="mt-auto shrink-0 pt-2">
                  {squareButton && (
                    <>
                      <div className="px-3 pb-1 text-xs text-panel-ink-secondary">{t('traceLogStyle')}</div>
                      <div className="flex flex-wrap gap-1">
                        {TRACE_LOG_STYLES.map(({ style, labelKey }) => {
                          const active = traceLogStyle === style;
                          return (
                            <button
                              key={style}
                              type="button"
                              className={`min-h-[44px] min-w-min flex-[1_1_calc(50%-0.125rem)] rounded-xl px-2 py-1.5 text-sm [word-break:keep-all] ${active ? 'bg-[color:var(--panel-control)] font-semibold text-[color:var(--panel-control-ink)]' : `text-panel-ink-secondary ${HOVER_FILL}`}`}
                              onClick={() => onTraceLogStyleChange(style)}
                              aria-pressed={active}
                              aria-label={t('traceLogStyleAriaLabel', { style: t(labelKey) })}
                            >
                              {t(labelKey)}
                            </button>
                          );
                        })}
                      </div>
                      <button type="button" className={QUIET_ROW} onClick={onClearTraceLog}>
                        <span className={WRAP}>{t('clearTraceLog')}</span>
                      </button>
                    </>
                  )}
                  <button type="button" className={`${QUIET_ROW} justify-between`} onClick={onOpenLaunchpadSettings}>
                    <span className={WRAP}>{t('launchpadSettings')}</span>
                    <span className="shrink-0 text-xs">{tCommon('open')}</span>
                  </button>
                </div>
                {compact && midiButton}
              </div>
              {!compact && midiButton}
            </div>
          </div>
        </div>
      </div>

      <style jsx>{`
        @keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
        @keyframes fade-out { from { opacity: 1; } to { opacity: 0; } }
        .animate-fade-in { animation: fade-in 150ms ease-out; }
        .animate-fade-out { animation: fade-out 150ms ease-in forwards; }
        @media (prefers-reduced-motion: reduce) {
          .animate-fade-in { animation: none; }
          .animate-fade-out { animation: none; opacity: 0; }
        }
        /* Safari draws the slider's thumb white whatever its accent colour, so the menu draws the slider
           itself: a 4px track filled up to --volume-fill and a 20px thumb, 44px tall to press. */
        .menu-volume { -webkit-appearance: none; appearance: none; background: transparent; height: 44px; }
        .menu-volume::-webkit-slider-runnable-track {
          height: 4px; border-radius: 2px;
          background: linear-gradient(to right, var(--panel-on) 0 var(--volume-fill), var(--panel-slider-rest) var(--volume-fill) 100%);
        }
        .menu-volume::-webkit-slider-thumb {
          -webkit-appearance: none; appearance: none; width: 20px; height: 20px; margin-top: -8px;
          border: none; border-radius: 50%; background: var(--panel-ink);
        }
        .menu-volume::-moz-range-track { height: 4px; border-radius: 2px; background: var(--panel-slider-rest); }
        .menu-volume::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--panel-on); }
        .menu-volume::-moz-range-thumb { width: 20px; height: 20px; border: none; border-radius: 50%; background: var(--panel-ink); }
      `}</style>
    </>
  );
}

const PANEL_PLAY_MODES: { mode: PlayMode; labelKey: 'free' | 'auto' | 'guide' | 'step'; Icon: LucideIcon }[] = [
  { mode: 'none', labelKey: 'free', Icon: Pointer },
  { mode: 'autoPlay', labelKey: 'auto', Icon: CirclePlay },
  { mode: 'guidePlay', labelKey: 'guide', Icon: Footprints },
  { mode: 'stepPractice', labelKey: 'step', Icon: SkipForward },
];

const TRACE_LOG_STYLES: { style: TraceLogStyle; labelKey: 'traceLogNumbers' | 'traceLogLines' }[] = [
  { style: 'numbers', labelKey: 'traceLogNumbers' },
  { style: 'lines', labelKey: 'traceLogLines' },
];

function RoundToggle({
  Icon,
  label,
  checked,
  compact,
  onChange,
  onLongPress,
}: {
  Icon: LucideIcon;
  label: string;
  checked: boolean;
  compact: boolean;
  onChange: () => void;
  onLongPress?: () => void;
}) {
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didLongPress = useRef(false);
  const cancelLongPress = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  };

  return (
    <button
      type="button"
      className={`group flex min-w-0 select-none flex-col items-center rounded-xl text-center ${compact ? 'gap-0.5 text-xs' : 'gap-1.5 text-sm'} ${checked ? 'text-panel-ink' : 'text-panel-ink-secondary'}`}
      aria-pressed={checked}
      onClick={() => {
        if (didLongPress.current) {
          didLongPress.current = false;
          return;
        }
        onChange();
      }}
      onPointerDown={() => {
        if (!onLongPress) return;
        didLongPress.current = false;
        longPressTimer.current = setTimeout(() => {
          didLongPress.current = true;
          onLongPress();
        }, 600);
      }}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onPointerLeave={cancelLongPress}
    >
      <span
        className={`flex shrink-0 items-center justify-center rounded-full transition-colors ${compact ? 'h-[2.875rem] w-[2.875rem]' : 'h-14 w-14'} ${checked
          ? 'bg-[color:var(--panel-on)] text-[color:var(--panel-on-icon)]'
          : 'bg-[color:var(--panel-control)] text-[color:var(--panel-control-icon)] group-hover:bg-[color:var(--panel-control-hover)]'}`}
      >
        <Icon aria-hidden className="h-6 w-6" />
      </span>
      <span className={`max-w-full leading-tight ${WRAP}`}>{label}</span>
    </button>
  );
}
