import { expectDocumentLanguage } from './document-language';
import { test, expect, type PageErrors } from './browser';
import type { Page } from '@playwright/test';

// Preserve matching server HTML and hydration data when adding the pack fragment.
async function preparePackLink(page: Page, locale: string) {
  const title = locale === 'ko' ? '연주할 팩은 어디서 구하나요?' : 'Where do I get packs to play?';
  await page.route(/\/docs\/(?:get-started|guide)(?:\?|$)/, async route => {
    const response = await route.fetch({
      headers: { ...route.request().headers(), 'accept-language': locale === 'ko' ? 'ko-KR' : 'en-US' },
    });
    let body = await response.text();
    if (new URL(route.request().url()).pathname.endsWith('/get-started')) {
      if (!body.includes('href="/docs/guide#packs"')) {
        body = body.replaceAll('/docs/guide#faq', '/docs/guide#packs');
      }
    } else {
      body = body.replace(`<h3>${title}</h3>`, `<h3 id="packs">${title}</h3>`)
        .replace(`\\"h3\\",null,{\\"children\\":\\"${title}\\"}`,
          `\\"h3\\",null,{\\"id\\":\\"packs\\",\\"children\\":\\"${title}\\"}`);
    }
    await route.fulfill({ response, body });
  });
  await page.goto('/docs/get-started');
  await page.waitForLoadState('networkidle');
  await expectDocumentLanguage(page, locale);
}

async function openPackLink(page: Page, locale: string, checkedPage: PageErrors) {
  // Installing into a running document briefly exposes the clock's epoch
  // before its configured time is applied. Hydration can render 1970 during
  // that gap. Install and pause on the blank page, before application code.
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  await preparePackLink(page, locale);
  await checkedPage.navigate(() => page.locator('a[href="/docs/guide#packs"]').click({ force: true }));
  await expect(page.locator('#packs')).toBeAttached();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  // A document navigation resets the performance origin; measure in the
  // destination while its clock is still paused, before advancing any timers.
  const started = await page.evaluate(() => performance.now());
  // Hydration and native resize delivery do not follow the virtual timer.
  // Advance in small steps until initial alignment has actually happened.
  await expect.poll(async () => {
    await page.clock.runFor(100);
    return page.locator('#packs').evaluate(node => {
      const top = node.getBoundingClientRect().top;
      return top >= 80 && top < innerHeight;
    });
  }).toBe(true);
  await expect(page).toHaveURL('/docs/guide#packs');
  await expectDocumentLanguage(page, locale);
  return started;
}

async function settledPackLayout(page: Page) {
  await page.waitForLoadState('load');
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Observe the real post-load table reflow, rather than accepting an early
    // visible heading that can disappear on the next rendering update.
    const measure = () => JSON.stringify([document.body.scrollHeight,
      ...[...document.querySelectorAll('.prose table')].map(node => node.getBoundingClientRect().height)]);
    // Compare the first frame with the layout at the start. On a busy machine the
    // renderer can stall for seconds before that frame, and an unknown starting
    // layout would count the stall as a change that ended the settle window.
    let previous = measure();
    const started = performance.now();
    let stableSince = started;
    await new Promise<void>((resolve, reject) => {
      const sample = () => {
        const geometry = measure();
        const now = performance.now();
        if (geometry !== previous) { previous = geometry; stableSince = now; }
        if (now - stableSince >= 750) return resolve();
        if (now - started > 5000) return reject(new Error('Document layout did not settle'));
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
  });
  return page.locator('#packs').evaluate(node => ({
    top: node.getBoundingClientRect().top, scrollY, height: document.body.scrollHeight,
    tables: [...document.querySelectorAll('.prose table')].map(table => table.getBoundingClientRect().height),
  }));
}

const topics = ['skins', 'web', 'launchpad', 'custom-firmware', 'faq'];

for (const locale of ['ko', 'en']) {
  test.describe(`${locale} user guide`, () => {
    test.use({ locale: locale === 'ko' ? 'ko-KR' : 'en-US', reducedMotion: 'reduce' });

    for (const width of [1440, 390]) {
      test(`pack link stays uncovered after layout settles at ${width}px`, async ({ page, checkedPage }, info) => {
        await page.setViewportSize({ width, height: 900 });
        const started = await openPackLink(page, locale, checkedPage);
        // Shrink a real table after initial alignment, with no scroll anchoring
        // or CSS transition able to hide when the height change takes effect.
        const shrink = await page.evaluate(started => {
          document.documentElement.style.setProperty('overflow-anchor', 'none');
          const table = document.querySelector<HTMLElement>('.prose table')!;
          const initial = document.getElementById('packs')!.getBoundingClientRect().top;
          const before = table.getBoundingClientRect().height;
          table.style.transition = 'none';
          table.style.lineHeight = '12px';
          return { initial, before, after: table.getBoundingClientRect().height, elapsed: performance.now() - started };
        }, started);
        expect(shrink.before - shrink.after).toBeGreaterThan(40);
        expect(shrink.elapsed).toBeGreaterThanOrEqual(100);
        expect(shrink.elapsed, 'table shrink inside the alignment window').toBeLessThan(3000);
        await page.clock.resume();
        const layout = await settledPackLayout(page);
        await info.attach('settled-layout', { body: JSON.stringify({ shrink, ...layout }), contentType: 'application/json' });
        await info.attach('pack-link', { body: await page.screenshot(), contentType: 'image/png' });
        expect(layout.top, 'pack heading below the fixed navigation after table reflow').toBeGreaterThanOrEqual(80);
        expect(layout.top).toBeLessThan(900);
      });

      test(`pack link leaves user scroll alone after layout changes at ${width}px`, async ({ page, checkedPage }, info) => {
        await page.setViewportSize({ width, height: 900 });
        const started = await openPackLink(page, locale, checkedPage);
        const before = await page.evaluate(() => scrollY);
        await page.mouse.wheel(0, -300);
        await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(before - 100);
        const changed = await page.evaluate(started => {
          document.documentElement.style.setProperty('overflow-anchor', 'none');
          const table = document.querySelector<HTMLElement>('.prose table')!;
          const before = { scrollY, height: document.body.scrollHeight };
          table.style.transition = 'none';
          table.style.marginBottom = '400px';
          return { before, height: document.body.scrollHeight, elapsed: performance.now() - started };
        }, started);
        expect(changed.elapsed).toBeGreaterThanOrEqual(100);
        expect(changed.elapsed, 'height increase inside the alignment window').toBeLessThan(3000);
        expect(changed.height).toBeGreaterThan(changed.before.height + 300);
        await page.clock.resume();
        const after = await settledPackLayout(page);
        await info.attach('user-scroll-layout', { body: JSON.stringify({ changed, after }), contentType: 'application/json' });
        expect(Math.abs(after.scrollY - changed.before.scrollY)).toBeLessThan(2);
      });

      for (const topic of topics) {
        test(`direct #${topic} and language switching at ${width}px`, async ({ page, checkedPage }) => {
          test.setTimeout(90_000);
          await page.setViewportSize({ width, height: 900 });
          await page.goto(`/docs/guide#${topic}`);
          const heading = page.locator(`h2#${topic}`);
          await expect(heading).toBeVisible();
          const uncovered = () => page.evaluate(id => {
            const node = document.getElementById(id);
            if (!node) return false;
            const box = node.getBoundingClientRect();
            return box.top >= 80 && box.top < innerHeight;
          }, topic);
          await expect.poll(uncovered).toBe(true);
          const switchToOther = page.getByRole('button', { name: locale === 'ko' ? 'Switch to English' : '한국어로 전환' });
          await switchToOther.focus();
          await checkedPage.navigate(() => switchToOther.press('Enter'), { waitForDocument: true });
          await page.waitForLoadState();
          await expectDocumentLanguage(page, locale === 'ko' ? 'en' : 'ko');
          await expect(page).toHaveURL(`/docs/guide#${topic}`);
          await expect.poll(uncovered).toBe(true);
          const switchBack = page.getByRole('button', { name: locale === 'ko' ? '한국어로 전환' : 'Switch to English' });
          await switchBack.focus();
          await checkedPage.navigate(() => switchBack.press('Enter'), { waitForDocument: true });
          await page.waitForLoadState();
          await expectDocumentLanguage(page, locale);
          await expect(page).toHaveURL(`/docs/guide#${topic}`);
          await expect.poll(uncovered).toBe(true);
        });
      }

      test(`entry points and readable layout at ${width}px`, async ({ page, checkedPage }) => {
        test.setTimeout(90_000);
        const visit = async (path: string) => {
          await page.waitForLoadState('networkidle');
          await page.goto(path);
        };
        await page.setViewportSize({ width, height: 900 });
        await visit('/docs');
        await page.waitForLoadState('networkidle');
        await checkedPage.navigate(() => page.getByRole('link', { name: locale === 'ko' ? '사용 안내' : 'User Guide', exact: true }).click());
        await expect(page).toHaveURL('/docs/guide');
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        await expect(page.locator('table code').first()).toHaveText('1');
        expect(await page.locator('table code').first().evaluate(node => getComputedStyle(node, '::before').content)).toMatch(/^(none|normal|"")$/);
        await visit('/docs');
        for (const topic of topics) {
          await page.waitForLoadState('networkidle');
          await checkedPage.navigate(() => page.locator(`a[href="/docs/guide#${topic}"]`).click());
          await expect(page).toHaveURL(`/docs/guide#${topic}`);
          await visit('/docs');
        }
        await visit('/');
        for (const topic of ['skins', 'launchpad', 'faq']) {
          await page.waitForLoadState('networkidle');
          await checkedPage.navigate(() => page.locator(`a[href="/docs/guide#${topic}"]`).click());
          await expect(page).toHaveURL(`/docs/guide#${topic}`);
          await visit('/');
        }
        await visit('/docs/get-started');
        await page.waitForLoadState('networkidle');
        await checkedPage.navigate(() => page.locator('a[href="/docs/guide#launchpad"]').click());
        await expect(page).toHaveURL('/docs/guide#launchpad');
        await visit('/docs/get-started');
        await page.waitForLoadState('networkidle');
        await checkedPage.navigate(() => page.locator('a[href="/docs/guide#faq"]').click());
        await expect(page).toHaveURL('/docs/guide#faq');
        await visit('/docs/theme');
        await page.waitForLoadState('networkidle');
        await checkedPage.navigate(() => page.locator('a[href="/docs/guide#skins"]').click());
        await expect(page).toHaveURL('/docs/guide#skins');
        await page.waitForLoadState('networkidle');
        await checkedPage.navigate(() => page.locator('a[href="/docs/theme"]').click());
        await expect(page).toHaveURL('/docs/theme');
      });
    }


    for (const path of [
      '/docs/guide', '/docs/get-started', '/docs/theme',
      '/docs/unipack/info', '/docs/unipack/key-sound', '/docs/unipack/key-led',
      '/docs/unipack/sounds', '/docs/unipack/auto-play',
    ]) {
      test(`table words stay intact at 390px in ${path}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 390, height: 900 });
        await page.goto(path);
        await page.evaluate(() => document.fonts.ready);
        const tables = page.locator('.prose table');
        expect(await tables.count()).toBeGreaterThan(0);
        const measured = await tables.evaluateAll(tables => {
          const broken: { word: string; cell: string }[] = [];
          let words = 0;
          for (const table of tables) {
            for (const cell of table.querySelectorAll('th, td')) {
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                // Spaces, punctuation and hyphens are valid wrap points. Latin words and
                // identifiers must not break inside a token, including in Korean prose.
                const matches = node.textContent?.matchAll(/[A-Za-z0-9_]+/g) ?? [];
                for (const match of matches) {
                  if (match[0].length < 2) continue;
                  words++;
                  const range = document.createRange();
                  range.setStart(node, match.index!);
                  range.setEnd(node, match.index! + match[0].length);
                  const lines = new Set([...range.getClientRects()]
                    .filter(rect => rect.width > 0 && rect.height > 0)
                    .map(rect => Math.round(rect.top)));
                  if (lines.size > 1) broken.push({ word: match[0], cell: cell.textContent!.trim() });
                }
              }
            }
          }
          return {
            words, broken,
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            tableOverflow: tables.map(table => Math.max(0, table.getBoundingClientRect().right - innerWidth)),
          };
        });
        await testInfo.attach('table-layout', { body: JSON.stringify(measured, null, 2), contentType: 'application/json' });
        await testInfo.attach('first-table', { body: await tables.first().screenshot(), contentType: 'image/png' });
        if (path === '/docs/guide') {
          await testInfo.attach('model-table', { body: await tables.nth(1).screenshot(), contentType: 'image/png' });
        }
        expect(measured.words, 'table word geometry was measured').toBeGreaterThan(0);
        expect(measured.broken, 'words and identifiers split across lines').toEqual([]);
        expect(measured.pageOverflow, 'page horizontal overflow').toBe(0);
        expect(measured.tableOverflow, 'tables beyond the viewport').toEqual(measured.tableOverflow.map(() => 0));
      });
    }

    test('keyboard keys and callout links are readable in existing docs', async ({ page }) => {
      await page.goto('/docs/get-started');
      const code = page.locator('table code').first();
      expect(await code.evaluate(node => getComputedStyle(node, '::before').content)).toMatch(/^(none|normal|"")$/);
      const link = page.locator('.not-prose a').first();
      expect(await link.evaluate(node => getComputedStyle(node).textDecorationLine)).toContain('underline');
    });
  });
}

// iOS Safari adds the rest of a running smooth scroll to the position alignment sets. Desktop
// engines cancel it instead, so these check that no smooth scroll can start while a page opens.
test.describe('section scrolling with motion allowed', () => {
  test.use({ locale: 'ko-KR', reducedMotion: 'no-preference' });

  const headingTop = (page: Page) => page.locator('#launchpad').evaluate(node => node.getBoundingClientRect().top);
  const expectAligned = async (page: Page) => {
    await expect.poll(() => headingTop(page)).toBeGreaterThanOrEqual(80);
    await expect.poll(() => headingTop(page)).toBeLessThan(120);
  };
  const scrollBehavior = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);

  test('an opened section address jumps without a smooth scroll', async ({ page }) => {
    await page.addInitScript(() => {
      const seen = new Set<string>();
      (window as unknown as { behaviors: Set<string> }).behaviors = seen;
      const sample = () => {
        seen.add(getComputedStyle(document.documentElement).scrollBehavior);
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      window.addEventListener('scroll', () => seen.add(getComputedStyle(document.documentElement).scrollBehavior));
    });
    await page.goto('/docs/guide#launchpad');
    await expectAligned(page);
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => [...(window as unknown as { behaviors: Set<string> }).behaviors])).toEqual(['auto']);
  });

  test('a link to a section on another page jumps without a smooth scroll', async ({ page, checkedPage }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      const calls: string[] = [];
      (window as unknown as { sectionScrolls: string[] }).sectionScrolls = calls;
      const scrollIntoView = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (options) {
        const explicit = typeof options === 'object' ? options.behavior : undefined;
        if (this.id === 'launchpad') calls.push(explicit ?? getComputedStyle(document.documentElement).scrollBehavior);
        scrollIntoView.call(this, options);
      };
    });
    await checkedPage.navigate(() => page.locator('a[href="/docs/guide#launchpad"]').click());
    await expect(page).toHaveURL('/docs/guide#launchpad');
    await expectAligned(page);
    const calls = await page.evaluate(() => (window as unknown as { sectionScrolls: string[] }).sectionScrolls);
    expect(calls).toContain('auto');
    expect(calls).not.toContain('smooth');
  });

  test('a contents link still scrolls smoothly within the page', async ({ page }) => {
    await page.goto('/docs/guide');
    await page.waitForLoadState('networkidle');
    await page.locator('.prose a[href="#launchpad"]').click();
    expect(await scrollBehavior(page)).toBe('smooth');
    await expectAligned(page);
  });

  test('Back returns to the reading place after a section link', async ({ page }) => {
    await page.goto('/docs/guide#launchpad');
    await expectAligned(page);
    await page.waitForLoadState('networkidle');
    // The link inside the section, so the click itself happens at the reading place.
    const link = page.locator('.prose p a[href="#custom-firmware"]');
    await link.scrollIntoViewIfNeeded();
    const reading = await page.evaluate(() => scrollY);
    await link.click();
    await expect.poll(() => page.locator('#custom-firmware').evaluate(node => Math.abs(node.getBoundingClientRect().top - 96))).toBeLessThan(24);
    await page.goBack();
    await expect(page).toHaveURL('/docs/guide#launchpad');
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(reading - 2);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(reading + 2);
  });
});

test('the sitemap includes the user guide', async ({ request }) => {
  const response = await request.get('/sitemap.xml');
  expect(await response.text()).toContain('https://unipad.io/docs/guide');
});
