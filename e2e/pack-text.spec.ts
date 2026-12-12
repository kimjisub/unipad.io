import type { Page } from '@playwright/test';
import { basicTone, openBasicWith } from './basic-pack';
import { test, expect } from './browser';
import { pad } from './touch';

const litPads = (page: Page) => page.locator('[data-pad] div[style*="background-color"]');
/** The dark square practice draws over the pad to press next. */
const guide = (page: Page, position: string) => pad(page, position).locator('div[style*="background-color: rgba(0, 0, 0, 0.87)"]');
const starts = (page: Page) => page.evaluate(() => window.browserProbe.audio.starts.length);

/** basic.uni with some of its files replaced and the `remove` ones taken out. */
async function loadBasicWith(page: Page, files: Record<string, string | Uint8Array>, remove: string[] = []) {
  await openBasicWith(page, files, remove);
  await expect(page).toHaveTitle(/^Browser Test Pack \|/);
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.decoded)).toEqual([0.1]);
}

async function pressAndHold(page: Page, position: string) {
  await page.getByRole('button', { name: 'Feedback', exact: true }).click();
  await pad(page, position).hover();
  await page.mouse.down();
}

/** What Windows Notepad writes for "Unicode" (little-endian) and "Unicode big endian". */
function utf16(text: string, order: 'le' | 'be'): Uint8Array {
  const le = Buffer.from(`\uFEFF${text}`, 'utf16le');
  return new Uint8Array(order === 'le' ? le : le.swap16());
}

for (const order of ['le', 'be'] as const) {
  test(`a keySound saved as UTF-16 ${order.toUpperCase()} with a byte order mark plays`, async ({ page }) => {
    await loadBasicWith(page, { keySound: utf16('1 1 1 tone.wav 0\r\n1 2 1 tone.wav 0\r\n', order) });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await pressAndHold(page, '0,0');
    await expect.poll(() => starts(page)).toBe(1);
    await page.mouse.up();
  });
}

// 똠 is one of the Hangul syllables CP949 adds to EUC-KR (0x8C 0x63), so this needs the browser's CP949.
test('a keySound saved in CP949 (Korean Windows Notepad "ANSI") plays', async ({ page }) => {
  const tone = await basicTone();
  const keySound = Uint8Array.from([...Buffer.from('1 1 1 '), 0x8C, 0x63, ...Buffer.from('.wav 0\r\n')]);
  await loadBasicWith(page, { keySound, 'sounds/똠.wav': tone });
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await pressAndHold(page, '0,0');
  await expect.poll(() => starts(page)).toBe(1);
  await page.mouse.up();
});

test('lights outside the pad grid open without warnings and light nothing', async ({ page }) => {
  await loadBasicWith(page, { 'keyLED/1 1 1 1': 'o 9 9 a 5\no 1 9 a 5\no 9 1 a 5\no 1 2 a 5\nd 5000\nf 9 9\nf 1 2' });
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /warning/i })).toHaveCount(0);

  await pressAndHold(page, '0,0');
  await expect(pad(page, '0,1').locator('div[style*="background-color"]')).toHaveCSS('background-color', 'rgb(239, 83, 80)');
  await expect(litPads(page)).toHaveCount(1);
  await page.mouse.up();
});

async function openWarnings(page: Page, count: number) {
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  const title = count === 1 ? '1 line not read' : `${count} lines not read`;
  await page.getByRole('button', { name: title, exact: true }).click();
  return page.getByRole('dialog', { name: title, exact: true });
}

// Pad (1, 1) moves to chain 40 of a two-chain pack; the second autoPlay press is on chain 2.
test('step practice through a keySound move past the last chain plays to the end', async ({ page }, info) => {
  await loadBasicWith(page, {
    info: 'title=Browser Test Pack\nproducerName=UniPad Tests\nbuttonX=8\nbuttonY=8\nchain=2\nsquareButton=true',
    keySound: '1 1 1 tone.wav 1 40\n2 2 1 tone.wav 1\n',
    autoPlay: 'd 1000\no 1 1\nd 200\nf 1 1\nd 3000\no 2 1\nd 200\nf 2 1',
  });
  const dialog = await openWarnings(page, 1);
  await expect(dialog).toContainText('1 1 1 tone.wav 1 40');
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();

  const step = page.getByRole('button', { name: 'Play mode: Step', exact: true });
  await step.click();
  for (const [position, presses] of [['0,0', 1], ['1,0', 2]] as const) {
    await expect(guide(page, position)).toBeVisible();
    if (presses === 2) await info.attach('nearest-chain-practice-guide', { body: await page.screenshot(), contentType: 'image/png' });
    await pad(page, position).hover();
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => starts(page)).toBe(presses);
  }
  await expect(step).toHaveAttribute('aria-pressed', 'false');
});

test('a light repeated 2147483647 times without delays leaves the page responsive and ends as its pass ends', async ({ page }) => {
  await loadBasicWith(page, { 'keyLED/1 1 1 2147483647': 'f 1 2\no 1 2 a 5' }, ['keyLED/1 1 1 1']);

  await pressAndHold(page, '0,0');
  let deadline: NodeJS.Timeout | undefined;
  const answered = await Promise.race([
    page.evaluate(() => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 100))),
    new Promise<boolean>((resolve) => { deadline = setTimeout(() => resolve(false), 5000); }),
  ]).finally(() => clearTimeout(deadline));
  expect(answered).toBe(true);
  await expect(pad(page, '0,1').locator('div[style*="background-color"]')).toHaveCSS('background-color', 'rgb(239, 83, 80)');
  await expect(litPads(page)).toHaveCount(1);
  await page.mouse.up();
});

test('non-finite sound coordinates warn about format and the following sound still plays', async ({ page }, info) => {
  const huge = '9'.repeat(400);
  await loadBasicWith(page, { keySound: `1 ${huge} 1 tone.wav 0\n1 1 1 tone.wav 0` });
  const dialog = await openWarnings(page, 1);
  await expect(dialog).toContainText(`1 ${huge} 1 tone.wav 0`);
  await info.attach('sound-number-warning', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();

  await pressAndHold(page, '0,0');
  await expect.poll(() => starts(page)).toBe(1);
  await page.mouse.up();
});

test('a number beyond 32 bits warns about format and the lines after it still work', async ({ page }, info) => {
  const huge = '9'.repeat(400);
  await loadBasicWith(page, {
    keySound: '1 2147483648 1 tone.wav 0\n1 1 1 tone.wav 0',
    'keyLED/1 1 1 1': `o mc ${huge} a 5\no 1 2 a 5\nd 5000\nf 1 2`,
  });
  const dialog = await openWarnings(page, 2);
  await expect(dialog).toContainText('1 2147483648 1 tone.wav 0');
  await expect(dialog).toContainText(`o mc ${huge} a 5`);
  await info.attach('beyond-32-bit-warnings', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();

  await pressAndHold(page, '0,0');
  await expect.poll(() => starts(page)).toBe(1);
  await expect(pad(page, '0,1').locator('div[style*="background-color"]')).toHaveCSS('background-color', 'rgb(239, 83, 80)');
  await page.mouse.up();
});

for (const locale of ['en', 'ko']) for (const width of [390, 844]) {
  test(`${locale} ${width}: one problem mark joins unread lines and sound failures without interrupting play`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 390 });
    await page.context().addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    await openBasicWith(page, {
      keySound: '1 1 1 tone.wav\n' + '\n'.repeat(999) + '  1 x 1 tone.wav  \n1 2 1 missing.wav\n1 3 1 broken.wav',
      'sounds/broken.wav': 'not audio',
    });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const ko = locale === 'ko';
    const lines = ko ? '읽지 못한 줄 2' : '2 lines not read';
    const sounds = ko ? '소리 1개 준비 실패' : "1 sound didn't load";
    const mark = page.getByRole('button', { name: `${lines}, ${sounds}`, exact: true });
    await expect(mark).toHaveText('!');
    await info.attach(`${locale}-${width}-status`, { body: await page.screenshot(), contentType: 'image/png' });
    if (width === 844) {
      await pad(page, '0,0').click();
      await expect.poll(() => page.evaluate(() => window.browserProbe.audio.starts.length)).toBe(1);
    } else {
      await expect(page.getByText(ko ? '가로로 돌려주세요' : 'Rotate to landscape', { exact: true })).toBeVisible();
    }
    await mark.click();
    const menu = page.getByRole('dialog', { name: ko ? '메뉴' : 'Menu', exact: true });
    await expect(menu.getByRole('button', { name: new RegExp(lines) })).toBeVisible();
    await expect(menu.getByRole('button', { name: new RegExp(sounds) })).toBeVisible();
    await info.attach(`${locale}-${width}-menu`, { body: await page.screenshot(), contentType: 'image/png' });
    await menu.getByRole('button', { name: new RegExp(lines) }).click();
    const list = page.getByRole('dialog', { name: lines, exact: true });
    await expect(list.locator('h3')).toHaveText(ko ? ['keySound 형식이 다른 줄 · 1', '없는 소리 파일 · 1'] : ['keySound lines in wrong format · 1', 'Missing sound file · 1']);
    await expect(list.locator('li > span:last-child')).toHaveText(['  1 x 1 tone.wav  ', '1 2 1 missing.wav']);
    await expect(list.locator('li > span:first-child')).toHaveText(['1001', '1002']);
    // Source line numbers must fit their own column, including four digits.
    expect(await list.locator('li > span:first-child').evaluateAll(numbers => numbers.every(number => {
      const range = document.createRange();
      range.selectNodeContents(number);
      return range.getBoundingClientRect().width <= number.getBoundingClientRect().width + 0.5;
    }))).toBe(true);
    await expect(list.locator('h3').first()).toHaveCSS('color', 'rgb(75, 82, 96)');
    await expect(list.locator('li > span:first-child').first()).toHaveCSS('color', 'rgb(75, 82, 96)');
    const link = list.getByRole('link', { name: ko ? '유니팩 만드는 법' : 'How to make a UniPack' });
    await expect(link).toHaveAttribute('href', '/docs/unipack/key-sound');
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(list.locator('p')).toHaveCount(0);
    await expect(list).not.toContainText('format is incorrect');
    await info.attach(`${locale}-${width}-lines`, { body: await page.screenshot(), contentType: 'image/png' });
    await list.getByRole('button', { name: ko ? '뒤로' : 'Back', exact: true }).click();
    await expect(list).toHaveCount(0);
    await mark.click();
    await menu.getByRole('button', { name: new RegExp(sounds) }).click();
    await expect(page.getByRole('dialog', { name: sounds, exact: true }).getByRole('listitem')).toHaveText(['broken.wav']);
  });
}
