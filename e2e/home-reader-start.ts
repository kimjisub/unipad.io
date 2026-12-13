import type { Page } from '@playwright/test';
import { enterReaderPage } from './voiceover-entry';
import { capturePageProbe } from './voiceover-probe-process';

/** Prove the reader cursor is on the existing first link before walking the home page. */
export async function confirmHomeReaderStart(page: Page, name: string, {
  timeout, capture = capturePageProbe, now, wait,
}: {
  timeout: number; capture?: (remaining: number) => Promise<string>;
  now?: () => number; wait?: (ms: number) => Promise<void>;
}) {
  let item = '';
  return enterReaderPage({
    prepare: async () => `${name} link`,
    // DOM focus alone does not move Chromium's VoiceOver cursor. Use the same explicit
    // native synchronization as page entry, and confirm the link rather than its parent nav.
    focus: remaining => page.locator('a[href="#main-content"]').focus({ timeout: remaining }),
    async move(remaining) { item = await capture(remaining); },
    read: async () => item,
    cleanup: async () => {},
  }, { timeout, now, wait });
}
