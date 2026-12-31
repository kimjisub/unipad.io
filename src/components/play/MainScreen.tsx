'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowDown, ArrowDownWideNarrow, ArrowUp, AudioLines, Bookmark, CirclePlay, Ellipsis, FolderOpen, ListMusic, Play, Search,
  Settings, ShoppingBasket, Trash2, X,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { LogoText } from '@/components/LogoText';
import type { StoredUniPack, StoredTheme } from '@/lib/unipack';
import { packAccessibleName, packDisplayTitle, packIdentifyingTitle } from '@/lib/unipack/packTitle';
import { folderOf } from '@/lib/unipack/packFolders';
import { getSetting, setSetting } from '@/lib/unipack/storage';
import { GET_STARTED_PATH } from '@/lib/constants';
import { useWindowKeyDown } from '@/hooks/useWindowKeyDown';
import { useModalKeyboard } from '@/hooks/useModalKeyboard';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { listboxTargetIndex, targetHandlesOwnKeys } from './listboxNavigation';
import { isSearchShortcut, isTextEntryTarget } from './keyboardShortcuts';
import { PackCover, storeCover } from './PackCover';
import { FULL_SCREEN_HEIGHT } from './screenHeight';
import { EmptyFolder, FolderHeader, FolderOverview, FoldersButton, PackPicker, SelectionBar } from './FolderViews';
import { useFolderActions, type FolderNotice } from './useFolderActions';
import type { LibraryView, PackFoldersController } from './usePackFolders';
import { SettingsScreen, settingsReopen, type PlayerSettings } from './SettingsScreen';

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
  /** The store is open over this screen; on wide screens it leaves the pack column in view. */
  storeOpen?: boolean;
  /** The store pack being downloaded, shown at the top of the pack column on wide screens. */
  storeDownload?: { code: string; title: string; progress: number } | null;
  storeCount?: number;
  hasStoreUpdate?: boolean;
  onImport: () => void;
  onImportTheme: () => void;
  onDeletePack: (id: string) => void;
  onDeleteTheme: (id: string) => void;
  onApplyTheme: (id: string) => void;
  onClearTheme: () => void;
  onToggleBookmark: (id: string) => void;
  settings: PlayerSettings;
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
  storeOpen = false,
  storeDownload = null,
  storeCount = 0,
  hasStoreUpdate = false,
  onImport,
  onImportTheme,
  onDeletePack,
  onDeleteTheme,
  onApplyTheme,
  onClearTheme,
  onToggleBookmark,
  settings,
}: MainScreenProps) {
  const t = useTranslations('play.main');
  const tSettings = useTranslations('play.settings');
  const tFolders = useTranslations('play.folders');
  const reduceMotion = useReducedMotion();
  // Tailwind's `lg`. Only the place of three buttons depends on it, so Tab follows what is on screen.
  const wide = useMediaQuery('(min-width: 1024px)');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const packListRef = useRef<HTMLDivElement | null>(null);
  const detailsPanelRef = useRef<HTMLDivElement | null>(null);
  const [pendingDeletion, setPendingDeletion] = useState<PendingDeletion | null>(null);
  const deleteConfirmationOpen = pendingDeletion !== null;
  const settingsButtonRef = useRef<HTMLButtonElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(settingsReopen);
  // Leaving for a pack or the store keeps focus there; every other way out returns it to the button.
  const settingsReturnFocusRef = useRef(false);
  const closeSettings = () => {
    settingsReturnFocusRef.current = true;
    setSettingsOpen(false);
  };
  useLayoutEffect(() => {
    if (!settingsOpen && settingsReturnFocusRef.current) settingsButtonRef.current?.focus({ preventScroll: true });
    settingsReturnFocusRef.current = false;
  }, [settingsOpen]);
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

  // Checking packs needs the main area for their covers.
  if (selection && settingsOpen) setSettingsOpen(false);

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
  }, [selectedPack?.id, settingsOpen]);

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
    setSettingsOpen(false);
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
    // A key already spent, on the search box or a dialog, does not leave the settings too.
    if (event.key === 'Escape' && settingsOpen && !event.defaultPrevented) {
      closeSettings();
      return;
    }
    // Narrow settings cover the search box and the list.
    if (settingsOpen && !wide) return;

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

    if (settingsOpen || isTextInput || !sortReady || filteredAndSortedPacks.length === 0) return;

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
      else selectPackRow(focusedId, false);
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
    setSelectedId((prev) => (prev === id && !settingsOpen ? null : id));
    setSettingsOpen(false);
  }, [settingsOpen]);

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
        className="flex flex-col gap-0.5"
        onKeyDown={handlePackListKeyDown}
      >
        {filteredAndSortedPacks.map((pack, index) => (
          <UnipackListItem
            key={pack.id}
            pack={pack}
            folderName={folderLabel(pack.id)}
            isSelected={pack.id === selectedId && !settingsOpen}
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

  const storeButton = (
    <button
      className={wide
        ? `${TAB} transition-colors ${
          storeOpen ? 'bg-control text-white' : QUIET_TAB
        }`
        : 'btn relative min-h-[44px] px-3'}
      disabled={Boolean(selection)}
      onClick={() => { setSettingsOpen(false); onOpenStore(); }}
    >
      <ShoppingBasket aria-hidden className="h-[18px] w-[18px] shrink-0" />
      <span className={TOOLBAR_LABEL}>{t('store')}</span>
      {storeCount > 0 && <span className="text-xs font-medium tabular-nums text-muted-foreground">{storeCount}</span>}
      {hasStoreUpdate && (
        reduceMotion ? (
          <span className={STORE_UPDATE_DOT} />
        ) : (
          <motion.span
            className={STORE_UPDATE_DOT}
            animate={{ scale: [1, 1.25, 1], opacity: [0.75, 1, 0.75] }}
            transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
          />
        )
      )}
    </button>
  );
  const myPacksLabel = (
    <>
      <ListMusic aria-hidden className="h-[18px] w-[18px] shrink-0" />
      {t('myPacks')}
    </>
  );
  const settingsButton = (
    <button
      ref={settingsButtonRef}
      className={`${TOOLBAR_ICON_BUTTON} ${settingsOpen ? 'bg-control text-secondary' : ''}`}
      onClick={() => (settingsOpen ? closeSettings() : setSettingsOpen(true))}
      aria-label={tSettings('title')}
      aria-expanded={settingsOpen}
      title={tSettings('title')}
    >
      <Settings aria-hidden className="h-[22px] w-[22px]" />
    </button>
  );
  const importButton = (
    <button className="btn relative min-h-[44px]" onClick={onImport}>
      <FolderOpen aria-hidden className="h-[18px] w-[18px] shrink-0" />
      {/* The folder replaces the drawn plus; the button's name keeps it. */}
      <span className="sr-only">+ </span>
      <span className={TOOLBAR_LABEL}>{t('import')}</span>
    </button>
  );

  // Nothing may reach past this screen's edges: that gives it scroll room, and Firefox then shifts the
  // whole screen up when it brings a selected row into view, leaving the top cut off for good.
  return (
    <>
    <div inert={settings.launchpadOpen} className={`library-screen ${FULL_SCREEN_HEIGHT} relative flex flex-col overflow-hidden bg-background text-white md:flex-row`}>
      {/* Its minimum height, the toolbar and one row, is what the details below it can never take on a phone. */}
      <div ref={listPanelRef} className={`${settingsOpen ? 'hidden lg:flex' : 'flex'} min-w-0 grow basis-0 flex-col p-2 md:min-h-0 lg:w-[356px] lg:flex-none lg:bg-rail lg:px-3 lg:pb-4 lg:pt-5 min-[1800px]:w-[384px]`}>
        {wide && (
          <>
            <LogoText alt={t('logoAlt')} width={104} height={26} className="mb-5 ml-2 h-[26px] w-auto shrink-0 self-start" />
            <div className="mb-3 flex shrink-0 flex-wrap gap-1">
              {settingsOpen ? (
                <button className={`${TAB} transition-colors ${QUIET_TAB}`} onClick={closeSettings}>{myPacksLabel}</button>
              ) : (
                <span
                  aria-current={storeOpen ? undefined : 'page'}
                  className={`${TAB} ${
                    storeOpen ? 'text-muted-foreground' : 'bg-control text-white'
                  }`}
                >
                  {myPacksLabel}
                </span>
              )}
              {storeButton}
            </div>
          </>
        )}

        <div className="library-roomy shrink-0">{folderHeader(openFolders)}</div>
        {/* The buttons take their own row when they would leave the search box too narrow. */}
        <div className="relative mb-2 flex shrink-0 flex-wrap items-center gap-1">
          <div className={`flex min-w-0 flex-[1_1_11.25rem] items-center gap-[4px] ${openFolders ? 'library-search' : ''}`}>
          {openFolders && <div className="library-tight shrink-0"><FoldersButton onClick={openFolders} /></div>}
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-muted-foreground" />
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
              className="min-h-[44px] w-full rounded-full bg-surface pl-10 pr-4 text-sm text-white outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:bg-background"
            />
          </div>
          </div>
          {!overview && <>
          <button
            className={TOOLBAR_ICON_BUTTON}
            onClick={() => setShowSortMenu(!showSortMenu)}
            aria-label={sortLabels[sortMethod]}
            aria-expanded={showSortMenu}
            title={sortLabels[sortMethod]}
          >
            <ArrowDownWideNarrow aria-hidden className="h-[20px] w-[20px]" />
          </button>
          {showSortMenu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowSortMenu(false)} />
              <div className="absolute right-0 top-full z-50 mt-1 w-max min-w-[10rem] max-w-full rounded-[20px] bg-surface-high p-1.5">
                {(['title', 'producer', 'date'] as SortMethod[]).map((m) => (
                  <button
                    key={m}
                    className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-3 text-left text-sm transition-colors hover:bg-control-hover ${
                      sortMethod === m ? 'text-white' : 'text-muted-foreground'
                    }`}
                    onClick={() => { changeSort(m, m !== 'date'); setShowSortMenu(false); }}
                  >
                    {sortLabels[m]}
                    {sortMethod === m && <span className="h-2 w-2 rounded-full bg-secondary" />}
                  </button>
                ))}
              </div>
            </>
          )}
          <button
            className={TOOLBAR_ICON_BUTTON}
            onClick={() => changeSort(sortMethod, !sortAsc)}
            aria-label={sortAsc ? t('sortAscending') : t('sortDescending')}
            title={sortAsc ? t('sortAscending') : t('sortDescending')}
          >
            {sortAsc ? <ArrowUp aria-hidden className="h-[20px] w-[20px]" /> : <ArrowDown aria-hidden className="h-[20px] w-[20px]" />}
          </button>
          </>}
          {!wide && !selection && (
            <div className="ml-auto flex flex-wrap items-center gap-1">
              {settingsButton}
              {storeButton}
              {importButton}
            </div>
          )}
        </div>

        {wide && storeDownload && <DownloadRow download={storeDownload} />}

        {/* While a notice covers the bottom, the last row can be scrolled clear of it. */}
        <div ref={listScrollRef} className={`min-h-[56px] grow basis-0 overflow-y-auto overflow-x-hidden rounded-xl md:min-h-0 ${shortcutHintsHidden && !selection ? 'md:max-lg:pb-14' : ''}`}>
          {/* All packs needs no title there; any other list says at its top what it shows. */}
          {(view !== 'all' || folders.status === 'failed') && <div className="library-tight">{folderHeader()}</div>}
          {packList()}
        </div>

        {selection && (
          <SelectionBar count={selection.packs.size} onCancel={folderActions.cancelSelection} onMove={folderActions.moveSelection} />
        )}

        {wide && !selection && (
          <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-1">
            {importButton}
            {settingsButton}
          </div>
        )}
      </div>

      {settingsOpen ? (
        <SettingsScreen
          {...settings}
          themes={savedThemes}
          activeThemeId={activeThemeId}
          guidePackId={tabStopId ?? savedPacks[0].id}
          onClose={closeSettings}
          onImportTheme={onImportTheme}
          onApplyTheme={onApplyTheme}
          onClearTheme={onClearTheme}
          onRequestDeleteTheme={handleDeleteTheme}
        />
      ) : (
        <div className={`m-2 mt-0 ${selection ? 'hidden lg:flex' : 'flex'} max-h-[55%] min-h-0 flex-col md:mt-2 md:max-h-none md:w-[34%] md:min-w-[280px] md:max-w-[340px] md:shrink-0 lg:m-0 lg:w-auto lg:min-w-0 lg:max-w-none lg:flex-1`}>
          <div
            ref={detailsPanelRef}
            className="min-h-0 overflow-y-auto overflow-x-hidden rounded-[20px] bg-surface md:grow lg:rounded-none lg:bg-transparent"
          >
            {selectedPack && !selection ? (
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
                shownPacks={!sortReady ? [] : overview ? savedPacks : filteredAndSortedPacks}
                checked={selection?.packs}
                onSelect={(id) => {
                  if (selection) { folderActions.toggle(id); return; }
                  if (overview) navigate('all');
                  selectPackRow(id, false);
                }}
              />
            )}
          </div>
          <div
            style={{ visibility: shortcutHintsHidden || selection || overview ? 'hidden' : undefined }}
            className="hidden min-h-8 shrink-0 items-center justify-center gap-5 px-4 text-xs text-muted-foreground lg:flex"
          >
            <KeyHint keys="↑↓" label={t('keyHintSelect')} />
            <KeyHint keys="Enter" label={t('keyHintPlay')} />
            <KeyHint keys="Del" label={t('keyHintDelete')} />
            <KeyHint keys="/" label={t('keyHintSearch')} />
          </div>
        </div>
      )}

    </div>
    {/* Outside the screen, whose container would keep them under the dialogs of the page. */}
    {deletionDialog}
    {folderActions.dialogs}
    </>
  );
}

// Sized in px: larger page text grows the words, and these must still share a phone's width with them.
const TOOLBAR_ICON_BUTTON = 'icon-btn h-[44px] w-[44px]';
// Where the whole toolbar fits one row beside the details, the pictures stand alone.
const TOOLBAR_LABEL = 'sm:max-lg:sr-only';
const TAB = 'disabled:opacity-40 flex min-h-11 flex-[1_1_8rem] items-center justify-center gap-2 whitespace-nowrap rounded-full px-3 text-sm font-semibold';
const QUIET_TAB = 'text-muted-foreground hover:bg-surface hover:text-white';
const STORE_UPDATE_DOT = 'h-2 w-2 shrink-0 rounded-full bg-secondary';

/** A small board on a dark tile, as list rows and the narrow details show a pack. */
function CoverTile({ pack, className }: { pack: StoredUniPack; className: string }) {
  return (
    <span className={`block shrink-0 bg-well ${className}`}>
      <PackCover cover={packCover(pack)} rows={pack.buttonX} columns={pack.buttonY} className="h-full w-full" />
    </span>
  );
}

const packCover = (pack: StoredUniPack) => pack.cover ?? storeCover(pack.storeCode);

/** The store pack on its way in. The store announces the download itself, so this copy is only drawn. */
function DownloadRow({ download }: { download: { code: string; title: string; progress: number } }) {
  const t = useTranslations('play.main');
  const percent = Math.round(download.progress);
  return (
    <div aria-hidden className="mb-0.5 flex min-h-[56px] shrink-0 items-center gap-2.5 px-2 py-1">
      <span className="block h-[40px] w-[40px] shrink-0 rounded-lg bg-well p-1">
        <PackCover cover={storeCover(download.code)} className="h-full w-full" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-base font-medium leading-snug">{download.title}</div>
        <div className="text-xs tabular-nums text-muted-foreground">{t('downloadingPercent', { percent })}</div>
      </div>
      <svg className="mx-2 h-6 w-6 shrink-0 -rotate-90" viewBox="0 0 24 24" fill="none" strokeWidth={3}>
        <circle cx="12" cy="12" r="10" className="stroke-control" />
        <circle cx="12" cy="12" r="10" pathLength={100} strokeDasharray={`${percent} 100`} className="stroke-secondary" />
      </svg>
    </div>
  );
}

function TotalPanel({
  packs,
  shownPacks,
  checked,
  onSelect,
}: {
  packs: StoredUniPack[];
  /** The packs as the list shows them, searched and sorted. */
  shownPacks: StoredUniPack[];
  /** The packs checked so far, while several are being chosen. */
  checked?: ReadonlyMap<string, unknown>;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('play.main');
  const tBadge = useTranslations('play.badge');
  const ledCount = packs.filter((p) => p.keyLedExist).length;
  const apCount = packs.filter((p) => p.autoPlayExist).length;
  const totalPlays = packs.reduce((sum, p) => sum + (p.openCount ?? 0), 0);

  return (
    <div className="flex min-h-full lg:gap-8 lg:p-8 xl:gap-12 xl:px-10">
      {/* A pointer shortcut only, without names: the list beside it holds the same packs as controls. */}
      <div aria-hidden className="hidden min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] content-start gap-5 lg:grid">
        {shownPacks.map((pack) => (
          <div key={pack.id} className={`cursor-pointer rounded-2xl transition-colors hover:bg-control ${checked?.has(pack.id) ? 'outline outline-2 outline-offset-[3px] outline-secondary' : ''}`} onClick={() => onSelect(pack.id)}>
            <CoverTile pack={pack} className="aspect-square rounded-2xl p-3.5 hover:bg-transparent" />
          </div>
        ))}
      </div>

      <div className="flex min-w-0 flex-1 flex-col p-4 lg:w-[280px] lg:flex-none lg:p-0">
      <div className={`${FACT_GRID}`}>
        <Fact label={t('statUniPacks')} value={packs.length.toString()} />
        <Fact label={t('statTotalPlays')} value={totalPlays.toString()} />
        <Fact label={tBadge('led')} value={ledCount.toString()} />
        <Fact label={tBadge('autoPlay')} value={apCount.toString()} />
      </div>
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
    <div className="mt-5 w-full lg:mt-8">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <div className="text-sm font-semibold text-white">{t('themes')}</div>
        {activeThemeId && (
          <button className="btn" onClick={onClearTheme}>
            {tCommon('reset')}
          </button>
        )}
      </div>
      {themes.map((theme) => {
        const isActive = theme.id === activeThemeId;
        return (
          <div key={theme.id} className="flex min-h-[56px] items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                {isActive && <span className="h-2 w-2 shrink-0 rounded-full bg-secondary" />}
                <span className="truncate text-sm text-white">{theme.name || theme.id}</span>
              </div>
              {theme.author && (
                <div className="truncate text-xs text-muted-foreground">{theme.author}</div>
              )}
            </div>
            {!isActive && (
              <button className="btn" onClick={() => onApplyTheme(theme.id)}>
                {tCommon('apply')}
              </button>
            )}
            <button className="icon-btn" onClick={() => onRequestDeleteTheme(theme.id)} aria-label={t('deleteTheme')}>
              <X aria-hidden className="h-[20px] w-[20px]" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// As many columns as the text size allows: four across a phone, two in the side column.
const FACT_GRID = 'grid grid-cols-[repeat(auto-fit,minmax(3.5rem,1fr))] gap-x-3 gap-y-3 md:grid-cols-2 md:gap-y-5';

/** One read-only fact: a quiet label over its value. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col-reverse justify-end">
      <div className="text-base font-semibold tabular-nums text-white">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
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
    <div className="flex min-h-full lg:items-center lg:justify-center lg:gap-8 lg:px-8 lg:pt-8 xl:gap-12 xl:px-10 min-[1800px]:gap-20">
      {/* A pointer shortcut only; the Play button beside it is the control. The board gives up width first. */}
      <div
        aria-hidden
        className={`hidden aspect-square min-w-0 cursor-pointer lg:block ${BOARD_WIDTH}`}
        onClick={onPlay}
      >
        <PackCover board cover={packCover(pack)} rows={pack.buttonX} columns={pack.buttonY} className="h-full w-full" />
      </div>

      <div className="flex min-w-0 flex-1 flex-col px-4 pt-4 lg:w-[280px] lg:flex-none lg:p-0 min-[1800px]:w-[360px]">
        <div className="relative flex flex-wrap items-center gap-3">
          <CoverTile pack={pack} className="h-[64px] w-[64px] rounded-xl p-1.5 lg:hidden" />
          <div className="min-w-0 flex-[1_1_8rem]">
            <h2 className="text-balance text-xl font-bold leading-snug tracking-tight [overflow-wrap:anywhere] [&:lang(ko)]:break-keep lg:text-[2rem] lg:leading-tight">
              {packDisplayTitle(pack)}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere] lg:mt-2 lg:min-h-6 lg:pr-12 lg:text-base">{pack.producerName}</p>
          </div>
          {onOpenMenu && (
            <button className={`${TOOLBAR_ICON_BUTTON} self-start lg:absolute lg:-bottom-2.5 lg:right-0`} onClick={onOpenMenu} aria-label={tFolders('packMenu')} title={tFolders('packMenu')}>
              <Ellipsis aria-hidden className="h-[22px] w-[22px]" />
            </button>
          )}
        </div>

        {/* On narrow screens the actions stay at the panel's bottom edge while the facts scroll behind them. */}
        <div className="sticky bottom-0 order-last mt-auto flex flex-wrap items-center gap-1 bg-surface py-3 lg:static lg:order-none lg:my-8 lg:bg-transparent lg:py-0">
          <button className="btn btn-primary order-last min-h-[52px] flex-1 gap-[6px] px-[12px] lg:order-none lg:gap-2 lg:mr-1 lg:flex-none lg:pl-5 lg:pr-6" onClick={onPlay}>
            <Play aria-hidden className="h-[20px] w-[20px] shrink-0" fill="currentColor" />
            {tCommon('play')}
          </button>
          <button
            className={TOOLBAR_ICON_BUTTON}
            onClick={onToggleBookmark}
            aria-label={pack.bookmark ? 'Remove bookmark' : 'Add bookmark'}
          >
            <Bookmark aria-hidden className={`h-[22px] w-[22px] ${pack.bookmark ? 'text-secondary' : ''}`} fill={pack.bookmark ? 'currentColor' : 'none'} />
          </button>
          <a
            href={`https://www.youtube.com/results?search_query=UniPad+${encodeURIComponent(pack.title)}+${encodeURIComponent(pack.producerName)}`}
            target="_blank"
            rel="noopener noreferrer"
            className={TOOLBAR_ICON_BUTTON}
            aria-label={t('searchOnYouTube')}
          >
            <svg aria-hidden className="h-[22px] w-[22px]" fill="currentColor" viewBox="0 0 24 24">
              <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
            </svg>
          </a>
          <button className={TOOLBAR_ICON_BUTTON} onClick={onDelete} aria-label={t('deleteUniPack')}>
            <Trash2 aria-hidden className="h-[22px] w-[22px]" />
          </button>
        </div>

        <div className={`mt-4 lg:mt-0 lg:border-t lg:border-surface-high lg:pt-7 ${FACT_GRID}`}>
          <Fact label={t('propPadSize')} value={`${pack.buttonX} × ${pack.buttonY}`} />
          <Fact label={pack.chain === 1 ? t('propChain') : t('propChains')} value={pack.chain.toString()} />
          <Fact label={t('propSounds')} value={(pack.soundCount ?? 0).toString()} />
          <Fact label={t('propLeds')} value={(pack.ledCount ?? 0).toString()} />
        </div>

        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground md:mt-6 lg:mt-7">
          {pack.autoPlayExist && <span>{tBadge('autoPlay')}</span>}
          <span className="inline-flex items-center gap-1 tabular-nums">
            <Play aria-hidden className="h-3 w-3" fill="currentColor" />
            {openCount}
          </span>
          <span>{t('addedOn', { date: addedDate })}</span>
          <span>{t('lastOpenedOn', { date: lastOpened })}</span>
          {pack.storeCode && <span>{t('code')} <span className="font-mono">{pack.storeCode}</span></span>}
        </div>
      </div>
    </div>
  );
}

// The board fills the screen's height less its margins, unless the info beside it needs the width:
// 100vw less the pack column, the margins, the gap and the info column.
const BOARD_WIDTH = 'library-board '
  + 'lg:w-[min(calc(var(--screen)-64px),calc(100vw-732px))] xl:w-[min(calc(var(--screen)-64px),calc(100vw-764px))] '
  + 'min-[1800px]:w-[min(calc(var(--screen)-96px),calc(100vw-904px))]';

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
  const tBadge = useTranslations('play.badge');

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
      className={`flex min-h-[56px] cursor-pointer gap-2.5 rounded-xl pl-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
        isSelected ? 'bg-surface-high' : 'hover:bg-surface'
      }`}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <CoverTile pack={pack} className="my-2 h-[40px] w-[40px] rounded-lg p-1" />

      <div className="min-w-0 flex-1 self-center py-1">
        <div className="truncate text-base font-medium leading-snug">{packDisplayTitle(pack)}</div>
        {/* The producer gives way; what the pack can do always reads whole. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground lg:flex-nowrap">
          <span className="min-w-0 max-w-full flex-[0_1_auto] truncate">{pack.producerName}</span>
          {folderName && <span className="min-w-0 max-w-full flex-[0_1_auto] truncate" id={folderLabelId} data-pack-folder="">{pack.producerName && '· '}{folderName}</span>}
          <span className="flex shrink-0 flex-wrap items-center gap-x-2 whitespace-nowrap">
            {pack.keyLedExist && <span>{tBadge('led')}</span>}
            {pack.autoPlayExist && <span>{tBadge('autoPlay')}</span>}
            {pack.bookmark && <Bookmark aria-hidden className="h-3 w-3 shrink-0 text-secondary" fill="currentColor" />}
          </span>
        </div>
      </div>

      {/* A pointer shortcut only: an option cannot hold controls, and Enter on the row plays the pack. */}
      <span
        aria-hidden
        className={`flex h-[56px] w-[44px] shrink-0 items-center justify-center ${
          isSelected ? 'text-secondary' : 'text-muted-foreground hover:text-white'
        }`}
        onClick={(e) => { e.stopPropagation(); onPlay(); }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {isSelected ? <AudioLines className="h-[22px] w-[22px]" /> : <CirclePlay className="h-[22px] w-[22px]" />}
      </span>
    </motion.div>
  );
}

function NoResults({ query, onClear }: { query: string; onClear: () => void }) {
  const t = useTranslations('play.main');

  return (
    <div className="flex flex-col items-center gap-4 px-4 py-12">
      <p className="max-w-full text-center text-sm text-muted-foreground [overflow-wrap:anywhere]">
        {t.rich('noResults', {
          query,
          q: (chunks) => <span className="text-white">{chunks}</span>,
        })}
      </p>
      <button className="btn" onClick={onClear}>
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
  // Padding in px and labels that wrap: large text must not push a button off a narrow screen.
  return (
    <div className="h-screen supports-[height:100dvh]:h-dvh flex flex-col bg-[var(--background)] text-white overflow-y-auto">
      <div className="shrink-0 flex justify-end px-4 pt-3 sm:px-6">
        <button
          className="btn bg-transparent text-muted-foreground hover:text-white"
          onClick={onImportTheme}
        >
          {t('theme')}
        </button>
      </div>
      <main className="flex-1 flex flex-col items-center justify-center px-4 pb-4 sm:px-6 text-center">
        <LogoText alt={t('logoAlt')} width={160} height={40} className="h-[28px] w-auto mb-4" />
        <h1 className="text-xl font-bold leading-snug text-white [&:lang(ko)]:break-keep">{t('emptyTitle')}</h1>
        <button
          className="btn btn-primary mt-5 max-w-full whitespace-normal px-[24px] min-h-[max(48px,3rem)]"
          onClick={onGetPack}
        >
          <svg aria-hidden className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" />
          </svg>
          {t('getPack')}
        </button>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button
            className="btn max-w-full whitespace-normal px-[16px]"
            onClick={onImport}
          >
            <svg aria-hidden className="w-4 h-4 shrink-0 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
            {t('importFile')}
          </button>
          <a
            href={GET_STARTED_PATH}
            target="_blank"
            rel="noopener noreferrer"
            className="btn max-w-full whitespace-normal px-[16px]"
          >
            <svg aria-hidden className="w-4 h-4 shrink-0 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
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
      <kbd className="font-sans font-semibold">{keys}</kbd>
      <span>{label}</span>
    </span>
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
  /** `danger` is red text, `primary` is the screen's one orange action. */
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
      <div className="absolute inset-0 bg-black/60" onClick={onCancel} />
      <motion.div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={label ?? t('confirmDeletionAriaLabel')}
        className="relative mx-4 w-full max-w-sm rounded-[20px] bg-surface p-6"
        initial={{ scale: 0.95, y: 8 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.95, y: 8 }}
        transition={{ type: 'spring', stiffness: 350, damping: 30 }}
      >
        <p className={`text-base leading-normal text-white ${detail ? 'mb-1' : 'mb-5'}`}>{message}</p>
        {detail && <p className="mb-5 break-words text-xs text-muted-foreground">{detail}</p>}
        <div className="flex justify-end gap-2">
          <button
            ref={cancelRef}
            className="btn"
            onClick={onCancel}
          >
            {tCommon('cancel')}
          </button>
          <button
            ref={confirmRef}
            className={tone === 'danger' ? 'btn text-red-300' : 'btn btn-primary'}
            onClick={onConfirm}
          >
            {confirmText ?? tCommon('delete')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
