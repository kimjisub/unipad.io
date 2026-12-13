import { voiceOver as guidepupVoiceOver } from '@guidepup/guidepup';
import type { VoiceOverPlaywright } from '@guidepup/playwright';
import { navigateVoiceOverToWebContent } from '@guidepup/playwright/lib/navigateVoiceOverToWebContent';
import type { Page } from '@playwright/test';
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
};

/** Points the reader's web-content entry at this page, as `@guidepup/playwright`'s fixture does. */
export function bindVoiceOver(page: Page, browser: keyof typeof applicationIds) {
  voiceOver.navigateToWebContent = ({ capture } = {}) => navigateVoiceOverToWebContent({
    voiceOver, page, applicationId: applicationIds[browser], capture,
  });
  return voiceOver;
}

/**
 * In place of `@guidepup/playwright`'s `voiceOverTest`: the same `voiceOver`, but one VoiceOver per
 * worker for Chromium and WebKit (`./voiceover-session.ts` says why), each test's page bound to it as
 * that fixture binds it.
 */
export const voiceOverTest = readerSessionTest(() => nativeVoiceOver).extend<{ voiceOver: VoiceOverPlaywright }>({
  // Firefox keeps a new VoiceOver for each test. On hosted Macs, a VoiceOver kept running after a
  // Firefox page had closed stopped answering the next test's cursor command or cursor read (7 of 9
  // such tests in two runs, each held until the 15 s entry limit), while each test right after a new
  // start entered at once. Chromium and WebKit tests read correctly with VoiceOver kept running.
  readerRestartEachTest: async ({ browserName }, provide) => { await provide(browserName === 'firefox'); },
  voiceOver: async ({ page, browserName, readerStart }, provide) => {
    void readerStart;
    await provide(bindVoiceOver(page, browserName));
  },
});

/** The same session steps without a screen reader, for VOICEOVER_DRY=1. */
export const idleReaderTest = readerSessionTest(idleReader);
