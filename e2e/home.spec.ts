import type { Page, Route } from '@playwright/test';
import { test, expect } from './browser';
import { firebaseStorageProbeSource } from './firebase-storage-probe';
import en from '../src/i18n/messages/en.json';
import ko from '../src/i18n/messages/ko.json';

const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.kimjisub.launchpad';
const APP_STORE_URL = 'https://apps.apple.com/app/id6760479102';

const locales = [
  { locale: 'ko', path: '/', title: '어디서든 켜지는 나만의 Launchpad', play: '웹에서 바로 플레이', guide: '처음이신가요? 시작 안내 보기', menu: '메뉴 열기', closeMenu: '메뉴 닫기', guideHeading: '첫 팩 연주하기' },
  { locale: 'en', path: '/en', title: 'Your Launchpad, anywhere.', play: 'Play on Web', guide: 'New here? Read the getting-started guide', menu: 'Open menu', closeMenu: 'Close menu', guideHeading: 'Play your first pack' },
] as const;

/** Phone heights include the space left by browser bars; 768 and 820 cover tablets. */
const sizes = [
  { width: 320, height: 568, aboveFold: true, guideAboveFold: false },
  { width: 360, height: 640, aboveFold: true, guideAboveFold: false },
  { width: 360, height: 680, aboveFold: true, guideAboveFold: false },
  { width: 390, height: 664, aboveFold: true, guideAboveFold: false },
  { width: 384, height: 720, aboveFold: true, guideAboveFold: false },
  { width: 412, height: 780, aboveFold: true, guideAboveFold: false },
  { width: 780, height: 412, aboveFold: false, guideAboveFold: false },
  { width: 639, height: 900, aboveFold: true, guideAboveFold: false },
  { width: 640, height: 900, aboveFold: false, guideAboveFold: false },
  { width: 390, height: 844, aboveFold: true, guideAboveFold: true },
  { width: 430, height: 932, aboveFold: true, guideAboveFold: true },
  { width: 768, height: 1024, aboveFold: false, guideAboveFold: false },
  { width: 820, height: 1180, aboveFold: false, guideAboveFold: false },
  { width: 1440, height: 900, aboveFold: true, guideAboveFold: true },
] as const;

function heroControls(page: Page) {
  const hero = page.locator('#hero');
  return {
    hero,
    title: hero.getByRole('heading', { level: 1 }),
    play: hero.locator('[data-start-link="web"]'),
    googlePlay: hero.getByRole('link', { name: /Google Play/ }),
    appStore: hero.getByRole('link', { name: /App Store/ }),
    guide: hero.locator('a[href="/docs/get-started"]'),
  };
}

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
            await expect(details.first()).toHaveAttribute('open', '');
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
          test(`title, description, three start buttons and the lower sections fit${bigText ? ' at 200% text' : ''}`, async ({ page }, info) => {
            await page.goto(l.path);
            await expect(page.locator('html')).toHaveAttribute('lang', l.locale);
            // A larger default font size scales everything set in rem, as the browser setting does. Pages use
            // the system font, so a wide one stands in for the widest of them: Verdana where it is installed,
            // otherwise Linux's DejaVu Sans, which is as wide. Neither has Hangul; Windows draws it in Malgun
            // Gothic, wider than the Mac's default, so Macs take AppleGothic, which is wider still.
            if (bigText) {
              await page.addStyleTag({
                content: 'html { font-size: 200% !important; } body, body * { font-family: Verdana, "DejaVu Sans", AppleGothic, sans-serif !important; }',
              });
            }
            const c = heroControls(page);
            await info.attach(`home-${l.locale}-${size.width}x${size.height}-${bigText ? 'large' : 'default'}`, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });

            const cssWidth = await page.evaluate(() => document.documentElement.clientWidth);
            // Native WebKit reserves an 8px scrollbar inside the requested viewport on macOS.
            expect((await c.title.innerText()).replace(/\s+/g, ' ')).toContain(cssWidth < 640 ? (l.locale === 'ko' ? '나만의 리듬을 패드로 연주하세요.' : 'Your rhythm. Your Launchpad.') : l.title);
            for (const control of [c.title, c.play, c.googlePlay, c.appStore, c.guide]) {
              await expect(control).toBeVisible();
              const box = (await control.boundingBox())!;
              expect(box.x).toBeGreaterThanOrEqual(0);
              expect(box.x + box.width).toBeLessThanOrEqual(size.width + 0.5);
            }
            expect(await overflow(page)).toEqual({ page: 0, clipped: [], squeezed: [] });

            if (!bigText && size.aboveFold) {
              const fold = [c.play, c.googlePlay, c.appStore, ...(size.guideAboveFold ? [c.guide] : [])];
              const measurements = await Promise.all(fold.map(async control => {
                const box = (await control.boundingBox())!;
                return { text: await control.innerText(), ...box, bottom: box.y + box.height };
              }));
              await info.attach('first-screen-buttons', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
              for (const box of measurements) {
                expect(box.y, 'starts inside the first screen').toBeGreaterThanOrEqual(0);
                expect(box.bottom, 'above the fold').toBeLessThanOrEqual(size.height);
              }
              if (cssWidth < 640) {
                const boxes = await Promise.all([c.play, c.googlePlay, c.appStore].map(control => control.boundingBox()));
                // Firefox lays out in 1/60 px units and reports a 52px button at a fractional y as 51.99997.
                for (const box of boxes) expect(box!.height).toBeGreaterThanOrEqual(52 - 0.01);
                const demo = (await c.hero.locator('.demo-board').boundingBox())!;
                const install = (await c.hero.locator('.hero-install h2').boundingBox())!;
                expect(demo.y + demo.height).toBeLessThan(boxes[0]!.y);
                expect(boxes[0]!.y + boxes[0]!.height).toBeLessThan(install.y);
                expect(install.y + install.height).toBeLessThan(boxes[1]!.y);
                expect(boxes[1]!.y).toBe(boxes[2]!.y);
              }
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

    test('start buttons and the guide go to their destinations', async ({ page }) => {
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

      await c.guide.click();
      await expect(page).toHaveURL('/docs/get-started');
      await expect(page.getByRole('heading', { level: 2, name: l.guideHeading })).toBeVisible();
    });

    test('keyboard reaches play, Google Play, App Store and the guide in order with a visible focus ring', async ({ page, browserName }) => {
      // Safari moves focus to links only with Option+Tab unless the user changes a setting.
      const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
      await page.goto(l.path);
      const c = heroControls(page);
      await page.keyboard.press(tab);
      await expect(page.locator(':focus')).toHaveAttribute('href', '#main-content');
      for (let i = 0; i < 20; i++) {
        if (await c.play.evaluate(el => el === document.activeElement)) break;
        await page.keyboard.press(tab);
      }
      for (const [index, control] of [c.play, c.googlePlay, c.appStore, c.guide].entries()) {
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

/** Pads lit by the demo, and frame requests made in the next second. */
async function motion(page: Page) {
  return page.evaluate(async () => {
    const lit = [...document.querySelectorAll<HTMLElement>('#hero [data-pad]')].filter(pad => pad.style.backgroundColor).length;
    let frames = 0;
    const original = window.requestAnimationFrame;
    window.requestAnimationFrame = callback => { frames++; return original(callback); };
    await new Promise(resolve => setTimeout(resolve, 1000));
    window.requestAnimationFrame = original;
    const running = document.getElementById('main-content')!.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length;
    return { lit, frames, running };
  });
}

test('the pad picture lights by itself at first and everything rests within five seconds', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect.poll(() => page.locator('#hero [data-pad][style*="background-color"]').count()).toBeGreaterThan(0);
  await page.waitForTimeout(5000);
  expect(await motion(page)).toEqual({ lit: 0, frames: 0, running: 0 });

  // A press lights its wave for well under a second; on a slow runner the first look from the test
  // can come after it has gone dark again. The page notes the first lit pad itself, watching from before the press.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('#hero [data-pad][style*="background-color"]')) return;
      Reflect.set(window, 'heroLitAfterPress', true);
      observer.disconnect();
    });
    observer.observe(document.getElementById('hero')!, { subtree: true, attributeFilter: ['style'] });
  });
  await page.locator('#hero [data-pad]').nth(27).dispatchEvent('pointerdown');
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'heroLitAfterPress') === true)).toBe(true);
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('nothing moves by itself', async ({ page }) => {
    // The pad picture would start playing when it first reports itself on screen, which can come
    // well after its server-drawn pads appear; that report draws one blank frame. Watch from after it.
    await page.addInitScript(() => {
      const Observer = window.IntersectionObserver;
      window.IntersectionObserver = class extends Observer {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          super((entries, observer) => {
            callback(entries, observer);
            if (entries.some(entry => entry.target.querySelector('#hero [data-pad]'))) Object.assign(window, { heroSeen: true });
          }, options);
        }
      };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.locator('#hero [data-pad]')).toHaveCount(64);
    await expect.poll(() => page.evaluate(() => 'heroSeen' in window)).toBe(true);
    expect(await motion(page)).toEqual({ lit: 0, frames: 0, running: 0 });
  });
});

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false, locale: 'ko-KR' });

  test('the title, three start buttons, guide and lower sections are shown', async ({ page }) => {
    await page.goto('/');
    const c = heroControls(page);
    for (const control of [c.title, c.play, c.googlePlay, c.appStore, c.guide]) await expect(control).toBeVisible();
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

    await page.locator('#hero [data-pad]').nth(27).click();
    expect(await recordedNames(page), 'decorative pads are not player input or start presses').toEqual(['home_google_play_click', 'home_app_store_click']);

    // The web button replaces the page: the home page leaves its press to /play, which sends it once.
    await checkedPage.navigate(() => c.play.click(), { waitForDocument: true });
    await expect(page).toHaveURL('/play');
    // Nothing but the event's destination goes with it: no address, pack or identifier.
    await webPressSentOnPlay(page, [...storeEvents, webEvent]);
  });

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

  test('start button records still work after slow native analytics storage preparation', async ({ page, checkedPage, browserName }, info) => {
    // Keep native open results and errors. Delay delivery of successful support probes for six seconds,
    // representing the consecutive 4.582 s + 1.900 s opens seen on Windows. Later opens run normally.
    await page.addInitScript(() => {
      if (location.pathname !== '/') return;
      const open = IDBFactory.prototype.open;
      const state = { delayed: 0, firstOpenAt: 0, releasedAt: 0 };
      Reflect.set(window, 'slowAnalyticsStorage', state);
      IDBFactory.prototype.open = function (...args: Parameters<IDBFactory['open']>) {
        const request = open.apply(this, args);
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
    let storage: { delayed: number; firstOpenAt: number; releasedAt: number } | undefined;
    try {
      await heroListening(page);
      storage = await page.evaluate(() => Reflect.get(window, 'slowAnalyticsStorage'));
      expect(storage!.delayed).toBeGreaterThan(0);
      expect(storage!.releasedAt - storage!.firstOpenAt).toBeGreaterThanOrEqual(6000);
      const c = heroControls(page);
      await openStore(page, c.googlePlay, GOOGLE_PLAY_URL, browserName);
      await expect.poll(() => recorded(page)).toEqual([storeEvents[0]]);
      await checkedPage.navigate(() => c.play.click(), { waitForDocument: true });
      await expect(page).toHaveURL('/play');
      await webPressSentOnPlay(page, [storeEvents[0], webEvent]);
    } finally {
      storage ??= await page.evaluate(() => Reflect.get(window, 'slowAnalyticsStorage'));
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

for (const l of locales) {
  test.describe(`${l.locale} portrait hero grouping`, () => {
    test.use({ locale: l.locale === 'ko' ? 'ko-KR' : 'en-US', viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    test('preview joins the description to the web action, with a separate install area', async ({ page, browserName }, info) => {
      await page.goto(l.path);
      const hero = page.locator('#hero');
      await info.attach('portrait-first-screen', { body: await page.screenshot(), contentType: 'image/png' });
      const pads = (await hero.locator('[data-pad]').first().boundingBox())!;
      const play = (await hero.locator('[data-start-link="web"]').boundingBox())!;
      expect(pads.y + pads.height).toBeLessThan(play.y);
      await expect(hero.getByRole('heading', { level: 2, name: l.locale === 'ko' ? '앱으로 연주하기' : 'Prefer the app?' })).toBeVisible();
      await expect(hero.getByText(l.locale === 'ko' ? '불빛 미리 보기 · 소리는 나지 않아요' : 'Light preview · no sound', { exact: true })).toBeVisible();
      const colors = await hero.locator('[data-pad]').evaluateAll(pads => [...new Set(pads.map(pad => getComputedStyle(pad).backgroundColor))]);
      expect(colors).toEqual(expect.arrayContaining(['rgb(54, 105, 253)', 'rgb(92, 209, 0)', 'rgb(244, 223, 11)', 'rgb(237, 53, 62)']));
      const controls = heroControls(page);
      await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
      await controls.play.focus();
      for (const control of [controls.play, controls.googlePlay, controls.appStore, controls.guide]) {
        await expect(control).toBeFocused();
        await expect(control).toHaveCSS('outline-style', 'solid');
        await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
      }
    });
  });
}

test('the portrait composition stops at 640 CSS pixels and leaves landscape unchanged', async ({ page }, info) => {
  for (const size of [{ width: 639, height: 900, phone: true }, { width: 640, height: 900, phone: false }, { width: 568, height: 320, phone: false }]) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('/en');
    // Ask for the exact available width even when a native scrollbar consumes part of the viewport.
    const gutter = await page.evaluate(() => innerWidth - document.documentElement.clientWidth);
    if (gutter) await page.setViewportSize({ width: size.width + gutter, height: size.height });
    expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(size.width);
    const hero = page.locator('#hero');
    if (size.phone) {
      await expect(hero.locator('.hero-install h2')).toBeVisible();
      await expect(hero.locator('.hero-badge')).toBeHidden();
    } else {
      await expect(hero.locator('.hero-install h2')).toBeHidden();
      await expect(hero.locator('.hero-badge')).toBeVisible();
    }
    await info.attach(`boundary-${size.width}x${size.height}`, { body: await page.screenshot(), contentType: 'image/png' });
  }
});
