import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readPackFolders, updatePackFolders } from '@/lib/unipack';
import {
  createFolder, deleteFolder, emptyPackFolders, FolderNameTakenError, movePacks, PackFoldersChangedError, renameFolder,
  undoFolderChange, type FolderUndo, type PackFolder, type PackFolders, type SeenPack,
} from '@/lib/unipack/packFolders';

/** What the pack list shows: the list of folders, every pack, packs in no folder, or one folder's packs. */
export type LibraryView = 'folders' | 'all' | 'unfiled' | { folder: string };

/** `failed`: nothing was written. `changed`: the choice was made from a list that is out of date. */
export type FolderOutcome<T = void> =
  | { status: 'done'; value: T }
  | { status: 'failed' | 'changed' | 'taken' };

export interface PackFoldersController {
  /** While `failed` or `loading`, `record` says nothing about which folders exist. */
  status: 'loading' | 'ready' | 'failed';
  record: PackFolders;
  view: LibraryView;
  setView: (view: LibraryView) => void;
  /** A pack was added. It is in no folder, so an open folder gives way to the list that has it. */
  showNewPack: () => void;
  refresh: () => Promise<boolean>;
  create: (folder: PackFolder) => Promise<FolderOutcome>;
  rename: (folder: PackFolder, name: string) => Promise<FolderOutcome>;
  move: (packs: readonly SeenPack[], to: PackFolder | null) => Promise<FolderOutcome<FolderUndo>>;
  remove: (folder: PackFolder, packIds: readonly string[]) => Promise<FolderOutcome<FolderUndo>>;
  undo: (undo: FolderUndo) => Promise<FolderOutcome<{ restored: number; kept: number; folder?: PackFolder }>>;
}

/** The saved pack folders and the list on screen. Lives above the pack list, which goes away while a pack plays. */
export function usePackFolders({ onLeaveView }: { onLeaveView: () => void }): PackFoldersController {
  const [status, setStatus] = useState<PackFoldersController['status']>('loading');
  const [record, setRecord] = useState(emptyPackFolders);
  const [view, setShownView] = useState<LibraryView>('all');
  // A read that began before a newer read or write must not put its older answer on screen.
  const latest = useRef(0);

  const refresh = useCallback(() => {
    const turn = ++latest.current;
    return readPackFolders().then((saved) => {
      if (turn === latest.current) {
        setRecord(saved);
        setStatus('ready');
      }
      return true;
    }, () => {
      if (turn === latest.current) setStatus('failed');
      return false;
    });
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const commit = useCallback(async <T,>(
    change: (record: PackFolders, packIds: ReadonlySet<string>) => { record: PackFolders; value: T },
  ): Promise<FolderOutcome<T>> => {
    let value: T | undefined;
    try {
      const saved = await updatePackFolders((current, packIds) => {
        const changed = change(current, packIds);
        value = changed.value;
        return changed.record;
      });
      latest.current++;
      setRecord(saved);
      setStatus('ready');
      return { status: 'done', value: value as T };
    } catch (error) {
      if (error instanceof PackFoldersChangedError) return { status: 'changed' };
      if (error instanceof FolderNameTakenError) return { status: 'taken' };
      return { status: 'failed' };
    }
  }, []);

  const setView = useCallback((next: LibraryView) => {
    onLeaveView();
    setShownView(next);
    // Another tab may have changed the folders since they were read.
    void refresh();
  }, [onLeaveView, refresh]);

  const showNewPack = useCallback(() => {
    setShownView(current => (typeof current === 'object' ? 'unfiled' : current));
  }, []);

  const actions = useMemo(() => ({
    create: (folder: PackFolder) => commit(current => ({ record: createFolder(current, folder), value: undefined })),
    rename: (folder: PackFolder, name: string) => commit(current => ({ record: renameFolder(current, folder, name), value: undefined })),
    move: (packs: readonly SeenPack[], to: PackFolder | null) => commit((current, packIds) => {
      const { record, undo } = movePacks(current, packIds, { packs, to });
      return { record, value: undo };
    }),
    remove: (folder: PackFolder, seenIds: readonly string[]) => commit((current, packIds) => {
      const { record, undo } = deleteFolder(current, packIds, { folder, packIds: seenIds });
      return { record, value: undo };
    }),
    undo: (undo: FolderUndo) => commit((current, packIds) => {
      const { record, ...value } = undoFolderChange(current, packIds, undo);
      return { record, value };
    }),
  }), [commit]);

  // A folder deleted in another tab leaves nothing to show but the folders that are left.
  const gone = typeof view === 'object' && status === 'ready' && !record.folders.some(({ id }) => id === view.folder);
  return { status, record, view: gone ? 'folders' : view, setView, showNewPack, refresh, ...actions };
}
