import type { VoiceOverPlaywright } from '@guidepup/playwright';
import type { Page, BrowserContext, TestInfo } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, installationResponse, stateTimeout } from './browser';
import { applicationIds, attachReaderObservation, enterReaderPage, pageEntryDriver, ReaderEntryError, recordReaderEntry, type EntryRecord } from './voiceover-entry';
import { capturePageProbe } from './voiceover-probe-process';
import { idleReaderTest, voiceOverTest } from './voiceover-test';
import { confirmHomeReaderStart } from './home-reader-start';
import en from '../src/i18n/messages/en.json';
import ko from '../src/i18n/messages/ko.json';

const dry = process.env.VOICEOVER_DRY === '1';
const readerTest = dry ? idleReaderTest : voiceOverTest;
readerTest.afterEach(async ({}, info) => { await attachReaderObservation(info, dry); });

for (const locale of ['en-US', 'ko-KR'] as const) {
  readerTest.describe(`portrait home actions (${locale})`, () => {
    readerTest.use({ locale, viewport: { width: 390, height: 844 } });
    if (dry) idleReaderTest('reads all three start links in keyboard order', async ({ page, context, baseURL, browserName }, info) => {
      await readHome(page, context, baseURL, browserName, info, locale);
    });
    else voiceOverTest('reads all three start links in keyboard order', async ({ page, context, baseURL, browserName, voiceOver }, info) => {
      await readHome(page, context, baseURL, browserName, info, locale, voiceOver);
    });
  });
}

async function readHome(page: Page, context: BrowserContext, baseURL: string | undefined, browserName: string, info: TestInfo, locale: 'en-US' | 'ko-KR', voiceOver?: VoiceOverPlaywright) {
  const words = locale === 'ko-KR' ? ko : en;
  const targets = [
    { key: 'google_play', name: words.stores.googlePlay },
    { key: 'app_store', name: words.stores.appStore },
    { key: 'web', name: words.stores.webWithoutInstall },
  ];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'firebaseinstallations.googleapis.com') return route.fulfill({ json: installationResponse(url) });
    if (url.hostname === 'firebase.googleapis.com') return route.fulfill({ json: { appId: '1:000000000000:web:fake-ci-placeholder', measurementId: 'G-FAKE-CI' } });
    return url.origin === baseURL ? route.continue() : route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/.*/, socket => socket.close());
  await page.goto('/?no_analytics=1');
  const hero = page.locator('#hero');
  await expect(hero.getByRole('heading', { level: 1 })).toBeVisible();
  try {
    await recordReaderEntry(async () => {
      const stub = { perform: async () => {}, navigateToWebContent: async () => {} } as unknown as VoiceOverPlaywright;
      const driver = dry
        ? pageEntryDriver(page, stub, browserName as keyof typeof applicationIds, async () => {},
          () => page.evaluate(() => `${document.activeElement?.textContent ?? ''} button`))
        : pageEntryDriver(page, voiceOver!, browserName as keyof typeof applicationIds);
      const entry = await enterReaderPage(driver, { timeout: stateTimeout });
      await info.attach('reader-entry', { body: JSON.stringify(entry), contentType: 'application/json' });
    }, info);
  } catch (error) {
    if (error instanceof ReaderEntryError) await info.attach('reader-entry', { body: JSON.stringify(error.record), contentType: 'application/json' });
    throw error;
  }
  const observations: { key: string; name: string; item: string; spoken: string[] }[] = [];
  const walk: string[] = [];
  const checks = ['page-entered'];
  const links = targets.map(target => hero.locator(`[data-start-link="${target.key}"]:visible`));
  const checkKeyboardOrder = async () => {
    for (const [index, link] of links.entries()) {
      if (index === 0) await link.focus();
      else await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
      await expect(link).toBeFocused();
    }
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    checks.push('keyboard-order-checked');
  };
  // Chromium's native cursor was back in the toolbar at the first Top after these keyboard
  // checks and blur, although the page marker had been read beforehand. Keep page entry and
  // the native walk together; check the keyboard order afterwards, without changing either
  // assertion or adding another entry attempt/deadline. Other browsers keep their order.
  if (browserName !== 'chromium') await checkKeyboardOrder();
  let start: EntryRecord | undefined;
  try {
    if (browserName === 'chromium') {
      try {
        start = await confirmHomeReaderStart(words.common.skipToContent, {
          timeout: stateTimeout,
          ...(dry ? { move: async () => {
            await page.locator('a[href="#main-content"]').focus();
            return `${await focusedName(page)} link`;
          } } : {}),
        });
        checks.push('reader-start-checked');
      } catch (error) {
        if (error instanceof ReaderEntryError) start = error.record;
        throw error;
      }
    }
    // Chromium's VoiceOver cursor does not follow focus the page moves (it stayed on the skip link or
    // the page as a whole), but Chromium's focus follows VoiceOver's cursor: walk the page with it, as
    // a VoiceOver user does, until each link has been reached and spoken in order.
    if (!dry && browserName === 'chromium') {
      observations.push(...await walkToLinks(voiceOver!, targets, walk));
      expect(observations.map(observation => observation.key)).toEqual(targets.map(target => target.key));
      checks.push('reader-links-checked');
      await checkKeyboardOrder();
      return;
    }
    for (const [index, target] of targets.entries()) {
      const link = links[index];
      // VoiceOver speaks the link, then after a pause its usage hint, which replaces the last phrase.
      // Watch every phrase from before the move so the name is heard even once the hint follows.
      const speech = dry ? undefined : watchPhrases();
      try {
        if (index === 0) await link.focus();
        else await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
        await expect(link).toBeFocused();
        await expect(link).toHaveAccessibleName(new RegExp(target.name));
        const item = dry ? await focusedName(page) : (await capturePageProbe(stateTimeout)).item;
        observations.push({ ...target, item, spoken: speech?.phrases ?? [] });
        if (speech) await expect.poll(() => speech.phrases.join('\n'), { timeout: stateTimeout }).toContain(target.name);
        expect(item).toContain(target.name);
      } finally {
        await speech?.stop();
      }
    }
    checks.push('reader-links-checked');
    if (browserName === 'chromium') await checkKeyboardOrder();
  } finally {
    await info.attach('home-reader-speech', { body: JSON.stringify({ locale, browser: browserName, dryRun: dry, checks, start, observations, walk }, null, 2), contentType: 'application/json' });
    await info.attach('portrait-home', { body: await page.screenshot(), contentType: 'image/png' });
  }
}

const walkLimit = 80;

/** Moves VoiceOver's own cursor forward until it reaches each target in order, hearing its name. */
async function walkToLinks(voiceOver: VoiceOverPlaywright, targets: { key: string; name: string }[], walk: string[]) {
  const found: { key: string; name: string; item: string; spoken: string[] }[] = [];
  // Resting on the page as a whole, VoiceOver first steps inside it.
  if (/web content$/.test(await voiceOver.itemText())) await voiceOver.interact();
  for (let step = 0; step < walkLimit && found.length < targets.length; step++) {
    const target = targets[found.length];
    const speech = watchPhrases();
    try {
      await voiceOver.next();
      const item = await voiceOver.itemText();
      walk.push(item);
      if (!item.includes(target.name)) continue;
      await expect.poll(() => speech.phrases.join('\n'), { timeout: stateTimeout }).toContain(target.name);
      found.push({ ...target, item, spoken: speech.phrases });
    } finally {
      await speech.stop();
    }
  }
  return found;
}

/** Every distinct phrase VoiceOver speaks until stopped, read straight from it. */
function watchPhrases() {
  const phrases: string[] = [];
  let stopped = false;
  const reading = (async () => {
    while (!stopped) {
      const phrase = (await promisify(execFile)('osascript', ['-e', 'tell application "VoiceOver" to return content of last phrase'])).stdout.trim();
      if (phrase && phrases.at(-1) !== phrase) phrases.push(phrase);
    }
  })();
  return { phrases, stop: async () => { stopped = true; await reading; } };
}

async function focusedName(page: Page) {
  return page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
}
