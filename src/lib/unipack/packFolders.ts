import { checkFolderName, folderNameKey, restoredFolderName } from './folderName';

/**
 * Which folder each saved pack is shown in. Kept apart from the packs, so filing one never touches
 * its record or archive. Every change here is pure: it returns the next record or throws, and
 * storage.ts commits that record whole.
 */
export interface PackFolders {
  version: 1;
  /** Grows by one with every change. */
  revision: number;
  folders: PackFolder[];
  /** A pack without an entry was never filed. `null` is a pack taken out of its folder. */
  members: Record<string, { folder: string | null; revision: number }>;
}

export interface PackFolder { id: string; name: string }

/** A pack and the folder the person saw it in. */
export interface SeenPack { id: string; from: string | null }

/** What undoing needs: the revision the change made, and where its packs were before. */
export interface FolderUndo {
  revision: number;
  packs: SeenPack[];
  /** The deleted folder; absent for a move. */
  deleted?: PackFolder;
}

/** The packs or folder are no longer what the person chose from. */
export class PackFoldersChangedError extends Error {}
export class FolderNameTakenError extends Error {}

type PackIds = ReadonlySet<string>;

export const emptyPackFolders = (): PackFolders => ({ version: 1, revision: 0, folders: [], members: {} });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads a stored value; `undefined` (never written) is an empty record, anything unreadable throws. */
export function parsePackFolders(value: unknown): PackFolders {
  if (value === undefined) return emptyPackFolders();
  const readable = isObject(value) && value.version === 1 && Number.isSafeInteger(value.revision)
    && Array.isArray(value.folders)
    && value.folders.every(folder => isObject(folder) && typeof folder.id === 'string' && typeof folder.name === 'string')
    && isObject(value.members)
    && Object.values(value.members).every(member => isObject(member) && Number.isSafeInteger(member.revision)
      && (member.folder === null || typeof member.folder === 'string'));
  if (!readable) throw new Error('The saved pack folders cannot be read.');
  return value as unknown as PackFolders;
}

/** The folder a pack is in, or null for Unfiled. */
export function folderOf(record: PackFolders, packId: string): string | null {
  const folder = record.members[packId]?.folder ?? null;
  return folder !== null && record.folders.some(({ id }) => id === folder) ? folder : null;
}

export const sortedFolders = (record: PackFolders, locale?: string): PackFolder[] =>
  [...record.folders].sort((a, b) => a.name.localeCompare(b.name, locale) || (a.id < b.id ? -1 : 1));

/** Whether another folder, or a built-in list, already has this name. */
export function isFolderNameTaken(record: PackFolders, name: string, exceptId?: string): boolean {
  const check = checkFolderName(name);
  if (!check.valid) return check.reason === 'reserved';
  const key = folderNameKey(name);
  return record.folders.some(folder => folder.id !== exceptId && folderNameKey(folder.name) === key);
}

function storedName(record: PackFolders, name: string, exceptId?: string): string {
  if (isFolderNameTaken(record, name, exceptId)) throw new FolderNameTakenError();
  const check = checkFolderName(name);
  if (!check.valid) throw new Error(`Invalid folder name: ${check.reason}`);
  return check.name;
}

function expectFolder(record: PackFolders, seen: PackFolder): void {
  if (!record.folders.some(folder => folder.id === seen.id && folder.name === seen.name)) throw new PackFoldersChangedError();
}

/** Files `ids` at the next revision and forgets packs that are no longer saved. */
function file(record: PackFolders, packIds: PackIds, ids: readonly string[], folderFor: (id: string) => string | null) {
  const revision = record.revision + 1;
  const members = Object.fromEntries(Object.entries(record.members).filter(([id]) => packIds.has(id)));
  for (const id of ids) members[id] = { folder: folderFor(id), revision };
  return { ...record, revision, members };
}

export function createFolder(record: PackFolders, folder: PackFolder): PackFolders {
  // The same request again, after its first commit went through.
  if (record.folders.some(({ id }) => id === folder.id)) return record;
  const name = storedName(record, folder.name);
  return { ...record, revision: record.revision + 1, folders: [...record.folders, { id: folder.id, name }] };
}

export function renameFolder(record: PackFolders, seen: PackFolder, newName: string): PackFolders {
  expectFolder(record, seen);
  const name = storedName(record, newName, seen.id);
  return {
    ...record,
    revision: record.revision + 1,
    folders: record.folders.map(folder => (folder.id === seen.id ? { ...folder, name } : folder)),
  };
}

export function movePacks(
  record: PackFolders,
  packIds: PackIds,
  { packs, to }: { packs: readonly SeenPack[]; to: PackFolder | null },
): { record: PackFolders; undo: FolderUndo } {
  if (to) expectFolder(record, to);
  if (packs.some(({ id, from }) => !packIds.has(id) || folderOf(record, id) !== from)) throw new PackFoldersChangedError();
  const target = to?.id ?? null;
  const moving = packs.filter(({ from }) => from !== target).map(({ id, from }) => ({ id, from }));
  const next = file(record, packIds, moving.map(({ id }) => id), () => target);
  return { record: next, undo: { revision: next.revision, packs: moving } };
}

/** The saved packs in a folder. */
export const packsInFolder = (record: PackFolders, packIds: Iterable<string>, folderId: string | null): string[] =>
  Array.from(packIds).filter(id => folderOf(record, id) === folderId);

export function deleteFolder(
  record: PackFolders,
  packIds: PackIds,
  { folder, packIds: seenIds }: { folder: PackFolder; packIds: readonly string[] },
): { record: PackFolders; undo: FolderUndo } {
  expectFolder(record, folder);
  const inside = packsInFolder(record, packIds, folder.id);
  if (inside.length !== seenIds.length || inside.some(id => !seenIds.includes(id))) throw new PackFoldersChangedError();
  const next = file(record, packIds, inside, () => null);
  return {
    record: { ...next, folders: record.folders.filter(({ id }) => id !== folder.id) },
    undo: { revision: next.revision, packs: inside.map(id => ({ id, from: folder.id })), deleted: folder },
  };
}

/**
 * Takes a move or deletion back for the packs it alone has touched last. A pack filed since stays
 * where it is (`kept`), one deleted since stays deleted.
 */
export function undoFolderChange(
  record: PackFolders,
  packIds: PackIds,
  undo: FolderUndo,
): { record: PackFolders; restored: number; kept: number; folder?: PackFolder } {
  let folders = record.folders;
  let folder: PackFolder | undefined;
  if (undo.deleted) {
    const { id, name } = undo.deleted;
    if (folders.some(existing => existing.id === id)) throw new PackFoldersChangedError();
    folder = { id, name: restoredFolderName(name, folders.map(existing => existing.name)) };
    folders = [...folders, folder];
  }
  const saved = undo.packs.filter(({ id }) => packIds.has(id));
  const returning = saved.filter(({ id, from }) => record.members[id]?.revision === undo.revision
    && (from === null || folders.some(existing => existing.id === from)));
  const origin = new Map(returning.map(({ id, from }) => [id, from]));
  const next = file(record, packIds, returning.map(({ id }) => id), id => origin.get(id) ?? null);
  return { record: { ...next, folders }, restored: returning.length, kept: saved.length - returning.length, folder };
}
