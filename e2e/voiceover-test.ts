import { macOSActivateId, voiceOver as guidepupVoiceOver } from '@guidepup/guidepup';
import type { VoiceOverPlaywright } from '@guidepup/playwright';
import { navigateVoiceOverToWebContent } from '@guidepup/playwright/lib/navigateVoiceOverToWebContent';
import type { BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { applicationIds } from './voiceover-entry';
import { idleReader, type NativeReader } from './voiceover-session';
import { readerSessionTest } from './voiceover-session-fixture';

const voiceOver = guidepupVoiceOver as VoiceOverPlaywright;

/** Whether a VoiceOver process exists, as Guidepup itself checks it (`pgrep -x VoiceOver`). */
function voiceOverRunning() {
  return new Promise<boolean>((resolve, reject) => {
    execFile('pgrep', ['-x', 'VoiceOver'], { timeout: 2000 }, (error, stdout) => {
      if (!error) resolve(stdout.trim().length > 0);
      // pgrep exits 1 when nothing matches.
      else if (error.code === 1) resolve(false);
      else reject(error);
    });
  });
}

const nativeVoiceOver: NativeReader = {
  // The options Guidepup's own Playwright fixture starts it with.
  start: () => voiceOver.start({ capture: 'initial' }),
  stop: () => voiceOver.stop(),
  running: voiceOverRunning,
  async reset() {
    await voiceOver.clearSpokenPhraseLog();
    await voiceOver.clearItemTextLog();
  },
  // VoiceOver follows the application in front; Finder always runs. The next test's entry brings the
  // browser back to the front (`pageEntryDriver` in `./voiceover-entry.ts`).
  park: async () => { await macOSActivateId('com.apple.finder'); },
};

/** Points the reader's web-content entry at this page, as `@guidepup/playwright`'s fixture does. */
export function bindVoiceOver(page: Page, browser: keyof typeof applicationIds) {
  voiceOver.navigateToWebContent = ({ capture } = {}) => navigateVoiceOverToWebContent({
    voiceOver, page, applicationId: applicationIds[browser], capture,
  });
  return voiceOver;
}

/** Playwright's own (internal) maker of each test's `context`, which its `context` fixture calls. */
type ContextFactory = (options?: BrowserContextOptions) => Promise<{ context: BrowserContext; close: () => Promise<void> }>;

/** Whether this is a Firefox test whose viewport is not its project's, so Playwright resizes its window. */
export function resizesFirefoxWindow(browserName: string, viewport: { width: number; height: number } | null, projectViewport?: { width: number; height: number } | null) {
  return browserName === 'firefox' && !!viewport && !!projectViewport
    && (viewport.width !== projectViewport.width || viewport.height !== projectViewport.height);
}

/**
 * In place of `@guidepup/playwright`'s `voiceOverTest`: the same `voiceOver`, but one VoiceOver per
 * worker (`./voiceover-session.ts` says why), each test's page bound to it as that fixture binds it.
 */
export const voiceOverTest = readerSessionTest(() => nativeVoiceOver).extend<{
  voiceOver: VoiceOverPlaywright; resizedFirefoxWindow: boolean; _contextFactory: ContextFactory;
}>({
  // A Firefox window resized for a viewport other than its project's (the portrait home tests), opened
  // by a browser that has already opened other windows, could not be entered on hosted Macs: VoiceOver
  // read it as an inactive ("dimmed") window and stayed on the browser's toolbar. Guidepup's search
  // for "web content" did not end in it (once until the 5-minute test limit), and neither restarting
  // VoiceOver nor bringing the window to the front directly helped. The same window as the first one
  // of a newly launched Firefox was entered every time, with VoiceOver kept running. So such a test's
  // page opens in a Firefox launched for that test alone, closed when the test ends.
  resizedFirefoxWindow: async ({ browserName, viewport }, provide, info) => {
    await provide(resizesFirefoxWindow(browserName, viewport, info.project.use.viewport));
  },
  _contextFactory: async ({ _contextFactory, resizedFirefoxWindow, playwright, headless, launchOptions }, provide) => {
    if (!resizedFirefoxWindow) {
      await provide(_contextFactory);
      return;
    }
    const own = await playwright.firefox.launch({ ...launchOptions, headless });
    try {
      // The test's context options still apply: Playwright adds them to every context a test creates.
      await provide(async options => {
        const context = await own.newContext(options);
        return { context, close: () => context.close() };
      });
    } finally {
      await own.close();
    }
  },
  // Firefox moves VoiceOver out of the browser before each page closes. On hosted Macs, a VoiceOver
  // left reading a Firefox page while it closed stopped answering the next test's cursor command or
  // cursor read (7 of 9 such tests in two runs, each held until the 15 s entry limit). Starting a new
  // VoiceOver for each Firefox test avoided that, but its start request then hung past Guidepup's 5 s
  // limit in one of 35 Firefox starts across four runs. Chromium and WebKit read correctly with
  // VoiceOver left in place. A Firefox page opened while VoiceOver runs also needs the web-content
  // entry Chrome uses (`pageEntryDriver` in `./voiceover-entry.ts`), and a resized one its own browser
  // (`resizedFirefoxWindow` above).
  readerParkEachTest: async ({ browserName }, provide) => { await provide(browserName === 'firefox'); },
  // `page` comes first, so it is set up before `readerStart` and closed after its end-of-test step.
  voiceOver: async ({ page, browserName, readerStart }, provide) => {
    void readerStart;
    await provide(bindVoiceOver(page, browserName));
  },
});

/** The same session steps without a screen reader, for VOICEOVER_DRY=1. */
export const idleReaderTest = readerSessionTest(idleReader);
