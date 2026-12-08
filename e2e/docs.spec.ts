import type { Locator } from '@playwright/test';
import { test, expect } from './browser';

test.use({ locale: 'ko-KR' });

/**
 * For every element in the region whose own text has at least two different
 * Hangul syllables, draws two of them in that element's computed font and
 * checks they come out as distinct glyphs. When the font has no Hangul, every
 * syllable becomes the same missing-glyph box, so the text is present in the
 * page but unreadable. Returns the text of the checked elements and of those
 * drawn as boxes.
 */
function hangulGlyphs(region: Locator) {
  return region.evaluate(root => {
    const draw = (font: string, text: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d')!;
      context.font = font;
      context.fillText(text, 4, 52);
      return canvas.toDataURL();
    };
    const checked: string[] = [];
    const boxes: string[] = [];
    for (const element of [root, ...root.querySelectorAll('*')]) {
      const ownText = [...element.childNodes]
        .filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent)
        .join('')
        .trim();
      const syllables = [...new Set(ownText.match(/[가-힣]/g) ?? [])].slice(0, 2);
      if (syllables.length < 2) continue;
      const font = getComputedStyle(element).font.replace(/\d+(\.\d+)?px/, '48px');
      const blank = draw(font, '');
      const [first, second] = syllables.map(syllable => draw(font, syllable));
      checked.push(ownText);
      if (first === blank || second === blank || first === second) boxes.push(ownText);
    }
    return { checked, boxes };
  });
}

test('the app guide link opens a readable Korean get-started page', async ({ page }) => {
  await page.goto('/docs/get-started');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  const intro = 'UniPad를 설치하고 첫 유니팩을 연주해 보세요.';
  await expect(page.getByRole('heading', { level: 1, name: '시작하기' })).toBeVisible();
  await expect(page.getByText(intro)).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(GET_STARTED_SECTIONS.ko);

  const main = page.locator('main');
  expect(await main.innerText(), 'replacement characters in the page text').not.toContain('�');
  const { checked, boxes } = await hangulGlyphs(main);
  expect(checked, 'the title, intro and guide text are checked').toEqual(
    expect.arrayContaining(['시작하기', intro, 'UniPad 받기', '첫 팩 연주하기']),
  );
  expect(boxes, 'Korean text drawn as missing-glyph boxes').toEqual([]);
});

// Playing a first pack comes first; getting the app, making packs and updating follow it.
const GET_STARTED_SECTIONS = {
  ko: ['첫 팩 연주하기', 'UniPad 받기', '직접 팩을 만들고 싶다면', '버전 확인과 업데이트', '그래도 막히면'],
  en: ['Play your first pack', 'Get UniPad', 'Want to make your own pack?', 'Check your version and update', 'Still stuck?'],
};

test.describe('English get-started page', () => {
  test.use({ locale: 'en-US' });

  test('lists its sections in the same order as the Korean page', async ({ page }) => {
    await page.goto('/docs/get-started');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(GET_STARTED_SECTIONS.en);
  });
});

/** The documentation and notice lists open with their title followed directly by the content. */
for (const { language, docs, guide, notices } of [
  { language: 'ko', docs: '문서', guide: '사용 안내', notices: '공지사항' },
  { language: 'en', docs: 'Documentation', guide: 'User Guide', notices: 'Notices' },
]) {
  test.describe(`${language} lists without a subtitle`, () => {
    test.use({ locale: language === 'ko' ? 'ko-KR' : 'en-US' });

    test('the documentation home goes from its title straight to the cards', async ({ page }) => {
      await page.goto('/docs');
      const main = page.locator('main');
      await expect(main.getByRole('heading', { level: 1, name: docs })).toBeVisible();
      await expect(main.locator('h1 + *')).toHaveClass(/grid/);
      const guideCard = main.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: guide }) });
      await expect(guideCard.locator('p')).toHaveCount(0);
      await expect(guideCard.getByRole('link')).toHaveCount(6);
    });

    test('the notice list goes from its title straight to the notices', async ({ page }) => {
      await page.goto('/notices');
      const main = page.locator('main');
      await expect(main.getByRole('heading', { level: 1, name: notices })).toBeVisible();
      await expect(main.locator('h1 + *').getByRole('link').first()).toBeVisible();
    });
  });
}

const notePages = {
  guide: 5, theme: 8, 'unipack/sounds': 5, 'unipack/info': 5, 'unipack/key-led': 2,
  'unipack/auto-play': 2, 'unipack/key-sound': 2, 'unipack/playback': 1,
};

for (const language of ['ko', 'en']) {
  test.describe(`${language} version notes`, () => {
    test.use({ locale: language === 'ko' ? 'ko-KR' : 'en-US', hasTouch: true });

    for (const width of [320, 390]) {
      test(`slow scripts: an early-opened note fits and synchronizes at ${width}px`, async ({ page }, info) => {
        await page.setViewportSize({ width, height: 844 });
        const hydrationErrors: string[] = [];
        page.on('console', message => {
          if (message.type() === 'error' && /hydrat|server.rendered|did not match|cannot be a descendant|minified react error/i.test(message.text())) {
            hydrationErrors.push(message.text());
          }
        });
        let release!: () => void;
        const scripts = new Promise<void>(resolve => { release = resolve; });
        let held = 0;
        await page.route('**/*.js*', async route => {
          held++;
          await scripts;
          await route.continue();
        });
        try {
          await page.goto('/docs/unipack/sounds', { waitUntil: 'commit' });
          const button = page.getByRole('button', { name: language === 'ko' ? 'OGG Vorbis 버전 안내' : 'OGG Vorbis version note', exact: true });
          const panel = page.getByRole('note', { name: await button.getAttribute('aria-label') ?? '', exact: true, includeHidden: true });
          await expect(button).toHaveCSS('display', 'inline-flex');
          await button.tap();
          await expect(panel).toBeVisible();
          expect(held).toBeGreaterThan(0);
          const withinViewport = async () => {
            const bounds = (await panel.boundingBox())!;
            await info.attach(`${language}-${width}-layout`, { body: JSON.stringify(bounds), contentType: 'application/json' });
            expect.soft(bounds.x).toBeGreaterThanOrEqual(8);
            expect.soft(bounds.x + bounds.width).toBeLessThanOrEqual(width - 7);
            expect.soft(bounds.y).toBeGreaterThanOrEqual(8);
            expect.soft(bounds.y + bounds.height).toBeLessThanOrEqual(837);
          };
          await withinViewport();
          // WebKit waits for document load before resolving fonts.ready, so a
          // screenshot here would also wait for the scripts deliberately held.
          // Record native layout now and capture after releasing those scripts.
          release();
          await page.waitForLoadState('load');
          await expect.soft(button).toHaveAttribute('aria-expanded', 'true');
          await withinViewport();
          await info.attach(`${language}-${width}-after-scripts`, { body: await page.screenshot(), contentType: 'image/png' });
          await page.keyboard.press('Escape');
          await expect(panel).toBeHidden();
          await expect(button).toHaveAttribute('aria-expanded', 'false');
          await expect(button).toBeFocused();
          await button.tap();
          await expect(button).toHaveAttribute('aria-expanded', 'true');
          await withinViewport();
          expect(hydrationErrors).toEqual([]);
        } finally {
          release();
        }
      });
    }

    test('right-click dismissal does not steal the next menu activation or keyboard focus', async ({ page, browserName }, info) => {
      await page.goto('/docs/theme');
      const button = page.getByRole('button', { name: language === 'ko' ? 'iOS 테마 가져오기 버전 안내' : 'iOS theme import version note', exact: true });
      await button.click();
      const panel = page.getByRole('note', { name: await button.getAttribute('aria-label') ?? '', exact: true, includeHidden: true });
      await expect(panel).toBeVisible();
      const bounds = (await panel.boundingBox())!;
      await page.mouse.click(2, bounds.y > 128 ? 96 : 748, { button: 'right' });
      await expect(panel).toBeHidden();
      await page.evaluate(() => window.scrollTo(0, 0));
      const menu = page.locator('button[aria-controls="topbar-play-menu"]');
      await menu.click();
      await expect(menu).toHaveAttribute('aria-expanded', 'true');
      // WebKit does not focus buttons on mouse click. The following Tab still
      // needs to enter this menu, rather than the old note's reading position.
      await expect(button).not.toBeFocused();
      await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
      await expect(page.locator('#topbar-play-menu a').first()).toBeFocused();
      await info.attach(`${language}-menu-after-right-click`, { body: await page.screenshot(), contentType: 'image/png' });
    });

    for (const [route, count] of Object.entries(notePages)) {
      test(`${route}: print shows closed and open notes in the document flow`, async ({ page }, info) => {
        await page.goto(`/docs/${route}`);
        const buttons = page.locator('main .version-note-trigger');
        const panels = page.locator('main .version-note-content');
        await expect(panels).toHaveCount(count);
        const copy = await panels.allTextContents();
        const printed = page.locator('main .version-note-print');
        // Exercise a table note as well as paragraph notes, including the last
        // note far down the page with coordinates assigned by enhancement.
        for (const opened of [null, 0, count - 1]) {
          if (opened !== null) {
            await buttons.nth(opened).click();
            await expect(panels.nth(opened)).toBeVisible();
          }
          await page.emulateMedia({ media: 'print' });
          await expect(printed.locator('visible=true')).toHaveCount(count);
          await expect(panels.locator('visible=true')).toHaveCount(0);
          await expect(buttons.locator('visible=true')).toHaveCount(0);
          expect(await printed.allTextContents()).toEqual(copy);
          for (const panel of await printed.all()) {
            await expect(panel).toHaveCSS('position', 'static');
            // A native open popover must also return from the top layer into
            // its own paragraph/table cell, rather than painting over the page.
            expect(await panel.evaluate(element => {
              let container = element.parentElement!;
              // MDX can render a standalone note directly inside the prose
              // block, with no p/td/li around it. Find its real flow container.
              while (getComputedStyle(container).display === 'inline' && container.parentElement) {
                container = container.parentElement;
              }
              const parent = container.getBoundingClientRect();
              return [...element.getClientRects()].every(rect => rect.left >= parent.left - 1
                && rect.right <= parent.right + 1 && rect.top >= parent.top - 1
                && rect.bottom <= parent.bottom + 1);
            }), 'printed note stays inside its own text container').toBe(true);
          }
          if (['theme', 'unipack/sounds'].includes(route)) {
            await page.evaluate(() => window.scrollTo(0, 0));
            await info.attach(`${language}-${route}-print-${opened === null ? 'closed' : `open-${opened}`}`, {
              body: await page.screenshot({ fullPage: true }), contentType: 'image/png',
            });
          }
          await page.emulateMedia({ media: 'screen' });
          if (opened !== null) {
            await expect(panels.nth(opened)).toBeVisible();
            await page.keyboard.press('Escape');
          }
          await expect(panels.locator('visible=true')).toHaveCount(0);
          await expect(buttons.locator('visible=true')).toHaveCount(count);
        }
      });
    }

    for (const [route, count] of Object.entries(notePages)) {
      test(`${route}: touch notes fit narrow screens and escape table clipping`, async ({ page }, info) => {
        test.setTimeout(90_000);
        const hydrationErrors: string[] = [];
        page.on('console', message => {
          // The shared fixture deliberately blocks analytics requests. Check React's
          // hydration diagnostics here; checkedPage still rejects every uncaught error.
          if (message.type() === 'error' && /hydrat|server.rendered|did not match|cannot be a descendant|minified react error/i.test(message.text())) {
            hydrationErrors.push(message.text());
          }
        });
        await page.goto(`/docs/${route}`);
        await expect(page.locator('html')).toHaveAttribute('lang', language);
        const buttons = page.locator('main button[popovertarget]');
        await expect(buttons).toHaveCount(count);
        for (const width of [320, 390]) {
          await page.setViewportSize({ width, height: 844 });
          for (let index = 0; index < count; index++) {
            const button = buttons.nth(index);
            await button.scrollIntoViewIfNeeded();
            const label = await button.getAttribute('aria-label');
            const panel = page.getByRole('note', { name: label!, exact: true, includeHidden: true });
            await expect(panel).toBeHidden();
            const size = await button.boundingBox();
            expect(size!.width).toBeGreaterThanOrEqual(44);
            expect(size!.height).toBeGreaterThanOrEqual(44);
            // Capture a table example from each of the three main pages, closed and open.
            const capture = (route === 'guide' && label!.startsWith('Launchpad Pro MK3'))
              || (route === 'theme' && label === (language === 'ko' ? 'version 필드 버전 안내' : 'Version field compatibility note'))
              || (route === 'unipack/sounds' && index === 0);
            if (capture) await info.attach(`${language}-${width}-${route}-closed`, { body: await page.screenshot(), contentType: 'image/png' });
            await button.tap();
            await expect(button).toHaveAttribute('aria-expanded', 'true');
            await expect(panel).toBeVisible();
            await expect(panel).toBeFocused();
            const bounds = await panel.boundingBox();
            expect(bounds!.x).toBeGreaterThanOrEqual(8);
            expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width - 8 + 1);
            expect(bounds!.y).toBeGreaterThanOrEqual(8);
            expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844 - 8 + 1);
            // A top-layer note must receive hits even outside its table's scroll container.
            expect(await panel.evaluate(element => {
              const r = element.getBoundingClientRect();
              return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            })).toBe(true);
            const accessible = await panel.ariaSnapshot();
            expect(accessible).toContain(`note "${label}"`);
            expect(accessible.length).toBeGreaterThan(label!.length + 20);
            if (capture) await info.attach(`${language}-${width}-${route}-open`, { body: await page.screenshot(), contentType: 'image/png' });
            // Stay well away from the panel: Chromium adjusts near-edge touches
            // to the nearest target, even when the coordinates are just outside it.
            const outsideY = bounds!.y > 128 ? 96 : 748;
            await page.touchscreen.tap(2, outsideY);
            await expect(panel).toBeHidden();
            await expect(button).toHaveAttribute('aria-expanded', 'false');
            await expect(button).toBeFocused();
          }
        }
        expect(hydrationErrors, 'hydration console errors').toEqual([]);
      });
    }

    test('keyboard opens with Enter and Space, Escape restores focus, and rich copy survives', async ({ page, browserName }) => {
      await page.goto('/docs/guide');
      const button = page.getByRole('button', { name: language === 'ko' ? 'Launchpad Open 이름 안내' : 'Launchpad Open name version note', exact: true });
      // Focusing an offscreen control starts the page's smooth scrolling.
      // Settle the viewport before keyboard/touch actions: a retried touch
      // during that scroll can dismiss the note, then reopen it on retry.
      await button.scrollIntoViewIfNeeded();
      await button.focus();
      // macOS WebKit includes all controls in keyboard navigation with Option+Tab.
      const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
      const previous = browserName === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab';
      await page.keyboard.press(previous);
      await page.keyboard.press(tab);
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS('outline-style', 'solid');
      await expect(button).toHaveCSS('outline-width', '2px');
      const panel = page.getByRole('note', { name: await button.getAttribute('aria-label') ?? '', exact: true, includeHidden: true });
      for (const key of ['Enter', 'Space']) {
        await page.keyboard.press(key);
        await expect(panel).toBeVisible();
        await expect(panel.locator('strong')).toHaveCount(2);
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
        await expect(button).toBeFocused();
      }
      await button.tap();
      await expect(panel).toBeVisible();
      await button.tap();
      await expect(panel).toBeHidden();
      await expect(button).toBeFocused();
      await page.goto('/docs/theme');
      const version = page.getByRole('button', { name: language === 'ko' ? '테마 정보 호환 안내' : 'Theme metadata compatibility note', exact: true });
      await version.click();
      const note = page.getByRole('note', { name: await version.getAttribute('aria-label') ?? '', exact: true });
      await expect(note.locator('code')).toHaveText('version');
      const next = page.getByRole('button', { name: language === 'ko' ? '옵션 색 호환 안내' : 'Options color compatibility note', exact: true });
      await next.tap();
      await expect(note).toBeHidden();
      await expect(page.getByRole('note', { name: await next.getAttribute('aria-label') ?? '', exact: true })).toBeFocused();
    });

    test('a browser without popover support reads the inline fallback', async ({ page }) => {
      let replaced = false;
      let checked = false;
      const replacing = new Set<Promise<void>>();
      await page.route('**/*.css*', route => {
        // WebKit requests the same stylesheets again when the page prefetches its links. Once the
        // checks are done, those pass through unchanged, so no fetch outlives the closed context.
        if (checked) return route.fallback();
        const replace = (async () => {
          const response = await route.fetch();
          const css = await response.text();
          const fallback = css.replace(/@supports\s*selector\(:popover-open\)/g, '@supports (unknown-popover-capability: yes)');
          replaced ||= fallback !== css;
          await route.fulfill({ response, body: fallback });
        })();
        replacing.add(replace);
        return replace;
      });
      await page.goto('/docs/unipack/sounds');
      expect(replaced).toBe(true);
      const panel = page.getByRole('note', { name: language === 'ko' ? 'OGG Vorbis 버전 안내' : 'OGG Vorbis version note', includeHidden: true, exact: true });
      // Unknown popover attributes do not hide elements in older browsers.
      await page.locator('[popover]').evaluateAll(elements => elements.forEach(element => element.removeAttribute('popover')));
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('4.4.0');
      await expect(page.locator('main button[popovertarget]').first()).toBeHidden();
      // Removing the handler instead would hand a stylesheet still being replaced to the next handler.
      checked = true;
      await Promise.all(replacing);
    });
  });
}

for (const locale of ['ko', 'en']) {
  for (const width of [390, 320]) {
    for (const textScale of [1, 2]) {
      test(`${locale} creator contact fits ${width}px with text at ${textScale * 100}%`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`/${locale}/docs/terms/usage`);
        const title = locale === 'ko'
          ? '스토어에 실린 팩의 제작자이신가요?'
          : 'Is your pack listed in the UniPad Store?';
        const contact = page.getByRole('region', { name: title });
        await expect(contact).toBeVisible();
        await expect(contact).toHaveCSS('background-color', 'rgb(30, 39, 54)');
        await expect(contact).toHaveCSS('border-top-width', '1px');
        await expect(contact.getByRole('heading', { name: title })).toHaveCSS('font-weight', '700');
        await expect(contact.getByRole('heading', { name: title })).toBeVisible();
        const link = contact.getByRole('link', { name: 'support@unipad.io' });
        await expect(link).toHaveAttribute('href', 'mailto:support@unipad.io');
        await expect(link).toHaveCSS('color', 'rgb(255, 143, 0)');
        await expect(contact.getByRole('link')).toHaveCount(1);
        await link.focus();
        await expect(link).toBeFocused();
        await expect(link).toHaveCSS('outline-color', 'rgb(255, 143, 0)');
        if (textScale === 2) {
          // Text-only enlargement: freeze computed sizes before changing any ancestor.
          // This preserves viewport width and differs from whole-page browser zoom.
          await page.locator('main').evaluate(main => {
            const sizes = [main, ...main.querySelectorAll<HTMLElement>('*')].map(node => {
              const style = getComputedStyle(node);
              return { node, font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) };
            });
            for (const { node, font, line } of sizes) {
              node.style.fontSize = `${font * 2}px`;
              if (Number.isFinite(line)) node.style.lineHeight = `${line * 2}px`;
            }
          });
        }
        const overflow = await contact.evaluate(root => {
          const bounds = root.getBoundingClientRect();
          const clipped: string[] = [];
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const rect of range.getClientRects()) {
              if (rect.left < bounds.left || rect.right > bounds.right) clipped.push(node.textContent);
            }
          }
          return { clipped, pageWidth: document.documentElement.scrollWidth, viewport: innerWidth };
        });
        expect(overflow.clipped, 'contact text stays inside its box').toEqual([]);
        expect(overflow.pageWidth, 'no horizontal page scrolling').toBeLessThanOrEqual(overflow.viewport);
        await expect(link).toBeVisible();
      });
    }
  }
}
