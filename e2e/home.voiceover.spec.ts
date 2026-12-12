import { voiceOverTest, type VoiceOverPlaywright } from '@guidepup/playwright';
import { test as plainTest, type Page, type BrowserContext, type TestInfo } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, installationResponse, stateTimeout } from './browser';
import { applicationIds, attachReaderObservation, enterReaderPage, pageEntryDriver, ReaderEntryError, recordReaderEntry } from './voiceover-entry';
import { capturePageProbe } from './voiceover-probe-process';
import en from '../src/i18n/messages/en.json';
import ko from '../src/i18n/messages/ko.json';

const dry = process.env.VOICEOVER_DRY === '1';
const readerTest = dry ? plainTest : voiceOverTest;
readerTest.afterEach(async ({}, info) => { await attachReaderObservation(info, dry); });

for (const locale of ['en-US', 'ko-KR'] as const) {
  readerTest.describe(`portrait home actions (${locale})`, () => {
    readerTest.use({ locale, viewport: { width: 390, height: 844 } });
    if (dry) plainTest('reads all three start links in keyboard order', async ({ page, context, baseURL, browserName }, info) => {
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
    { key: 'web', name: words.hero.phone.play },
    { key: 'google_play', name: words.stores.googlePlay },
    { key: 'app_store', name: words.stores.appStore },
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
  const links = targets.map(target => hero.locator(`[data-start-link="${target.key}"]`));
  // The keyboard reaches the three links in this order.
  for (const [index, link] of links.entries()) {
    if (index === 0) await link.focus();
    else await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    await expect(link).toBeFocused();
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  try {
    for (const [index, target] of targets.entries()) {
      const link = links[index];
      // VoiceOver speaks the link, then after a pause its usage hint, which replaces the last phrase.
      // Watch every phrase from before the move so the name is heard even once the hint follows.
      // A Tab Playwright sends inside Chromium moves the page's focus without VoiceOver following it,
      // so there each link takes focus in the page, as in the other reader checks.
      const speech = dry ? undefined : watchPhrases();
      try {
        if (index === 0 || browserName === 'chromium') await link.focus();
        else await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
        await expect(link).toBeFocused();
        await expect(link).toHaveAccessibleName(new RegExp(target.name));
        const item = dry ? await focusedName(page) : await capturePageProbe(stateTimeout);
        observations.push({ ...target, item, spoken: speech?.phrases ?? [] });
        if (speech) await expect.poll(() => speech.phrases.join('\n'), { timeout: stateTimeout }).toContain(target.name);
        expect(item).toContain(target.name);
      } finally {
        await speech?.stop();
      }
    }
  } finally {
    await info.attach('home-reader-speech', { body: JSON.stringify({ locale, browser: browserName, dryRun: dry, observations }, null, 2), contentType: 'application/json' });
    await info.attach('portrait-home', { body: await page.screenshot(), contentType: 'image/png' });
  }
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
