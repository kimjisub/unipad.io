import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firefox, type Browser, type LaunchOptions } from '@playwright/test';

/**
 * Firefox keeps the compiled code of its own interface in a startup cache. A new profile has none, so
 * once the startup idle tasks finish, Firefox writes the whole cache (about 5 MB) in the background
 * while holding the cache lock. The main process stops at its next module load until the write ends.
 * On the Windows runner that took 1.3-3.4 s in every fresh launch and up to 10 s under load, so the
 * first test of a new browser lost its timing window (Firefox profile: StartupCache::GetBuffer waiting
 * under AboutNewTab.onBrowserReady).
 *
 * Each worker therefore starts Firefox once with the worker's launch options, lets it write the cache and
 * close, and launches its test browser on that file through MOZ_STARTUP_CACHE. Settings a test file adds
 * on top (preferences such as font sizes) do not change the cached interface code, so they reuse it. Firefox does not write a cache it
 * loaded unless it would drop more than a fifth of the entries, and the warm-up loads less than any test.
 */
export const startupCacheName = 'startupCache';

export function withStartupCache(options: LaunchOptions, file: string): LaunchOptions {
  return { ...options, env: { ...process.env, ...options.env, MOZ_STARTUP_CACHE: file } };
}

export interface StartupCache {
  /** The written cache, or undefined when Firefox wrote none; the test browser then starts as before. */
  file: string | undefined;
  /** Why the warm-up failed. The cache only saves time, so its test browser still starts, without it. */
  error?: unknown;
  dispose: () => void;
}

// Windows can still hold a file of the closed browser for a moment. A folder left in the temporary
// directory after that affects no test, so it never fails one.
function removeFolder(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.warn(`Could not remove the Firefox startup cache folder ${dir}: ${error}`);
  }
}

export async function prepareStartupCache(
  options: LaunchOptions,
  launch: (options: LaunchOptions) => Promise<Browser> = launchOptions => firefox.launch(launchOptions),
): Promise<StartupCache> {
  let dir: string | undefined;
  let browser: Browser | undefined;
  try {
    dir = mkdtempSync(path.join(os.tmpdir(), 'firefox-startup-cache-'));
    const file = path.join(dir, startupCacheName);
    browser = await launch(withStartupCache(options, file));
    // The test browser opens a page too; the same entries keep its loaded cache from being compacted.
    await (await browser.newPage()).close();
    // Closing waits for the cache write that started when the startup idle tasks finished.
    await browser.close();
    const folder = dir;
    return { file: statSync(file, { throwIfNoEntry: false })?.size ? file : undefined, dispose: () => removeFolder(folder) };
  } catch (error) {
    // Report the first failure; a failed close after it says nothing new.
    await browser?.close().catch(() => {});
    if (dir) removeFolder(dir);
    return { file: undefined, error, dispose: () => {} };
  }
}
