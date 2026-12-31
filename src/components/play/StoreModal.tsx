'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Check, Download, Play, RefreshCw, RotateCcw, Search, X, type LucideIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useClientReady } from '@/hooks/useClientReady';
import { useModalKeyboard } from '@/hooks/useModalKeyboard';
import type { StoreItem } from '@/lib/store';
import { PackCover, storeCover } from './PackCover';
import { formatDownloadCount } from './downloadCount';
import { gridTargetIndex, isComposingKey, layoutColumns, targetHandlesOwnKeys } from './listboxNavigation';
import { isSearchShortcut, isTextEntryTarget } from './keyboardShortcuts';

const STORE_UI_PREF_KEY = 'store_ui_pref_v1';

/**
 * The panel is a grid on a phone held sideways and on wide screens: search, filters and the header's
 * buttons over the packs, with the details in a column of their own. Upright it is a plain column.
 * The filters share the search's line only where the panel itself is wide enough for the text size, and
 * the details widen with larger text up to a share of the panel. Very large text puts the search under the
 * header's buttons.
 */
const PANEL_GRID = 'max-lg:sm:landscape:grid lg:grid max-lg:sm:landscape:grid-cols-[minmax(0,1fr)_auto_auto_auto] lg:grid-cols-[minmax(0,1fr)_auto_auto_auto] max-lg:sm:landscape:grid-rows-[auto_auto_auto_auto_minmax(11rem,1fr)_auto] lg:grid-rows-[auto_auto_auto_auto_minmax(11rem,1fr)_auto]';
const BELOW_SEARCH = 'max-lg:sm:landscape:col-start-1 max-lg:sm:landscape:col-end-4 lg:col-start-1 lg:col-end-4';
const DETAILS_COLUMN = 'max-lg:sm:landscape:col-start-4 max-lg:sm:landscape:row-start-1 max-lg:sm:landscape:row-end-[-1] max-lg:sm:landscape:my-2 max-lg:sm:landscape:ml-2 max-lg:sm:landscape:mr-3 max-lg:sm:landscape:w-[248px] max-lg:sm:landscape:supports-[width:1cqw]:w-[min(15.5rem,45cqw)] lg:col-start-4 lg:row-start-1 lg:row-end-[-1] lg:my-4 lg:ml-4 lg:mr-4 lg:w-[256px] lg:supports-[width:1cqw]:w-[min(16rem,45cqw)] xl:ml-6 xl:w-[316px] xl:supports-[width:1cqw]:w-[min(19.75rem,45cqw)]';

interface StoreModalProps {
  visible: boolean;
  /** Saved packs exist, so on wide screens the store opens beside their column instead of over it. */
  besideLibrary?: boolean;
  shortcutHintsHidden?: boolean;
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
  besideLibrary = false,
  shortcutHintsHidden = false,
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
  const locale = useLocale();
  const reduceMotion = useReducedMotion();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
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

  // Kept for the whole visit: the first download makes the first saved pack, and the store must not move then.
  const [beside, setBeside] = useState(besideLibrary);
  const [selectionInputs, setSelectionInputs] = useState({ visible, preferredCode, items });
  if (selectionInputs.visible !== visible || selectionInputs.preferredCode !== preferredCode || selectionInputs.items !== items) {
    setSelectionInputs({ visible, preferredCode, items });
    if (visible && !selectionInputs.visible) setBeside(besideLibrary);
    if (visible) {
      if (preferredCode && items.some((it) => it.code === preferredCode)) {
        setSelectedCode(preferredCode);
      } else if (!selectedCode || !items.some((it) => it.code === selectedCode)) {
        setSelectedCode(items[0]?.code ?? null);
      }
    }
  }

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

  /** The arrows move the selection, a visual row at a time up and down; Enter plays, retries or downloads the selected pack. */
  const handleSelectionKey = useCallback((event: KeyboardEvent) => {
    if (isComposingKey(event)) return;

    const sideways = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    // Typed text keeps left and right for its caret, and with a modifier they belong to the browser.
    const caretKey = sideways && (
      (event.target === searchInputRef.current && search !== '')
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    );
    const options = listRef.current?.querySelectorAll<HTMLElement>('[data-store-code]') ?? [];
    const targetIndex = caretKey ? null : gridTargetIndex(event.key, selectedIndex, visibleItems.length, layoutColumns(options));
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
  }, [visibleItems, search, selectedIndex, selectedItem, downloadingCode, failedCode, downloadedCodes, onPlayDownloaded, onRetryFailed, onDownload]);

  const { focusInitial } = useModalKeyboard({
    dialogRef,
    layerRef: dialogRef,
    initialFocusRef: dialogRef,
    enabled: visible,
    initialFocusTarget: () => (
      // Enter on the initial target must not activate Close when a hardware keyboard is attached.
      window.matchMedia('(pointer: coarse)').matches ? dialogRef.current : searchInputRef.current
    ),
    onEscape: () => { if (!downloadingCode) onClose(); },
    onKeyDown: (event) => {
      const isTextInput = isTextEntryTarget(event);
      if (isSearchShortcut(event) && !isTextInput) {
        event.preventDefault();
        searchInputRef.current?.focus();
        return true;
      }
      if (event.target === searchInputRef.current && event.key === 'Escape') {
        event.preventDefault();
        setSearch('');
        dialogRef.current?.focus({ preventScroll: true });
        return true;
      }
      if (!isTextInput || event.target === searchInputRef.current) handleSelectionKey(event);
      return event.defaultPrevented;
    },
  });

  useEffect(() => {
    if (!visible) return;
    const dialog = dialogRef.current;
    // Loading can remove a focused control; only the top dialog may recover focus.
    if (document.activeElement !== dialog && dialog?.contains(document.activeElement)) return;
    focusInitial();
  }, [visible, loading, error, focusInitial]);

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

  const selectedDownloaded = selectedItem !== null && downloadedPackIdByCode.has(selectedItem.code);
  const selectedDownloading = selectedItem !== null && downloadingCode === selectedItem.code;
  const selectedFailed = selectedItem !== null && failedCode === selectedItem.code && !selectedDownloading && !selectedDownloaded;
  const contents = selectedItem
    ? [selectedItem.isLED && tBadge('led'), selectedItem.isAutoPlay && tBadge('autoPlay')].filter(Boolean).join(', ')
    : '';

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
        >
          {/* Beside the pack column it shows nothing, but a press on that column still closes the store. */}
          <motion.div
            className={`absolute inset-0 bg-black/70 ${beside ? 'lg:bg-transparent' : ''}`}
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2 }}
            onClick={downloadingCode ? undefined : onClose}
          />

          <motion.div
            className={`absolute inset-0 overflow-clip bg-background [container-type:inline-size] ${
              beside ? 'lg:left-[356px] min-[1800px]:left-[384px]' : ''
            }`}
            initial={reduceMotion ? false : { opacity: 0, y: 12, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.99 }}
            transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 300, damping: 28, mass: 0.55 }}
          >
            <div className={`relative flex h-full flex-col gap-x-2 overflow-y-auto px-4 max-lg:sm:landscape:pr-0 lg:pl-6 lg:pr-0 xl:pl-10 ${PANEL_GRID}`}>
            <div className="flex shrink-0 items-center gap-1 pt-2 max-lg:sm:landscape:col-start-3 max-lg:sm:landscape:row-start-1 lg:col-start-3 lg:row-start-1 lg:pt-5">
              <h2 className="whitespace-nowrap text-xl font-bold text-white max-lg:sm:landscape:sr-only lg:sr-only">{t('title')}</h2>
              <span className="ml-1 min-w-0 truncate text-sm text-muted-foreground max-lg:sm:landscape:hidden lg:hidden">{visibleItems.length}</span>
              <div className="flex-1" />
              <button className="icon-btn" onClick={onReload} disabled={loading}>
                <RefreshCw aria-hidden className="h-[1.125rem] w-[1.125rem]" />
                <span className="sr-only">{tCommon('reload')}</span>
              </button>
              <button className="icon-btn" onClick={onClose} disabled={Boolean(downloadingCode)}>
                <X aria-hidden className="h-5 w-5" />
                <span className="sr-only">{tCommon('close')}</span>
              </button>
            </div>

            <p role="status" className="sr-only">{statusMessage}</p>

            {/* Upright, everything under the header scrolls as one when large text leaves too little height. */}
            <div className="-mx-4 flex min-h-0 flex-1 flex-col overflow-y-auto px-4 max-lg:sm:landscape:contents lg:contents">
            {/* Network state must not wait for an outgoing animation to finish. */}
            {loading ? (
              <div
                key="store-loading"
                className={`flex flex-1 flex-col items-center justify-center gap-4 max-lg:sm:landscape:row-start-5 lg:row-start-5 ${BELOW_SEARCH}`}
              >
                <div aria-hidden className="grid grid-cols-4 gap-1.5">
                  {Array.from({ length: 16 }, (_, i) => (
                    <div key={i} className="h-5 w-5 animate-pulse rounded bg-control" style={{ animationDelay: `${(i % 4) * 0.15}s` }} />
                  ))}
                </div>
                <div className="text-sm text-muted-foreground">{t('loading')}</div>
              </div>
            ) : error ? (
              <div
                key="store-error"
                className={`flex flex-1 flex-col items-center justify-center gap-4 text-center max-lg:sm:landscape:row-start-5 lg:row-start-5 ${BELOW_SEARCH}`}
              >
                <p className="text-base text-white">{error}</p>
                <button className="btn" onClick={onReload}>
                  <RotateCcw aria-hidden className="h-4 w-4" />
                  {tCommon('retry')}
                </button>
              </div>
            ) : (
              <>
                <label className="mt-2 flex min-h-11 w-full shrink-0 cursor-text items-center gap-2.5 rounded-full bg-surface px-4 outline-1 outline-line focus-within:outline max-lg:sm:landscape:col-start-1 max-lg:sm:landscape:col-end-3 max-lg:sm:landscape:row-start-1 lg:col-start-1 lg:col-end-3 lg:row-start-1 lg:mt-5 lg:max-w-[340px] max-lg:sm:landscape:[@container_(min-width:52rem)]:col-end-2 lg:[@container_(min-width:62.5rem)]:col-end-2 [@container_(max-width:30rem)]:col-end-4 [@container_(max-width:30rem)]:row-start-2">
                  <Search aria-hidden className="h-[1.125rem] w-[1.125rem] shrink-0 text-muted-foreground" />
                  <input
                    aria-label={t('searchAriaLabel')}
                    ref={searchInputRef}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('searchPlaceholder')}
                    // Safari on a phone zooms the page into a focused field whose text is under 16px.
                    className="w-full min-w-0 bg-transparent text-sm text-white outline-none placeholder:text-muted-foreground focus-visible:outline-none [@media(pointer:coarse)]:text-base"
                  />
                </label>
                {/* Larger text wraps the sort pair, kept together at the right, onto its own line. */}
                <div className={`mt-2 flex shrink-0 flex-wrap items-center gap-1 max-lg:sm:landscape:row-start-2 lg:row-start-2 max-lg:sm:landscape:[@container_(min-width:52rem)]:col-start-2 max-lg:sm:landscape:[@container_(min-width:52rem)]:col-end-3 max-lg:sm:landscape:[@container_(min-width:52rem)]:row-start-1 lg:[@container_(min-width:62.5rem)]:col-start-2 lg:[@container_(min-width:62.5rem)]:col-end-3 lg:[@container_(min-width:62.5rem)]:row-start-1 lg:[@container_(min-width:62.5rem)]:mt-5 [@container_(max-width:30rem)]:row-start-3 ${BELOW_SEARCH}`}>
                  <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>{t('filterAll')}</FilterChip>
                  <FilterChip active={filter === 'led'} onClick={() => setFilter('led')}>{tBadge('led')}</FilterChip>
                  <FilterChip active={filter === 'autoplay'} onClick={() => setFilter('autoplay')} color="secondary">{tBadge('autoPlay')}</FilterChip>
                  <div className="ml-auto flex gap-1 lg:[@container_(min-width:62.5rem)]:ml-4">
                    <FilterChip active={sort === 'downloads'} onClick={() => setSort('downloads')}>{t('sortDownloads')}</FilterChip>
                    <FilterChip active={sort === 'title'} onClick={() => setSort('title')}>{t('sortAZ')}</FilterChip>
                  </div>
                </div>

                {warning && (
                  <div className={`mt-2 flex shrink-0 flex-wrap items-center gap-x-3 text-sm text-white max-lg:sm:landscape:row-start-4 lg:row-start-4 ${BELOW_SEARCH}`}>
                    <span>{warning}</span>
                    <button className="btn" onClick={onReload}>{tCommon('retry')}</button>
                  </div>
                )}

                <div
                  ref={listRef}
                  role="listbox"
                  aria-label={t('itemListAriaLabel')}
                  className={`-mx-2 mt-2 min-h-[11rem] flex-1 space-y-0.5 overflow-y-auto px-2 py-1.5 max-lg:sm:landscape:row-start-5 lg:row-start-5 lg:mt-3 lg:grid lg:grid-cols-[repeat(auto-fill,minmax(min(9rem,100%),1fr))] lg:content-start lg:gap-x-5 lg:gap-y-6 lg:space-y-0 lg:pb-6 ${BELOW_SEARCH}`}
                >
                  {visibleItems.length === 0 ? (
                    <div className="col-span-full flex min-h-[10rem] flex-col items-center justify-center gap-4 text-center text-sm text-muted-foreground">
                      <div>{t('noMatchingItems')}</div>
                      <button
                        className="btn"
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
                    const selected = selectedItem?.code === item.code;
                    const actionShown = selected || downloading || failed || downloaded;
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
                        aria-selected={selected}
                        aria-label={`${item.title} by ${item.producerName}`}
                        className={`group flex cursor-pointer scroll-my-2 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-2 py-1.5 lg:relative lg:block lg:scroll-my-4 lg:rounded-none lg:p-0 ${
                          selected ? 'max-lg:bg-surface-high' : 'max-lg:hover:bg-surface'
                        }`}
                        onClick={() => setSelectedCode(item.code)}
                      >
                        <div className={`h-10 w-10 shrink-0 rounded-lg bg-well p-1 outline-2 outline-offset-[3px] outline-secondary lg:aspect-square lg:h-auto lg:w-full lg:rounded-2xl lg:p-3.5 ${selected ? 'lg:outline' : ''}`}>
                          <PackCover cover={storeCover(item.code)} className={`h-full w-full ${downloading ? 'lg:opacity-30' : ''}`} />
                        </div>
                        <div className="min-w-[5rem] flex-1 lg:mt-2.5">
                          <div className="truncate text-sm font-semibold text-white lg:line-clamp-2 lg:whitespace-normal lg:break-words">{item.title}</div>
                          <div className="flex items-center gap-1 text-xs text-muted-foreground">
                            {downloaded && <Check aria-hidden className="h-3.5 w-3.5 shrink-0" />}
                            <span className="truncate">{item.producerName}</span>
                          </div>
                        </div>

                        <div className={`ml-auto max-w-full shrink-0 transition-opacity lg:pointer-events-none lg:absolute lg:inset-x-0 lg:top-0 lg:flex lg:aspect-square lg:items-end lg:p-2 ${
                          actionShown ? '' : 'lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100 lg:[@media(pointer:coarse)]:opacity-100'
                        }`}>
                          {downloading ? (
                            <div className="flex w-full items-center justify-end gap-2 lg:justify-between lg:gap-1">
                              <span className="text-xs font-semibold text-white">{t('downloadingProgress', { progress: downloadProgress })}</span>
                              {/* Beside the progress, where the eye already is; the header's Close waits for it.
                                  Saving cannot be stopped, so the button leaves once the file has arrived. */}
                              <span className="relative h-12 w-12 shrink-0">
                                <ProgressRing progress={downloadProgress} />
                                {onCancelDownload && (
                                  <button
                                    className="icon-btn pointer-events-auto absolute inset-0 h-12 w-12 text-white"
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
                                    <X aria-hidden className="h-[1.125rem] w-[1.125rem]" />
                                    <span className="sr-only">{tCommon('cancel')}</span>
                                  </button>
                                )}
                              </span>
                            </div>
                          ) : firstRun && downloaded ? (
                            // Another download running holds every row's play, as the header's Close does.
                            <button
                              className={`btn pointer-events-auto lg:w-full lg:px-2 ${selected ? 'btn-primary' : ''}`}
                              data-row-action
                              disabled={Boolean(downloadingCode)}
                              onClick={(event) => { event.stopPropagation(); onPlayDownloaded(item); }}
                            >
                              <Play aria-hidden className="h-4 w-4" />
                              {t('playNow')}
                            </button>
                          ) : downloaded ? (
                            <CardAction label={tCommon('play')} icon={Play} disabled={Boolean(downloadingCode)} tabIndex={-1} onClick={() => onPlayDownloaded(item)} />
                          ) : failed ? (
                            <CardAction
                              label={tCommon('retry')}
                              icon={RotateCcw}
                              disabled={Boolean(downloadingCode)}
                              onClick={(event) => { event.stopPropagation(); onRetryFailed(item); }}
                            />
                          ) : (
                            <CardAction label={t('download')} icon={Download} disabled={Boolean(downloadingCode)} tabIndex={-1} onClick={() => onDownload(item)} />
                          )}
                        </div>
                        {failed && !downloading && !downloaded && failedReason && (
                          <p className="basis-full text-xs text-red-300 lg:mt-1 [&:lang(ko)]:break-keep">{failedReason}</p>
                        )}
                      </motion.div>
                    );
                  })}
                </div>
              </>
            )}

            {/* Its place is held while the list loads, so Close does not move when the packs arrive. */}
            <div className={`shrink-0 bg-surface max-lg:sm:landscape:flex max-lg:sm:landscape:min-h-0 max-lg:sm:landscape:flex-col max-lg:sm:landscape:rounded-[20px] max-lg:sm:landscape:p-[16px] lg:flex lg:min-h-0 lg:flex-col lg:rounded-[20px] lg:p-[20px] ${
              loading || error ? 'max-sm:hidden max-lg:portrait:hidden' : 'mb-3 mt-2 flex flex-wrap items-center gap-3 rounded-[20px] p-3 max-lg:sm:landscape:flex-nowrap max-lg:sm:landscape:items-stretch lg:flex-nowrap lg:items-stretch'
            } ${DETAILS_COLUMN}`}>
              {loading || error ? null : selectedItem ? (
                <>
                  <div className="contents max-lg:sm:landscape:flex max-lg:sm:landscape:min-h-0 max-lg:sm:landscape:flex-1 max-lg:sm:landscape:flex-wrap max-lg:sm:landscape:content-start max-lg:sm:landscape:items-center max-lg:sm:landscape:gap-3 max-lg:sm:landscape:overflow-y-auto lg:flex lg:min-h-0 lg:flex-1 lg:flex-wrap lg:content-start lg:items-center lg:gap-0 lg:overflow-y-auto">
                    <div className="h-12 w-12 shrink-0 rounded-xl bg-well p-1.5 max-lg:sm:landscape:h-16 max-lg:sm:landscape:w-16 lg:aspect-square lg:h-auto lg:w-full lg:rounded-2xl lg:p-5">
                      <PackCover cover={storeCover(selectedItem.code)} className="h-full w-full" />
                    </div>
                    {/* Upright, the cover, the title and YouTube take the first line; the rest goes under them. */}
                    <div className="min-w-0 flex-1 basis-[max(8rem,calc(100%-7.5rem))] sm:basis-40 max-lg:sm:landscape:basis-24 lg:mt-5 lg:basis-full">
                      <h3 className="break-words text-base font-bold leading-snug text-white max-sm:line-clamp-2 max-lg:sm:landscape:line-clamp-3 lg:line-clamp-none lg:text-balance lg:text-[1.375rem] lg:leading-7 lg:tracking-tight">{selectedItem.title}</h3>
                      <p className="break-words text-xs text-muted-foreground max-lg:line-clamp-2 lg:mt-1.5 lg:text-sm">{selectedItem.producerName}</p>
                    </div>
                    <dl className="order-2 flex min-w-0 flex-1 basis-40 flex-wrap gap-x-4 gap-y-2 text-sm font-semibold text-white max-lg:sm:landscape:basis-full lg:mt-5 lg:basis-full lg:gap-y-4 lg:text-base">
                      <div className="min-w-0 lg:flex-1">
                        <dt className="text-xs font-normal text-muted-foreground">{t('downloadsLabel')}</dt>
                        <dd>{formatDownloadCount(selectedItem.downloadCount, locale)}</dd>
                      </div>
                      <div className="min-w-0 lg:flex-1">
                        <dt className="text-xs font-normal text-muted-foreground">{t('contentsLabel')}</dt>
                        <dd className="[&:lang(ko)]:break-keep">{contents || t('noLedOrAutoPlay')}</dd>
                      </div>
                    </dl>
                    <p className="order-3 hidden basis-full break-all text-xs text-muted-foreground max-lg:sm:landscape:block lg:mt-4 lg:block">{t('code')} {selectedItem.code}</p>
                    {selectedFailed && (
                      // One line with what happened: the reason alone is already with the pack in the list.
                      <p className="order-4 basis-full text-xs text-red-300 lg:mt-4 lg:text-sm [&:lang(ko)]:break-keep">
                        {[t('downloadFailed'), failedReason].filter(Boolean).join(' ')}
                      </p>
                    )}
                  </div>
                  <div className="contents max-lg:sm:landscape:mt-3 max-lg:sm:landscape:flex max-lg:sm:landscape:shrink-0 max-lg:sm:landscape:flex-wrap max-lg:sm:landscape:items-center max-lg:sm:landscape:gap-2 lg:mt-4 lg:flex lg:shrink-0 lg:flex-wrap lg:items-center lg:gap-3">
                    <button className="icon-btn order-1 max-lg:sm:landscape:order-none lg:order-none" tabIndex={-1} onClick={() => onYoutube(selectedItem)}>
                      <svg aria-hidden className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>
                      <span className="sr-only">{t('youtube')}</span>
                    </button>
                    {selectedDownloading ? (
                      <div className="order-3 flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 max-lg:sm:landscape:flex-1 lg:flex-1">
                        <div className="min-w-[5rem] flex-1">
                          <div className="text-xs font-semibold text-white">{t('downloadingProgress', { progress: downloadProgress })}</div>
                          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-control">
                            <div className="h-full rounded-full bg-secondary transition-[width]" style={{ width: `${downloadProgress}%` }} />
                          </div>
                        </div>
                        {onCancelDownload && (
                          <button className="btn" tabIndex={-1} aria-label={t('cancelPack', { title: selectedItem.title })} onClick={onCancelDownload}>
                            {tCommon('cancel')}
                          </button>
                        )}
                      </div>
                    ) : selectedDownloaded ? (
                      // Someone new has one way to play, Play now on the pack itself.
                      !firstRun && (
                        <DetailsAction label={t('playDownloadedPack')} text={t('play')} icon={Play} disabled={Boolean(downloadingCode)} onClick={() => onPlayDownloaded(selectedItem)} />
                      )
                    ) : selectedFailed ? (
                      <DetailsAction label={t('retryPack', { title: selectedItem.title })} text={tCommon('retry')} icon={RotateCcw} disabled={Boolean(downloadingCode)} onClick={() => onRetryFailed(selectedItem)} />
                    ) : (
                      <DetailsAction label={t('getPack', { title: selectedItem.title })} text={t('get')} icon={Download} disabled={Boolean(downloadingCode)} onClick={() => onDownload(selectedItem)} />
                    )}
                  </div>
                </>
              ) : (
                <div className="text-sm text-muted-foreground">{t('noItemSelected')}</div>
              )}
            </div>
            </div>
            <div style={{ visibility: shortcutHintsHidden ? 'hidden' : undefined }} className={`flex shrink-0 flex-wrap items-center justify-center gap-x-4 py-2 text-xs text-muted-foreground max-lg:sm:landscape:row-start-6 lg:row-start-6 [@media(max-height:480px)]:hidden [@media(pointer:coarse)]:hidden ${BELOW_SEARCH}`}>
              <StoreKeyHint keys={<><span className="hidden lg:inline">←</span>↑↓<span className="hidden lg:inline">→</span></>} label={t('keyHintSelect')} />
              <StoreKeyHint keys="Enter" label={t('keyHintAction')} />
              <StoreKeyHint keys="/" label={t('keyHintSearch')} />
              <StoreKeyHint keys="Esc" label={t('keyHintClose')} />
            </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

/** How much of the pack has arrived, drawn around the button that stops it. */
function ProgressRing({ progress }: { progress: number }) {
  return (
    <svg aria-hidden className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 48 48" fill="none" strokeWidth="3">
      <circle className="stroke-line" cx="24" cy="24" r="22" />
      <circle
        className="stroke-secondary transition-[stroke-dashoffset]"
        cx="24"
        cy="24"
        r="22"
        pathLength={100}
        strokeDasharray={100}
        strokeDashoffset={100 - progress}
      />
    </svg>
  );
}

/** A pack's own action: beside its name in the list, on the corner of its cover in the grid. */
function CardAction({ label, icon: Icon, ...button }: {
  label: string;
  icon: LucideIcon;
  disabled: boolean;
  tabIndex?: number;
  onClick: (event: React.MouseEvent) => void;
}) {
  return (
    <button {...button} data-row-action className="icon-btn pointer-events-auto lg:ml-auto lg:bg-control lg:text-white lg:enabled:hover:bg-control-hover">
      <Icon aria-hidden className="h-5 w-5" />
      <span className="sr-only">{label}</span>
    </button>
  );
}

/**
 * The selected pack's action again, large, for the pointer; the keyboard has Enter and the pack's own
 * button. Its name says which pack, so it is not a second button of the same name.
 */
function DetailsAction({ label, text, icon: Icon, disabled, onClick }: {
  label: string;
  text: string;
  icon: LucideIcon;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button className="btn btn-primary order-3 min-h-12 max-lg:sm:landscape:flex-1 lg:flex-1" tabIndex={-1} aria-label={label} disabled={disabled} onClick={onClick}>
      <Icon aria-hidden className="h-[1.125rem] w-[1.125rem]" />
      {text}
    </button>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  /** Not drawn: every chip that is on looks the same. storeLabels.test.mjs finds the autoplay chip by it. */
  color?: 'secondary';
  children: React.ReactNode;
}) {
  return (
    <button
      aria-pressed={active}
      className={`min-h-11 min-w-11 whitespace-nowrap rounded-full px-[12px] text-sm font-semibold transition-colors lg:[@media(pointer:fine)]:min-h-9 ${
        active ? 'bg-control text-white' : 'text-muted-foreground hover:text-white'
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function StoreKeyHint({ keys, label }: { keys: React.ReactNode; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="rounded-md bg-surface px-1.5 py-0.5 font-sans text-xs">{keys}</kbd>
      <span>{label}</span>
    </span>
  );
}
