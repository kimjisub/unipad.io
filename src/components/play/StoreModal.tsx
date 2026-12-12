'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { useClientReady } from '@/hooks/useClientReady';
import { useWindowKeyDown } from '@/hooks/useWindowKeyDown';
import type { StoreItem } from '@/lib/store';
import { isComposingKey, listboxTargetIndex, targetHandlesOwnKeys } from './listboxNavigation';
import { isSearchShortcut, isTextEntryTarget } from './keyboardShortcuts';

const STORE_UI_PREF_KEY = 'store_ui_pref_v1';

/**
 * The store keeps focus in its search field, so only up and down move the selection;
 * Home and End stay with the text caret.
 */
function storeTargetIndex(key: string, current: number, count: number): number | null {
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  return listboxTargetIndex(key, current, count);
}

interface StoreModalProps {
  visible: boolean;
  loading: boolean;
  error: string | null;
  warning?: string | null;
  items: StoreItem[];
  downloadedCodes: Set<string>;
  downloadedPackIdByCode: Map<string, string>;
  downloadingCode: string | null;
  failedCode: string | null;
  downloadProgress: number;
  preferredCode?: string | null;
  /** Why the download of `failedCode` failed, shown in its row apart from Retry. */
  failedReason?: string | null;
  /** The pack whose download was just canceled, for the status region to say so. */
  canceledCode?: string | null;
  /** Opened from the empty screen for someone new: a pack just downloaded offers "Play now" in its row. */
  firstRun?: boolean;
  onClose: () => void;
  onReload: () => void;
  onDownload: (item: StoreItem) => void;
  onRetryFailed: (item: StoreItem) => void;
  onPlayDownloaded: (item: StoreItem) => void;
  onCancelDownload?: () => void;
  onYoutube: (item: StoreItem) => void;
}

export function StoreModal({
  visible,
  loading,
  error,
  warning = null,
  items,
  downloadedCodes,
  downloadedPackIdByCode,
  downloadingCode,
  failedCode,
  downloadProgress,
  preferredCode = null,
  failedReason = null,
  canceledCode = null,
  firstRun = false,
  onClose,
  onReload,
  onDownload,
  onRetryFailed,
  onPlayDownloaded,
  onCancelDownload,
  onYoutube,
}: StoreModalProps) {
  const t = useTranslations('play.store');
  const tCommon = useTranslations('play.common');
  const tBadge = useTranslations('play.badge');
  const reduceMotion = useReducedMotion();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedCode, setSelectedCode] = useState<string | null>(() => (
    visible ? items.find((item) => item.code === preferredCode)?.code ?? items[0]?.code ?? null : null
  ));
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'led' | 'autoplay'>('all');
  const [sort, setSort] = useState<'downloads' | 'title'>('downloads');

  const clientReady = useClientReady();
  const [preferencesRestored, setPreferencesRestored] = useState(false);
  if (clientReady && !preferencesRestored) {
    setPreferencesRestored(true);
    try {
      const raw = window.sessionStorage.getItem(STORE_UI_PREF_KEY);
      const parsed = raw ? JSON.parse(raw) as { filter?: string; sort?: string } : {};

      if (parsed.filter === 'all' || parsed.filter === 'led' || parsed.filter === 'autoplay') {
        setFilter(parsed.filter);
      }
      if (parsed.sort === 'downloads' || parsed.sort === 'title') {
        setSort(parsed.sort);
      }
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    if (!preferencesRestored) return;
    try {
      window.sessionStorage.setItem(STORE_UI_PREF_KEY, JSON.stringify({ filter, sort }));
    } catch {
      // ignore
    }
  }, [filter, sort, preferencesRestored]);

  const [selectionInputs, setSelectionInputs] = useState({ visible, preferredCode, items });
  if (selectionInputs.visible !== visible || selectionInputs.preferredCode !== preferredCode || selectionInputs.items !== items) {
    setSelectionInputs({ visible, preferredCode, items });
    if (visible) {
      if (preferredCode && items.some((it) => it.code === preferredCode)) {
        setSelectedCode(preferredCode);
      } else if (!selectedCode || !items.some((it) => it.code === selectedCode)) {
        setSelectedCode(items[0]?.code ?? null);
      }
    }
  }

  const focusInitialControl = useCallback(() => {
    // A touch keyboard would cover the pack's failure and Retry before search was requested.
    const target = window.matchMedia('(pointer: coarse)').matches
      ? (closeButtonRef.current?.disabled ? null : closeButtonRef.current)
      : searchInputRef.current;
    (target ?? dialogRef.current)?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!visible || !dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusInitialControl();
    const keepFocus = (event: FocusEvent) => {
      if (!dialog.contains(event.target as Node)) focusInitialControl();
    };
    window.addEventListener('focusin', keepFocus);
    return () => {
      window.removeEventListener('focusin', keepFocus);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [visible, focusInitialControl]);

  useEffect(() => {
    if (!visible) return;
    const dialog = dialogRef.current;
    // Loading and retries can remove the focused control. Keep an explicit choice if it remains.
    if (document.activeElement !== dialog && dialog?.contains(document.activeElement)) return;
    focusInitialControl();
  }, [visible, loading, error, focusInitialControl]);

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = items.filter((it) => {
      // The row being downloaded holds its Cancel, so a search or filter never hides it.
      if (it.code === downloadingCode) return true;
      if (filter === 'led' && !it.isLED) return false;
      if (filter === 'autoplay' && !it.isAutoPlay) return false;
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q)
        || it.producerName.toLowerCase().includes(q)
        || it.code.toLowerCase().includes(q)
      );
    });
    filtered.sort((a, b) => (
      sort === 'downloads'
        ? b.downloadCount - a.downloadCount
        : a.title.localeCompare(b.title)
    ));
    return filtered;
  }, [items, search, filter, sort, downloadingCode]);

  /**
   * The row whose Cancel had keyboard focus. Cancel leaves once the file has arrived, which would drop
   * focus to the page; it goes to the row's next action instead (Play now, Retry, Download), so the
   * keyboard and a screen reader stay on the row. Progress redraws the store while Cancel keeps focus,
   * so the row is kept for as long as focus is on its Cancel, and forgotten once that download ends,
   * focus moves elsewhere or the store closes.
   */
  const cancelFocusRowRef = useRef<string | null>(null);
  useEffect(() => {
    const code = cancelFocusRowRef.current;
    if (!code) return;
    if (!visible) {
      cancelFocusRowRef.current = null;
      return;
    }
    const rowElement = document.querySelector<HTMLElement>(`[data-store-code="${CSS.escape(code)}"]`);
    const active = document.activeElement;
    if (active && active !== document.body) {
      const onCancel = active.hasAttribute('data-row-cancel') && Boolean(rowElement?.contains(active));
      if (!onCancel) cancelFocusRowRef.current = null;
      return;
    }
    if (downloadingCode === code) return;
    // The download ended while the list is reloading or failed to load: the row comes back with the list.
    if (!rowElement && (loading || error)) return;
    // The download ended. A row a search now leaves out has no action to take focus: forget it too.
    cancelFocusRowRef.current = null;
    rowElement?.querySelector<HTMLElement>('[data-row-action]')?.focus();
  });

  const selectedItem = useMemo(
    () => visibleItems.find((it) => it.code === selectedCode) ?? visibleItems[0] ?? null,
    [visibleItems, selectedCode],
  );
  const selectedIndex = useMemo(
    () => visibleItems.findIndex((it) => it.code === selectedItem?.code),
    [visibleItems, selectedItem?.code],
  );

  useEffect(() => {
    if (!visible || !selectedItem) return;
    const target = document.querySelector<HTMLElement>(`[data-store-code="${selectedItem.code}"]`);
    if (!target) return;
    target.scrollIntoView({
      block: 'nearest',
      behavior: reduceMotion ? 'auto' : 'smooth',
    });
  }, [visible, selectedItem, reduceMotion]);

  /** Up and down move the selection; Enter plays, retries or downloads the selected pack. */
  const handleSelectionKey = useCallback((event: KeyboardEvent) => {
    if (isComposingKey(event)) return;

    const targetIndex = storeTargetIndex(event.key, selectedIndex, visibleItems.length);
    if (targetIndex !== null) {
      event.preventDefault();
      setSelectedCode(visibleItems[targetIndex].code);
      return;
    }

    if (event.key !== 'Enter' || !selectedItem || downloadingCode || targetHandlesOwnKeys(event)) return;
    event.preventDefault();
    if (downloadedCodes.has(selectedItem.code)) onPlayDownloaded(selectedItem);
    else if (failedCode === selectedItem.code) onRetryFailed(selectedItem);
    else onDownload(selectedItem);
  }, [visibleItems, selectedIndex, selectedItem, downloadingCode, failedCode, downloadedCodes, onPlayDownloaded, onRetryFailed, onDownload]);

  useWindowKeyDown((event) => {
    const isTextInput = isTextEntryTarget(event);

    if (isSearchShortcut(event) && !isTextInput) {
      event.preventDefault();
      searchInputRef.current?.focus();
      return;
    }

    if (event.key === 'Escape' && !downloadingCode) {
      onClose();
      return;
    }
    if (!isTextInput) handleSelectionKey(event);
  }, { enabled: visible });

  const failedItem = failedCode ? items.find((item) => item.code === failedCode) : undefined;
  const canceledItem = canceledCode ? items.find((item) => item.code === canceledCode) : undefined;
  const doneItem = firstRun && preferredCode && downloadedCodes.has(preferredCode)
    ? items.find((item) => item.code === preferredCode)
    : undefined;
  // Read out by the one status region that stays while the store is open, so each change is heard.
  // On screen the row itself shows it: Play now, Retry with the reason, or Download again.
  const statusMessage = failedItem
    ? [failedItem.title, t('downloadFailed'), failedReason].filter(Boolean).join(' ')
    : canceledItem ? `${canceledItem.title} ${t('downloadCanceled')}`
      : doneItem ? `${doneItem.title} ${t('packDownloaded')}` : '';

  return (
    <AnimatePresence>
      {visible && (
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-[70]"
          role="dialog"
          aria-modal="true"
          aria-label={t('ariaLabel')}
          onKeyDown={(event) => {
            if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
            const targets = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), [href], [tabindex="0"]',
            ));
            const index = targets.indexOf(document.activeElement as HTMLElement);
            if (index === -1 || (event.shiftKey ? index === 0 : index === targets.length - 1)) {
              event.preventDefault();
              (event.shiftKey ? targets.at(-1) : targets[0])?.focus({ preventScroll: true });
            }
          }}
        >
          <motion.div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2 }}
            onClick={downloadingCode ? undefined : onClose}
          />

          <motion.div
            className="absolute inset-x-2 sm:inset-x-6 top-4 sm:top-8 bottom-4 sm:bottom-8 [@media(max-height:480px)]:top-2 [@media(max-height:480px)]:bottom-2 rounded-2xl bg-[var(--background)] border border-white/[0.08] overflow-clip flex flex-col"
            style={{ boxShadow: '0 0 60px rgba(255,143,0,0.06), 0 30px 80px rgba(0,0,0,0.45)' }}
            initial={reduceMotion ? false : { opacity: 0, y: 12, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.99 }}
            transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 300, damping: 28, mass: 0.55 }}
          >
            {/* Ambient glows */}
            <div className="absolute inset-0 pointer-events-none" aria-hidden>
              <div
                className="absolute top-0 left-1/3 w-[400px] h-[400px] rounded-full opacity-[0.05] blur-[100px]"
                style={{ background: 'radial-gradient(circle, var(--accent), transparent)' }}
              />
              <div
                className="absolute bottom-0 right-1/4 w-[300px] h-[300px] rounded-full opacity-[0.04] blur-[80px]"
                style={{ background: 'radial-gradient(circle, var(--secondary), transparent)' }}
              />
            </div>

            {/* Header */}
            <div className="shrink-0 px-5 py-3 border-b border-white/[0.08] flex items-center gap-2 relative z-10">
              <h2 className="text-sm font-bold text-white">{t('title')}</h2>
              <span className="text-xs text-white/40">{visibleItems.length}</span>
              <div className="flex-1" />
              <button
                className="px-3 py-1 rounded-lg text-xs text-white/60 bg-white/[0.06] hover:bg-white/10 transition-colors"
                onClick={onReload}
                disabled={loading}
              >
                {tCommon('reload')}
              </button>
              <button
                ref={closeButtonRef}
                className="px-3 py-1 rounded-lg text-xs text-white/60 bg-white/[0.06] hover:bg-white/10 disabled:opacity-50 transition-colors"
                onClick={onClose}
                disabled={Boolean(downloadingCode)}
              >
                {tCommon('close')}
              </button>
            </div>

            <p role="status" className="sr-only">{statusMessage}</p>

            {/* Under the header, the store scrolls as one when large text leaves too little height. */}
            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col relative z-10">
            {/* Network state must not wait for an outgoing animation to finish. */}
            {loading ? (
              <div
                key="store-loading"
                className="flex-1 flex flex-col items-center justify-center text-white/50 text-sm gap-4"
              >
                {/* Loading pad grid animation */}
                <div className="grid grid-cols-4 gap-1.5">
                  {Array.from({ length: 16 }).map((_, i) => (
                    <div
                      key={i}
                      className="w-5 h-5 rounded-md"
                      style={{
                        backgroundColor: i % 3 === 0 ? 'rgba(255,143,0,0.15)' : 'rgba(0,184,212,0.08)',
                        animation: `pad-pulse ${2 + (i % 4) * 0.4}s ease-in-out ${i * 0.15}s infinite`,
                        ['--pad-glow' as string]: i % 3 === 0 ? 'rgba(255,143,0,0.3)' : 'rgba(0,184,212,0.15)',
                      }}
                    />
                  ))}
                </div>
                <div className="text-white/35 text-xs">{t('loading')}</div>
              </div>
            ) : error ? (
              <div
                key="store-error"
                className="flex-1 flex flex-col items-center justify-center gap-3"
              >
                <p className="text-sm text-red-300">{error}</p>
                <button
                  className="px-4 py-1.5 rounded-lg text-xs text-white/70 bg-white/[0.06] hover:bg-white/10 transition-colors"
                  onClick={onReload}
                >
                  {tCommon('retry')}
                </button>
              </div>
            ) : (
              <div
                key="store-content"
                className="flex-1 min-h-[13rem] lg:overflow-hidden sm:landscape:overflow-hidden flex flex-col lg:flex-row sm:landscape:flex-row relative z-10"
              >
                {/* Left Panel - Detail & Filters */}
                <div className="shrink-0 lg:shrink sm:landscape:shrink min-h-0 lg:overflow-y-auto sm:landscape:overflow-y-auto lg:w-[42%] sm:landscape:w-[42%] border-b lg:border-b-0 sm:landscape:border-b-0 lg:border-r sm:landscape:border-r border-white/[0.06] p-4 flex flex-col gap-3 bg-gradient-to-b from-white/[0.02] to-transparent">
                  {warning && (
                    <div className="px-3 py-2 rounded-lg bg-yellow-500/10 border border-yellow-400/15 text-[10px] text-yellow-200">
                      {warning}
                      <button className="ml-2 underline" onClick={onReload}>{tCommon('retry')}</button>
                    </div>
                  )}
                  <div className="space-y-2">
              <input
                aria-label={t('searchAriaLabel')}
                ref={searchInputRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearch('');
                    searchInputRef.current?.blur();
                    return;
                  }
                  handleSelectionKey(e.nativeEvent);
                }}
                placeholder={t('searchPlaceholder')}
                className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] text-xs text-white placeholder:text-white/25 outline-none border border-transparent focus:border-accent/30 focus:bg-white/[0.07] transition-colors"
              />
              {/* Larger text wraps the sort pair, kept together at the right, onto its own line. */}
              <div className="flex flex-wrap gap-1">
                <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>{t('filterAll')}</FilterChip>
                <FilterChip active={filter === 'led'} onClick={() => setFilter('led')} color="green">{tBadge('led')}</FilterChip>
                <FilterChip active={filter === 'autoplay'} onClick={() => setFilter('autoplay')} color="secondary">{tBadge('autoPlay')}</FilterChip>
                <div className="ml-auto flex gap-1">
                  <FilterChip active={sort === 'downloads'} onClick={() => setSort('downloads')}>DL</FilterChip>
                  <FilterChip active={sort === 'title'} onClick={() => setSort('title')}>{t('sortAZ')}</FilterChip>
                </div>
              </div>
                  </div>

                  {selectedItem ? (
                    <>
                {!firstRun && downloadedPackIdByCode.has(selectedItem.code) && (
                  <button
                    className="relative w-full py-2.5 rounded-xl text-xs font-bold text-white hover:scale-[1.01] transition-all group"
                    style={{ background: 'var(--accent)' }}
                    tabIndex={-1}
                    onClick={() => onPlayDownloaded(selectedItem)}
                  >
                    <span className="absolute -inset-[1px] rounded-xl bg-gradient-to-r from-accent via-secondary to-accent opacity-40 blur-sm -z-10 group-hover:opacity-60 transition-opacity" />
                    {t('playDownloadedPack')}
                  </button>
                )}
                <div>
                  <h3 className="text-sm font-bold text-white">{selectedItem.title}</h3>
                  <p className="text-xs text-white/45">{selectedItem.producerName}</p>
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] text-white/30">{t('code')} <span className="text-accent/60 font-mono">{selectedItem.code}</span></div>
                  <div className="text-[11px] text-white/30">{t('downloads')} <span className="text-white/50">{selectedItem.downloadCount.toLocaleString()}</span></div>
                  <div className="flex gap-2 mt-2">
                    {selectedItem.isLED && (
                      <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-green-500/10 border border-green-500/15">
                        <span className="w-1.5 h-1.5 rounded-full bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.5)]" />
                        <span className="text-[10px] font-semibold text-green-400/90">{tBadge('led')}</span>
                      </span>
                    )}
                    {selectedItem.isAutoPlay && (
                      <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-[var(--secondary)]/10 border border-[var(--secondary)]/15">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--secondary)] shadow-[0_0_6px_rgba(0,184,212,0.5)]" />
                        <span className="text-[10px] font-semibold text-[var(--secondary)]">{tBadge('autoPlay')}</span>
                      </span>
                    )}
                    {!selectedItem.isLED && !selectedItem.isAutoPlay && <span className="text-[10px] text-white/25">{t('noLedOrAutoPlay')}</span>}
                  </div>
                </div>
                <div className="mt-4 flex gap-2">
                  <button
                    className="flex-1 py-2 rounded-lg text-xs bg-white/[0.04] text-white/50 hover:bg-white/[0.08] transition-colors flex items-center justify-center gap-1.5"
                    tabIndex={-1}
                    onClick={() => onYoutube(selectedItem)}
                  >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>
                    {t('youtube')}
                  </button>
                </div>
                    </>
                  ) : (
                    <div className="text-sm text-white/35">{t('noItemSelected')}</div>
                  )}
                </div>

                {/* Right Panel - Item List */}
                <div role="listbox" aria-label={t('itemListAriaLabel')} className="shrink-0 lg:flex-1 sm:landscape:flex-1 lg:min-h-0 sm:landscape:min-h-0 lg:overflow-y-auto sm:landscape:overflow-y-auto p-4 space-y-1.5">
                  {visibleItems.length === 0 ? (
                    <div className="h-full min-h-[240px] flex flex-col items-center justify-center gap-2 text-xs text-white/35">
                      <div>{t('noMatchingItems')}</div>
                      <button
                        className="px-3 py-1 rounded-lg bg-white/[0.06] text-white/60 hover:bg-white/10 transition-colors"
                        onClick={() => {
                          setSearch('');
                          setFilter('all');
                        }}
                      >
                        {t('clearFilters')}
                      </button>
                    </div>
                  ) : visibleItems.map((item, index) => {
            const downloaded = downloadedCodes.has(item.code);
            const downloading = downloadingCode === item.code;
            const failed = failedCode === item.code;
            return (
              <motion.div
                key={item.code}
                data-store-code={item.code}
                initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: reduceMotion ? 0 : 0.16,
                  delay: reduceMotion ? 0 : Math.min(index * 0.012, 0.12),
                }}
                role="option"
                aria-selected={selectedCode === item.code}
                aria-label={`${item.title} by ${item.producerName}`}
                className={`rounded-xl border px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 cursor-pointer transition-all ${
                  selectedCode === item.code
                    ? 'bg-accent/[0.08] border-accent/25'
                    : 'bg-white/[0.02] border-white/[0.06] hover:bg-white/[0.04] hover:border-white/[0.1]'
                }`}
                style={selectedCode === item.code ? { boxShadow: '0 0 20px -5px rgba(255,143,0,0.1)' } : undefined}
                onClick={() => setSelectedCode(item.code)}
              >
                <div className="min-w-[8rem] flex-1">
                  <div className="text-sm text-white font-medium truncate">{item.title}</div>
                  <div className="text-xs text-white/40 truncate">{item.producerName}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[10px] text-white/30">
                    <span className="text-accent/40 font-mono">#{item.code}</span>
                    <span className="whitespace-nowrap">{item.downloadCount.toLocaleString()} downloads</span>
                    {item.isLED && <span className="flex items-center gap-0.5"><span className="w-1 h-1 rounded-full bg-green-400/80 shadow-[0_0_3px_rgba(74,222,128,0.3)]" /><span className="text-green-400/60">{tBadge('led')}</span></span>}
                    {item.isAutoPlay && <span className="flex items-center gap-0.5"><span className="w-1 h-1 rounded-full bg-[var(--secondary)] shadow-[0_0_3px_rgba(0,184,212,0.3)]" /><span className="text-[var(--secondary)]/60">{tBadge('autoPlayShort')}</span></span>}
                  </div>
                </div>

                <div className={`${downloading || (failed && !downloaded) ? 'w-44' : 'w-36'} max-w-full shrink-0 ml-auto`}>
                  {downloading ? (
                    <div className="w-full">
                      <div className="h-1.5 bg-white/[0.06] rounded-full overflow-hidden relative">
                        <motion.div
                          className="absolute inset-0 opacity-25"
                          animate={{ x: ['-100%', '100%'] }}
                          transition={{ duration: 1.1, repeat: Infinity, ease: 'linear' }}
                          style={{
                            background:
                              'linear-gradient(90deg, transparent 0%, rgba(255,143,0,0.7) 50%, transparent 100%)',
                          }}
                        />
                        <motion.div
                          className="h-full rounded-full"
                          style={{ background: 'linear-gradient(90deg, var(--accent), var(--secondary))' }}
                          animate={{ width: `${downloadProgress}%` }}
                          transition={{ type: 'spring', stiffness: 220, damping: 24, mass: 0.35 }}
                        />
                      </div>
                      {/* Cancel stays on the progress line, and drops under it only when large text leaves no room. */}
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-white/70">{t('downloadingProgress', { progress: downloadProgress })}</span>
                        {/* Beside the progress, where the eye already is; the header's Close waits for it.
                            Saving cannot be stopped, so the button leaves once the file has arrived. */}
                        {onCancelDownload && (
                          <button
                            className="ml-auto min-h-12 px-3 rounded-lg text-sm text-white bg-[#283446] hover:bg-[#414F66] transition-colors"
                            data-row-cancel
                            onFocus={() => { cancelFocusRowRef.current = item.code; }}
                            // Leaving for something else forgets the row; leaving because the button went, or
                            // because the window lost focus (another tab), does not.
                            onBlur={(event) => {
                              if (event.relatedTarget || (event.currentTarget.isConnected && document.hasFocus())) {
                                cancelFocusRowRef.current = null;
                              }
                            }}
                            onClick={(event) => { event.stopPropagation(); onCancelDownload(); }}
                          >
                            {tCommon('cancel')}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : firstRun && downloaded ? (
                    <div className="w-full">
                      {/* Another download running holds every row's play, as the header's Close does. */}
                      <button
                        className="w-full min-h-12 rounded-lg text-sm font-bold text-[#1B1103] bg-[#FF8F00] hover:brightness-110 transition-[filter] disabled:opacity-50 disabled:hover:brightness-100"
                        data-row-action
                        disabled={Boolean(downloadingCode)}
                        onClick={(event) => { event.stopPropagation(); onPlayDownloaded(item); }}
                      >
                        {t('playNow')}
                      </button>
                    </div>
                  ) : (
                    <div className="flex gap-1">
                      <button
                        className="w-1/3 py-1.5 rounded-lg text-[10px] font-medium bg-white/[0.06] text-white/50 hover:bg-white/10 transition-colors"
                        tabIndex={-1}
                        disabled={Boolean(downloadingCode)}
                        onClick={() => onYoutube(item)}
                      >
                        YT
                      </button>
                      {downloaded ? (
                        <button
                          className="relative w-2/3 py-1.5 rounded-lg text-xs font-semibold text-white hover:scale-[1.02] transition-all group"
                          style={{ background: 'var(--accent)' }}
                          tabIndex={-1}
                          data-row-action
                          disabled={Boolean(downloadingCode)}
                          onClick={() => onPlayDownloaded(item)}
                        >
                          <span className="absolute -inset-[1px] rounded-lg bg-accent opacity-25 blur-sm -z-10 group-hover:opacity-40 transition-opacity" />
                          {tCommon('play')}
                        </button>
                      ) : failed ? (
                        <div className="w-2/3">
                          <button
                            className="w-full min-h-12 rounded-lg text-sm font-medium bg-red-500/15 text-red-300 hover:bg-red-500/25 transition-colors"
                            data-row-action
                            disabled={Boolean(downloadingCode)}
                            onClick={(event) => { event.stopPropagation(); onRetryFailed(item); }}
                          >
                            {tCommon('retry')}
                          </button>
                        </div>
                      ) : (
                        <button
                          className="w-2/3 py-1.5 rounded-lg text-xs font-medium bg-secondary/15 text-[var(--secondary)] hover:bg-secondary/25 border border-secondary/15 transition-colors"
                          tabIndex={-1}
                          data-row-action
                          disabled={Boolean(downloadingCode)}
                          onClick={() => onDownload(item)}
                        >
                          {t('download')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {failed && !downloading && !downloaded && failedReason && (
                  <p className="basis-full text-xs text-red-200/90 [&:lang(ko)]:break-keep">{failedReason}</p>
                )}
              </motion.div>
            );
          })}
                </div>
              </div>
            )}
            </div>
            <div className="shrink-0 px-4 py-3 border-t border-white/[0.06] text-[10px] text-white/20 flex items-center justify-center gap-4 [@media(max-height:480px)]:hidden">
              <StoreKeyHint keys="↑↓" label={t('keyHintSelect')} />
              <StoreKeyHint keys="Enter" label={t('keyHintAction')} />
              <StoreKeyHint keys="/" label={t('keyHintSearch')} />
              <StoreKeyHint keys="Esc" label={t('keyHintClose')} />
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

function FilterChip({
  active,
  onClick,
  color,
  children,
}: {
  active: boolean;
  onClick: () => void;
  color?: 'green' | 'secondary';
  children: React.ReactNode;
}) {
  const activeClass = color === 'green'
    ? 'bg-green-500/15 text-green-300 border-green-500/20'
    : color === 'secondary'
      ? 'bg-[var(--secondary)]/15 text-[var(--secondary)] border-[var(--secondary)]/20'
      : 'bg-accent/15 text-accent border-accent/20';

  return (
    <button
      className={`px-2.5 py-1 rounded-lg text-[10px] font-medium whitespace-nowrap transition-all border ${
        active ? activeClass : 'bg-white/[0.04] text-white/45 border-transparent hover:bg-white/[0.08]'
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function StoreKeyHint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.06] text-white/40 text-[9px] font-mono leading-tight shadow-sm">{keys}</kbd>
      <span className="text-white/25">{label}</span>
    </span>
  );
}
