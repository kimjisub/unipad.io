import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowLeft, Code, Footprints, Globe, Grid3x3, Hand, House, Plus, Trash2, Users, Waypoints, type LucideIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { reloadWithLocale } from '@/i18n/reloadWithLocale';
import { EXTERNAL_LINKS } from '@/lib/constants';
import type { StoredTheme } from '@/lib/unipack';
import { getDefaultTheme } from '@/lib/unipack/ThemeManager';
import { ThemePreview } from './ThemePreview';
import { createThemePreviews } from './themePreviews';
import type { TraceLogStyle } from './useUniPadEngine';

const DEFAULT_THEME = getDefaultTheme();
const LANGUAGES = [['ko', '한국어'], ['en', 'English']] as const;
const REOPEN_KEY = 'settings_reopen_v1';

/** Whether the page was loaded again by the settings' own language choice, which returns to them. */
export function settingsReopen(): boolean {
  try {
    return window.sessionStorage.getItem(REOPEN_KEY) !== null;
  } catch {
    return false;
  }
}

function setSettingsReopen(reopen: boolean) {
  try {
    if (reopen) window.sessionStorage.setItem(REOPEN_KEY, '1');
    else window.sessionStorage.removeItem(REOPEN_KEY);
  } catch {
    // Without session storage the page only comes back on the pack list.
  }
}

/** The player's own state and actions the settings show; the play menu uses the same ones. */
export interface PlayerSettings {
  /** Reads what the settings show; the play rows wait for it, so they never show a value not chosen. */
  onOpen: () => Promise<void>;
  slideMode: boolean;
  onSlideModeChange: (enabled: boolean) => void;
  traceLogStyle: TraceLogStyle;
  onTraceLogStyleChange: (style: TraceLogStyle) => void;
  onShowFirstPlayGuide: (packId: string) => void;
  launchpadConnected: boolean;
  /** Its dialog is open over the pack list, which takes no input meanwhile. */
  launchpadOpen: boolean;
  onOpenLaunchpad: () => void;
}

interface SettingsScreenProps extends PlayerSettings {
  themes: StoredTheme[];
  activeThemeId?: string | null;
  /** The pack the first-play guide opens. */
  guidePackId: string;
  onClose: () => void;
  onImportTheme: () => void;
  onApplyTheme: (id: string) => void;
  onClearTheme: () => void;
  onRequestDeleteTheme: (id: string) => void;
}

export function SettingsScreen({
  themes,
  activeThemeId,
  guidePackId,
  onClose,
  onImportTheme,
  onApplyTheme,
  onClearTheme,
  onRequestDeleteTheme,
  onOpen,
  slideMode,
  onSlideModeChange,
  traceLogStyle,
  onTraceLogStyleChange,
  onShowFirstPlayGuide,
  launchpadConnected,
  launchpadOpen,
  onOpenLaunchpad,
}: SettingsScreenProps) {
  const t = useTranslations('play.settings');
  const tCommon = useTranslations('play.common');
  const locale = useLocale();
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const addThemeRef = useRef<HTMLButtonElement>(null);
  const launchpadRef = useRef<HTMLButtonElement>(null);
  const [preferencesRead, setPreferencesRead] = useState(false);

  useLayoutEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
    setSettingsReopen(false);
  }, []);

  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    let open = true;
    void onOpenRef.current().then(() => { if (open) setPreferencesRead(true); });
    return () => { open = false; };
  }, []);

  const [previewStore] = useState(() => createThemePreviews());
  const previews = useSyncExternalStore(previewStore.subscribe, previewStore.getSnapshot, previewStore.getSnapshot);
  const themeIds = useMemo(() => themes.map((theme) => theme.id), [themes]);
  useEffect(() => previewStore.show(themeIds), [previewStore, themeIds]);
  useEffect(() => () => previewStore.show([]), [previewStore]);

  // The deleted card took its focused button with it.
  const themeCountRef = useRef(themes.length);
  useEffect(() => {
    if (themes.length < themeCountRef.current && document.activeElement === document.body) {
      addThemeRef.current?.focus({ preventScroll: true });
    }
    themeCountRef.current = themes.length;
  }, [themes.length]);

  const launchpadWasOpenRef = useRef(launchpadOpen);
  useEffect(() => {
    if (launchpadWasOpenRef.current && !launchpadOpen) launchpadRef.current?.focus({ preventScroll: true });
    launchpadWasOpenRef.current = launchpadOpen;
  }, [launchpadOpen]);

  return (
    <section aria-labelledby={titleId} className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-8 pt-2 lg:px-12 lg:pt-7">
      <div className="max-w-[72rem]">
        <div className="mb-2 flex items-center gap-1 lg:mb-6">
          <button className="icon-btn -ml-2.5 lg:hidden" onClick={onClose} aria-label={tCommon('back')}>
            <ArrowLeft aria-hidden className="h-[22px] w-[22px]" />
          </button>
          <h2 id={titleId} ref={titleRef} tabIndex={-1} className="text-xl font-bold tracking-tight focus-visible:outline-none lg:text-[2rem] lg:leading-10">
            {t('title')}
          </h2>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className={GROUP_TITLE}>{t('themes')}</h3>
          <button ref={addThemeRef} className="btn" onClick={onImportTheme}>
            <Plus aria-hidden className="h-[20px] w-[20px] shrink-0" />
            {t('addTheme')}
          </button>
        </div>
        {/* The outline of the theme in use reaches past its card. */}
        <ul className="-mx-[5px] grid grid-cols-[repeat(auto-fill,minmax(min(10rem,100%),1fr))] gap-x-4 gap-y-6 p-[5px] sm:grid-cols-[repeat(auto-fill,minmax(min(13rem,100%),1fr))] lg:grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] lg:gap-x-5 min-[1800px]:grid-cols-[repeat(auto-fill,minmax(min(20rem,100%),1fr))]">
          <ThemeCard
            name={t('defaultTheme')}
            author={DEFAULT_THEME.metadata.author}
            preview={<ThemePreview theme={DEFAULT_THEME} />}
            active={!activeThemeId}
            onApply={onClearTheme}
          />
          {themes.map((theme) => (
            <ThemeCard
              key={theme.id}
              name={theme.name || theme.id}
              author={theme.author}
              preview={<ThemePreview theme={previews.get(theme.id) ?? null} />}
              active={theme.id === activeThemeId}
              onApply={() => onApplyTheme(theme.id)}
              onDelete={() => onRequestDeleteTheme(theme.id)}
            />
          ))}
        </ul>

        <div className="mt-8 grid grid-cols-[repeat(auto-fit,minmax(min(17rem,100%),1fr))] gap-x-10 gap-y-7">
          <div>
            <h3 className={`mb-1 ${GROUP_TITLE}`}>{t('playing')}</h3>
            <button
              role="switch"
              aria-checked={slideMode}
              className={`${ROW} ${preferencesRead ? '' : 'invisible'}`}
              onClick={() => onSlideModeChange(!slideMode)}
            >
              <RowLabel icon={Hand}>{t('padSlide')}</RowLabel>
              <span className={`flex h-[26px] w-[44px] shrink-0 items-center rounded-full p-[3px] transition-colors ${slideMode ? 'bg-secondary' : 'bg-line'}`}>
                <span className={`h-[20px] w-[20px] rounded-full bg-white transition-transform ${slideMode ? 'translate-x-[18px]' : ''}`} />
              </span>
            </button>
            <ChoiceRow
              icon={Waypoints}
              label={t('traceStyle')}
              value={traceLogStyle}
              options={[['numbers', t('traceNumbers')], ['lines', t('traceLines')]]}
              hidden={!preferencesRead}
              onChange={onTraceLogStyleChange}
            />
            <button className={ROW} onClick={() => onShowFirstPlayGuide(guidePackId)}>
              <RowLabel icon={Footprints}>{t('firstPlayGuide')}</RowLabel>
            </button>
          </div>
          <div>
            <h3 className={`mb-1 ${GROUP_TITLE}`}>{t('device')}</h3>
            <button ref={launchpadRef} className={ROW} onClick={onOpenLaunchpad}>
              <RowLabel icon={Grid3x3}>{t('launchpad')}</RowLabel>
              <span className={`text-sm ${launchpadConnected ? 'text-secondary' : 'text-muted-foreground'}`}>
                {launchpadConnected ? t('connected') : t('notConnected')}
              </span>
            </button>
            <ChoiceRow
              icon={Globe}
              label={t('language')}
              value={locale}
              options={LANGUAGES}
              onChange={(language) => {
                setSettingsReopen(true);
                reloadWithLocale(language);
              }}
            />
            {([
              [Users, t('discord'), EXTERNAL_LINKS.discord],
              [Code, t('github'), EXTERNAL_LINKS.github],
              [House, t('website'), 'https://www.unipad.io'],
            ] as const).map(([icon, label, href]) => (
              <a key={href} href={href} target="_blank" rel="noopener noreferrer" className={ROW}>
                <RowLabel icon={icon}>{label}</RowLabel>
              </a>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const GROUP_TITLE = 'text-base font-semibold text-muted-foreground';
const ROW = 'group relative flex min-h-[52px] w-full items-center justify-between gap-3.5 border-b border-surface-high py-2 text-left last:border-b-0';

function RowLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-3.5 text-base">
      <Icon aria-hidden className="h-[20px] w-[20px] shrink-0 text-muted-foreground transition-colors group-hover:text-white" />
      {children}
    </span>
  );
}

/** A row that offers its options in the browser's own list; the list box covers the row, unseen. */
function ChoiceRow<Value extends string>({ icon, label, value, options, hidden = false, onChange }: {
  icon: LucideIcon;
  label: string;
  value: string;
  options: readonly (readonly [Value, string])[];
  hidden?: boolean;
  onChange: (value: Value) => void;
}) {
  return (
    <div className={`${ROW} has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring ${hidden ? 'invisible' : ''}`}>
      <RowLabel icon={icon}>{label}</RowLabel>
      <span aria-hidden className="text-sm text-muted-foreground transition-colors group-hover:text-white">
        {options.find(([option]) => option === value)?.[1]}
      </span>
      <select
        aria-label={label}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-surface text-base text-white opacity-0"
        value={value}
        onChange={(event) => onChange(event.target.value as Value)}
      >
        {options.map(([option, name]) => <option key={option} value={option}>{name}</option>)}
      </select>
    </div>
  );
}

function ThemeCard({ name, author, preview, active, onApply, onDelete }: {
  name: string;
  author: string;
  preview: ReactNode;
  active: boolean;
  onApply: () => void;
  onDelete?: () => void;
}) {
  const t = useTranslations('play.settings');
  const tMain = useTranslations('play.main');
  const tCommon = useTranslations('play.common');
  const nameId = useId();
  const inUseRef = useRef<HTMLSpanElement>(null);
  const appliedHereRef = useRef(false);
  // "In use" takes the place of the Apply button that was pressed, and its focus.
  useEffect(() => {
    if (active && appliedHereRef.current) inUseRef.current?.focus({ preventScroll: true });
    appliedHereRef.current = false;
  }, [active]);
  return (
    <li className="min-w-0">
      <div className={`aspect-[1.62] overflow-hidden rounded-2xl outline-2 outline-offset-[3px] outline-secondary ${active ? 'outline' : ''}`}>
        {preview}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <div className="min-w-0 flex-[1_1_6rem]">
          <div id={nameId} className="line-clamp-2 break-words text-base font-semibold leading-snug">{name}</div>
          <div className="truncate text-xs text-muted-foreground">{author}</div>
        </div>
        <div className="flex min-h-11 items-center gap-1">
          {active ? (
            <span ref={inUseRef} tabIndex={-1} aria-describedby={nameId} className="text-sm font-semibold text-secondary focus-visible:outline-none">
              {t('inUse')}
            </span>
          ) : (
            <button className="btn" aria-describedby={nameId} onClick={() => { appliedHereRef.current = true; onApply(); }}>
              {tCommon('apply')}
            </button>
          )}
          {onDelete && (
            <button className="icon-btn" aria-label={tMain('deleteTheme')} aria-describedby={nameId} onClick={onDelete}>
              <Trash2 aria-hidden className="h-[20px] w-[20px]" />
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
