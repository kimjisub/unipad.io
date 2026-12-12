import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import { type JSHandle, type Locator, type Page } from '@playwright/test';
import { expect, expectPads, stateTimeout } from './browser';
import { startEachPageOnSocket } from './database';

export interface SavedRecord { id: string; storeCode?: string; zipBytes: number }

type StoredMetadata = Omit<import('../src/lib/unipack/storage').StoredUniPack, 'zipData'>;
type ArchiveSummary = { zipBytes: number; zipSha256: string };

/**
 * Reads every pack's metadata and its archive, joined across the archive, chunk and metadata stores.
 * `bytes` copies each archive out of the page; `summary` measures and hashes it in the page instead.
 * A copy crosses the protocol as one number per byte, which took about a second per read for a
 * 100 KB pack on a busy Mac, so a test that only compares or counts archives reads a summary.
 */
function readStoredPacks(page: Page, read: 'bytes'): Promise<(StoredMetadata & { zipData: number[] })[]>;
function readStoredPacks(page: Page, read: 'summary'): Promise<(StoredMetadata & ArchiveSummary)[]>;
function readStoredPacks(page: Page, read: 'bytes' | 'summary') {
  return page.evaluate(async read => {
    const { metadata, archives, chunks } = await new Promise<{ metadata: StoredMetadata[]; archives: { id: string; zipData?: ArrayBuffer; byteLength: number }[]; chunks: { packId: string; index: number; data: ArrayBuffer }[] }>((resolve, reject) => {
      const open = indexedDB.open('unipad');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const hasChunks = db.objectStoreNames.contains('unipackChunks');
        const transaction = db.transaction(['unipacks', 'unipackMetadata', ...(hasChunks ? ['unipackChunks'] : [])]);
        const archives = transaction.objectStore('unipacks').getAll();
        const metadata = transaction.objectStore('unipackMetadata').getAll();
        const chunks = hasChunks ? transaction.objectStore('unipackChunks').getAll() : undefined;
        transaction.onabort = () => { db.close(); reject(transaction.error); };
        transaction.oncomplete = () => {
          db.close();
          resolve({ metadata: metadata.result, archives: archives.result, chunks: chunks?.result ?? [] });
        };
      };
    });
    const archiveOf = (id: string) => {
      const archive = archives.find(archive => archive.id === id)!;
      if (archive.zipData) return new Uint8Array(archive.zipData);
      const bytes = new Uint8Array(archive.byteLength);
      for (const chunk of chunks) {
        if (chunk.packId === id) bytes.set(new Uint8Array(chunk.data), chunk.index * 8 * 1024 * 1024);
      }
      return bytes;
    };
    return Promise.all(metadata.map(async record => {
      const bytes = archiveOf(record.id);
      if (read === 'bytes') return { ...record, zipData: Array.from(bytes) };
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      return { ...record, zipBytes: bytes.length, zipSha256: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') };
    }));
  }, read);
}

/** Reads the logical record across archive and metadata stores for browser assertions. */
export function storedPackRecords(page: Page) {
  return readStoredPacks(page, 'bytes');
}

/** As storedPackRecords, with each archive's length and SHA-256 hex digest in place of its bytes. */
export function storedPackSummaries(page: Page) {
  return readStoredPacks(page, 'summary');
}

/** The packs in browser storage. The import shows the pads before it saves the pack. */
export async function savedRecords(page: Page): Promise<SavedRecord[]> {
  return (await storedPackSummaries(page)).map(({ id, storeCode, zipBytes }) => ({ id, storeCode, zipBytes }));
}

/** Waits for an import to reach browser storage before leaving or inspecting its records. */
export async function expectSavedPackCount(page: Page, count: number) {
  await expect.poll(async () => (await savedRecords(page)).length, { timeout: stateTimeout }).toBe(count);
}

/**
 * Imports the fixture pack through the normal file input, waits until it is saved and opens `landing`.
 * That opens a second page, so every page starts on the socket the fake database answers.
 */
export async function importSavedPack(page: Page, landing = '/') {
  await startEachPageOnSocket(page.context());
  await page.goto('/play');
  await page.locator('input[data-unipack-import]').setInputFiles(resolve('e2e/fixtures/basic.uni'));
  await expectPads(page);
  await expectSavedPackCount(page, 1);
  await page.goto(landing);
}


/** Runs against an initialized schema without ever creating an empty database. */
async function withExistingPackDatabase<T>(page: Page, stores: string[], action: (database: JSHandle<IDBDatabase | null>) => Promise<T>): Promise<T> {
  const database = await page.evaluateHandle(stores => new Promise<IDBDatabase | null>(resolve => {
    const open = indexedDB.open('unipad');
    open.onupgradeneeded = () => open.transaction!.abort();
    open.onerror = event => { event.preventDefault(); resolve(null); };
    open.onsuccess = () => {
      const db = open.result;
      if (stores.some(store => !db.objectStoreNames.contains(store))) { db.close(); resolve(null); return; }
      resolve(db);
    };
  }), stores);
  try {
    return await action(database);
  } finally {
    await database.evaluate(db => db?.close());
    await database.dispose();
  }
}

/** Waits for both saved metadata keys and rendered rows, so a failure distinguishes loss from rendering delay. */
export async function expectSavedPackListCount(page: Page, rows: Locator, count: number) {
  await expect.poll(async () => {
    const savedPackKeys = await withExistingPackDatabase(page, ['unipackMetadata'], database => database.evaluate(db => {
      if (!db) return 0;
      return new Promise<number>((resolve, reject) => {
        const transaction = db.transaction('unipackMetadata');
        const keys = transaction.objectStore('unipackMetadata').getAllKeys();
        transaction.oncomplete = () => resolve(keys.result.length);
        transaction.onabort = () => reject(transaction.error);
      });
    }));
    return { savedPackKeys, renderedRows: await rows.count() };
  }, { timeout: stateTimeout }).toEqual({ savedPackKeys: count, renderedRows: count });
}

export type PackFile = string | { name: string; mimeType: string; buffer: Buffer };
interface ImportOptions {
  afterInput?: () => Promise<void>;
  beforeSavedUrl?: () => Promise<void>;
}

/** Imports an 8x8 fixture with separate readiness budgets for pads and persistence. */
export async function importSavedPackForPlayback(page: Page, file: PackFile, count: number, options: ImportOptions = {}) {
  await page.locator('input[data-unipack-import]').first().setInputFiles(typeof file === 'string' ? resolve(file) : file);
  await options.afterInput?.();
  // Preserve separate state budgets for decoding/rendering and persistence.
  await expectPads(page);
  // Finish controlled-delay setup before starting the saved URL assertion's clock.
  await options.beforeSavedUrl?.();
  await expect.poll(() => withExistingPackDatabase(page, ['unipackMetadata', 'settings'], database => database.evaluate(db => {
    if (!db) return { saved: 0, current: false };
    return new Promise<{ saved: number; current: boolean }>((resolve, reject) => {
      const transaction = db.transaction(['unipackMetadata', 'settings']);
      const remembered = transaction.objectStore('settings').get('lastUniPackId');
      // The saved count and address need keys, not copies of every archive and sound.
      const keys = transaction.objectStore('unipackMetadata').getAllKeys();
      transaction.oncomplete = () => {
        const pack = new URL(location.href).searchParams.get('pack');
        resolve({ saved: keys.result.length, current: pack !== null && keys.result.includes(pack) && remembered.result?.value === pack });
      };
      transaction.onabort = () => reject(transaction.error);
    });
  })), { timeout: stateTimeout }).toEqual({ saved: count, current: true });
}

/** Imports an 8x8 fixture and returns to the list after its save completes. */
export async function importSavedPackAndQuit(page: Page, file: PackFile, count: number, options: ImportOptions = {}) {
  await importSavedPackForPlayback(page, file, count, options);
  // Setup needs the buttons' actions, not pointer hit testing during their animations.
  await page.getByRole('button', { name: 'Open menu', exact: true }).dispatchEvent('click');
  await page.getByRole('button', { name: 'Quit', exact: true }).dispatchEvent('click');
  await expect(page.getByRole('listbox', { name: 'UniPack list' }).getByRole('option')).toHaveCount(count);
}

/** Imports distinct 8x8 fixtures into an empty library, keeping one document alive. */
export async function importSavedPacks(page: Page, files: readonly PackFile[], options: ImportOptions = {}) {
  await page.goto('/play');
  for (const [index, file] of files.entries()) {
    // Returning to the list removes old pads before the next readiness check.
    await importSavedPackAndQuit(page, file, index + 1, options);
  }
}

/** Metadata of a saved pack as the list reads it; `seedSavedPacks` fills the rest from the basic fixture. */
export interface SeededPack { id: string; title: string; producerName: string; addedAt: number; bookmark?: boolean }

/**
 * Writes saved packs straight into the app's own database, using the basic fixture or its
 * info-only variant, so a list test skips importing a pack. Waits for the app to create the
 * database first: opening it here before then would create an empty one at the wrong version.
 */
export async function seedSavedPacks(page: Page, packs: readonly SeededPack[], { infoOnly = false } = {}) {
  let bytes: Uint8Array = readFileSync(resolve('e2e/fixtures/basic.uni'));
  if (infoOnly) {
    // Focus/layering setup needs the player, not sound decoding during a shared lookup deadline.
    const zip = await JSZip.loadAsync(bytes);
    for (const path of Object.keys(zip.files)) if (path !== 'info' && path !== 'keySound') zip.remove(path);
    zip.file('keySound', '', { date: new Date('2020-01-01T00:00:00Z') });
    bytes = await zip.generateAsync({ type: 'uint8array' });
  }
  const archive = Array.from(bytes);
  await expect.poll(() => withExistingPackDatabase(page, ['unipacks', 'unipackMetadata', 'unipackChunks'], database => database.evaluate((db, { archive, packs, infoOnly }) => {
    if (!db) return false;
    return new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction(['unipacks', 'unipackMetadata', 'unipackChunks'], 'readwrite');
      const data = new Uint8Array(archive).buffer;
      for (const { id, title, producerName, addedAt, bookmark = false } of packs) {
        transaction.objectStore('unipacks').put({ id, format: 'chunks-v1', byteLength: data.byteLength, chunkCount: 1 });
        transaction.objectStore('unipackChunks').put({ packId: id, index: 0, data });
        transaction.objectStore('unipackMetadata').put({
          id, title, fileName: 'basic', producerName, buttonX: 8, buttonY: 8, chain: 1,
          keyLedExist: !infoOnly, autoPlayExist: !infoOnly, soundCount: infoOnly ? 0 : 2, ledCount: infoOnly ? 0 : 2, openCount: 0,
          bookmark, addedAt, lastOpenedAt: addedAt,
        });
      }
      transaction.oncomplete = () => resolve(true);
      transaction.onabort = () => reject(transaction.error);
    });
  }, { archive, packs, infoOnly })), { timeout: stateTimeout }).toBe(true);
}

/**
 * Writes one app setting the way the app stores it, then opens `landing`. Opens /play first for the
 * app to create its database.
 */
export async function writeSetting(page: Page, key: string, value: string, landing = '/play') {
  // This extra visit can leave while its database socket still waits; without this the next page
  // would start on long polling, which the fake database never answers.
  await startEachPageOnSocket(page.context());
  await page.goto('/play');
  await expect.poll(() => withExistingPackDatabase(page, ['settings'], database => database.evaluate((db, { key, value }) => {
    if (!db) return false;
    return new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction('settings', 'readwrite');
      transaction.objectStore('settings').put({ key, value });
      transaction.oncomplete = () => resolve(true);
      transaction.onabort = () => reject(transaction.error);
    });
  }, { key, value })), { timeout: stateTimeout }).toBe(true);
  await page.goto(landing);
}

/** Reads one app setting; null when it was never written. */
export async function readSetting(page: Page, key: string): Promise<string | null> {
  return withExistingPackDatabase(page, ['settings'], database => database.evaluate((db, key) => {
    if (!db) return null;
    return new Promise<string | null>((resolve, reject) => {
      const request = db.transaction('settings').objectStore('settings').get(key);
      request.onsuccess = () => resolve((request.result as { value: string } | undefined)?.value ?? null);
      request.onerror = () => reject(request.error);
    });
  }, key));
}

/**
 * Leaves what a browser that already played keeps: the first-play guide recorded as ended. An empty
 * pack list's Get a pack then opens the plain store, as for anyone who has played before.
 */
export const markFirstPlayDone = (page: Page, landing = '/play') => writeSetting(page, 'firstPlayGuide', 'done', landing);

/** One saved pack that only makes /play show the pack list, with its Store button and count, instead of the empty screen. */
export const LIST_PACK: SeededPack = { id: 'list-pack', title: 'Saved Pack', producerName: 'Tests', addedAt: 1 };

/** Saves `LIST_PACK` (info only) and opens `landing`, so the pack list and its Store button show. */
export async function openPackListWithSavedPack(page: Page, landing = '/play') {
  await startEachPageOnSocket(page.context());
  await page.goto('/play');
  await seedSavedPacks(page, [LIST_PACK], { infoOnly: true });
  await page.goto(landing);
}

/** A saved theme as the list shows it; its archive is left empty, which the list never reads. */
export interface SeededTheme { id: string; name: string; author: string; addedAt: number }

/**
 * Writes saved themes straight into the app's own database, once the app has created it.
 * `savedThemeId` is stored as the theme the next pack opens with; it may name a theme that is not saved.
 */
export async function seedSavedThemes(page: Page, themes: readonly SeededTheme[], savedThemeId?: string) {
  await expect.poll(() => withExistingPackDatabase(page, ['themes', 'settings'], database => database.evaluate((db, { themes, savedThemeId }) => {
    if (!db) return false;
    return new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction(['themes', 'settings'], 'readwrite');
      for (const theme of themes) transaction.objectStore('themes').put({ ...theme, zipData: new ArrayBuffer(0) });
      if (savedThemeId !== undefined) transaction.objectStore('settings').put({ key: 'lastThemeId', value: savedThemeId });
      transaction.oncomplete = () => resolve(true);
      transaction.onabort = () => reject(transaction.error);
    });
  }, { themes, savedThemeId })), { timeout: stateTimeout }).toBe(true);
}

/** A minimal theme archive the theme import accepts. */
export async function themeFile(name = 'Test theme') {
  const zip = new JSZip();
  zip.file('theme.json', JSON.stringify({ name, author: 'Test' }));
  zip.file('colors.json', JSON.stringify({ checkbox: '#ff0000' }));
  return { name: 'theme.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

/** The stored theme the next pack opens with, or null when none was ever stored. */
export async function themeSetting(page: Page) {
  return page.evaluate(() => new Promise<string | null>((resolve, reject) => {
    const request = indexedDB.open('unipad');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('settings').objectStore('settings').get('lastThemeId');
      read.onsuccess = () => { resolve(read.result?.value ?? null); db.close(); };
      read.onerror = () => { reject(read.error); db.close(); };
    };
  }));
}
