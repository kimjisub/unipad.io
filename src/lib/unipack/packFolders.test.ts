import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createFolder, deleteFolder, emptyPackFolders, folderOf, movePacks, PackFoldersChangedError, FolderNameTakenError,
  parsePackFolders, renameFolder, sortedFolders, undoFolderChange, type PackFolders,
} from './packFolders';

const packs = new Set(['pulse', 'night', 'warm', 'quiet']);
const start = () => {
  let record = emptyPackFolders();
  record = createFolder(record, { id: 'practice', name: '연습' });
  record = createFolder(record, { id: 'live', name: '공연' });
  return movePacks(record, packs, { packs: ['pulse', 'night', 'warm'].map(id => ({ id, from: null })), to: { id: 'practice', name: '연습' } }).record;
};
const places = (record: PackFolders) => Object.fromEntries([...packs].map(id => [id, folderOf(record, id)]));
const live = { id: 'live', name: '공연' };
const practice = { id: 'practice', name: '연습' };

test('a pack nobody filed is in no folder', () => {
  assert.equal(folderOf(emptyPackFolders(), 'pulse'), null);
});

test('folders are listed by name and an empty folder stays', () => {
  const record = createFolder(start(), { id: 'new', name: '새 곡' });
  assert.deepEqual(sortedFolders(record, 'ko').map(folder => folder.name), ['공연', '새 곡', '연습']);
});

test('creating refuses a taken name in another case or normalization and changes nothing', () => {
  const record = createFolder(start(), { id: 'cafe', name: 'Café' });
  const before = structuredClone(record);
  assert.throws(() => createFolder(record, { id: 'x', name: 'CAFE\u0301' }), FolderNameTakenError);
  assert.throws(() => createFolder(record, { id: 'x', name: 'unfiled' }), FolderNameTakenError);
  assert.deepEqual(record, before);
});

test('creating the same folder twice keeps one', () => {
  const record = start();
  assert.equal(createFolder(record, live), record);
});

test('renaming keeps the id and its packs, allows only a case change and refuses a stale name', () => {
  const record = renameFolder(start(), practice, 'Practice');
  assert.equal(folderOf(record, 'pulse'), 'practice');
  assert.equal(renameFolder(record, { id: 'practice', name: 'Practice' }, 'PRACTICE').folders.find(f => f.id === 'practice')?.name, 'PRACTICE');
  assert.throws(() => renameFolder(record, practice, '연습 2'), PackFoldersChangedError);
  assert.throws(() => renameFolder(record, { id: 'gone', name: '연습' }, '연습 2'), PackFoldersChangedError);
  assert.throws(() => renameFolder(record, { id: 'practice', name: 'Practice' }, '공연'), FolderNameTakenError);
});

test('moving several packs is one change and leaves the others', () => {
  const { record, undo } = movePacks(start(), packs, { packs: [{ id: 'pulse', from: 'practice' }, { id: 'night', from: 'practice' }], to: live });
  assert.deepEqual(places(record), { pulse: 'live', night: 'live', warm: 'practice', quiet: null });
  assert.equal(undo.packs.length, 2);
});

test('a move is refused when a pack, its folder or the destination is no longer what was seen', () => {
  const record = start();
  const before = structuredClone(record);
  for (const move of [
    { packs: [{ id: 'deleted', from: null }], to: live },
    { packs: [{ id: 'pulse', from: 'live' }], to: live },
    { packs: [{ id: 'pulse', from: 'practice' }], to: { id: 'gone', name: '공연' } },
    { packs: [{ id: 'pulse', from: 'practice' }], to: { id: 'live', name: '다른 이름' } },
  ]) assert.throws(() => movePacks(record, packs, move), PackFoldersChangedError);
  assert.deepEqual(record, before);
});

test('moving to Unfiled takes packs out, and packs already there are not counted', () => {
  const { record, undo } = movePacks(start(), packs, { packs: [{ id: 'pulse', from: 'practice' }, { id: 'quiet', from: null }], to: null });
  assert.equal(folderOf(record, 'pulse'), null);
  assert.deepEqual(undo.packs, [{ id: 'pulse', from: 'practice' }]);
});

test('undoing a move returns only packs nobody moved or deleted since', () => {
  const moved = movePacks(start(), packs, { packs: ['pulse', 'night', 'warm'].map(id => ({ id, from: 'practice' })), to: live });
  const later = movePacks(moved.record, packs, { packs: [{ id: 'night', from: 'live' }], to: null });
  const left = new Set(['pulse', 'night', 'quiet']);
  const undone = undoFolderChange(later.record, left, moved.undo);
  assert.equal(undone.restored, 1);
  assert.equal(undone.kept, 1);
  assert.equal(folderOf(undone.record, 'pulse'), 'practice');
  assert.equal(folderOf(undone.record, 'night'), null);
  assert.equal(folderOf(undone.record, 'warm'), null, 'a deleted pack gets no membership back');
});

test('a pack moved away and back since keeps its newer membership', () => {
  const moved = movePacks(start(), packs, { packs: [{ id: 'pulse', from: 'practice' }], to: live });
  const away = movePacks(moved.record, packs, { packs: [{ id: 'pulse', from: 'live' }], to: null });
  const back = movePacks(away.record, packs, { packs: [{ id: 'pulse', from: null }], to: live });
  const undone = undoFolderChange(back.record, packs, moved.undo);
  assert.deepEqual([undone.restored, undone.kept], [0, 1]);
  assert.equal(folderOf(undone.record, 'pulse'), 'live');
});

test('undoing a move never recreates the folder the packs came from', () => {
  const moved = movePacks(start(), packs, { packs: [{ id: 'pulse', from: 'practice' }], to: live });
  const deleted = deleteFolder(moved.record, packs, { folder: practice, packIds: ['night', 'warm'] });
  const undone = undoFolderChange(deleted.record, packs, moved.undo);
  assert.deepEqual([undone.restored, undone.kept], [0, 1]);
  assert.equal(folderOf(undone.record, 'pulse'), 'live');
});

test('deleting a folder only unfiles its packs, and undoing brings both back', () => {
  const deleted = deleteFolder(start(), packs, { folder: practice, packIds: ['warm', 'night', 'pulse'] });
  assert.deepEqual(places(deleted.record), { pulse: null, night: null, warm: null, quiet: null });
  const undone = undoFolderChange(deleted.record, packs, deleted.undo);
  assert.deepEqual([undone.restored, undone.kept, undone.folder?.name], [3, 0, '연습']);
  assert.deepEqual(places(undone.record), places(start()));
});

test('a deletion is refused when the folder no longer holds what was shown', () => {
  assert.throws(() => deleteFolder(start(), packs, { folder: practice, packIds: ['pulse'] }), PackFoldersChangedError);
  assert.throws(() => deleteFolder(start(), packs, { folder: { id: 'practice', name: '옛 이름' }, packIds: ['pulse', 'night', 'warm'] }), PackFoldersChangedError);
});

test('undoing a deletion leaves a new folder of that name alone and packs filed since where they are', () => {
  const deleted = deleteFolder(start(), packs, { folder: practice, packIds: ['pulse', 'night', 'warm'] });
  let record = createFolder(deleted.record, { id: 'practice-new', name: '연습' });
  record = movePacks(record, packs, { packs: [{ id: 'warm', from: null }], to: live }).record;
  const undone = undoFolderChange(record, packs, deleted.undo);
  assert.deepEqual([undone.restored, undone.kept], [2, 1]);
  assert.deepEqual(undone.folder, { id: 'practice', name: '연습 (2)' });
  assert.deepEqual(places(undone.record), { pulse: 'practice', night: 'practice', warm: 'live', quiet: null });
  assert.ok(undone.record.folders.some(folder => folder.id === 'practice-new' && folder.name === '연습'));
  assert.throws(() => undoFolderChange(undone.record, packs, deleted.undo), PackFoldersChangedError, 'the same undo cannot run twice');
});

test('a pack filed and unfiled again after a deletion is not pulled back', () => {
  const deleted = deleteFolder(start(), packs, { folder: practice, packIds: ['pulse', 'night', 'warm'] });
  const filed = movePacks(deleted.record, packs, { packs: [{ id: 'warm', from: null }], to: live });
  const unfiled = movePacks(filed.record, packs, { packs: [{ id: 'warm', from: 'live' }], to: null });
  const undone = undoFolderChange(unfiled.record, packs, deleted.undo);
  assert.deepEqual([undone.restored, undone.kept], [2, 1]);
  assert.equal(folderOf(undone.record, 'warm'), null);
});

test('a record survives being stored and read, and nothing stored means no folders yet', () => {
  const record = start();
  assert.deepEqual(parsePackFolders(structuredClone(record)), record);
  assert.deepEqual(parsePackFolders(undefined), emptyPackFolders());
});

test('a damaged or newer record is an error, never an empty one', () => {
  for (const value of [null, 'text', {}, { ...start(), version: 2 }, { ...start(), folders: 'x' }, { ...start(), folders: [{ id: 1 }] }, { ...start(), members: { pulse: 'practice' } }, { ...start(), revision: 'x' }]) {
    assert.throws(() => parsePackFolders(value), Error, JSON.stringify(value));
  }
});
