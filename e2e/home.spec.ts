import { devices, type Locator, type Page, type Route } from '@playwright/test';
import { test, expect } from './browser';
import { firebaseStorageProbeSource } from './firebase-storage-probe';
import en from '../src/i18n/messages/en.json';
import ko from '../src/i18n/messages/ko.json';

const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.kimjisub.launchpad';
const APP_STORE_URL = 'https://apps.apple.com/app/id6760479102';

const locales = [
  { locale: 'ko', path: '/', title: '좋아하는 곡을 손끝으로 연주하세요', menu: '메뉴 열기', closeMenu: '메뉴 닫기', guideHeading: '첫 팩 연주하기', words: ko },
  { locale: 'en', path: '/en', title: 'Play the songs you love with your fingertips', menu: 'Open menu', closeMenu: 'Close menu', guideHeading: 'Play your first pack', words: en },
] as const;

/** Phones whose own store the page can tell. Only the browser's name matters, so every engine can pose as them. */
const phones = [
  { name: 'Android phone', userAgent: devices['Pixel 7'].userAgent, own: 'google_play', other: 'app_store', action: 'getOnGooglePlay', otherName: 'appStore' },
  { name: 'iPhone', userAgent: devices['iPhone 15'].userAgent, own: 'app_store', other: 'google_play', action: 'getOnAppStore', otherName: 'googlePlay' },
] as const;

/** Phone heights include the space left by browser bars; 768 and 820 cover tablets. */
const sizes = [
  { width: 320, height: 568, aboveFold: true },
  { width: 360, height: 640, aboveFold: true },
  { width: 360, height: 680, aboveFold: true },
  { width: 390, height: 664, aboveFold: true },
  { width: 384, height: 720, aboveFold: true },
  { width: 412, height: 780, aboveFold: true },
  { width: 780, height: 412, aboveFold: false },
  { width: 639, height: 900, aboveFold: true },
  { width: 640, height: 900, aboveFold: false },
  { width: 390, height: 844, aboveFold: true },
  { width: 430, height: 932, aboveFold: true },
  { width: 768, height: 1024, aboveFold: false },
  { width: 820, height: 1180, aboveFold: false },
  { width: 1440, height: 900, aboveFold: true },
] as const;

/** The start links are in the page once per arrangement; only the arrangement on screen counts. */
function heroControls(page: Page) {
  const hero = page.locator('#hero');
  return {
    hero,
    title: hero.getByRole('heading', { level: 1 }),
    play: hero.locator('[data-start-link="web"]:visible'),
    googlePlay: hero.locator('[data-start-link="google_play"]:visible'),
    appStore: hero.locator('[data-start-link="app_store"]:visible'),
    guide: page.locator('#practice a[href="/docs/get-started"]'),
  };
}

/** Which start links are on screen inside `root`, in source order, with their sizes. */
const shownLinks = (root: Locator) => root.locator('a[data-start-link]').evaluateAll(links => links
  .filter(link => (link as HTMLElement).offsetWidth > 0)
  .map(link => {
    const { x, y, width, height } = link.getBoundingClientRect();
    return { link: link.getAttribute('data-start-link'), text: link.textContent, x, y, width, height };
  }));

const bigTextStyle = 'html { font-size: 200% !important; } body, body * { font-family: Verdana, "DejaVu Sans", AppleGothic, sans-serif !important; }';

/**
 * Text and controls of the home page sections whose content is wider than their box (cut off), icons in
 * links squeezed narrower than they are tall by the text beside them, and the page's own sideways
 * overflow. The header, footer and back-to-top button are shared by every page.
 */
async function overflow(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const where = (el: Element) => `${el.closest('section')!.id}: ${(el.closest('a, h3, li') ?? el).textContent?.trim()}`;
    const clipped = [...document.querySelectorAll('#main-content section :is(h1, h2, h3, p, a, li, button)')]
      .filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(where);
    const squeezed = [...document.querySelectorAll('#main-content section a svg')]
      .filter(icon => {
        const { width, height } = icon.getBoundingClientRect();
        return height > 0 && width < height - 0.5;
      })
      .map(where);
    return { page: root.scrollWidth - root.clientWidth, clipped, squeezed };
  });
}

for (const l of locales) {
  test.describe(`${l.locale} home`, () => {
    test.use({ locale: l.locale === 'ko' ? 'ko-KR' : 'en-US' });

    // One page per width: reloading a page in another width cancels the link prefetches the previous
    // width started, which Linux WebKit reports as an uncaught error.
    for (const size of sizes) {
      test.describe(`${size.width}x${size.height}`, () => {
        test.use({ viewport: { width: size.width, height: size.height } });

        if (size.width === 390 || size.width === 1440) {
          test('the download FAQ opens in plain text and matches the page source', async ({ page }, testInfo) => {
            const response = await page.goto(l.path);
            const faq = page.locator('#faq');
            const details = faq.locator('details');
            await expect(faq.locator('details[open]'), 'every answer starts folded').toHaveCount(0);
            // Capture the same section on the old page as well as the new page.
            await details.last().locator('summary').click();
            await testInfo.attach(`faq-${l.locale}-${size.width}`, {
              body: await faq.screenshot(), contentType: 'image/png',
            });
            await expect(details).toHaveCount(8);
            const messages = l.locale === 'ko' ? ko : en;
            const expected = Object.values(messages.faq.items);
            expect(expected[7].q).toBe(l.locale === 'ko' ? 'UniPad는 어디서 받을 수 있나요?' : 'Where can I get UniPad?');
            for (const [index, item] of expected.entries()) {
              await expect(details.nth(index).locator('summary')).toHaveText(item.q);
            }
            await expect(details.last().locator('p')).toBeVisible();
            await expect(details.last().locator('p')).toHaveText(expected[7].a);
            await expect(details.last().locator('p a')).toHaveCount(0);
            expect(await overflow(page)).toEqual({ page: 0, clipped: [], squeezed: [] });
            // Read server HTML, so client-side rendering cannot hide a missing search entry.
            const source = await response!.text();
            const scripts = [...source.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
            const schema = scripts.flatMap(match => JSON.parse(match[1])).find(item => item['@type'] === 'FAQPage');
            expect(schema.mainEntity).toEqual(expected.map(item => ({
              '@type': 'Question', name: item.q,
              acceptedAnswer: { '@type': 'Answer', text: item.a },
            })));
          });
        }

        for (const bigText of [false, true]) {
          test(`title, introduction, three start links and the lower sections fit${bigText ? ' at 200% text' : ''}`, async ({ page }, info) => {
            await page.goto(l.path);
            await expect(page.locator('html')).toHaveAttribute('lang', l.locale);
            // A larger default font size scales everything set in rem, as the browser setting does. Pages use
            // the system font, so a wide one stands in for the widest of them: Verdana where it is installed,
            // otherwise Linux's DejaVu Sans, which is as wide. Neither has Hangul; Windows draws it in Malgun
            // Gothic, wider than the Mac's default, so Macs take AppleGothic, which is wider still.
            if (bigText) {
              await page.addStyleTag({ content: bigTextStyle });
            }
            const c = heroControls(page);
            await info.attach(`home-${l.locale}-${size.width}x${size.height}-${bigText ? 'large' : 'default'}`, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });

            const cssWidth = await page.evaluate(() => document.documentElement.clientWidth);
            // Native WebKit reserves an 8px scrollbar inside the requested viewport on macOS.
            expect((await c.title.innerText()).replace(/\s+/g, ' ')).toBe(l.title);
            await expect(c.hero.getByText(l.words.hero.description, { exact: true })).toBeVisible();
            for (const control of [c.title, c.play, c.googlePlay, c.appStore, c.guide]) {
              await expect(control).toBeVisible();
              const box = (await control.boundingBox())!;
              expect(box.x).toBeGreaterThanOrEqual(0);
              expect(box.x + box.width).toBeLessThanOrEqual(size.width + 0.5);
            }
            expect(await overflow(page)).toEqual({ page: 0, clipped: [], squeezed: [] });

            if (!bigText && size.aboveFold) {
              const fold = [c.play, c.googlePlay, c.appStore];
              const measurements = await Promise.all(fold.map(async control => {
                const box = (await control.boundingBox())!;
                return { text: await control.innerText(), ...box, bottom: box.y + box.height };
              }));
              await info.attach('first-screen-buttons', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
              for (const box of measurements) {
                expect(box.y, 'starts inside the first screen').toBeGreaterThanOrEqual(0);
                expect(box.bottom, 'above the fold').toBeLessThanOrEqual(size.height);
              }
              // A computer plays in the browser, so the web player is the one large button and comes first.
              const [play, googlePlay, appStore] = measurements;
              if (cssWidth < 640) expect(play.width).toBeCloseTo(cssWidth - 40, 0);
              // Firefox lays out in 1/60 px units and can report 56px as 55.99997.
              expect(play.height).toBeGreaterThanOrEqual((cssWidth < 640 ? 56 : 64) - 0.01);
              for (const store of [googlePlay, appStore]) {
                expect(store.height, 'easy to press').toBeGreaterThanOrEqual(44 - 0.01);
                expect(play.height * play.width).toBeGreaterThan(2 * store.height * store.width);
              }
              expect(appStore.x, 'left to right as in the source').toBeGreaterThan(googlePlay.x);
              const pads = (await c.hero.locator('canvas').boundingBox())!;
              for (const box of measurements) expect(box.bottom).toBeLessThanOrEqual(pads.y);
              expect((size.height - pads.y) / pads.height, 'share of the pads on the first screen').toBeGreaterThan(0.35);
              const nameLines = await c.hero.locator('.stores-web a span').evaluateAll(names => names.map(name => Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight))));
              expect(nameLines, 'every name on one line').toEqual([1, 1, 1]);
            }

            if (!bigText) {
              const smallText = await c.hero.evaluate(hero =>
                [...hero.querySelectorAll('*')]
                  .filter(el => [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()))
                  .filter(el => !el.closest('.sr-only') && parseFloat(getComputedStyle(el).fontSize) < 12)
                  .map(el => el.textContent));
              expect(smallText, 'text under 12px').toEqual([]);
            }
          });
        }
      });
    }

    test('start links and the guides go to their destinations', async ({ page }) => {
      await page.goto(l.path);
      const c = heroControls(page);
      await expect(c.play).toHaveAttribute('href', '/play');
      await expect(c.googlePlay).toHaveAttribute('href', GOOGLE_PLAY_URL);
      await expect(c.appStore).toHaveAttribute('href', APP_STORE_URL);
      for (const store of [c.googlePlay, c.appStore]) await expect(store).toHaveAttribute('target', '_blank');

      const cta = page.locator('#cta');
      await expect(cta.getByRole('link', { name: /Google Play/ })).toHaveAttribute('href', GOOGLE_PLAY_URL);
      await expect(cta.getByRole('link', { name: /App Store/ })).toHaveAttribute('href', APP_STORE_URL);
      await expect(page.getByText(/Coming Soon|출시 예정|개발 중/)).toHaveCount(0);

      for (const [section, href] of [['make', '/docs/unipack'], ['make', '/docs/guide#skins'], ['make', '/docs/guide#launchpad'], ['faq', '/docs/guide#faq']]) {
        await expect(page.locator(`#${section} a[href="${href}"]`)).toBeVisible();
      }

      await c.guide.click();
      await expect(page).toHaveURL('/docs/get-started');
      await expect(page.getByRole('heading', { level: 2, name: l.guideHeading })).toBeVisible();
    });

    test('keyboard reaches the web player, Google Play, App Store and the light switch in order with a visible focus ring', async ({ page, browserName }) => {
      // Safari moves focus to links only with Option+Tab unless the user changes a setting.
      const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
      await page.goto(l.path);
      const c = heroControls(page);
      await expect(c.hero.locator('[data-lights-toggle]')).toBeVisible();
      await page.keyboard.press(tab);
      await expect(page.locator(':focus')).toHaveAttribute('href', '#main-content');
      for (let i = 0; i < 20; i++) {
        if (await c.play.evaluate(el => el === document.activeElement)) break;
        await page.keyboard.press(tab);
      }
      for (const [index, control] of [c.play, c.googlePlay, c.appStore, c.hero.locator('[data-lights-toggle]')].entries()) {
        if (index > 0) await page.keyboard.press(tab);
        await expect(control).toBeFocused();
        const ring = await control.evaluate(el => {
          const style = getComputedStyle(el);
          return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
        });
        expect(ring.style).not.toBe('none');
        expect(ring.width).toBeGreaterThan(0);
      }
    });

    test('phone menu opens with both app stores and closes', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(l.path);
      const open = page.getByRole('button', { name: l.menu });
      await expect(open).toBeInViewport({ ratio: 1 });
      await open.click();
      const close = page.getByRole('button', { name: l.closeMenu });
      await expect(close).toHaveAttribute('aria-expanded', 'true');
      const menu = page.locator(`#${await close.getAttribute('aria-controls')}`);
      await expect(menu.locator(`a[href="${APP_STORE_URL}"]`)).toBeVisible();
      await expect(menu.locator(`a[href="${GOOGLE_PLAY_URL}"]`)).toBeVisible();
      await close.click();
      await expect(page.getByRole('button', { name: l.menu })).toHaveAttribute('aria-expanded', 'false');
      await expect(menu.locator(`a[href="${APP_STORE_URL}"]`)).toBeHidden();
    });
  });
}

for (const phone of phones) {
  test.describe(`on an ${phone.name}`, () => {
    test.use({ userAgent: phone.userAgent });

    for (const l of locales) {
      test.describe(l.locale, () => {
        test.use({ locale: l.locale === 'ko' ? 'ko-KR' : 'en-US' });

        for (const size of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 664 }, { width: 390, height: 760 }]) {
          test(`its own store is the one large button on the first screen at ${size.width}x${size.height}`, async ({ page }, info) => {
            await page.setViewportSize(size);
            await page.goto(l.path);
            const { stores } = l.words;
            const expected = [
              { link: phone.own, text: stores[phone.action] },
              { link: 'web', text: stores.web },
              { link: phone.other, text: stores[phone.otherName] },
            ];
            await info.attach('first-screen', { body: await page.screenshot(), contentType: 'image/png' });
            for (const section of ['#hero', '#cta']) {
              const links = await shownLinks(page.locator(section));
              expect(links.map(({ link, text }) => ({ link, text })), `${section} in reading order`).toEqual(expected);
              const [own, ...small] = links;
              const column = await page.evaluate(() => document.documentElement.clientWidth - 40);
              expect(own.width).toBeCloseTo(column, 0);
              expect(own.height).toBeGreaterThanOrEqual(56 - 0.01);
              for (const link of small) {
                expect(link.height, `${link.text} is easy to press`).toBeGreaterThanOrEqual(44 - 0.01);
                expect(link.y).toBeGreaterThanOrEqual(own.y + own.height);
              }
              expect(small[0].x, 'left to right as in the source').toBeLessThan(small[1].x);
            }
            const last = (await shownLinks(page.locator('#hero'))).at(-1)!;
            expect(last.y + last.height, 'all three without scrolling').toBeLessThanOrEqual(size.height);
            const pads = (await page.locator('#hero canvas').boundingBox())!;
            expect((size.height - pads.y) / pads.height, 'share of the pads on the first screen').toBeGreaterThan(0.6);
            expect(await overflow(page)).toEqual({ page: 0, clipped: [], squeezed: [] });
            await page.addStyleTag({ content: bigTextStyle });
            expect(await overflow(page), 'at 200% text').toEqual({ page: 0, clipped: [], squeezed: [] });
          });
        }
      });
    }

    test('the keyboard visits only the three links on screen, in the order they are seen', async ({ page, browserName }) => {
      const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
      await page.setViewportSize({ width: 390, height: 760 });
      await page.goto('/');
      const focused = () => page.evaluate(() => document.activeElement!.closest('#hero') && document.activeElement!.getAttribute('data-start-link'));
      const visited: (string | null)[] = [];
      for (let i = 0; i < 20 && visited.length < 4; i++) {
        await page.keyboard.press(tab);
        const link = await focused();
        if (link || visited.length) visited.push(link);
      }
      // The light switch follows the links.
      expect(visited).toEqual([phone.own, 'web', phone.other, null]);
    });

    test('its button is there before the site\'s scripts run, and nothing moves when they do', async ({ page, browserName }) => {
      await page.setViewportSize({ width: 390, height: 760 });
      let startScripts = () => {};
      const held = new Promise<void>(resolve => { startScripts = resolve; });
      await page.route('**/_next/static/chunks/**/*.js', async route => { await held; await route.continue(); });
      await page.goto('/', { waitUntil: 'commit' });
      const own = page.locator(`#hero [data-start-link="${phone.own}"]:visible`);
      await expect(own).toBeVisible();
      const before = await shownLinks(page.locator('#hero'));
      expect(before.map(({ link }) => link)).toEqual([phone.own, 'web', phone.other]);
      await page.evaluate(() => {
        Reflect.set(window, 'shift', 0);
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) Reflect.set(window, 'shift', (Reflect.get(window, 'shift') as number) + (entry as unknown as { value: number }).value);
        }).observe({ type: 'layout-shift', buffered: true });
      });
      startScripts();
      // Downloading and starting the scripts is preparation, not part of the wait for the switch.
      await page.waitForLoadState('load');
      await expect(page.locator('#hero [data-lights-toggle]')).toBeVisible();
      expect(await shownLinks(page.locator('#hero'))).toEqual(before);
      if (browserName === 'chromium') expect(await page.evaluate(() => Reflect.get(window, 'shift'))).toBeLessThan(0.001);
    });

    const shown = async (page: Page) => (await shownLinks(page.locator('#hero'))).map(({ link }) => link);

    test('its button also shows after opening the home page from a link inside the site', async ({ page, checkedPage }) => {
      await page.setViewportSize({ width: 390, height: 760 });
      await page.goto('/docs');
      await checkedPage.navigate(() => page.locator('nav#navigation').getByRole('link', { name: 'UniPad', exact: true }).click());
      await expect.poll(() => shown(page)).toEqual([phone.own, 'web', phone.other]);
    });

    test('its button stays after changing the language', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 760 });
      await page.goto('/');
      await expect(page.locator('#hero [data-lights-toggle]')).toBeVisible();
      const from = await page.locator('html').getAttribute('lang');
      await page.getByRole('button', { name: from === 'ko' ? 'Switch to English' : '한국어로 전환' }).click();
      const words = from === 'ko' ? en : ko;
      await expect(page.locator(`#hero [data-start-link="${phone.own}"]:visible`)).toHaveText(words.stores[phone.action]);
      expect(await shown(page)).toEqual([phone.own, 'web', phone.other]);
    });

    test('both stores show alike from 640 CSS pixels up and in landscape', async ({ page }) => {
      for (const size of [{ width: 639, height: 900, own: true }, { width: 640, height: 900, own: false }, { width: 568, height: 320, own: false }, { width: 780, height: 412, own: false }]) {
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.goto('/');
        // Ask for the exact available width even when a native scrollbar consumes part of the viewport.
        const gutter = await page.evaluate(() => innerWidth - document.documentElement.clientWidth);
        if (gutter) await page.setViewportSize({ width: size.width + gutter, height: size.height });
        const links = (await shownLinks(page.locator('#hero'))).map(({ link }) => link);
        expect(links, `${size.width}x${size.height}`).toEqual(size.own ? [phone.own, 'web', phone.other] : ['google_play', 'app_store', 'web']);
      }
    });
  });
}

const PALETTES = [
  ['#fff4dc', '#ffc04d', '#ff8f00', '#b85c0a', '#5b3a1f'],
  ['#e6fbff', '#58dbee', '#00b8d4', '#0b7d93', '#1c4c5a'],
];

/** Reads the middle of each of the first screen's 64 pads from the canvas: the index of its palette, or -1 when dark. */
async function watchPads(page: Page, duration: number) {
  return page.evaluate(async ({ palettes, duration }) => {
    const canvas = document.querySelector<HTMLCanvasElement>('#hero canvas')!;
    const context = canvas.getContext('2d')!;
    const read = () => {
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      return Array.from({ length: 64 }, (_, i) => {
        const pitch = canvas.width / 8;
        const x = Math.round((i % 8 + 0.5) * pitch);
        const y = Math.round((Math.floor(i / 8) + 0.5) * pitch);
        const at = (y * canvas.width + x) * 4;
        const color = `#${[0, 1, 2].map(c => data[at + c].toString(16).padStart(2, '0')).join('')}`;
        return palettes.findIndex(palette => palette.includes(color));
      });
    };
    const samples: number[][] = [];
    const end = performance.now() + duration;
    do {
      samples.push(read());
      await new Promise(resolve => setTimeout(resolve, 40));
    } while (performance.now() < end);
    return samples;
  }, { palettes: PALETTES, duration });
}

const litPads = (sample: number[]) => sample.flatMap((palette, i) => (palette >= 0 ? [i] : []));
const ringsFrom = (pad: number, other: number) => Math.round(Math.hypot(Math.floor(pad / 8) - Math.floor(other / 8), (pad % 8) - (other % 8)));

/** Frames asked for in the next second. The page may ask for a stray one as it settles; moving lights ask for one after another. */
async function framesAsked(page: Page) {
  return page.evaluate(async () => {
    let frames = 0;
    const original = window.requestAnimationFrame;
    window.requestAnimationFrame = callback => { frames++; return original(callback); };
    await new Promise(resolve => setTimeout(resolve, 1000));
    window.requestAnimationFrame = original;
    return frames;
  });
}

test.describe('the lights on the pads', () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  const toggle = (page: Page) => page.locator('#hero [data-lights-toggle]');

  test('one press at a time spreads in one colour, on and on', async ({ page }) => {
    await page.goto('/');
    await expect(toggle(page)).toBeVisible();
    // Past five seconds they are still moving; that is why they have a stop button.
    await page.waitForTimeout(5_000);
    const samples = await watchPads(page, 4_500);
    for (const sample of samples) {
      const lit = litPads(sample);
      expect(new Set(lit.map(i => sample[i])).size, 'colours at once').toBeLessThanOrEqual(1);
      if (!lit.length) continue;
      const presses = Array.from({ length: 64 }, (_, i) => i).filter(centre => lit.every(i => ringsFrom(centre, i) <= 3));
      expect(presses.length, `one press explains ${lit}`).toBeGreaterThan(0);
    }
    expect(samples.some(sample => litPads(sample).length > 0)).toBe(true);
    expect(new Set(samples.map(sample => sample.join())).size, 'pictures seen').toBeGreaterThan(5);
  });

  test('the canvas lies exactly on the pads of the picture, on a phone and on a computer', async ({ page }) => {
    for (const viewport of [{ width: 390, height: 760 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/');
      const picture = (await page.locator('#hero img').boundingBox())!;
      const pads = (await page.locator('#hero canvas').boundingBox())!;
      expect(picture.width / picture.height).toBeCloseTo(2622 / 1206, 1);
      expect(Math.abs(pads.x - picture.x - picture.width * 0.282)).toBeLessThan(1);
      expect(Math.abs(pads.y - picture.y)).toBeLessThan(1);
      expect(Math.abs(pads.width - picture.width * 0.4363)).toBeLessThan(1);
      expect(Math.abs(pads.height - picture.height * 0.953)).toBeLessThan(1);
    }
  });

  test('the button stops them and starts them again', async ({ page }) => {
    await page.goto('/');
    await expect(toggle(page)).toHaveAccessibleName(ko.lights.pause);
    const box = (await toggle(page).boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44 - 0.01);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAccessibleName(ko.lights.play);
    await page.waitForTimeout(500);
    expect(new Set((await watchPads(page, 1_500)).map(sample => sample.join())).size, 'the picture stands still').toBe(1);
    await expect.poll(() => framesAsked(page)).toBe(0);
    await toggle(page).click();
    await expect.poll(async () => new Set((await watchPads(page, 1_000)).map(sample => sample.join())).size).toBeGreaterThan(1);
  });

  test('they ask for no frames while no pads are on screen', async ({ page }) => {
    await page.goto('/');
    await expect(toggle(page)).toBeVisible();
    await page.locator('#make').evaluate(section => section.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(page.locator('#hero canvas')).not.toBeInViewport();
    await expect(page.locator('#cta canvas')).not.toBeInViewport();
    await page.waitForTimeout(1_000);
    await expect.poll(() => framesAsked(page)).toBe(0);
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await expect.poll(async () => new Set((await watchPads(page, 1_000)).map(sample => sample.join())).size).toBeGreaterThan(1);
  });

  test('a press cuts them off and spreads from the pressed pad', async ({ page }) => {
    await page.goto('/');
    await expect(toggle(page)).toBeVisible();
    const canvas = page.locator('#hero canvas');
    const box = (await canvas.boundingBox())!;
    // Handlers on the window run after the page's own, so the first look already sees the new light.
    await page.evaluate(() => {
      const pressed = new Promise<void>(resolve => addEventListener('pointerdown', () => resolve(), { once: true }));
      Reflect.set(window, 'padPressed', pressed);
    });
    const [samples] = await Promise.all([
      page.evaluate(() => Reflect.get(window, 'padPressed') as Promise<void>).then(() => watchPads(page, 600)),
      page.mouse.click(box.x + box.width * 15 / 16, box.y + box.height / 16),
    ]);
    // The pad in the top right corner; the automatic lights stay away for a second after it goes dark.
    for (const sample of samples) for (const pad of litPads(sample)) expect(ringsFrom(7, pad)).toBeLessThanOrEqual(3);
    expect(new URL(page.url()).pathname).toBe('/');
    expect(await canvas.evaluate(el => getComputedStyle(el).touchAction), 'a swipe over the pads scrolls').toBe('auto');
  });
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce', locale: 'ko-KR', viewport: { width: 1440, height: 900 } });

  test('one still picture of lit pads shows until the visitor starts the lights', async ({ page }) => {
    await page.goto('/');
    const toggle = page.locator('#hero [data-lights-toggle]');
    await expect(toggle).toHaveAccessibleName(ko.lights.play);
    await page.waitForTimeout(1_000);
    await expect.poll(() => framesAsked(page)).toBe(0);
    const still = await watchPads(page, 1_500);
    expect(new Set(still.map(sample => sample.join())).size).toBe(1);
    expect(litPads(still[0]).length).toBeGreaterThan(0);
    await toggle.click();
    await expect.poll(async () => new Set((await watchPads(page, 1_000)).map(sample => sample.join())).size).toBeGreaterThan(1);
  });
});

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false, locale: 'ko-KR' });

  test('the title, the web player, both stores, the guide and lower sections are shown', async ({ page }) => {
    await page.goto('/');
    const c = heroControls(page);
    for (const control of [c.title, c.play, c.googlePlay, c.appStore, c.guide]) await expect(control).toBeVisible();
    expect((await shownLinks(c.hero)).map(({ link }) => link)).toEqual(['web', 'google_play', 'app_store']);
    await expect(page.locator('#hero [data-lights-toggle]'), 'nothing moves, so there is nothing to stop').toHaveCount(0);
    await expect(page.locator('#cta').getByRole('link', { name: /App Store/ })).toBeVisible();
    await expect(page.locator('#faq').getByRole('heading', { level: 2 })).toBeVisible();
  });
});

test.describe('start button presses on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: 'ko-KR' });

  const EVENTS_KEY = 'e2e:home-start-events';
  const FAILED_KEY = 'e2e:home-start-failed';
  const storeHosts = /^https:\/\/(play\.google\.com|apps\.apple\.com)\//;

  /**
   * Keeps every home start event Firebase hands to gtag in session storage: the web button opens /play
   * as a new document, and the record must be made before the home page goes away. Only the event name,
   * the names of its parameters and the page that handed it over are kept: a web-button press that
   * replaces the home page is handed over by /play, as the home page may leave before analytics starts. `failing` makes gtag throw on those events instead, after
   * noting the event name under `reachedKey`, so a test sees the failure was really met. `heroBound` is
   * set on the window once the first screen listens for presses.
   */
  async function prepare(page: Page, { failing = false } = {}) {
    await page.addInitScript(({ key, reachedKey, failing }) => {
      const listen = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<EventTarget['addEventListener']>) {
        if ((this as Element).id === 'hero' && args[0] === 'click') Reflect.set(window, 'heroBound', true);
        return listen.apply(this, args);
      };
      // Registered on the window, so it runs after every handler on the page.
      addEventListener('click', event => {
        const link = (event.target as Element).closest('a');
        Reflect.set(window, 'lastPress', { href: link?.href, cancelled: event.defaultPrevented });
      });
      const layer: IArguments[] = ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ??= []);
      const push = layer.push.bind(layer);
      layer.push = (...entries: IArguments[]) => {
        for (const entry of entries) {
          const [command, name, params] = Array.from(entry);
          if (command !== 'event' || typeof name !== 'string' || !name.startsWith('home_')) continue;
          if (failing) {
            sessionStorage.setItem(reachedKey, JSON.stringify([...JSON.parse(sessionStorage.getItem(reachedKey) ?? '[]'), name]));
            throw new Error(`analytics failed: ${name}`);
          }
          const events = JSON.parse(sessionStorage.getItem(key) ?? '[]');
          events.push({ name, params: Object.keys((params as object | undefined) ?? {}).sort(), page: location.pathname });
          sessionStorage.setItem(key, JSON.stringify(events));
        }
        return push(...entries);
      };
    }, { key: EVENTS_KEY, reachedKey: FAILED_KEY, failing });
    // The stores open in a new tab; answer them locally so nothing leaves the test.
    await page.context().route(storeHosts, route => route.fulfill({ contentType: 'text/html', body: '<title>store</title>' }));
  }

  type Recorded = { name: string; params: string[]; page: string };
  const recorded = (page: Page) => page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? '[]') as Recorded[], EVENTS_KEY);
  const recordedNames = (page: Page) => recorded(page).then(events => events.map(e => e.name));
  /** The web-button press the home page leaves for /play; it must be gone once /play has taken it. */
  const heldPress = (page: Page) => page.evaluate(() => sessionStorage.getItem('unipad:home-start-held-press'));
  const storeEvents = [
    { name: 'home_google_play_click', params: ['send_to'], page: '/' },
    { name: 'home_app_store_click', params: ['send_to'], page: '/' },
  ];
  const webEvent = { name: 'home_web_click', params: ['send_to'], page: '/play' };

  /**
   * /play sends the web-button press the home page held, once its own analytics has started; wait for that,
   * then a little longer, so a second copy would show. Analytics on /play took up to 8.3 s to start in
   * Firefox on this Mac (15 runs, 2026-12-02) and over 5 s on the Windows runner.
   */
  async function webPressSentOnPlay(page: Page, expected: Recorded[]) {
    await expect.poll(() => recorded(page), { timeout: 15_000 }).toEqual(expected);
    expect(await heldPress(page)).toBeNull();
    await page.waitForTimeout(500);
    expect(await recorded(page)).toEqual(expected);
  }

  /** The click handler is ready even when Firebase cannot finish starting. Keep its default 5 s limit. */
  const heroBound = (page: Page) => expect.poll(() => page.evaluate(() => Reflect.get(window, 'heroBound') === true),
    { message: 'home click handler is ready' }).toBe(true);

  async function heroListening(page: Page) {
    await heroBound(page);
    // Storage preparation is separate from press delivery: Firefox analytics startup measured up to
    // 8.3 s on Mac (15 runs), and consecutive Windows opens took 4.582 s + 1.900 s before more setup.
    // Use the same 15 s startup budget as /play above; assertions after each press keep their 5 s limit.
    await expect.poll(() => page.evaluate(() => ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? [])
      .some(entry => entry[0] === 'config')),
    { message: 'home analytics initialization completes before presses', timeout: 15_000 }).toBe(true);
  }

  /**
   * Presses a store button and checks the press went through: the browser saw it uncancelled, and the store
   * opened in a new page. Playwright's WebKit opens no page for a link to a new tab at all (tried 2026-12-02,
   * with and without `noopener`), so there only the first part is checked.
   */
  async function openStore(page: Page, link: ReturnType<Page['locator']>, url: string, browserName: string) {
    const opening = browserName === 'webkit' ? undefined : page.context().waitForEvent('page');
    await link.click();
    expect(await page.evaluate(() => Reflect.get(window, 'lastPress'))).toEqual({ href: url, cancelled: false });
    if (!opening) return;
    const opened = await opening;
    await expect(opened).toHaveURL(url);
    await opened.close();
  }

  test('each press of the three start buttons is recorded once, and only on the first screen', async ({ page, checkedPage, browserName }) => {
    // Page views wait for Remote Config; start-button records must be independent of it.
    const held: Route[] = [];
    await page.context().route('**/firebaseremoteconfig.googleapis.com/**', route => { held.push(route); });
    await prepare(page);
    await page.goto('/');
    await heroListening(page);
    await expect.poll(() => held.length).toBeGreaterThan(0);
    expect(await page.evaluate(() => ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? [])
      .some(entry => entry[0] === 'event' && entry[1] === 'page_view'))).toBe(false);
    const c = heroControls(page);

    // The same store buttons further down the page are not the first screen's.
    await openStore(page, page.locator('#cta').getByRole('link', { name: /Google Play/ }), GOOGLE_PLAY_URL, browserName);
    await openStore(page, c.googlePlay, GOOGLE_PLAY_URL, browserName);
    await openStore(page, c.appStore, APP_STORE_URL, browserName);
    await expect.poll(() => recordedNames(page)).toEqual(['home_google_play_click', 'home_app_store_click']);

    await page.locator('#hero canvas').click();
    expect(await recordedNames(page), 'decorative pads are not player input or start presses').toEqual(['home_google_play_click', 'home_app_store_click']);

    // The web button replaces the page: the home page leaves its press to /play, which sends it once.
    await checkedPage.navigate(() => c.play.click(), { waitForDocument: true });
    await expect(page).toHaveURL('/play');
    // Nothing but the event's destination goes with it: no address, pack or identifier.
    await webPressSentOnPlay(page, [...storeEvents, webEvent]);
  });

  for (const phone of phones) {
    test.describe(phone.name, () => {
      test.use({ userAgent: phone.userAgent });

      test('the large button and the small links are recorded under the same names', async ({ page, checkedPage, browserName }) => {
        await prepare(page);
        await page.goto('/');
        await heroListening(page);
        const c = heroControls(page);
        await openStore(page, c.googlePlay, GOOGLE_PLAY_URL, browserName);
        await openStore(page, c.appStore, APP_STORE_URL, browserName);
        await expect.poll(() => recorded(page)).toEqual(storeEvents);
        await checkedPage.navigate(() => c.play.click(), { waitForDocument: true });
        await expect(page).toHaveURL('/play');
        await webPressSentOnPlay(page, [...storeEvents, webEvent]);
      });
    });
  }

  for (const condition of ['blocked', 'failing'] as const) {
    test(`with analytics ${condition}, the three start buttons still go to their destinations`, async ({ page, context, checkedPage, browserName }) => {
      if (condition === 'blocked') {
        // As a blocker does: no request reaches Firebase or Google Analytics.
        await context.route(/^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|googletagmanager\.com|google-analytics\.com)\//,
          route => route.abort('blockedbyclient'));
      }
      await prepare(page, { failing: condition === 'failing' });
      await page.goto('/');
      // A blocked service need never queue a page view. Navigation needs only the click handler;
      // the failing-sink case also waits for analytics so every press reaches that sink.
      if (condition === 'blocked') await heroBound(page);
      else await heroListening(page);
      const c = heroControls(page);

      await openStore(page, c.googlePlay, GOOGLE_PLAY_URL, browserName);
      await openStore(page, c.appStore, APP_STORE_URL, browserName);
      await checkedPage.navigate(() => c.play.click(), { waitForDocument: true });
      await expect(page).toHaveURL('/play');
      if (condition === 'failing') {
        // Every press met the failing record, the web one on /play, and none was recorded.
        await expect.poll(() => page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? '[]'), FAILED_KEY))
          .toEqual(['home_google_play_click', 'home_app_store_click', 'home_web_click']);
        expect(await recorded(page)).toEqual([]);
      }
      // /play took the held press whether or not it could be sent.
      await expect.poll(() => heldPress(page)).toBeNull();
    });
  }

  test('a press is recorded at once while remote config is still loading', async ({ page, checkedPage, browserName }) => {
    // Remote config can take up to its 10 s fetch timeout. Hold it for the whole test: the record must not
    // wait for it, or the web button, which replaces the page, loses its press.
    const held: Route[] = [];
    await page.context().route('**/firebaseremoteconfig.googleapis.com/**', route => { held.push(route); });
    await prepare(page);
    await page.goto('/');
    // The first screen listens and analytics has started; the page view is not awaited, as it still waits
    // for remote config.
    await heroListening(page);
    await expect.poll(() => held.length).toBeGreaterThan(0);
    expect(await page.evaluate(() => ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? [])
      .some(entry => entry[0] === 'event' && entry[1] === 'page_view'))).toBe(false);
    const c = heroControls(page);

    await openStore(page, c.googlePlay, GOOGLE_PLAY_URL, browserName);
    await openStore(page, c.appStore, APP_STORE_URL, browserName);
    await expect.poll(() => recorded(page)).toEqual(storeEvents);
    await checkedPage.navigate(() => c.play.click(), { waitForDocument: true });
    await expect(page).toHaveURL('/play');
    // /play holds remote config too, and still sends the press.
    await webPressSentOnPlay(page, [...storeEvents, webEvent]);
  });

  type SlowStorage = {
    delayed: number; firstOpenAt: number; releasedAt: number;
    opens: { name: string; requestedAt: number; answeredAt: number | null }[];
  };

  test('start button records still work after slow native analytics storage preparation', async ({ page, checkedPage, browserName }, info) => {
    // The waits below add up to about 70 s; let the one that runs out report itself in every browser.
    test.setTimeout(90_000);
    // Keep native open results and errors. Delay delivery of successful support probes for six seconds,
    // representing the consecutive 4.582 s + 1.900 s opens seen on Windows. Later opens run normally.
    // Every open's request and native answer times are kept, so a failure shows which database it waited for.
    await page.addInitScript(() => {
      if (location.pathname !== '/') return;
      const open = IDBFactory.prototype.open;
      const state: SlowStorage = { delayed: 0, firstOpenAt: 0, releasedAt: 0, opens: [] };
      Reflect.set(window, 'slowAnalyticsStorage', state);
      IDBFactory.prototype.open = function (...args: Parameters<IDBFactory['open']>) {
        const request = open.apply(this, args);
        const record: SlowStorage['opens'][number] = { name: args[0], requestedAt: performance.now(), answeredAt: null };
        state.opens.push(record);
        for (const answer of ['success', 'error']) request.addEventListener(answer, () => { record.answeredAt ??= performance.now(); });
        if (args[0] !== 'validate-browser-context-for-indexeddb-analytics-module') return request;
        if (!state.firstOpenAt) state.firstOpenAt = performance.now();
        request.addEventListener('success', event => {
          const remaining = state.firstOpenAt + 6000 - performance.now();
          if (remaining <= 0) return;
          event.stopImmediatePropagation();
          state.delayed++;
          setTimeout(() => {
            state.releasedAt = performance.now();
            request.dispatchEvent(new Event('success'));
          }, Math.ceil(remaining) + 1);
        }, { once: true });
        return request;
      };
    });
    await prepare(page);
    await page.goto('/');
    const readStorage = () => page.evaluate(() => Reflect.get(window, 'slowAnalyticsStorage') as SlowStorage);
    let storage: SlowStorage | undefined;
    try {
      // The delay is this test's own, so it must not use up the startup budget of heroListening: a Windows
      // runner then took over 8 s to create the SDK's three databases (0.1-0.3 s in six other runs).
      await expect.poll(async () => (await readStorage()).releasedAt,
        { message: 'the delayed storage probe is released', timeout: 15_000 }).toBeGreaterThan(0);
      await heroListening(page);
      storage = await readStorage();
      expect(storage!.delayed).toBeGreaterThan(0);
      expect(storage!.releasedAt - storage!.firstOpenAt).toBeGreaterThanOrEqual(6000);
      const c = heroControls(page);
      await openStore(page, c.googlePlay, GOOGLE_PLAY_URL, browserName);
      await expect.poll(() => recorded(page)).toEqual([storeEvents[0]]);
      await checkedPage.navigate(() => c.play.click(), { waitForDocument: true });
      await expect(page).toHaveURL('/play');
      await webPressSentOnPlay(page, [storeEvents[0], webEvent]);
    } finally {
      storage ??= await readStorage();
      await info.attach('slow-native-storage', { body: JSON.stringify(storage), contentType: 'application/json' });
    }
  });

  test('analytics support can reopen its empty probe while another connection is still open', async ({ page }, info) => {
    // The Windows failure had a pending probe deletion followed by an unfinished probe open.
    // Keep a real native connection open to make that queue barrier deterministic, without fake
    // open results, clock changes or an extended deadline. This page runs no application scripts.
    await page.route('**/sdk-storage-probe', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Storage probe</title>' }));
    await page.goto('/sdk-storage-probe');
    await page.evaluate(source => {
      const script = document.createElement('script');
      script.textContent = `window.runFirebaseProbe = (${source});`;
      document.head.append(script);
      const validate = Reflect.get(window, 'runFirebaseProbe') as () => Promise<boolean>;
      const original = IDBFactory.prototype.open;
      let first = true;
      let release = () => {};
      IDBFactory.prototype.open = function (...args: Parameters<IDBFactory['open']>) {
        const request = original.apply(this, args);
        if (first && args[0] === 'validate-browser-context-for-indexeddb-analytics-module') {
          first = false;
          request.addEventListener('success', () => {
            const database = request.result;
            const close = database.close.bind(database);
            database.close = () => {};
            release = () => { database.close = close; close(); };
          });
        }
        return request;
      };
      Reflect.set(window, 'releaseFirebaseProbe', () => { IDBFactory.prototype.open = original; release(); });
      const state = { first: false, second: false, errors: [] as string[] };
      Reflect.set(window, 'firebaseProbeState', state);
      void validate().then(value => {
        state.first = value;
        return validate();
      }).then(value => { state.second = value; }, error => { state.errors.push(String(error)); });
    }, firebaseStorageProbeSource());
    try {
      await expect.poll(() => page.evaluate(() => Reflect.get(window, 'firebaseProbeState')))
        .toEqual({ first: true, second: true, errors: [] });
    } finally {
      await info.attach('native-probe-state', { body: JSON.stringify(await page.evaluate(() => Reflect.get(window, 'firebaseProbeState'))), contentType: 'application/json' });
      await page.evaluate(() => (Reflect.get(window, 'releaseFirebaseProbe') as () => void)());
    }
  });

  test('a web press made while analytics is still fetching its settings is recorded on /play', async ({ page, checkedPage }) => {
    // Firebase waits for its analytics settings before handing any event to gtag. Hold them on the home page
    // only: a record still waiting there when the web button replaces the page would be lost with it.
    const held: Route[] = [];
    let holding = true;
    await page.context().route('https://firebase.googleapis.com/**', route => {
      if (holding) held.push(route);
      else void route.fallback();
    });
    await prepare(page);
    await page.goto('/');
    // Analytics has not started: it passes no settings to gtag until Firebase has its own.
    await heroBound(page);
    await expect.poll(() => held.length).toBeGreaterThan(0);
    expect(await page.evaluate(() => ((window as unknown as { dataLayer?: IArguments[] }).dataLayer ?? [])
      .some(entry => entry[0] === 'config'))).toBe(false);
    const c = heroControls(page);

    // Pressed as soon as the first screen listens, while the settings are still held.
    await checkedPage.navigate(async () => {
      holding = false;
      await c.play.click();
    }, { waitForDocument: true });
    await expect(page).toHaveURL('/play');
    // The home page is gone; answer nothing it asked, and leave no request hanging in the browser.
    for (const route of held.splice(0)) await route.abort().catch(() => {});
    await webPressSentOnPlay(page, [webEvent]);
  });
});
