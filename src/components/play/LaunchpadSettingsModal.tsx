'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LaunchpadConnectionHelp } from './LaunchpadConnectionHelp';

import { useTranslations } from 'next-intl';

import { LAUNCHPAD_PROFILE_OPTIONS, type LaunchpadProfile } from '@/lib/unipack/MidiProfiles';
import { getChainKey, getPadForKeyCode } from '@/lib/unipack/KeyboardMapping';

interface LaunchpadSettingsModalProps {
  visible: boolean;
  midiConnected: boolean;
  midiInputName: string | null;
  midiOutputName: string | null;
  requestedProfile: LaunchpadProfile;
  resolvedProfile: Exclude<LaunchpadProfile, 'auto'>;
  connecting?: boolean;
  /** Move focus into the dialog, where the screen behind it cannot keep it. */
  takesFocus?: boolean;
  onClose: () => void;
  onChangeProfile: (profile: LaunchpadProfile) => void;
  onConnect: () => void;
  onDisconnect: () => void;
}

export function LaunchpadSettingsModal(props: LaunchpadSettingsModalProps) {
  return props.visible ? <LaunchpadSettingsContent {...props} /> : null;
}

function LaunchpadSettingsContent({
  midiConnected,
  midiInputName,
  midiOutputName,
  requestedProfile,
  resolvedProfile,
  connecting = false,
  takesFocus = false,
  onClose,
  onChangeProfile,
  onConnect,
  onDisconnect,
}: LaunchpadSettingsModalProps) {
  const t = useTranslations('play.launchpad');
  const tCommon = useTranslations('play.common');

  const [helpOpen, setHelpOpen] = useState(false);
  const helpButtonRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (takesFocus) closeRef.current?.focus({ preventScroll: true }); }, [takesFocus]);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const option = LAUNCHPAD_PROFILE_OPTIONS.find(opt => opt.value === requestedProfile);
  const modelLabel = option?.labelKey ? t(option.labelKey) : (option?.label ?? requestedProfile);

  return (
    <>
      <div className="fixed inset-0 z-[85]" role="dialog" aria-modal="true" aria-label={t('title')} inert={helpOpen} aria-hidden={helpOpen || undefined}>
        <div className="absolute inset-0 bg-black/70" onClick={onClose} />
        <div className="absolute inset-x-4 top-12 mx-auto max-h-[calc(var(--visible-height,100vh)-4rem)] supports-[height:100dvh]:max-h-[calc(100dvh-4rem)] max-w-md overflow-y-auto rounded-xl border border-white/10 bg-[#151c28] p-4 shadow-2xl">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">{t('title')}</h3>
            <button ref={closeRef} className="text-xs text-white/60 hover:text-white/80" onClick={onClose}>{tCommon('close')}</button>
          </div>

          <div className="mt-3 space-y-3">
            <div className="rounded-lg bg-white/5 p-3 text-xs text-white/70">
              <div className="flex items-center justify-between">
                <span>{t('status')}</span>
                <span className={midiConnected ? 'text-emerald-300' : 'text-white/50'}>
                  {midiConnected ? t('connected') : t('disconnected')}
                </span>
              </div>
              <div className="mt-1">{t('input')}: {midiInputName ?? '-'}</div>
              <div className="mt-1">{t('output')}: {midiOutputName ?? '-'}</div>
              <div className="mt-1">{t('requestedType')}: {requestedProfile}</div>
              <div className="mt-1">{t('resolvedType')}: {resolvedProfile}</div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-white/55">{t('typeLabel')}</label>
              <select
                className="w-full rounded-md border border-white/15 bg-black/25 px-2 py-2 text-xs text-white outline-none"
                value={requestedProfile}
                onChange={(e) => onChangeProfile(e.target.value as LaunchpadProfile)}
              >
                {LAUNCHPAD_PROFILE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.labelKey ? t(opt.labelKey) : opt.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[10px] text-white/40">
                {t('typeHint')}
              </p>
              <p className="mt-2 text-[10px] leading-4 text-white/45">
                {t(`notes.${requestedProfile}`)}
              </p>
              <button ref={helpButtonRef} onClick={() => setHelpOpen(true)} onKeyDown={event => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                if (event.key === ' ' || getChainKey(event.key) !== null || getPadForKeyCode(event.code, event.shiftKey, 8, 8)) {
                  event.stopPropagation();
                }
              }}
                className="mt-2 rounded-md bg-white/10 px-3 py-2 text-xs text-white/80 hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-300">
                {t('help.title')}
              </button>
            </div>

            <div className="flex gap-2">
              <button
                className="flex-1 rounded-md bg-blue-500/20 px-3 py-2 text-xs text-blue-300 hover:bg-blue-500/30 disabled:opacity-50"
                onClick={onConnect}
                disabled={connecting}
              >
                {connecting ? t('connecting') : (midiConnected ? t('reconnect') : t('connect'))}
              </button>
              <button
                className="flex-1 rounded-md bg-white/10 px-3 py-2 text-xs text-white/70 hover:bg-white/20 disabled:opacity-50"
                onClick={onDisconnect}
                disabled={!midiConnected || connecting}
              >
                {t('disconnect')}
              </button>
            </div>
          </div>
        </div>
      </div>
      {helpOpen && <LaunchpadConnectionHelp requestedProfile={requestedProfile} modelLabel={modelLabel} returnFocusRef={helpButtonRef} onClose={closeHelp} />}
    </>
  );
}
