import type { Locator, Page } from '@playwright/test';
import { test, expect, expectPads, stateTimeout } from './browser';
import { importSavedPackForPlayback, seedSavedPacks, storedPackSummaries, type SeededPack } from './saved-packs';
import { openStorageModule } from './storage-module';

const titles = ['Pulse Study', 'Night Session', 'Warm Up', 'Quiet Pattern', 'Morning Loop'] as const;
const packs: SeededPack[] = titles.map((title, index) => ({
  id: title.toLowerCase().replace(' ', '-'), title, producerName: 'UniPad', addedAt: 100 - index, bookmark: index === 0,
}));
const [pulse, night, warm, quiet, morning] = packs.map(pack => pack.id);

interface Folders { version: number; revision: number; folders: { id: string; name: string }[]; members: Record<string, { folder: string | null; revision: number }> }
const practice = { id: 'folder-practice', name: '연습' };
const live = { id: 'folder-live', name: '공연' };
const record = (folders: Folders['folders'], members: Record<string, string | null>): Folders => ({
  version: 1, revision: 5, folders,
  members: Object.fromEntries(Object.entries(members).map(([id, folder]) => [id, { folder, revision: 1 }])),
});
const filed = record([practice, live], { [pulse]: practice.id, [night]: practice.id, [warm]: practice.id, [quiet]: live.id });

/** Reads or replaces the saved folder record behind the app, as another tab would. */
const storedFolders = (page: Page, value?: unknown) => page.evaluate(value => new Promise<Folders | undefined>((resolve, reject) => {
  const open = indexedDB.open('unipad');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result;
    const transaction = db.transaction('settings', value === undefined ? 'readonly' : 'readwrite');
    const settings = transaction.objectStore('settings');
    if (value !== undefined) settings.put({ key: 'packFolders', value });
    const saved = settings.get('packFolders');
    transaction.oncomplete = () => { db.close(); resolve(saved.result?.value); };
    transaction.onabort = () => { db.close(); reject(transaction.error); };
  };
}), value);

/** Where the saved record puts each pack, by folder name. */
async function places(page: Page) {
  const saved = await storedFolders(page);
  const name = (id: string | null) => saved!.folders.find(folder => folder.id === id)?.name ?? null;
  return Object.fromEntries(packs.map(({ id }) => [id, name(saved?.members[id]?.folder ?? null)]));
}

async function openLibrary(page: Page, folders?: unknown) {
  await page.goto('/play');
  await seedSavedPacks(page, packs);
  if (folders !== undefined) await storedFolders(page, folders);
  await page.reload();
  await expect(rows(page)).toHaveCount(packs.length, { timeout: stateTimeout });
}

const rows = (page: Page) => page.getByRole('listbox', { name: '유니팩 목록' }).getByRole('option');
const row = (page: Page, title: string) => rows(page).filter({ hasText: title });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const overviewRow = (page: Page, name: string) => page.locator('[data-folder-overview]').getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}\\s*\\d+개?$`) });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true }).or(page.getByRole('alertdialog', { name, exact: true }));
const toast = (page: Page) => page.getByRole('status').filter({ has: page.locator('div') }).last();
const visibleTitles = (page: Page) => rows(page).evaluateAll(options => options.map(option => option.getAttribute('aria-label')!.replace(' by UniPad', '')));

/** Presses a button with the keyboard, which leaves focus on it in every engine; a click does not in WebKit. */
async function pressButton(page: Page, target: Locator) {
  await target.focus();
  await page.keyboard.press('Enter');
}

async function openFolder(page: Page, name: string) {
  await button(page, '폴더 모음').click();
  await overviewRow(page, name).click();
  await expect(heading(page, name)).toBeVisible();
}

async function moveChecked(page: Page, names: string[], destination: string) {
  await button(page, '팩 선택').click();
  for (const name of names) await row(page, name).click();
  await button(page, '폴더로 옮기기').click();
  const move = dialog(page, '폴더로 옮기기');
  await move.getByRole('button', { name: destination, exact: true }).click();
  await move.getByRole('button', { name: '옮기기', exact: true }).click();
}

/** Aborts writes of the folder record after they were requested, until released. */
async function failFolderWrites(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.assign(window, { restoreFolderWrites: () => { IDBObjectStore.prototype.put = put; } });
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'settings' && args[0].key === 'packFolders') {
        request.addEventListener('success', () => this.transaction.abort(), { once: true });
      }
      return request;
    };
  });
  return () => page.evaluate(() => (Reflect.get(window, 'restoreFolderWrites') as () => void)());
}

test.use({ locale: 'ko-KR' });

test('existing packs start unfiled and keep their order, records and archives through every folder change', async ({ page }) => {
  await openLibrary(page);
  const before = await storedPackSummaries(page);
  expect(await visibleTitles(page)).toEqual([...titles]);
  await button(page, '폴더 모음').click();
  await expect(overviewRow(page, '전체')).toHaveText('전체5');
  await expect(overviewRow(page, '미분류')).toHaveText('미분류5');

  await button(page, '폴더 만들기').click();
  await page.getByRole('textbox', { name: '폴더 이름' }).fill('  연습 ');
  await button(page, '만들기').click();
  await expect(heading(page, '연습')).toBeVisible();
  await expect(page.getByText('아직 팩이 없어요', { exact: true })).toBeVisible();
  expect((await storedFolders(page))!.folders.map(folder => folder.name)).toEqual(['연습']);
  // An empty folder is still there after the page is opened again.
  await page.reload();
  await button(page, '폴더 모음').click();
  await expect(overviewRow(page, '연습')).toHaveText('연습0개');
  await overviewRow(page, '연습').click();

  // Packs chosen from an empty folder go there unless another place is picked.
  await button(page, '팩 고르기').click();
  await expect(heading(page, '전체')).toBeVisible();
  await row(page, 'Pulse Study').click();
  await row(page, 'Night Session').click();
  await expect(page.getByText('2개 선택', { exact: true })).toBeVisible();
  await button(page, '폴더로 옮기기').click();
  await expect(dialog(page, '폴더로 옮기기').getByText('선택한 팩 2개', { exact: true })).toBeVisible();
  await button(page, '옮기기').click();
  await expect(heading(page, '연습')).toBeVisible();
  await expect(toast(page)).toContainText('팩 2개를 연습으로 옮겼어요');
  expect(await visibleTitles(page)).toEqual(['Pulse Study', 'Night Session']);

  // One pack back out through its own menu.
  await row(page, 'Night Session').click();
  await button(page, '팩 메뉴').click();
  await dialog(page, 'Night Session').getByRole('button', { name: '폴더로 옮기기' }).click();
  const move = dialog(page, '폴더로 옮기기');
  await expect(move.getByRole('button', { name: /^연습/ })).toBeDisabled();
  await expect(move.getByRole('button', { name: /^연습/ })).toContainText('현재 위치');
  await move.getByRole('button', { name: '미분류', exact: true }).click();
  await button(page, '옮기기').click();
  await expect(toast(page)).toContainText('팩 1개를 미분류로 옮겼어요');
  expect(await visibleTitles(page)).toEqual(['Pulse Study']);
  await button(page, '되돌리기').click();
  await expect(toast(page)).toContainText('팩 1개 복원됨');
  expect(await visibleTitles(page)).toEqual(['Pulse Study', 'Night Session']);

  // All packs names each pack's folder.
  await button(page, '폴더 모음').click();
  await overviewRow(page, '전체').click();
  await expect(rows(page)).toHaveCount(5);
  await expect(row(page, 'Pulse Study').locator('[data-pack-folder]')).toHaveText('· 연습');
  await expect(row(page, 'Warm Up').locator('[data-pack-folder]')).toHaveText('· 미분류');
  await page.reload();
  await expect(row(page, 'Night Session').locator('[data-pack-folder]')).toHaveText('· 연습');
  expect(await storedPackSummaries(page)).toEqual(before);

  // A filed pack opens and plays as before.
  await openFolder(page, '연습');
  await row(page, 'Pulse Study').click();
  await button(page, '연주하기').first().click();
  await expectPads(page);
  const starts = await page.evaluate(() => window.browserProbe.audio.starts.length);
  await page.locator('[data-pad="0,0"]').click();
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(starts + 1);
  await button(page, '메뉴 열기').dispatchEvent('click');
  await button(page, '나가기').dispatchEvent('click');
  await expect(heading(page, '연습')).toBeVisible();
  await expect(row(page, 'Pulse Study')).toHaveAttribute('aria-selected', 'true');
});

test('search and keys stay inside the open folder', async ({ page }) => {
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  const search = page.getByRole('textbox', { name: '유니팩 검색' });
  await search.fill('up');
  await expect.poll(() => visibleTitles(page)).toEqual(['Warm Up']);
  // Saved, but in another folder.
  await search.fill('Quiet');
  await expect(rows(page)).toHaveCount(0);
  await button(page, '검색어 지우기').click();
  await rows(page).first().focus();
  await page.keyboard.press('End');
  await expect(row(page, 'Warm Up')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Pulse Study')).toBeFocused();
  await search.fill('zzz');
  await button(page, '폴더 모음').click();
  // Typing among the folders searches every pack and says which folder each is in.
  await expect(search).toHaveValue('');
  await search.pressSequentially('Quiet');
  await expect(heading(page, '전체')).toBeVisible();
  await expect(search).toBeFocused();
  await expect(row(page, 'Quiet Pattern').locator('[data-pack-folder]')).toHaveText('· 공연');
  await expect(rows(page)).toHaveCount(1);
});

test('a folder opens at its first pack, however far the folders were scrolled', async ({ page }) => {
  await page.setViewportSize({ width: 874, height: 402 });
  await openLibrary(page, filed);
  await button(page, '폴더 모음').click();
  const last = overviewRow(page, '연습');
  await last.scrollIntoViewIfNeeded();
  await expect.poll(() => last.evaluate(row => row.closest('.overflow-y-auto')!.scrollTop)).toBeGreaterThan(0);
  await last.click();
  await expect(row(page, 'Pulse Study')).toBeInViewport({ ratio: 1 });
  expect(await rows(page).first().evaluate(row => row.closest('.overflow-y-auto')!.scrollTop)).toBe(0);
});

test('renaming keeps the packs, and a taken, reserved or long name is refused with the text kept', async ({ page }) => {
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  await button(page, '폴더 메뉴').click();
  await button(page, '이름 바꾸기').click();
  const input = page.getByRole('textbox', { name: '폴더 이름' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('연습');
  for (const [name, message] of [['공연', '이미 있는 이름이에요. 다른 이름을 써 주세요.'], ['ALL PACKS', '이미 있는 이름이에요. 다른 이름을 써 주세요.'], ['가'.repeat(41), '41/40']] as const) {
    await input.fill(name);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(button(page, '저장')).toBeDisabled();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue(name);
  }
  await input.fill('   ');
  await expect(button(page, '저장')).toBeDisabled();
  await input.fill('주말 연습');
  await page.keyboard.press('Enter');
  await expect(heading(page, '주말 연습')).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  expect(await places(page)).toMatchObject({ [pulse]: '주말 연습', [quiet]: '공연' });
});

test('a name taken in another tab keeps the text and says so', async ({ page }) => {
  await openLibrary(page, filed);
  await button(page, '폴더 모음').click();
  await button(page, '폴더 만들기').click();
  await page.getByRole('textbox', { name: '폴더 이름' }).fill('Weekend');
  await storedFolders(page, { ...filed, revision: 6, folders: [...filed.folders, { id: 'other-tab', name: 'WEEKEND' }] });
  await button(page, '만들기').click();
  await expect(page.getByText('이미 있는 이름이에요. 다른 이름을 써 주세요.', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '폴더 이름' })).toHaveValue('Weekend');
  expect((await storedFolders(page))!.folders).toHaveLength(3);
});

test('deleting only the folder keeps its packs, and undo within ten seconds brings it back', async ({ page }) => {
  await openLibrary(page, filed);
  const before = await storedPackSummaries(page);
  await openFolder(page, '연습');
  await button(page, '폴더 메뉴').click();
  await button(page, '폴더만 삭제').click();
  const confirm = dialog(page, '폴더만 삭제');
  await expect(confirm).toContainText('연습 · 팩 3개');
  await expect(confirm).toContainText('미분류');
  await expect(confirm.getByText('팩은 그대로 남아요', { exact: true })).toBeVisible();
  await expect(confirm.getByRole('button', { name: '취소' })).toBeFocused();
  await confirm.getByRole('button', { name: '폴더만 삭제' }).click();
  await expect(heading(page, '미분류')).toBeVisible();
  await expect(toast(page)).toContainText('폴더 삭제됨 · 팩 3개는 미분류에 있어요');
  await expect(rows(page)).toHaveCount(4);
  await button(page, '되돌리기').click();
  await expect(heading(page, '연습')).toBeVisible();
  await expect(toast(page)).toContainText('팩 3개 복원됨');
  expect(await visibleTitles(page)).toEqual(['Pulse Study', 'Night Session', 'Warm Up']);
  expect((await storedFolders(page))!.folders).toContainEqual(practice);
  expect(await storedPackSummaries(page)).toEqual(before);
});

test('undo leaves a newer folder of the same name and packs filed since alone', async ({ page }) => {
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  await button(page, '폴더 메뉴').click();
  await button(page, '폴더만 삭제').click();
  await dialog(page, '폴더만 삭제').getByRole('button', { name: '폴더만 삭제' }).click();
  await expect(button(page, '되돌리기')).toBeVisible();
  // Another tab files one of the packs and makes a new folder with the old name.
  const after = (await storedFolders(page))!;
  await storedFolders(page, {
    ...after, revision: after.revision + 2, folders: [...after.folders, { id: 'new-practice', name: '연습' }],
    members: { ...after.members, [warm]: { folder: live.id, revision: after.revision + 2 } },
  });
  await button(page, '되돌리기').click();
  await expect(heading(page, '연습 (2)')).toBeVisible();
  await expect(toast(page)).toContainText('팩 2개 복원됨 · 따로 옮긴 1개는 현재 폴더에 남음');
  expect(await visibleTitles(page)).toEqual(['Pulse Study', 'Night Session']);
  expect(await places(page)).toEqual({ [pulse]: '연습 (2)', [night]: '연습 (2)', [warm]: '공연', [quiet]: '공연', [morning]: null });
  await button(page, '닫기').click();
  await button(page, '폴더 모음').click();
  await expect(overviewRow(page, '연습')).toHaveText('연습0개');
  await expect(overviewRow(page, '공연')).toHaveText('공연2개');
});

test('undo is offered for ten seconds and ends when the list is left', async ({ page }) => {
  await page.clock.install();
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  await moveChecked(page, ['Pulse Study'], '공연');
  await expect(button(page, '되돌리기')).toBeVisible();
  await page.clock.runFor(9_000);
  await expect(button(page, '되돌리기')).toBeVisible();
  await page.clock.runFor(1_500);
  await expect(button(page, '되돌리기')).toHaveCount(0);
  await moveChecked(page, ['Night Session'], '공연');
  await expect(button(page, '되돌리기')).toBeVisible();
  await button(page, '폴더 모음').click();
  await expect(button(page, '되돌리기')).toHaveCount(0);
  expect(await places(page)).toMatchObject({ [pulse]: '공연', [night]: '공연', [warm]: '연습' });
});

test('a failed move keeps the saved folders, checked packs and destination, and can be retried', async ({ page }) => {
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  const before = await storedFolders(page);
  const release = await failFolderWrites(page);
  await moveChecked(page, ['Pulse Study', 'Night Session'], '공연');
  const failure = dialog(page, '폴더 정보를 저장하지 못했어요');
  await expect(failure.getByText('팩과 현재 분류는 그대로예요.', { exact: true })).toBeVisible();
  expect(await storedFolders(page)).toEqual(before);
  await failure.getByRole('button', { name: '닫기' }).click();
  const move = dialog(page, '폴더로 옮기기');
  await expect(move.getByRole('button', { name: '공연', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page).and(page.locator('[aria-selected="true"]'))).toHaveCount(2);
  await move.getByRole('button', { name: '옮기기', exact: true }).click();
  await expect(failure).toBeVisible();
  await release();
  await failure.getByRole('button', { name: '다시 시도' }).click();
  await expect(toast(page)).toContainText('팩 2개를 공연으로 옮겼어요');
  expect(await places(page)).toMatchObject({ [pulse]: '공연', [night]: '공연', [warm]: '연습' });
  expect((await storedFolders(page))!.revision).toBe(before!.revision + 1);
});

test('a failed creation keeps the name, and retrying makes one folder', async ({ page }) => {
  await openLibrary(page);
  await button(page, '폴더 모음').click();
  await button(page, '폴더 만들기').click();
  await page.getByRole('textbox', { name: '폴더 이름' }).fill('주말 연습');
  const release = await failFolderWrites(page);
  await button(page, '만들기').click();
  const failure = dialog(page, '폴더 정보를 저장하지 못했어요');
  await expect(failure).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(failure).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '폴더 이름' })).toHaveValue('주말 연습');
  expect(await storedFolders(page)).toBeUndefined();
  await button(page, '만들기').click();
  await expect(failure).toBeVisible();
  await release();
  await failure.getByRole('button', { name: '다시 시도' }).click();
  await expect(heading(page, '주말 연습')).toBeVisible();
  expect((await storedFolders(page))!.folders.map(folder => folder.name)).toEqual(['주말 연습']);
});

test('a choice made from an outdated list is not saved', async ({ page }) => {
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  await button(page, '팩 선택').click();
  await row(page, 'Pulse Study').click();
  await button(page, '폴더로 옮기기').click();
  await dialog(page, '폴더로 옮기기').getByRole('button', { name: '공연', exact: true }).click();
  // Another tab deletes the destination.
  const changed = { ...filed, revision: 6, folders: [practice], members: { ...filed.members, [quiet]: { folder: null, revision: 6 } } };
  await storedFolders(page, changed);
  await button(page, '옮기기').click();
  const notice = dialog(page, '목록이 바뀌었어요');
  await expect(notice.getByText('팩과 폴더를 다시 골라 주세요.', { exact: true })).toBeVisible();
  expect(await storedFolders(page)).toEqual(changed);
  await notice.getByRole('button', { name: '다시 선택' }).click();
  await expect(page.getByText('0개 선택', { exact: true })).toBeVisible();
  await expect(button(page, '폴더로 옮기기')).toBeDisabled();
  await row(page, 'Pulse Study').click();
  await button(page, '폴더로 옮기기').click();
  const move = dialog(page, '폴더로 옮기기');
  await expect(move.getByRole('button', { name: '공연', exact: true })).toHaveCount(0);
  await expect(move.getByRole('button', { name: '옮기기', exact: true })).toBeDisabled();
});

for (const cause of ['a failed read', 'a damaged record', 'a newer version'] as const) {
  test(`${cause} is not shown as no folders, is never overwritten and leaves packs playable`, async ({ page }) => {
    const value = cause === 'a damaged record' ? { version: 1, folders: 'damaged' } : cause === 'a newer version' ? { ...filed, version: 2 } : filed;
    await page.addInitScript(fail => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        if (key === 'packFolders' && sessionStorage.getItem('failFolderReads') && fail) throw new DOMException('Injected read failure.', 'UnknownError');
        return get.call(this, key);
      };
    }, cause === 'a failed read');
    await openLibrary(page, value);
    await page.evaluate(() => sessionStorage.setItem('failFolderReads', '1'));
    await page.reload();
    await expect(rows(page)).toHaveCount(5);
    await expect(page.locator('[data-pack-folder]')).toHaveCount(0);
    await expect(button(page, '팩 선택')).toHaveCount(0);
    await button(page, '폴더 정보 다시 읽기').click();
    const failure = dialog(page, '폴더 정보를 읽을 수 없어요');
    await expect(failure.getByText('팩은 전체 목록에서 열 수 있어요.', { exact: true })).toBeVisible();
    await failure.getByRole('button', { name: '다시 시도' }).click();
    await expect(failure).toBeVisible();
    await expect(page.locator('[data-folder-overview]')).toHaveCount(0);
    await failure.getByRole('button', { name: '전체 보기' }).click();
    await expect(failure).toHaveCount(0);
    await expect(heading(page, '전체')).toBeVisible();
    await row(page, 'Warm Up').click();
    await button(page, '연주하기').first().click();
    await expectPads(page);
    // The injected read failure would also stop this check; end it first.
    await page.evaluate(() => sessionStorage.removeItem('failFolderReads'));
    expect(await storedFolders(page)).toEqual(value);
    if (cause === 'a failed read') {
      await button(page, '메뉴 열기').dispatchEvent('click');
      await button(page, '나가기').dispatchEvent('click');
      await button(page, '폴더 정보 다시 읽기').click();
      await expect(row(page, 'Warm Up').locator('[data-pack-folder]')).toHaveText('· 연습');
    }
  });
}

for (const from of ['an open folder', 'the list of folders'] as const) {
  test(`a pack imported from ${from} is selected in Unfiled, even when the folders cannot be written`, async ({ page }) => {
    await openLibrary(page, filed);
    if (from === 'an open folder') await openFolder(page, '연습');
    else await button(page, '폴더 모음').click();
    await failFolderWrites(page);
    await importSavedPackForPlayback(page, 'e2e/fixtures/basic.uni', packs.length + 1);
    const id = new URL(page.url()).searchParams.get('pack')!;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await button(page, '메뉴 열기').dispatchEvent('click');
    await button(page, '나가기').dispatchEvent('click');
    await expect(heading(page, '미분류')).toBeVisible();
    await expect(row(page, 'Browser Test Pack')).toHaveAttribute('aria-selected', 'true');
    expect(await storedFolders(page)).toEqual(filed);
  });
}

test('Escape in the search field clears the search and keeps the checked packs', async ({ page }) => {
  await openLibrary(page, record([practice], {}));
  await openFolder(page, '연습');
  // Started from an empty folder, a dropped selection would also leave this list.
  await button(page, '팩 고르기').click();
  await row(page, 'Pulse Study').click();
  await row(page, 'Warm Up').click();
  const search = page.getByRole('textbox', { name: '유니팩 검색' });
  await search.fill('Quiet');
  await expect.poll(() => visibleTitles(page)).toEqual(['Quiet Pattern']);
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).not.toBeFocused();
  await expect(page.getByText('2개 선택', { exact: true })).toBeVisible();
  await expect(heading(page, '전체')).toBeVisible();
  await expect(rows(page).and(page.locator('[aria-selected="true"]'))).toHaveCount(2);
  // Away from the field, Escape ends the selection as before.
  await page.keyboard.press('Escape');
  await expect(heading(page, '연습')).toBeVisible();
});

for (const [menu, item] of [['폴더 메뉴', '이름 바꾸기'], ['폴더 메뉴', '폴더만 삭제'], ['팩 메뉴', '폴더로 옮기기'], ['팩 메뉴', '팩 삭제']] as const) {
  test(`canceling ${item} returns the keyboard to the menu button it was opened from`, async ({ page }) => {
    await openLibrary(page, filed);
    await openFolder(page, '연습');
    await row(page, 'Pulse Study').click();
    await pressButton(page, button(page, menu));
    await pressButton(page, page.getByRole('dialog').getByRole('button', { name: item, exact: true }));
    const opened = page.getByRole('dialog').or(page.getByRole('alertdialog'));
    await expect(opened.getByRole('button', { name: '취소', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(opened).toHaveCount(0);
    await expect(button(page, menu)).toBeFocused();
  });
}

test('a retried move that closes two dialogs at once returns the keyboard to the pack menu button', async ({ page }) => {
  await openLibrary(page, filed);
  await row(page, 'Pulse Study').click();
  const release = await failFolderWrites(page);
  await pressButton(page, button(page, '팩 메뉴'));
  await pressButton(page, dialog(page, 'Pulse Study').getByRole('button', { name: '폴더로 옮기기' }));
  const move = dialog(page, '폴더로 옮기기');
  await pressButton(page, move.getByRole('button', { name: '공연', exact: true }));
  await pressButton(page, move.getByRole('button', { name: '옮기기', exact: true }));
  await expect(dialog(page, '폴더 정보를 저장하지 못했어요').getByRole('button', { name: '다시 시도' })).toBeFocused();
  await release();
  await page.keyboard.press('Enter');
  await expect(toast(page)).toContainText('팩 1개를 공연으로 옮겼어요');
  await expect(button(page, '팩 메뉴')).toBeFocused();
});

test('control characters put into a folder name become a space', async ({ page }) => {
  await openLibrary(page, filed);
  await button(page, '폴더 모음').click();
  await button(page, '폴더 만들기').click();
  const input = page.getByRole('textbox', { name: '폴더 이름' });
  await expect(input).toBeFocused();
  await page.keyboard.insertText('주말\t\u0007연습');
  await expect(input).toHaveValue('주말 연습');
  await expect(input).toHaveAttribute('aria-invalid', 'false');
  await page.keyboard.press('Enter');
  await expect(heading(page, '주말 연습')).toBeVisible();
  expect((await storedFolders(page))!.folders.map(folder => folder.name)).toContain('주말 연습');
});

test('packs can be checked and moved with the keyboard alone', async ({ page, browserName }) => {
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  await button(page, '팩 선택').focus();
  await page.keyboard.press('Enter');
  await rows(page).first().focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByText('2개 선택', { exact: true })).toBeVisible();
  await expect(rows(page).first()).toHaveAttribute('aria-selected', 'true');
  // Deleting and playing keys do nothing while packs are being checked.
  await page.keyboard.press('Delete');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await button(page, '폴더로 옮기기').focus();
  await page.keyboard.press('Enter');
  const move = dialog(page, '폴더로 옮기기');
  await expect(move.getByRole('button', { name: '미분류', exact: true })).toBeFocused();
  await move.getByRole('button', { name: '공연', exact: true }).focus();
  await page.keyboard.press('Space');
  await expect(move.getByRole('button', { name: '공연', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await move.getByRole('button', { name: '옮기기', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(toast(page)).toContainText('팩 2개를 공연으로 옮겼어요');
  await button(page, '팩 선택').focus();
  await page.keyboard.press('Enter');
  // WebKit leaves the pressed button's place empty; Escape works from the page either way.
  if (browserName === 'webkit') await expect(page.getByText('0개 선택', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('0개 선택', { exact: true })).toHaveCount(0);
});

test('a deleted pack leaves its folder, and undo does not bring it back', async ({ page }) => {
  await openLibrary(page, filed);
  await openFolder(page, '연습');
  await row(page, 'Warm Up').click();
  await button(page, '팩 메뉴').click();
  await button(page, '팩 삭제').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click();
  await expect(rows(page)).toHaveCount(2);
  await moveChecked(page, ['Pulse Study', 'Night Session'], '공연');
  await expect(button(page, '되돌리기')).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('unipad');
    open.onsuccess = () => {
      const transaction = open.result.transaction('unipackMetadata', 'readwrite');
      transaction.objectStore('unipackMetadata').delete('night-session');
      transaction.oncomplete = () => { open.result.close(); resolve(); };
      transaction.onabort = () => reject(transaction.error);
    };
  }));
  await button(page, '되돌리기').click();
  await expect(toast(page)).toContainText('팩 1개 복원됨');
  const saved = (await storedFolders(page))!;
  expect(Object.keys(saved.members).sort()).toEqual([pulse, quiet].sort());
});

for (const viewport of [{ width: 874, height: 402 }, { width: 390, height: 844 }, { width: 1180, height: 820 }]) {
  test(`folder controls fit and are large enough to touch at ${viewport.width}x${viewport.height} with larger text`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openLibrary(page, { ...filed, folders: [{ ...practice, name: '주말 공연을 앞두고 저녁마다 한 곡씩 차근차근 연습하는 새로운 곡 모음' }, live] });
    await page.addStyleTag({ content: 'html { font-size: 21.6px }' });
    const fits = async (names: string[]) => {
      for (const name of names) {
        const box = (await button(page, name).boundingBox())!;
        expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
        expect(box.x, name).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, name).toBeLessThanOrEqual(viewport.width);
        expect(box.y + box.height, name).toBeLessThanOrEqual(viewport.height);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    };
    await fits(['폴더 모음', '팩 선택']);
    await button(page, '폴더 모음').click();
    await page.locator('[data-folder-overview]').getByRole('button', { name: /^주말 공연/ }).click();
    await fits(['폴더 모음', '팩 선택', '폴더 메뉴']);
    await button(page, '팩 선택').click();
    await row(page, 'Pulse Study').click();
    await fits(['취소', '폴더로 옮기기']);
    await button(page, '폴더로 옮기기').click();
    await fits(['옮기기']);
  });
}

test('a short phone screen with 200% text keeps the way to the folders beside the search box', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openLibrary(page, filed);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await expect(button(page, '폴더 모음')).toHaveCount(1);
  await openFolder(page, '연습');
  await expect(heading(page, '연습')).toBeVisible();
  await button(page, '폴더 메뉴').click();
  await expect(dialog(page, '연습').getByRole('button', { name: '폴더만 삭제' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await button(page, '팩 선택').click();
  await row(page, 'Pulse Study').click();
  await expect(button(page, '폴더로 옮기기')).toBeInViewport({ ratio: 1 });
});

test('the folder record survives an earlier release: the database version and other settings are unchanged', async ({ page }) => {
  await openStorageModule(page);
  const result = await page.evaluate(async () => {
    const path = '/storage-module.mjs';
    const api = await import(path) as typeof import('../src/lib/unipack/storage');
    const info = { title: 'Pack', producerName: 'Tests', buttonX: 8, buttonY: 8, chain: 1 };
    await api.setSetting('sortMethod', 'title');
    const id = await api.saveUniPack(new Uint8Array([1, 2, 3]).buffer, info);
    await api.updatePackFolders(record => ({ ...record, revision: 1, folders: [{ id: 'f', name: 'Folder' }], members: { [id]: { folder: 'f', revision: 1 } } }));
    const version = await new Promise<number>((resolve, reject) => {
      // The version earlier releases ask for; a higher one here would refuse them.
      const open = indexedDB.open('unipad', 3);
      open.onsuccess = () => { resolve(open.result.version); open.result.close(); };
      open.onerror = () => reject(open.error);
    });
    const refused = await api.updatePackFolders(() => { throw new Error('Refused.'); }).then(() => '', (error: Error) => error.message);
    return { version, refused, sort: await api.getSetting('sortMethod'), folders: (await api.readPackFolders()).folders, bytes: Array.from(new Uint8Array((await api.getUniPack(id))!.zipData)) };
  });
  expect(result).toEqual({ version: 3, refused: 'Refused.', sort: 'title', folders: [{ id: 'f', name: 'Folder' }], bytes: [1, 2, 3] });
});
