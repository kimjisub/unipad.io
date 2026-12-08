'use client';

import { useRef, useState, useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { UniPackInfo } from '@/lib/unipack/types';
import type { ThemeAssets } from '@/lib/unipack/ThemeManager';
import type { PlayMode, TraceLogStyle } from './useUniPadEngine';
import { playMenuTitle } from './packTitle';
import { optionPanelColors, panelInk, type OptionPanelColors, type SegmentColors, type SwitchColors } from './optionPanelColors';
import { websiteUrl } from '@/lib/unipack/websiteUrl';

/** Width of the menu sheet on the right edge; notices shown beside it stay left of it. */
export const OPTION_PANEL_WIDTH_PX = 280;

const VOLUME_MAX = 7;

/** The filled and the remaining part of the volume slider the panel draws itself. */
const VOLUME_FILL = panelInk(80);
const VOLUME_REST = panelInk(20);

/** The panel's background and the colours its children read from it. */
const panelStyle = (colors: OptionPanelColors): React.CSSProperties => ({
  backgroundColor: colors.background,
  ['--panel-ink' as string]: colors.ink,
  ['--panel-ink-secondary' as string]: colors.inkSecondary,
  ['--panel-youtube' as string]: colors.card.linkHover.youtube,
  ['--panel-website' as string]: colors.card.linkHover.website,
  ['--panel-card' as string]: colors.card.fill,
  ['--panel-card-ink' as string]: colors.card.text,
  ['--panel-card-secondary' as string]: colors.card.secondaryText,
  ['--panel-link' as string]: colors.card.linkIcon,
  ['--panel-link-hover-fill' as string]: colors.card.linkHoverFill,
});

interface OptionPanelProps {
  visible: boolean;
  unipackInfo: UniPackInfo;
  keyLedExist: boolean;
  autoPlayExists: boolean;
  theme: ThemeAssets;
  feedbackLight: boolean;
  ledEnabled: boolean;
  /** Currently active play mode (autoPlay / guidePlay / stepPractice). */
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
  /** Switch play mode. Used to be onToggleAutoPlay + onStartPractice; the
   *  segmented control unifies all three modes behind one callback to
   *  match the ControlPanel and the mobile apps. */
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
  const website = useMemo(() => websiteUrl(unipackInfo.website), [unipackInfo.website]);
  const panelColors = useMemo(
    () => optionPanelColors(theme.colors.optionWindow, theme.colors.optionWindowCheckbox),
    [theme.colors.optionWindow, theme.colors.optionWindowCheckbox],
  );
  const [mounted, setMounted] = useState(false);
  const closing = !visible;
  if (visible && !mounted) setMounted(true);
  // Collapse the UniPack info card by default so the primary controls
  // (Performance section) sit closer to the top of the panel.
  const [infoExpanded, setInfoExpanded] = useState(false);

  useEffect(() => {
    if (!visible && mounted) {
      const timer = setTimeout(() => setMounted(false), 250);
      return () => clearTimeout(timer);
    }
  }, [visible, mounted]);

  if (!mounted) return null;

  const handleClose = () => {
    onClose();
  };

  const squareButton = unipackInfo.squareButton;
  const showFeedback = squareButton;
  const showLed = squareButton && keyLedExist;
  const showAutoPlay = squareButton && autoPlayExists;
  const showTrace = squareButton;
  const showRecord = squareButton;

  return (
    <>
      {/* Backdrop */}
      <div
        className={`fixed inset-0 bg-black/50 z-40 ${closing ? 'animate-fade-out' : 'animate-fade-in'}`}
        onClick={handleClose}
      />

      {/* Panel */}
      <div role="dialog" aria-modal="true" aria-label={t('ariaLabel')} className={`fixed right-0 top-0 bottom-0 backdrop-blur-md z-50 flex flex-col border-l border-panel-ink/[0.06] ${closing ? 'animate-slide-out-right' : 'animate-slide-in-right'}`} style={{ width: OPTION_PANEL_WIDTH_PX, ...panelStyle(panelColors) }}>
        {/* Header */}
        <div className="flex items-center justify-between px-6 pt-6 pb-3 shrink-0">
          <span className="text-[22px] font-normal text-panel-ink">{t('title')}</span>
          <button
            className="p-1.5 rounded-lg hover:bg-panel-ink/[0.08] transition-colors"
            onClick={onClose}
            aria-label={t('close')}
          >
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" style={{ color: panelColors.danger }}>
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto min-h-0">
        {/* UniPack Info — collapsed by default; expanded reveals producer, links, dimensions */}
        <div className="mx-6 mt-2 mb-2 rounded-xl bg-[color:var(--panel-card)]">
          <button
            type="button"
            className="w-full flex items-center gap-2 px-4 py-3 text-left"
            onClick={() => setInfoExpanded((v) => !v)}
            aria-expanded={infoExpanded}
            aria-label={t('togglePackInfo')}
          >
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-[color:var(--panel-card-ink)] truncate">{playMenuTitle(unipackInfo.title)}</div>
            </div>
            <svg
              className={`w-4 h-4 text-panel-ink/50 shrink-0 transition-transform ${infoExpanded ? 'rotate-180' : ''}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          {infoExpanded && (
            <div className="px-4 pb-3 pt-1">
              <div className="flex items-center gap-2">
                <div className="text-[13px] text-[color:var(--panel-card-secondary)] truncate flex-1">{unipackInfo.producerName}</div>
                <a
                  href={`https://www.youtube.com/results?search_query=UniPad+${encodeURIComponent(unipackInfo.title)}+${encodeURIComponent(unipackInfo.producerName)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 p-1 rounded hover:bg-[color:var(--panel-link-hover-fill)] text-[color:var(--panel-link)] hover:text-[color:var(--panel-youtube)] transition-colors"
                  aria-label={t('youtube')}
                >
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
                  </svg>
                </a>
                {website && (
                  <a
                    href={website}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 p-1 rounded hover:bg-[color:var(--panel-link-hover-fill)] text-[color:var(--panel-link)] hover:text-[color:var(--panel-website)] transition-colors"
                    aria-label={t('website')}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9.004 9.004 0 008.716-6.747M12 21a9.004 9.004 0 01-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 017.843 4.582M12 3a8.997 8.997 0 00-7.843 4.582m15.686 0A11.953 11.953 0 0112 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0121 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0112 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 013 12c0-1.605.42-3.113 1.157-4.418" />
                    </svg>
                  </a>
                )}
              </div>
              <div className="flex gap-3 mt-2 text-xs text-[color:var(--panel-card-secondary)]">
                <span>{unipackInfo.buttonX}×{unipackInfo.buttonY}</span>
                <span>{t('chainCount', { count: unipackInfo.chain })}</span>
              </div>
            </div>
          )}
        </div>

        {/* Performance Section */}
        <Section title={t('sectionPerformance')}>
          {onShowFirstPlayGuide && (
            // First in the menu, so it is reached without scrolling even with large text. No "Open"
            // hint: nothing opens, the guide starts over the pads, and the label keeps the full width.
            // Pressed again while the outline is up, it ends the guide.
            <button
              className="w-full min-h-12 flex items-center px-6 py-2.5 text-left hover:bg-panel-ink/[0.04] transition-colors"
              aria-pressed={firstPlayGuideOn}
              onClick={onShowFirstPlayGuide}
            >
              <span className="text-sm text-panel-ink">{t('firstPlayGuide')}</span>
            </button>
          )}
          {showFeedback && (
            <OptionSwitch label={t('feedbackLight')} checked={feedbackLight} colors={panelColors.accentSwitch} offColors={panelColors.switchOff} onChange={onToggleFeedbackLight} />
          )}
          <OptionSwitch label={t('slideMode')} checked={slideMode} colors={panelColors.accentSwitch} offColors={panelColors.switchOff} onChange={onToggleSlideMode} />
          {showLed && (
            <OptionSwitch label={t('led')} checked={ledEnabled} colors={panelColors.accentSwitch} offColors={panelColors.switchOff} onChange={onToggleLed} />
          )}
          {showAutoPlay && (
            <>
              {/* Play mode segmented — replaces previous AutoPlay toggle + Practice Mode button.
                  Auto/Guide/Step are mutually exclusive, so a segmented control communicates
                  the radio relationship and matches the ControlPanel + mobile apps. */}
              <PlayModeSegmented
                playMode={playMode}
                colors={panelColors.segment}
                onSwitch={(mode) => {
                  onSwitchPlayMode(mode);
                  onClose();
                }}
              />
              <button
                className="flex items-center justify-between w-full px-6 py-2.5 hover:bg-panel-ink/[0.04] transition-colors disabled:opacity-50"
                onClick={onStartAutoMapping}
                disabled={autoMappingActive || autoPlayRestoring}
              >
                <span className="text-sm text-panel-ink">
                  {autoMappingActive
                    ? t('autoMappingActive', {
                        progress: autoMappingTotal > 0 ? `${autoMappingProgress}/${autoMappingTotal}` : '',
                      })
                    : t('autoMapping')}
                </span>
                {autoMappingActive ? (
                  <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24" style={{ color: panelColors.accent }}>
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" style={{ color: panelColors.accent }}>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                )}
              </button>
              <button
                className="flex items-center justify-between w-full px-6 py-2.5 hover:bg-panel-ink/[0.04] transition-colors disabled:opacity-50 disabled:hover:bg-transparent"
                onClick={onRestoreAutoPlay}
                disabled={!autoPlayBackupAvailable || autoMappingActive || autoPlayRestoring}
                aria-describedby={autoPlayBackupAvailable ? undefined : 'restore-auto-play-no-backup'}
              >
                <span className="flex flex-col items-start text-left">
                  <span className="text-sm text-panel-ink">
                    {autoPlayRestoring ? t('autoPlayRestoring') : t('restoreAutoPlay')}
                  </span>
                  {!autoPlayBackupAvailable && (
                    <span id="restore-auto-play-no-backup" className="text-xs text-panel-ink-secondary">{t('restoreAutoPlayNoBackup')}</span>
                  )}
                </span>
                <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" style={{ color: panelColors.accent }}>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a5 5 0 010 10H9M3 10l4-4M3 10l4 4" />
                </svg>
              </button>
            </>
          )}
        </Section>

        {/* Volume Section */}
        <Section title={t('sectionVolume')}>
          <div className="flex items-center gap-2.5 px-6 py-2">
            <svg className="w-3.5 h-3.5 text-panel-ink/40 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M12 6l-4 4H4v4h4l4 4V6z" />
            </svg>
            <input
              type="range"
              min={0}
              max={VOLUME_MAX}
              step={1}
              value={volumeLevel}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              className={`flex-1 h-1 accent-panel-ink/80 cursor-pointer${panelColors.drawnVolumeSlider ? ' drawn-volume' : ''}`}
              style={panelColors.drawnVolumeSlider ? { ['--volume-fill' as string]: `${(volumeLevel / VOLUME_MAX) * 100}%` } : undefined}
            />
            <span className="text-[10px] w-3 text-right font-mono" style={{ color: panelColors.volumeValue }}>{volumeLevel}</span>
          </div>
        </Section>

        {/* Display Section */}
        <Section title={t('sectionDisplay')}>
          <OptionSwitch label={t('hideUI')} checked={hideUI} colors={panelColors.accentSwitch} offColors={panelColors.switchOff} onChange={onToggleHideUI} />
          <OptionSwitch label={t('watermark')} checked={watermark} colors={panelColors.accentSwitch} offColors={panelColors.switchOff} onChange={onToggleWatermark} />
          <OptionSwitch label={t('proLightMode')} checked={proLightMode} colors={panelColors.accentSwitch} offColors={panelColors.switchOff} onChange={onToggleProLightMode} />
        </Section>

        {/* Tools Section */}
        <Section title={t('sectionTools')}>
          {showTrace && (
            <>
              <OptionSwitch label={t('traceLog')} checked={traceLog} colors={panelColors.accentSwitch} offColors={panelColors.switchOff} onChange={onToggleTraceLog} onLongPress={onClearTraceLog} />
              <div className="px-6 pt-1 text-xs text-panel-ink-secondary">{t('traceLogStyle')}</div>
              <SegmentedChoice
                options={TRACE_LOG_STYLES.map(({ style, labelKey }) => ({ value: style, label: t(labelKey) }))}
                value={traceLogStyle}
                colors={panelColors.segment}
                ariaLabel={(label) => t('traceLogStyleAriaLabel', { style: label })}
                onChange={onTraceLogStyleChange}
              />
              <button
                type="button"
                className="w-full flex items-center justify-between px-6 py-2.5 hover:bg-panel-ink/[0.04] transition-colors"
                onClick={onClearTraceLog}
              >
                <span className="text-sm text-panel-ink">{t('clearTraceLog')}</span>
              </button>
            </>
          )}
          {showRecord && (
            <OptionSwitch label={t('record')} checked={recording} colors={panelColors.recordSwitch} offColors={panelColors.switchOff} onChange={onToggleRecording} />
          )}
          <button
            className="w-full flex items-center justify-between px-6 py-2.5 hover:bg-panel-ink/[0.04] transition-colors"
            onClick={onConnectMidi}
            disabled={midiConnecting}
          >
            <span className="text-sm text-panel-ink">{midiConnecting ? t('midiConnecting') : (midiConnected ? t('midiConnected') : t('midiConnect'))}</span>
            <span className={`w-2 h-2 rounded-full ${midiConnected ? '' : 'bg-panel-ink/20'}`} style={midiConnected ? { backgroundColor: panelColors.midiConnected } : undefined} />
          </button>
          <button
            className="w-full flex items-center justify-between px-6 py-2.5 hover:bg-panel-ink/[0.04] transition-colors"
            onClick={onOpenLaunchpadSettings}
          >
            <span className="text-sm text-panel-ink">{t('launchpadSettings')}</span>
            <span className="text-xs" style={{ color: panelColors.hint }}>{tCommon('open')}</span>
          </button>
        </Section>

        </div>

        {/* Quit - fixed at bottom */}
        <div className="shrink-0">
          <button
            className="flex items-center gap-3 w-full px-6 py-4 hover:bg-panel-ink/[0.04] transition-colors"
            style={{ color: panelColors.danger }}
            onClick={onQuit}
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
            <span className="text-[15px]">{t('quit')}</span>
          </button>
        </div>
      </div>

      <style jsx>{`
        @keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
        @keyframes fade-out { from { opacity: 1; } to { opacity: 0; } }
        @keyframes slide-in-right { from { transform: translateX(100%); } to { transform: translateX(0); } }
        @keyframes slide-out-right { from { transform: translateX(0); } to { transform: translateX(100%); } }
        .animate-fade-in { animation: fade-in 200ms ease-out; }
        .animate-fade-out { animation: fade-out 250ms ease-in forwards; }
        .animate-slide-in-right { animation: slide-in-right 300ms ease-out; }
        .animate-slide-out-right { animation: slide-out-right 250ms ease-in forwards; }
        /* The volume slider on a light panel: thumb in the content colour, filled up to --volume-fill,
           16px tall to hold the thumb yet taking the 4px of the browser's slider in the layout. */
        .drawn-volume { -webkit-appearance: none; appearance: none; background: transparent; height: 16px; margin: -6px 0; }
        .drawn-volume::-webkit-slider-runnable-track {
          height: 4px; border-radius: 2px;
          background: linear-gradient(to right, ${VOLUME_FILL} 0 var(--volume-fill), ${VOLUME_REST} var(--volume-fill) 100%);
        }
        .drawn-volume::-webkit-slider-thumb {
          -webkit-appearance: none; appearance: none; width: 16px; height: 16px; margin-top: -6px;
          border: none; border-radius: 50%; background: var(--panel-ink);
        }
        .drawn-volume::-moz-range-track { height: 4px; border-radius: 2px; background: ${VOLUME_REST}; }
        .drawn-volume::-moz-range-progress { height: 4px; border-radius: 2px; background: ${VOLUME_FILL}; }
        .drawn-volume::-moz-range-thumb { width: 16px; height: 16px; border: none; border-radius: 50%; background: var(--panel-ink); }
      `}</style>
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-1">
      {/* Section labels: bumped from 0.4 to 0.65 alpha for better WCAG contrast */}
      <div className="px-6 text-[11px] font-bold text-panel-ink-secondary uppercase tracking-wider mb-1 mt-4">{title}</div>
      <div>{children}</div>
    </div>
  );
}

const PANEL_PLAY_MODES: { mode: PlayMode; labelKey: 'auto' | 'guide' | 'step' }[] = [
  { mode: 'autoPlay', labelKey: 'auto' },
  { mode: 'guidePlay', labelKey: 'guide' },
  { mode: 'stepPractice', labelKey: 'step' },
];

const TRACE_LOG_STYLES: { style: TraceLogStyle; labelKey: 'traceLogNumbers' | 'traceLogLines' }[] = [
  { style: 'numbers', labelKey: 'traceLogNumbers' },
  { style: 'lines', labelKey: 'traceLogLines' },
];

/** Segmented control rendered inside the option panel, replacing the previous
 *  separate AutoPlay toggle and Practice Mode button. Visually communicates
 *  the radio relationship between the three play modes. */
function PlayModeSegmented({
  playMode,
  colors,
  onSwitch,
}: {
  playMode: PlayMode;
  colors: SegmentColors;
  onSwitch: (mode: PlayMode) => void;
}) {
  const t = useTranslations('play.playMode');

  return (
    <SegmentedChoice
      options={PANEL_PLAY_MODES.map(({ mode, labelKey }) => ({ value: mode, label: t(labelKey) }))}
      value={playMode}
      colors={colors}
      ariaLabel={(label) => t('ariaLabel', { mode: label })}
      onChange={onSwitch}
    />
  );
}

/** Mutually exclusive choices shown side by side. */
function SegmentedChoice<T extends string>({
  options,
  value,
  colors,
  ariaLabel,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  colors: SegmentColors;
  ariaLabel: (label: string) => string;
  onChange: (value: T) => void;
}) {
  return (
    <div
      className="mx-6 my-1 flex items-stretch gap-0.5 rounded-md p-0.5"
      style={{ backgroundColor: colors.track }}
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            className="flex-1 px-2 py-2 rounded text-xs font-semibold transition-colors select-none"
            style={{
              backgroundColor: active ? colors.fill : 'transparent',
              color: active ? colors.text : colors.idleText,
            }}
            onClick={() => onChange(option.value)}
            aria-pressed={active}
            aria-label={ariaLabel(option.label)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function OptionSwitch({
  label,
  checked,
  colors,
  offColors,
  onChange,
  onLongPress,
}: {
  label: string;
  checked: boolean;
  /** Track and thumb when switched on, and when off. */
  colors: SwitchColors;
  offColors: SwitchColors;
  onChange: () => void;
  onLongPress?: () => void;
}) {
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didLongPress = useRef(false);

  return (
    <button
      className="flex items-center justify-between w-full px-6 py-2.5 hover:bg-panel-ink/[0.04] transition-colors select-none"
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
      onPointerUp={() => {
        if (longPressTimer.current) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
      }}
      onPointerCancel={() => {
        if (longPressTimer.current) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
      }}
      onPointerLeave={() => {
        if (longPressTimer.current) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
      }}
    >
      <span className="text-sm text-panel-ink">{label}</span>
      {/* Toggle switch */}
      <div
        className="w-9 h-5 rounded-full relative transition-colors"
        style={{
          backgroundColor: checked ? colors.track : offColors.track,
        }}
      >
        <div
          className="absolute top-0.5 w-4 h-4 rounded-full transition-all shadow-sm"
          style={{
            left: checked ? '18px' : '2px',
            backgroundColor: checked ? colors.thumb : offColors.thumb,
          }}
        />
      </div>
    </button>
  );
}
