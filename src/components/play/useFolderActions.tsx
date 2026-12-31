'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { StoredUniPack } from '@/lib/unipack';
import { packDisplayTitle } from '@/lib/unipack/packTitle';
import { folderOf, isFolderNameTaken, packsInFolder, sortedFolders, type FolderUndo, type PackFolder, type SeenPack } from '@/lib/unipack/packFolders';
import { createUuid } from '@/lib/unipack/uuid';
import { DeleteFolderDialog, FolderMenuDialog, FolderNameDialog, FolderProblemDialog, MoveDialog, PackMenuDialog } from './FolderDialogs';
import type { FolderOutcome, LibraryView, PackFoldersController } from './usePackFolders';

const UNDO_MS = 10_000;

export type FolderNotice = (message: string, action?: { label: string; onPress: () => void }, durationMs?: number) => void;

type Dialog =
  | { kind: 'create' }
  | { kind: 'rename' | 'folderMenu'; folder: PackFolder }
  | { kind: 'packMenu'; pack: StoredUniPack }
  | { kind: 'delete'; folder: PackFolder; packIds: string[] }
  | {
    kind: 'move';
    packs: SeenPack[];
    /** The one pack's title; absent when several were checked. */
    title?: string;
    destination: PackFolder | null | undefined;
    /** Creating the folder to move to, over the choice of destination. */
    creating?: boolean;
  };

type Problem = { kind: 'write'; retry: () => void } | { kind: 'changed'; choosing: 'packs' | 'folder' };

interface Selection {
  /** Each checked pack with the folder it was seen in. */
  packs: ReadonlyMap<string, string | null>;
  /** The empty folder that asked for packs: the first choice of destination, and where to return. */
  into?: PackFolder;
}

/** "으로" after a final consonant other than ㄹ, "로" after anything else; Korean text only. */
function directionParticle(name: string): 'euro' | 'ro' {
  const last = Array.from(name.replace(/[^\p{L}\p{N}]+$/u, '')).at(-1) ?? '';
  if (/[036]/.test(last)) return 'euro';
  const syllable = last.charCodeAt(0) - 0xac00;
  return syllable >= 0 && syllable < 11172 && syllable % 28 !== 0 && syllable % 28 !== 8 ? 'euro' : 'ro';
}

/** Everything the pack list does with folders: its dialogs, checked packs, retries and undo. */
export function useFolderActions({ folders, packs, navigate, onNotice, onRefreshPacks, onDeletePack }: {
  folders: PackFoldersController;
  packs: readonly StoredUniPack[];
  navigate: (view: LibraryView) => void;
  onNotice: FolderNotice;
  onRefreshPacks: () => Promise<unknown>;
  onDeletePack: (id: string) => void;
}) {
  const t = useTranslations('play.folders');
  const tCommon = useTranslations('play.common');
  const { record } = folders;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  /** The person asked to read the folders again from All packs. */
  const [readRequested, setReadRequested] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const seen = (id: string): SeenPack => ({ id, from: folderOf(record, id) });
  const nameOf = (id: string | null) => (id === null ? t('unfiled') : record.folders.find(folder => folder.id === id)?.name ?? t('unfiled'));

  /** Runs one change at a time; a retry runs the same request against whatever is saved by then. */
  const run = async <T,>(request: () => Promise<FolderOutcome<T>>, done: (value: T) => void, choosing: 'packs' | 'folder') => {
    if (busy.current) return;
    busy.current = true;
    const outcome = await request();
    // The name is taken in another tab: read it, so the open dialog can say so.
    if (outcome.status === 'taken') await folders.refresh();
    if (outcome.status === 'changed') await Promise.all([folders.refresh(), onRefreshPacks()]);
    busy.current = false;
    if (!mounted.current) return;
    if (outcome.status === 'failed') setProblem({ kind: 'write', retry: () => { void run(request, done, choosing); } });
    else if (outcome.status === 'changed') setProblem({ kind: 'changed', choosing });
    else setProblem(null);
    if (outcome.status === 'done') done(outcome.value);
  };

  const undo = (token: FolderUndo) => {
    const request = () => folders.undo(token);
    void run(request, ({ restored, kept, folder }) => {
      if (folder) navigate({ folder: folder.id });
      if (kept > 0) onNotice(t('restoredSome', { restored, kept }), { label: t('dismiss'), onPress: () => {} });
      else if (restored > 0) onNotice(t('restored', { restored }));
    }, token.deleted ? 'folder' : 'packs');
  };
  const offerUndo = (message: string, token: FolderUndo) => {
    onNotice(message, { label: t('undo'), onPress: () => undo(token) }, UNDO_MS);
  };

  const create = (name: string, done: (folder: PackFolder) => void) => {
    // One id for every attempt, so a retry can never make a second folder.
    const folder = { id: createUuid(), name };
    void run(() => folders.create(folder), () => done(folder), 'folder');
  };

  const move = (packsToMove: SeenPack[], to: PackFolder | null) => {
    void run(() => folders.move(packsToMove, to), (token) => {
      const returnTo = selection?.into;
      setDialog(null);
      setSelection(null);
      if (returnTo) navigate({ folder: returnTo.id });
      const name = to?.name ?? t('unfiled');
      offerUndo(t('moved', { count: token.packs.length, name, particle: directionParticle(name) }), token);
    }, 'packs');
  };

  const remove = (folder: PackFolder, packIds: string[]) => {
    void run(() => folders.remove(folder, packIds), (token) => {
      setDialog(null);
      const count = token.packs.length;
      navigate(count > 0 ? 'unfiled' : 'folders');
      offerUndo(t('deleted', { count }), token);
    }, 'folder');
  };

  const toggle = useCallback((id: string) => {
    setSelection(current => {
      if (!current) return current;
      const next = new Map(current.packs);
      if (!next.delete(id)) next.set(id, folderOf(record, id));
      return { ...current, packs: next };
    });
  }, [record]);

  const cancelSelection = () => {
    const returnTo = selection?.into;
    setSelection(null);
    if (returnTo) navigate({ folder: returnTo.id });
  };

  const chooseAgain = () => {
    const again = problem?.kind === 'changed' ? problem.choosing : 'folder';
    setProblem(null);
    setDialog(null);
    if (again === 'packs') {
      setSelection({ packs: new Map() });
      if (folders.view === 'folders') navigate('all');
    } else {
      setSelection(null);
      navigate('folders');
    }
  };
  const closeChanged = () => {
    setProblem(null);
    setDialog(null);
    setSelection(null);
  };

  const showAll = () => {
    setReadRequested(false);
    navigate('all');
  };
  const readFailed = folders.status === 'failed' && (folders.view !== 'all' || readRequested);
  const retryRead = () => {
    void folders.refresh().then((read) => { if (mounted.current) setReadRequested(!read); });
  };

  const close = () => setDialog(null);
  const openMove = (moving: SeenPack[], title?: string) => {
    setDialog({ kind: 'move', packs: moving, title, destination: selection?.into });
  };

  const dialogs = (
    <>
      {dialog?.kind === 'create' && (
        <FolderNameDialog isTaken={name => isFolderNameTaken(record, name)} onClose={close}
          onSubmit={name => create(name, (folder) => { close(); navigate({ folder: folder.id }); })} />
      )}
      {dialog?.kind === 'rename' && (
        <FolderNameDialog folder={dialog.folder} isTaken={name => isFolderNameTaken(record, name, dialog.folder.id)} onClose={close}
          onSubmit={(name) => { void run(() => folders.rename(dialog.folder, name), close, 'folder'); }} />
      )}
      {dialog?.kind === 'folderMenu' && (
        <FolderMenuDialog folder={dialog.folder} onClose={close}
          onRename={() => setDialog({ kind: 'rename', folder: dialog.folder })}
          onDelete={() => setDialog({
            kind: 'delete', folder: dialog.folder, packIds: packsInFolder(record, packs.map(pack => pack.id), dialog.folder.id),
          })} />
      )}
      {dialog?.kind === 'packMenu' && (
        <PackMenuDialog title={packDisplayTitle(dialog.pack)} onClose={close}
          onMove={() => openMove([seen(dialog.pack.id)], packDisplayTitle(dialog.pack))}
          onSelect={() => { close(); setSelection({ packs: new Map([[dialog.pack.id, folderOf(record, dialog.pack.id)]]) }); }}
          onDelete={() => { close(); onDeletePack(dialog.pack.id); }} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteFolderDialog folder={dialog.folder} count={dialog.packIds.length} onClose={close}
          onDelete={() => remove(dialog.folder, dialog.packIds)} />
      )}
      {dialog?.kind === 'move' && (
        <MoveDialog subject={dialog.title ?? t('selectedPacks', { count: dialog.packs.length })} folders={sortedFolders(record)}
          current={dialog.packs.every(({ from }) => from === dialog.packs[0].from) ? dialog.packs[0].from : undefined}
          destination={dialog.destination}
          onChoose={destination => setDialog({ ...dialog, destination })}
          onCreate={() => setDialog({ ...dialog, creating: true })}
          onMove={() => { if (dialog.destination !== undefined) move(dialog.packs, dialog.destination); }}
          onClose={close} />
      )}
      {dialog?.kind === 'move' && dialog.creating && (
        <FolderNameDialog isTaken={name => isFolderNameTaken(record, name)} onClose={() => setDialog({ ...dialog, creating: false })}
          onSubmit={name => create(name, destination => setDialog({ ...dialog, destination, creating: false }))} />
      )}
      {problem?.kind === 'write' && (
        <FolderProblemDialog title={t('writeFailed')} message={t('writeFailedDetail')} onEscape={() => setProblem(null)}
          primary={{ label: t('tryAgain'), onPress: problem.retry }}
          secondary={{ label: tCommon('close'), onPress: () => setProblem(null) }} />
      )}
      {problem?.kind === 'changed' && (
        <FolderProblemDialog title={t('changed')} message={t('changedDetail')} onEscape={closeChanged}
          primary={{ label: t('selectAgain'), onPress: chooseAgain }}
          secondary={{ label: tCommon('close'), onPress: closeChanged }} />
      )}
      {readFailed && (
        <FolderProblemDialog title={t('readFailed')} message={t('readFailedDetail')} onEscape={showAll}
          primary={{ label: t('showAll'), onPress: showAll }}
          secondary={{ label: t('tryAgain'), onPress: retryRead }} />
      )}
    </>
  );

  return {
    dialogs,
    dialogOpen: dialog !== null || problem !== null || readFailed,
    selection,
    nameOf,
    toggle,
    cancelSelection,
    startSelection: (into?: PackFolder) => {
      setSelection({ packs: new Map(), into });
      if (into) navigate('all');
    },
    moveSelection: () => {
      if (!selection) return;
      openMove(Array.from(selection.packs, ([id, from]) => ({ id, from })));
    },
    openCreate: () => setDialog({ kind: 'create' }),
    openFolderMenu: (folder: PackFolder) => setDialog({ kind: 'folderMenu', folder }),
    openPackMenu: (pack: StoredUniPack) => setDialog({ kind: 'packMenu', pack }),
    retryRead,
  };
}
