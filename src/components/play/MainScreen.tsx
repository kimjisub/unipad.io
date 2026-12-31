'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import Image from 'next/image';
import { Ellipsis } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { LogoText } from '@/components/LogoText';
import type { StoredUniPack, StoredTheme } from '@/lib/unipack';
import { packAccessibleName, packDisplayTitle, packIdentifyingTitle } from '@/lib/unipack/packTitle';
import { folderOf } from '@/lib/unipack/packFolders';
import { getSetting, setSetting } from '@/lib/unipack/storage';
import { EXTERNAL_LINKS, GET_STARTED_PATH } from '@/lib/constants';
import { useWindowKeyDown } from '@/hooks/useWindowKeyDown';
import { useModalKeyboard } from '@/hooks/useModalKeyboard';
import { listboxTargetIndex, targetHandlesOwnKeys } from './listboxNavigation';
import { isSearchShortcut, isTextEntryTarget } from './keyboardShortcuts';
import { FULL_SCREEN_HEIGHT } from './screenHeight';
import { EmptyFolder, FolderHeader, FolderOverview, FoldersButton, PackPicker, SelectionBar } from './FolderViews';
import { useFolderActions, type FolderNotice } from './useFolderActions';
import type { LibraryView, PackFoldersController } from './usePackFolders';

interface MainScreenProps {
  folders: PackFoldersController;
  onFolderNotice: FolderNotice;
  onRefreshPacks: () => Promise<unknown>;
  savedPacks: StoredUniPack[];
  savedThemes: StoredTheme[];
  activeThemeId?: string | null;
  lastPlayedPackId?: string | null;
  keyboardDisabled?: boolean;
  shortcutHintsHidden?: boolean;
  onPlay: (id: string) => void;
  onOpenStore: () => void;
  /** The empty screen's one action; opens the store as the start of a first play. Defaults to onOpenStore. */
  onGetPack?: () => void;
  storeCount?: number;
  hasStoreUpdate?: boolean;
  onImport: () => void;
  onImportTheme: () => void;
  onDeletePack: (id: string) => void;
  onDeleteTheme: (id: string) => void;
  onApplyTheme: (id: string) => void;
  onClearTheme: () => void;
  onToggleBookmark: (id: string) => void;
}

type SortMethod = 'title' | 'producer' | 'date';

/** The saved pack or theme waiting for the user to confirm its deletion. */
interface PendingDeletion {
  kind: 'pack' | 'theme';
  id: string;
}

export function MainScreen({
  folders,
  onFolderNotice,
  onRefreshPacks,
  savedPacks,
  savedThemes,
  activeThemeId,
  lastPlayedPackId,
  keyboardDisabled = false,
  shortcutHintsHidden = false,
  onPlay,
  onOpenStore,
  onGetPack,
  storeCount = 0,
  hasStoreUpdate = false,
  onImport,
  onImportTheme,
  onDeletePack,
  onDeleteTheme,
  onApplyTheme,
  onClearTheme,
  onToggleBookmark,
}: MainScreenProps) {
  const t = useTranslations('play.main');
  const tFolders = useTranslations('play.folders');
  const reduceMotion = useReducedMotion();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const packListRef = useRef<HTMLDivElement | null>(null);
  const detailsPanelRef = useRef<HTMLDivElement | null>(null);
  const [pendingDeletion, setPendingDeletion] = useState<PendingDeletion | null>(null);
  const deleteConfirmationOpen = pendingDeletion !== null;
  const [selectedId, setSelectedId] = useState<string | null>(lastPlayedPackId ?? null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMethod, setSortMethod] = useState<SortMethod>('date');
  const [sortAsc, setSortAsc] = useState(false);
  const [sortReady, setSortReady] = useState(false);
  const sortChangedRef = useRef(false);
  const [showSortMenu, setShowSortMenu] = useState(false);
  const handleDelete = useCallback((id: string) => {
    setPendingDeletion({ kind: 'pack', id });
  }, []);

  const { view, record: folderRecord } = folders;
  const setFolderView = folders.setView;
  // Each list is searched on its own.
  const navigate = useCallback((next: LibraryView) => {
    setSearchQuery('');
    setFolderView(next);
  }, [setFolderView]);
  const folderActions = useFolderActions({
    folders, packs: savedPacks, navigate, onNotice: onFolderNotice, onRefreshPacks, onDeletePack: handleDelete,
  });
  const { selection } = folderActions;
  const foldersReady = folders.status === 'ready';
  const openFolder = typeof view === 'object' ? folderRecord.folders.find(({ id }) => id === view.folder) ?? null : null;
  const overview = view === 'folders';
  const listKeyboardDisabled = keyboardDisabled || deleteConfirmationOpen || folderActions.dialogOpen;
  const packsInView = useMemo(() => {
    if (view === 'all') return savedPacks;
    // Which packs belong here is unknown until the folders are read; never show that as an empty list.
    if (!foldersReady || view === 'folders') return [];
    const folder = view === 'unfiled' ? null : view.folder;
    return savedPacks.filter(pack => folderOf(folderRecord, pack.id) === folder);
  }, [savedPacks, view, foldersReady, folderRecord]);
  const listPanelRef = useRef<HTMLDivElement>(null);
  const viewKey = typeof view === 'object' ? view.folder : view;
  const shownViewRef = useRef(viewKey);
  const listScrollRef = useRef<HTMLDivElement>(null);
  // The lists share one scrolling box; each opens at its first row.
  useLayoutEffect(() => {
    if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
  }, [viewKey]);
  // The control that changed the list may be gone; keep keyboard and screen reader users at its title.
  useEffect(() => {
    if (shownViewRef.current === viewKey) return;
    shownViewRef.current = viewKey;
    if (document.activeElement && document.activeElement !== document.body) return;
    const headings = Array.from(listPanelRef.current?.querySelectorAll('h1') ?? []);
    headings.find(heading => heading.getClientRects().length > 0)?.focus({ preventScroll: true });
  }, [viewKey]);

  const filteredAndSortedPacks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? packsInView.filter((pack) => (
        pack.title.toLowerCase().includes(q)
        || pack.producerName.toLowerCase().includes(q)
        || (pack.storeCode ?? '').toLowerCase().includes(q)
      ))
      : packsInView;
    return [...filtered].sort((a, b) => {
      // Bookmarked packs always come first
      const aBookmark = a.bookmark ? 1 : 0;
      const bBookmark = b.bookmark ? 1 : 0;
      if (aBookmark !== bBookmark) return bBookmark - aBookmark;

      let cmp = 0;
      switch (sortMethod) {
        case 'title':
          cmp = a.title.localeCompare(b.title);
          break;
        case 'producer':
          cmp = a.producerName.localeCompare(b.producerName);
          break;
        case 'date':
          cmp = a.addedAt - b.addedAt;
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [packsInView, searchQuery, sortMethod, sortAsc]);
  const selectedPack = filteredAndSortedPacks.find((p) => p.id === selectedId) ?? null;
  // Start at playback unless a focused detail control needs to remain in view.
  useLayoutEffect(() => {
    const panel = detailsPanelRef.current;
    if (!panel) return;
    panel.scrollTop = 0;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && panel.contains(focused)) {
      focused.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }, [selectedPack?.id]);

  // Only one row is in the Tab order: the selected pack, or the first one when none is selected.
  const tabStopId = selectedPack?.id ?? filteredAndSortedPacks[0]?.id ?? null;

  // Wait for saved sorting before showing rows, including when restoration fails.
  useEffect(() => {
    let cancelled = false;
    Promise.all([getSetting('sortMethod'), getSetting('sortOrder')]).then(([method, order]) => {
      if (cancelled || sortChangedRef.current) return;
      if (method === 'title' || method === 'producer' || method === 'date') {
        setSortMethod(method);
      }
      if (order === 'true' || order === 'false') {
        setSortAsc(order === 'true');
      }
    }).catch(() => {}).finally(() => {
      if (!cancelled) setSortReady(true);
    });
    return () => { cancelled = true; };
  }, []);

  // Only explicit user choices are saved; pending restoration must not overwrite them.
  const changeSort = (method: SortMethod, ascending: boolean) => {
    sortChangedRef.current = true;
    setSortMethod(method);
    setSortAsc(ascending);
    setSortReady(true);
    setSetting('sortMethod', method).catch(() => {});
    setSetting('sortOrder', String(ascending)).catch(() => {});
  };

  const selectPackRow = useCallback((id: string, focus: boolean) => {
    setSelectedId(id);
    const row = packListRef.current?.querySelector<HTMLElement>(`[data-pack-id="${CSS.escape(id)}"]`);
    if (focus) row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  }, []);

  // Reconcile selection before rendering when a pack disappears from the list.
  if (selectedId && !filteredAndSortedPacks.some((pack) => pack.id === selectedId)) {
    setSelectedId(null);
  }

  useWindowKeyDown((event) => {
    const searchShortcut = isSearchShortcut(event);
    if (listKeyboardDisabled) return;

    if (event.key === 'Escape' && showSortMenu) {
      setShowSortMenu(false);
      return;
    }

    const isTextInput = isTextEntryTarget(event);
    if (searchShortcut && !isTextInput) {
      event.preventDefault();
      searchInputRef.current?.focus();
      return;
    }
    // While packs are being checked no key plays, deletes or changes the single selection. In the
    // search field Escape only clears the search.
    if (selection) {
      if (event.key === 'Escape' && !isTextInput) folderActions.cancelSelection();
      return;
    }

    if (isTextInput || !sortReady || filteredAndSortedPacks.length === 0) return;

    // Up and down select from anywhere on the page; inside the list the list itself handles them.
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const selectedIndex = filteredAndSortedPacks.findIndex((pack) => pack.id === selectedId);
      const target = listboxTargetIndex(event.key, selectedIndex, filteredAndSortedPacks.length);
      if (target !== null) selectPackRow(filteredAndSortedPacks[target].id, false);
      return;
    }
    if (targetHandlesOwnKeys(event)) return;
    if (event.key === 'Enter' && selectedId) {
      const selected = filteredAndSortedPacks.find((pack) => pack.id === selectedId);
      if (selected) onPlay(selected.id);
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
      event.preventDefault();
      setPendingDeletion({ kind: 'pack', id: selectedId });
    }
  });

  // Listbox keys for the focused row: arrows, Home and End move focus and selection together,
  // Space selects, Enter plays.
  const handlePackListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (listKeyboardDisabled) return;
    const focusedId = (event.target as HTMLElement).closest<HTMLElement>('[data-pack-id]')?.dataset.packId;
    if (!focusedId) return;

    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter') onPlay(focusedId);
      else setSelectedId(focusedId);
      return;
    }

    const focusedIndex = filteredAndSortedPacks.findIndex((pack) => pack.id === focusedId);
    const target = listboxTargetIndex(event.key, focusedIndex, filteredAndSortedPacks.length);
    if (target === null) return;
    event.preventDefault();
    event.stopPropagation();
    selectPackRow(filteredAndSortedPacks[target].id, true);
  };

  const handleItemClick = useCallback((id: string) => {
    setSelectedId((prev) => (prev === id ? null : id));
  }, []);

  const handleItemDoubleClick = useCallback((id: string) => {
    onPlay(id);
  }, [onPlay]);

  const handleDeleteTheme = useCallback((id: string) => {
    setPendingDeletion({ kind: 'theme', id });
  }, []);

  const confirmDeletion = () => {
    if (!pendingDeletion) return;
    if (pendingDeletion.kind === 'pack') {
      if (selectedId === pendingDeletion.id) setSelectedId(null);
      onDeletePack(pendingDeletion.id);
    } else {
      onDeleteTheme(pendingDeletion.id);
    }
    setPendingDeletion(null);
  };

  const deletionMessage = (deletion: PendingDeletion) => (
    deletion.kind === 'pack'
      ? t('confirmDeletePack', {
        title: packIdentifyingTitle(savedPacks.find((p) => p.id === deletion.id)) ?? t('confirmDeletePackFallback'),
      })
      : t('confirmDeleteTheme', {
        name: savedThemes.find((theme) => theme.id === deletion.id)?.name ?? t('confirmDeleteThemeFallback'),
      })
  );

  const sortLabels: Record<SortMethod, string> = {
    title: t('sortTitle'),
    producer: t('sortProducer'),
    date: t('sortDateAdded'),
  };

  const deletionDialog = (
    <AnimatePresence>
      {pendingDeletion && (
        <ConfirmDialog
          key={`${pendingDeletion.kind}:${pendingDeletion.id}`}
          message={deletionMessage(pendingDeletion)}
          onConfirm={confirmDeletion}
          onCancel={() => setPendingDeletion(null)}
        />
      )}
    </AnimatePresence>
  );

  // No saved pack: the state in one line and one action, nothing counting zero. The store opens from
  // "Get a pack"; importing a file and the getting started guide stay as quieter choices, and
  // saved themes can still be applied, reset or deleted.
  if (savedPacks.length === 0) {
    return (
      <>
        <FirstPackScreen onGetPack={onGetPack ?? onOpenStore} onImport={onImport} onImportTheme={onImportTheme}>
          <SavedThemeList
            themes={savedThemes}
            activeThemeId={activeThemeId}
            onRequestDeleteTheme={handleDeleteTheme}
            onApplyTheme={onApplyTheme}
            onClearTheme={onClearTheme}
          />
        </FirstPackScreen>
        {deletionDialog}
      </>
    );
  }

  // Folder names under packs help only in the mixed list, once there is a folder to tell apart.
  const folderLabel = (packId: string) => (
    view === 'all' && foldersReady && folderRecord.folders.length > 0
      ? folderActions.nameOf(folderOf(folderRecord, packId))
      : null
  );
  const viewTitle = view === 'all' ? tFolders('all')
    : view === 'unfiled' ? tFolders('unfiled')
      : openFolder?.name ?? tFolders('packs');
  const openFolders = overview || selection || folders.status === 'failed' ? undefined : () => navigate('folders');
  const folderHeader = (onBack?: () => void) => (
    <FolderHeader
      title={viewTitle}
      onBack={onBack}
      onSelect={foldersReady && !overview && !selection && packsInView.length > 0 ? () => folderActions.startSelection() : undefined}
      onMenu={foldersReady && openFolder && !selection ? () => folderActions.openFolderMenu(openFolder) : undefined}
      onRetry={folders.status === 'failed' ? folderActions.retryRead : undefined}
    />
  );
  const packList = () => {
    if (!sortReady) return null;
    if (overview) {
      return foldersReady && (
        <FolderOverview record={folderRecord} packs={savedPacks} onOpen={navigate} onCreate={folderActions.openCreate} />
      );
    }
    if (filteredAndSortedPacks.length === 0) {
      if (searchQuery.trim()) return <NoResults query={searchQuery.trim()} onClear={() => setSearchQuery('')} />;
      return foldersReady && <EmptyFolder onChoose={openFolder ? () => folderActions.startSelection(openFolder) : undefined} />;
    }
    if (selection) {
      return <PackPicker packs={filteredAndSortedPacks} checked={selection.packs} folderName={folderLabel} onToggle={folderActions.toggle} />;
    }
    return (
      <div
        ref={packListRef}
        role="listbox"
        aria-label={t('packListAriaLabel')}
        className="flex flex-col gap-1"
        onKeyDown={handlePackListKeyDown}
      >
        {filteredAndSortedPacks.map((pack, index) => (
          <UnipackListItem
            key={pack.id}
            pack={pack}
            folderName={folderLabel(pack.id)}
            isSelected={pack.id === selectedId}
            isTabStop={pack.id === tabStopId}
            onClick={() => handleItemClick(pack.id)}
            onDoubleClick={() => handleItemDoubleClick(pack.id)}
            onPlay={() => onPlay(pack.id)}
            index={index}
            reduceMotion={Boolean(reduceMotion)}
          />
        ))}
      </div>
    );
  };

  return (
    <>
    <div className={`library-screen ${FULL_SCREEN_HEIGHT} flex flex-col md:flex-row bg-[var(--background)] text-white overflow-hidden relative`}>
      {/* Ambient radial glows (brand style). Clipped here, not only by the screen below: glows past
          the screen's bottom give it scroll room, and Firefox then shifts the whole screen up when
          it brings a selected row into view, leaving the top cut off with no way to scroll back. */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden>
        <div
          className="absolute top-1/3 left-1/4 w-[500px] h-[500px] rounded-full opacity-[0.07] blur-[100px]"
          style={{ background: 'radial-gradient(circle, var(--accent) 0%, transparent 70%)' }}
        />
        <div
          className="absolute bottom-1/4 right-1/4 w-[400px] h-[400px] rounded-full opacity-[0.05] blur-[80px]"
          style={{ background: 'radial-gradient(circle, var(--secondary) 0%, transparent 70%)' }}
        />
      </div>

      {/* Mini pad grid background (brand element) */}
      <div className="absolute inset-0 pointer-events-none opacity-[0.03]" aria-hidden>
        <div className="absolute inset-0" style={{
          backgroundImage: 'radial-gradient(circle, rgba(255,143,0,0.3) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }} />
      </div>

      {!selection && <div ref={detailsPanelRef} className="w-full md:w-2/5 md:min-w-[280px] md:max-w-[380px] p-3 md:p-5 md:pt-8 flex flex-col items-center min-h-0 overflow-y-auto relative z-10">
        {selectedPack ? (
          <PackDetailPanel
            pack={selectedPack}
            onPlay={() => onPlay(selectedPack.id)}
            onDelete={() => handleDelete(selectedPack.id)}
            onToggleBookmark={() => onToggleBookmark(selectedPack.id)}
            onOpenMenu={foldersReady ? () => folderActions.openPackMenu(selectedPack) : undefined}
          />
        ) : (
          <TotalPanel
            packs={savedPacks}
            themes={savedThemes}
            activeThemeId={activeThemeId}
            onRequestDeleteTheme={handleDeleteTheme}
            onApplyTheme={onApplyTheme}
            onClearTheme={onClearTheme}
          />
        )}
      </div>}

      {/* Right Panel - Pack List */}
      <div ref={listPanelRef} className={`flex-1 flex flex-col min-w-0 md:min-h-0 p-3 md:p-5 relative z-10 ${selection ? '' : 'md:pl-0 md:border-l md:border-white/[0.06]'}`}>
        <div className="library-roomy shrink-0">{folderHeader(openFolders)}</div>
        {/* Top Bar: the buttons take their own row when they would leave the search box too narrow. */}
        <div className="flex flex-wrap items-center gap-2 shrink-0 pb-3 mb-3 border-b border-white/[0.06]">
          {savedPacks.length > 0 && (
            <>
              {!overview && <div className="relative">
                <button
                  className="flex items-center gap-1 px-2 md:px-3 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-xs text-white/50 transition-colors"
                  onClick={() => setShowSortMenu(!showSortMenu)}
                >
                  {sortLabels[sortMethod]}
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                {showSortMenu && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowSortMenu(false)} />
                    <div className="absolute left-0 top-full mt-1.5 w-36 bg-[var(--card)] border border-white/[0.08] rounded-xl shadow-2xl shadow-black/40 z-50 p-1.5 backdrop-blur-md">
                      {(['title', 'producer', 'date'] as SortMethod[]).map((m) => (
                        <button
                          key={m}
                          className={`w-full text-left px-3 py-2 text-xs rounded-lg transition-colors flex items-center justify-between ${
                            sortMethod === m ? 'bg-accent/10 text-accent' : 'text-white/50 hover:bg-white/[0.05]'
                          }`}
                          onClick={() => { changeSort(m, m !== 'date'); setShowSortMenu(false); }}
                        >
                          {sortLabels[m]}
                          {sortMethod === m && <span className="w-1.5 h-1.5 rounded-full bg-accent" />}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>}
              {!overview && <button
                className="px-2 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-xs text-white/50 transition-colors"
                onClick={() => changeSort(sortMethod, !sortAsc)}
                aria-label={sortAsc ? t('sortAscending') : t('sortDescending')}
              >
                {sortAsc ? '↑' : '↓'}
              </button>}

              <div className={`flex-[1_1_11.25rem] min-w-0 flex items-center gap-[4px] ${openFolders ? 'library-search' : ''}`}>
              {openFolders && <div className="library-tight -my-2 shrink-0"><FoldersButton onClick={openFolders} /></div>}
              <div className="flex-1 min-w-0 relative">
                <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-white/25 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  aria-label={t('searchAriaLabel')}
                  ref={searchInputRef}
                  value={searchQuery}
                  onChange={(event) => {
                    // The folders themselves have nothing to search, so typing there searches every pack.
                    if (overview) navigate('all');
                    setSearchQuery(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setSearchQuery('');
                      searchInputRef.current?.blur();
                    }
                  }}
                  placeholder={t('searchPlaceholder')}
                  className="w-full pl-7 pr-3 py-1.5 rounded-lg bg-white/[0.04] text-xs text-white placeholder:text-white/25 outline-none border border-transparent focus:border-accent/30 focus:bg-white/[0.07] transition-colors"
                />
              </div>
              </div>
            </>
          )}

          {!selection && <div className="flex flex-wrap items-center gap-1.5 md:gap-2 ml-auto">
            {savedPacks.length > 0 && <div className="hidden lg:block w-px h-5 bg-white/[0.08] shrink-0" />}

            <button
              className="px-2 md:px-3 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] hover:border-accent/20 text-xs text-white/50 transition-colors border border-transparent"
              onClick={onImportTheme}
            >
              {t('theme')}
            </button>
            <button
              className="px-2 md:px-3 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] hover:border-secondary/20 text-xs text-white/50 transition-all border border-transparent relative group"
              onClick={onOpenStore}
            >
              {t('store')}
              {storeCount > 0 && (
                <span className={`ml-1.5 px-1.5 py-0.5 rounded-md text-[9px] font-medium ${hasStoreUpdate ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/[0.06] text-white/40'}`}>
                  {storeCount}
                </span>
              )}
              {hasStoreUpdate && (
                reduceMotion ? (
                  <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400" />
                ) : (
                  <motion.span
                    className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400"
                    animate={{ scale: [1, 1.25, 1], opacity: [0.75, 1, 0.75] }}
                    transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
                  />
                )
              )}
            </button>
            <button
              className="relative px-4 py-1.5 rounded-xl text-xs text-white font-semibold transition-all hover:scale-[1.02] active:scale-[0.97] group"
              style={{ background: 'var(--accent)' }}
              onClick={onImport}
            >
              <span className="absolute -inset-[1px] rounded-xl bg-gradient-to-r from-accent via-secondary to-accent opacity-40 blur-sm -z-10 group-hover:opacity-60 transition-opacity" />
              + {t('import')}
            </button>
          </div>}
        </div>

        {/* Pack List: this minimum plus the toolbar sizes the mobile panel, so a wrapped
            button row takes its height from the details and not from the first pack.
            While a notice covers the bottom, the last row can be scrolled clear of it. */}
        <div ref={listScrollRef} className={`grow basis-0 overflow-y-auto overflow-x-hidden min-h-[72px] md:min-h-0 rounded-xl ${shortcutHintsHidden && !selection ? 'pb-14' : ''}`}>
          {/* All packs needs no title there; any other list says at its top what it shows. */}
          {(view !== 'all' || folders.status === 'failed') && <div className="library-tight">{folderHeader()}</div>}
          {packList()}
        </div>

        {selection && (
          <SelectionBar count={selection.packs.size} onCancel={folderActions.cancelSelection} onMove={folderActions.moveSelection} />
        )}

        {savedPacks.length > 0 && !selection && !overview && (
        <div style={{ visibility: shortcutHintsHidden ? 'hidden' : undefined }} className="shrink-0 px-4 py-3 text-[10px] text-white/20 hidden md:flex [@media(max-height:480px)]:hidden items-center justify-center gap-4 border-t border-white/[0.04]">
          <KeyHint keys="↑↓" label={t('keyHintSelect')} />
          <KeyHint keys="Enter" label={t('keyHintPlay')} />
          <KeyHint keys="Del" label={t('keyHintDelete')} />
          <KeyHint keys="/" label={t('keyHintSearch')} />
        </div>
        )}
      </div>

    </div>
    {/* Outside the screen, whose container would keep them under the dialogs of the page. */}
    {deletionDialog}
    {folderActions.dialogs}
    </>
  );
}

function TotalPanel({
  packs,
  themes,
  activeThemeId,
  onRequestDeleteTheme,
  onApplyTheme,
  onClearTheme,
}: {
  packs: StoredUniPack[];
  themes: StoredTheme[];
  activeThemeId?: string | null;
  onRequestDeleteTheme: (id: string) => void;
  onApplyTheme: (id: string) => void;
  onClearTheme: () => void;
}) {
  const t = useTranslations('play.main');
  const tBadge = useTranslations('play.badge');
  const ledCount = packs.filter((p) => p.keyLedExist).length;
  const apCount = packs.filter((p) => p.autoPlayExist).length;
  const totalPlays = packs.reduce((sum, p) => sum + (p.openCount ?? 0), 0);

  return (
    <div className="w-full rounded-2xl bg-white/[0.03] backdrop-blur-md border border-white/[0.08] flex flex-col items-center p-5 relative overflow-y-auto transition-all hover:border-accent/20 hover:shadow-[0_0_40px_-10px_rgba(255,143,0,0.1)]">
      {/* Ambient glow */}
      <div className="absolute top-[-50px] left-1/2 -translate-x-1/2 w-60 h-60 rounded-full opacity-15 blur-[80px] pointer-events-none"
        style={{ background: 'radial-gradient(circle, var(--accent), transparent)' }}
      />

      <div className="flex flex-col items-center gap-1 relative">
        <Image
          src="/theme/custom_logo.png"
          alt={t('logoAlt')}
          width={710}
          height={180}
          unoptimized
          className="w-32 h-auto opacity-90"
          draggable={false}
        />
        <span className="text-[10px] text-white/25 tracking-widest uppercase font-medium">{t('webPlayer')}</span>
      </div>

      <div className="mt-4 w-full grid grid-cols-2 gap-2">
        <StatBlock label={t('statUniPacks')} value={packs.length.toString()} />
        <StatBlock label={t('statTotalPlays')} value={totalPlays.toString()} />
        {packs.length > 0 && (
          <>
            <StatBlock label={tBadge('led')} value={ledCount.toString()} accent="green" />
            <StatBlock label={tBadge('autoPlay')} value={apCount.toString()} accent="secondary" />
          </>
        )}
      </div>

      <SavedThemeList
        themes={themes}
        activeThemeId={activeThemeId}
        onRequestDeleteTheme={onRequestDeleteTheme}
        onApplyTheme={onApplyTheme}
        onClearTheme={onClearTheme}
      />

      {/* Community links */}
      <div className="mt-4 pt-3 border-t border-white/[0.06] w-full flex items-center justify-center gap-3">
        <a href="https://www.unipad.io" target="_blank" rel="noopener noreferrer" className="text-[10px] text-white/25 hover:text-accent transition-colors">{t('website')}</a>
        <span className="text-white/10">·</span>
        <a href={EXTERNAL_LINKS.discord} target="_blank" rel="noopener noreferrer" className="text-[10px] text-white/25 hover:text-[#5865F2] transition-colors">{t('discord')}</a>
        <span className="text-white/10">·</span>
        <a href={EXTERNAL_LINKS.github} target="_blank" rel="noopener noreferrer" className="text-[10px] text-white/25 hover:text-white/60 transition-colors">{t('github')}</a>
      </div>
    </div>
  );
}

/** Saved themes with apply, reset and delete; nothing when there is no theme to show. */
function SavedThemeList({
  themes,
  activeThemeId,
  onRequestDeleteTheme,
  onApplyTheme,
  onClearTheme,
}: {
  themes: StoredTheme[];
  activeThemeId?: string | null;
  onRequestDeleteTheme: (id: string) => void;
  onApplyTheme: (id: string) => void;
  onClearTheme: () => void;
}) {
  const t = useTranslations('play.main');
  const tCommon = useTranslations('play.common');
  if (themes.length === 0 && !activeThemeId) return null;
  return (
    <div className="mt-4 w-full space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <div className="text-[10px] text-white/30 uppercase tracking-wider">{t('themes')}</div>
        {activeThemeId && (
          <button
            className="text-[10px] text-white/30 hover:text-white/60 transition-colors"
            onClick={onClearTheme}
          >
            {tCommon('reset')}
          </button>
        )}
      </div>
      {themes.map((theme) => {
        const isActive = theme.id === activeThemeId;
        return (
          <div
            key={theme.id}
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 transition-colors ${
              isActive
                ? 'bg-accent/10 border-accent/30'
                : 'bg-white/[0.04] border-white/[0.06] hover:border-accent/15'
            }`}
          >
            {isActive && (
              <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
            )}
            <div className="flex-1 min-w-0">
              <div className="text-xs text-white/70 truncate">{theme.name || theme.id}</div>
              {theme.author && (
                <div className="text-[10px] text-white/30 truncate">{theme.author}</div>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {!isActive && (
                <button
                  className="px-2 py-0.5 text-[10px] text-accent/80 hover:text-accent bg-accent/10 hover:bg-accent/20 rounded transition-colors"
                  onClick={() => onApplyTheme(theme.id)}
                >
                  {tCommon('apply')}
                </button>
              )}
              <button
                className="p-1 text-white/30 hover:text-red-400 transition-colors"
                onClick={() => onRequestDeleteTheme(theme.id)}
                aria-label={t('deleteTheme')}
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StatBlock({ label, value, accent }: { label: string; value: string; accent?: 'green' | 'secondary' }) {
  const colorClass = accent === 'green'
    ? 'text-green-400/90'
    : accent === 'secondary'
      ? 'text-[var(--secondary)]'
      : 'text-accent';
  const glowStyle = accent === 'green'
    ? { boxShadow: 'inset 0 0 20px rgba(74,222,128,0.04)' }
    : accent === 'secondary'
      ? { boxShadow: 'inset 0 0 20px rgba(0,184,212,0.04)' }
      : { boxShadow: 'inset 0 0 20px rgba(255,143,0,0.04)' };

  return (
    <div
      className="bg-white/[0.03] border border-white/[0.06] rounded-xl px-3 py-3 text-center backdrop-blur-sm hover:border-white/[0.12] transition-colors"
      style={glowStyle}
    >
      <div className={`text-xl font-extrabold ${colorClass}`}>{value}</div>
      <div className="text-[10px] text-white/35 mt-0.5 font-medium">{label}</div>
    </div>
  );
}

function PackDetailPanel({
  pack,
  onPlay,
  onDelete,
  onToggleBookmark,
  onOpenMenu,
}: {
  pack: StoredUniPack;
  onPlay: () => void;
  onDelete: () => void;
  onToggleBookmark: () => void;
  /** Absent while the folders cannot be read: nothing in the menu would work. */
  onOpenMenu?: () => void;
}) {
  const t = useTranslations('play.main');
  const tFolders = useTranslations('play.folders');
  const tBadge = useTranslations('play.badge');
  const tCommon = useTranslations('play.common');
  const addedDate = new Date(pack.addedAt).toLocaleDateString();
  const lastOpened = new Date(pack.lastOpenedAt).toLocaleDateString();
  const openCount = pack.openCount ?? 0;

  return (
    <div className="w-full shrink-0 rounded-2xl bg-white/[0.03] backdrop-blur-md border border-white/[0.08] flex flex-col items-center p-3 md:p-5 text-white overflow-hidden relative transition-all hover:shadow-[0_0_40px_-10px_rgba(255,143,0,0.1)]">
        {/* Ambient glow */}
        <div className="absolute top-[-50px] left-1/2 -translate-x-1/2 w-64 h-64 rounded-full opacity-10 blur-[80px] pointer-events-none"
          style={{ background: 'radial-gradient(circle, var(--accent), transparent)' }}
        />

        {/* Play button. Its label stays on one line. The icon-only delete button keeps a fixed
            width beside it; where large text leaves no room for both, it moves below, at the end. */}
        <div className="mb-3 w-full flex flex-wrap gap-2">
        <button
          className="relative flex-1 px-1.5 py-3 rounded-xl text-white font-bold text-sm whitespace-nowrap transition-all flex items-center justify-center gap-2 hover:scale-[1.02] active:scale-[0.98] group"
          style={{ background: 'var(--accent)' }}
          onClick={onPlay}
        >
          <span className="absolute -inset-[1px] rounded-xl bg-gradient-to-r from-accent via-secondary to-accent opacity-50 blur-sm -z-10 group-hover:opacity-70 transition-opacity" />
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
          {tCommon('play')}
        </button>
        <button
          className="ml-auto w-[56px] shrink-0 py-3 rounded-xl bg-white/[0.04] border border-white/[0.06] hover:bg-red-500/10 hover:border-red-500/20 text-white/25 hover:text-red-400 transition-all flex items-center justify-center"
          onClick={onDelete}
          aria-label={t('deleteUniPack')}
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
        </button>
        </div>

        {/* Pack menu and bookmark toggle */}
        <div className="w-full flex items-center justify-end mb-1">
          {onOpenMenu && (
            <button
              className="-my-1.5 -ml-2 mr-auto w-11 h-11 inline-flex items-center justify-center rounded-lg text-[#A6B4C9] hover:text-white hover:bg-white/[0.08] transition-colors"
              onClick={onOpenMenu}
              aria-label={tFolders('packMenu')}
              title={tFolders('packMenu')}
            >
              <Ellipsis aria-hidden className="w-5 h-5" />
            </button>
          )}
          <button
            className="p-1.5 rounded-lg hover:bg-white/[0.08] transition-colors"
            onClick={onToggleBookmark}
            aria-label={pack.bookmark ? 'Remove bookmark' : 'Add bookmark'}
          >
            <svg className="w-5 h-5" fill={pack.bookmark ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}
              style={{ color: pack.bookmark ? 'var(--accent)' : 'rgba(255,255,255,0.25)' }}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0111.186 0z" />
            </svg>
          </button>
        </div>

        {/* Title area with marquee for long text */}
        <MarqueeText className="text-lg font-extrabold text-white text-center leading-tight tracking-tight">
          {packDisplayTitle(pack)}
        </MarqueeText>
        <MarqueeText className="text-xs text-white/45 mt-1 text-center">
          {pack.producerName}
        </MarqueeText>

        {/* Badges */}
        {(pack.keyLedExist || pack.autoPlayExist) && (
          <div className="flex gap-2 mt-3">
            {pack.keyLedExist && (
              <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-green-500/10 border border-green-500/15">
                <span className="w-1.5 h-1.5 rounded-full bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.5)]" />
                <span className="text-[10px] font-semibold text-green-400/90">{tBadge('led')}</span>
              </span>
            )}
            {pack.autoPlayExist && (
              <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--secondary)]/10 border border-[var(--secondary)]/15">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--secondary)] shadow-[0_0_6px_rgba(0,184,212,0.5)]" />
                <span className="text-[10px] font-semibold text-[var(--secondary)]">{tBadge('autoPlay')}</span>
              </span>
            )}
          </div>
        )}

        {/* Stats - 2×2 grid matching Android */}
        <div className="mt-4 w-full grid grid-cols-2 gap-2">
          <PropertyBlock label={t('propPadSize')} value={`${pack.buttonX} × ${pack.buttonY}`} />
          <PropertyBlock label={pack.chain === 1 ? t('propChain') : t('propChains')} value={pack.chain.toString()} />
          <PropertyBlock label={t('propSounds')} value={(pack.soundCount ?? 0).toString()} />
          <PropertyBlock label={t('propLeds')} value={(pack.ledCount ?? 0).toString()} />
        </div>

        {/* Play count & dates */}
        <div className="mt-3 flex items-center justify-center gap-3 text-[10px] text-white/30">
          <span className="flex items-center gap-1">
            <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
            {openCount}
          </span>
          <span className="text-white/10">·</span>
          <span>{addedDate}</span>
          <span className="text-white/10">·</span>
          <span>{lastOpened}</span>
        </div>

        {/* Links */}
        <div className="mt-3 flex items-center justify-center gap-2">
          <a
            href={`https://www.youtube.com/results?search_query=UniPad+${encodeURIComponent(pack.title)}+${encodeURIComponent(pack.producerName)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="p-2 rounded-lg bg-white/[0.04] hover:bg-red-500/10 text-white/30 hover:text-red-400 transition-colors"
            aria-label={t('searchOnYouTube')}
          >
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
              <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
            </svg>
          </a>
        </div>

        {/* Store code */}
        {pack.storeCode && (
          <div className="mt-2 text-[10px] text-white/30 text-center">
            <span className="text-white/20">{t('code')}</span>{' '}
            <span className="text-accent/60 font-mono">{pack.storeCode}</span>
          </div>
        )}

    </div>
  );
}

function PropertyBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white/[0.03] border border-white/[0.06] rounded-xl px-3 py-2.5 text-center backdrop-blur-sm"
      style={{ boxShadow: 'inset 0 0 15px rgba(255,143,0,0.02)' }}
    >
      <div className="text-sm font-bold text-white/85">{value}</div>
      <div className="text-[10px] text-white/35 mt-0.5">{label}</div>
    </div>
  );
}

function UnipackListItem({
  pack,
  folderName,
  isSelected,
  isTabStop,
  onClick,
  onDoubleClick,
  onPlay,
  index,
  reduceMotion,
}: {
  pack: StoredUniPack;
  /** Named after the producer in lists that mix folders. */
  folderName: string | null;
  isSelected: boolean;
  isTabStop: boolean;
  onClick: () => void;
  onDoubleClick: () => void;
  onPlay: () => void;
  index: number;
  reduceMotion: boolean;
}) {
  const t = useTranslations('play.main');
  const tBadge = useTranslations('play.badge');
  const tCommon = useTranslations('play.common');
  const folderLabelId = useId();

  return (
    <motion.div
      layout={!reduceMotion}
      initial={reduceMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.16, delay: reduceMotion ? 0 : Math.min(index * 0.01, 0.08) }}
      data-pack-id={pack.id}
      role="option"
      tabIndex={isTabStop ? 0 : -1}
      aria-label={packAccessibleName(pack) || undefined}
      aria-describedby={folderName ? folderLabelId : undefined}
      aria-selected={isSelected}
      className="flex min-h-[72px] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-xl overflow-hidden"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      {/* Flag area - slides out from left (Android-style). A pointer shortcut only: an option
          cannot hold controls, and Enter on the row plays the pack. */}
      <motion.div
        aria-hidden
        className="shrink-0 self-stretch flex items-start justify-center gap-1.5 rounded-l-xl overflow-hidden"
        style={{ background: 'var(--accent)' }}
        initial={false}
        animate={{
          width: isSelected ? 'auto' : 3,
          opacity: 1,
        }}
        transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 300, damping: 30 }}
        onClick={(e) => { e.stopPropagation(); if (isSelected) onPlay(); }}
      >
        {/* Keep the label measurable for collapse, but exclude hidden text from page search. */}
        <motion.span
          className="flex min-h-[72px] w-max min-w-[90px] shrink-0 items-center justify-center gap-1 text-white text-xs font-bold whitespace-nowrap"
          style={{ visibility: isSelected ? 'visible' : 'hidden' }}
          initial={{ opacity: 0 }}
          animate={{ opacity: isSelected ? 1 : 0 }}
          transition={isSelected ? { delay: 0.1 } : { duration: 0 }}
        >
          <svg className="w-4 h-4 ml-0.5" fill="currentColor" viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
          {tCommon('play')}
        </motion.span>
      </motion.div>

      {/* Content area */}
      <div className={`flex-1 flex items-center px-2 sm:px-4 py-1 min-w-0 transition-colors rounded-r-xl ${
        isSelected
          ? 'bg-accent/[0.08] border-y border-r border-accent/25'
          : 'bg-white/[0.02] border-y border-r border-transparent hover:bg-white/[0.04] hover:border-white/[0.08]'
      }`}
        style={isSelected ? { boxShadow: '0 0 25px -5px rgba(255,143,0,0.12)' } : undefined}
      >
        {/* Pad icon. Its label is a fixed 10px, so the box stays 40px with larger page text
            and leaves that width to the feature labels beside it. */}
        <div className={`w-[40px] h-[40px] rounded-lg shrink-0 flex items-center justify-center text-[10px] font-bold transition-colors ${
          isSelected ? 'bg-accent/15 text-accent' : 'bg-white/[0.04] text-white/20'
        }`}>
          {pack.buttonX}×{pack.buttonY}
        </div>

        <div className="flex-1 min-w-0 ml-2 sm:ml-3">
          <div className={`text-sm font-semibold truncate ${isSelected ? 'text-white' : 'text-white/85'}`}>{packDisplayTitle(pack)}</div>
          <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
            <span className={`text-xs truncate ${isSelected ? 'text-white/45' : 'text-white/35'}`}>{pack.producerName}</span>
            {folderName && <span className="text-xs truncate text-[#A6B4C9]" id={folderLabelId} data-pack-folder="">{pack.producerName && '· '}{folderName}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-x-1 sm:gap-x-2 gap-y-0.5 mt-0.5 whitespace-nowrap">
            <span className="shrink-0 text-[10px] text-white/25">{t('chainCountShort', { count: pack.chain })}</span>
            {pack.bookmark && (
              <svg className="w-3 h-3 shrink-0 text-accent/60" fill="currentColor" viewBox="0 0 24 24">
                <path d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0111.186 0z" />
              </svg>
            )}
            {pack.keyLedExist && (
              <span className="flex shrink-0 items-center gap-0.5">
                <span className="w-1 h-1 rounded-full bg-green-400/80 shadow-[0_0_4px_rgba(74,222,128,0.4)]" />
                <span className="text-[11px] font-medium text-green-400">{tBadge('led')}</span>
              </span>
            )}
            {pack.autoPlayExist && (
              <span className="flex shrink-0 items-center gap-0.5">
                <span className="w-1 h-1 rounded-full bg-[var(--secondary)] shadow-[0_0_4px_rgba(0,184,212,0.4)]" />
                <span className="text-[11px] font-medium text-[var(--secondary)]">{tBadge('autoPlay')}</span>
              </span>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}


function NoResults({ query, onClear }: { query: string; onClear: () => void }) {
  const t = useTranslations('play.main');

  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16">
      <svg className="w-10 h-10 text-white/15" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
      </svg>
      <p className="text-white/30 text-sm text-center">
        {t.rich('noResults', {
          query,
          q: (chunks) => <span className="text-accent/60">{chunks}</span>,
        })}
      </p>
      <button
        className="px-4 py-2.5 rounded-xl text-xs font-medium bg-white/[0.04] text-white/50 hover:bg-white/[0.08] border border-white/[0.06] hover:border-accent/15 transition-all"
        onClick={onClear}
      >
        {t('clearSearch')}
      </button>
    </div>
  );
}

function FirstPackScreen({ onGetPack, onImport, onImportTheme, children }: {
  onGetPack: () => void;
  onImport: () => void;
  onImportTheme: () => void;
  /** Below the actions: the saved themes, when there are any. */
  children?: React.ReactNode;
}) {
  const t = useTranslations('play.main');
  return (
    <div className="h-screen supports-[height:100dvh]:h-dvh flex flex-col bg-[var(--background)] text-white overflow-y-auto">
      <div className="shrink-0 flex justify-end px-4 pt-3 sm:px-6">
        <button
          className="min-h-11 px-3 rounded-lg text-sm text-[#A6B4C9] hover:text-white hover:bg-white/[0.06] transition-colors"
          onClick={onImportTheme}
        >
          {t('theme')}
        </button>
      </div>
      <main className="flex-1 flex flex-col items-center justify-center px-4 pb-4 sm:px-6 text-center">
        <LogoText alt={t('logoAlt')} width={160} height={40} className="h-[28px] w-auto mb-4" />
        <h1 className="text-xl font-bold leading-snug text-white [&:lang(ko)]:break-keep">{t('emptyTitle')}</h1>
        <button
          className="mt-5 min-h-12 px-7 rounded-lg inline-flex items-center gap-2 text-base font-bold text-[#1B1103] bg-[#FF8F00] hover:brightness-110 active:brightness-95 transition-[filter]"
          onClick={onGetPack}
        >
          <svg aria-hidden className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" />
          </svg>
          {t('getPack')}
        </button>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button
            className="min-h-11 px-4 rounded-lg inline-flex items-center gap-2 text-sm text-white bg-[#283446] hover:bg-[#414F66] transition-colors"
            onClick={onImport}
          >
            <svg aria-hidden className="w-4 h-4 shrink-0 text-[#A6B4C9]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
            {t('importFile')}
          </button>
          <a
            href={GET_STARTED_PATH}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-11 px-4 rounded-lg inline-flex items-center gap-2 text-sm text-white bg-[#283446] hover:bg-[#414F66] transition-colors"
          >
            <svg aria-hidden className="w-4 h-4 shrink-0 text-[#A6B4C9]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.5C10.5 5.5 8.5 5 6 5H4v13h2c2.5 0 4.5.5 6 1.5m0-13c1.5-1 3.5-1.5 6-1.5h2v13h-2c-2.5 0-4.5.5-6 1.5m0-13v13" />
            </svg>
            {t('gettingStartedGuide')}
          </a>
        </div>
        <div className="w-full max-w-xs text-left">{children}</div>
      </main>
    </div>
  );
}

function KeyHint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.06] text-white/40 text-[9px] font-mono leading-tight shadow-sm">{keys}</kbd>
      <span className="text-white/25">{label}</span>
    </span>
  );
}

function MarqueeText({ children, className }: { children: React.ReactNode; className?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [marqueeStyle, setMarqueeStyle] = useState<React.CSSProperties | undefined>(undefined);

  useEffect(() => {
    const check = () => {
      if (containerRef.current && textRef.current) {
        const overflow = textRef.current.scrollWidth - containerRef.current.clientWidth;
        if (overflow > 0) {
          setMarqueeStyle({
            animation: 'marquee-scroll 6s linear infinite alternate',
            ['--marquee-distance' as string]: `${-overflow}px`,
          });
        } else {
          setMarqueeStyle(undefined);
        }
      }
    };
    check();
    const observer = new ResizeObserver(check);
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [children]);

  return (
    <div ref={containerRef} className="w-full overflow-hidden">
      <span
        ref={textRef}
        className={`${className ?? ''} inline-block whitespace-nowrap`}
        style={marqueeStyle}
      >
        {children}
      </span>
    </div>
  );
}

export function ConfirmDialog({
  message,
  onConfirm,
  onCancel,
  label,
  confirmText,
  tone = 'danger',
  detail,
}: {
  message: string;
  /** A short line in small type under `message`, such as who made the thing it names. */
  detail?: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Accessible name. Defaults to the translated deletion wording this started as. */
  label?: string;
  confirmText?: string;
  /** `danger` is red, `primary` is the ordinary accent. */
  tone?: 'danger' | 'primary';
}) {
  const t = useTranslations('play.main');
  const tCommon = useTranslations('play.common');
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const layerRef = useRef<HTMLDivElement>(null);
  useModalKeyboard({
    dialogRef, layerRef, initialFocusRef: confirmRef, uncoveredFocusRef: cancelRef, onEscape: onCancel,
    onEnter: (event, inside) => {
      // Native button activation stays intact, so Enter on Cancel still cancels.
      if (inside && targetHandlesOwnKeys(event)) return;
      event.preventDefault();
      onConfirm();
    },
  });

  return (
    <motion.div
      ref={layerRef}
      className="fixed inset-0 z-[80] flex items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
    >
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onCancel} />
      <motion.div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={label ?? t('confirmDeletionAriaLabel')}
        className="relative bg-[var(--card)] border border-white/[0.08] rounded-2xl p-6 max-w-sm w-full mx-4 shadow-[0_0_40px_rgba(0,0,0,0.4)]"
        initial={{ scale: 0.95, y: 8 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.95, y: 8 }}
        transition={{ type: 'spring', stiffness: 350, damping: 30 }}
      >
        <p className={`text-sm text-white/90 leading-relaxed ${detail ? 'mb-1' : 'mb-5'}`}>{message}</p>
        {detail && <p className="text-xs text-white/50 mb-5 break-words">{detail}</p>}
        <div className="flex justify-end gap-2">
          <button
            ref={cancelRef}
            className="px-4 py-2.5 rounded-xl text-xs text-white/60 bg-white/[0.06] hover:bg-white/10 transition-colors"
            onClick={onCancel}
          >
            {tCommon('cancel')}
          </button>
          <button
            ref={confirmRef}
            className={
              tone === 'danger'
                ? 'px-4 py-2.5 rounded-xl text-xs text-red-300 bg-red-500/15 hover:bg-red-500/25 transition-colors'
                : 'px-4 py-2.5 rounded-xl text-xs text-sky-200 bg-sky-500/15 hover:bg-sky-500/25 transition-colors'
            }
            onClick={onConfirm}
          >
            {confirmText ?? tCommon('delete')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
