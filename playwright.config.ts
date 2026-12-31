import { defineConfig, type LaunchOptions } from '@playwright/test';
import { serverCommand, serverReady } from './e2e/server';

export const windowsPlaybackTests = ['play.spec.ts', 'multi-touch.spec.ts', 'pad-layout.spec.ts', 'rectangular-pad-layout.spec.ts', 'large-text.spec.ts', 'home.spec.ts'];

const portableTests = ['analytics-collection.spec.ts', 'notice-placement.spec.ts', 'storage-migration.spec.ts', 'storage-seed.spec.ts', 'page-errors.spec.ts', 'leaving-page-loads.spec.ts', 'import-compatibility.spec.ts', 'import-failure.spec.ts', 'audio-visibility.spec.ts', 'docs.spec.ts', 'guide.spec.ts', 'home.spec.ts', 'not-found.spec.ts', 'play-open-failure.spec.ts', 'large-text.spec.ts', 'rectangular-pad-layout.spec.ts', 'play.spec.ts', 'input-boundaries.spec.ts', 'store-keyboard.spec.ts', 'store-labels.spec.ts', 'store-connection.spec.ts', 'store-direct-download.spec.ts', 'store-download-accounting.spec.ts', 'pack-list.spec.ts', 'pack-list-narrow.spec.ts', 'pack-list-focus.spec.ts', 'pack-folders.spec.ts', 'pack-list-play-label.spec.ts', 'pack-detail-play-button.spec.ts', 'playback-settings.spec.ts', 'autoplay-mapping.spec.ts', 'multi-touch.spec.ts', 'pad-layout.spec.ts', 'sound-loading.spec.ts', 'sound-formats-opus.spec.ts', 'vorbis-end-trim.spec.ts', 'audio-start-notice.spec.ts', 'audio-output-timing.spec.ts', 'first-touch-audio.spec.ts', 'import-press-ready.spec.ts', 'viewport-units.spec.ts', 'first-play.spec.ts', 'top-bar.spec.ts'];

// Compare the two native audio paths with the same input tests; neither path mocks Web Audio.
const audioProcess = process.env.E2E_FIREFOX_AUDIO_PROCESS ?? 'page';
if (!['page', 'broker'].includes(audioProcess)) throw new Error(`Unknown Firefox audio process: ${audioProcess}`);
const firefoxAudioOptions: LaunchOptions = {
  ...(audioProcess === 'page' ? { env: { ...process.env, MOZ_DISABLE_CONTENT_SANDBOX: '1' } } : {}),
  firefoxUserPrefs: {
    'media.volume_scale': '0.0',
    ...(audioProcess === 'page' ? { 'media.cubeb.sandbox': false } : {}),
  },
};
// This native preference also disables page smooth scrolling, even with no-preference media
// emulation. Limit it to the stationary pad grid; all other Firefox tests use normal scrolling.
const firefoxGridOptions: LaunchOptions = {
  ...firefoxAudioOptions,
  firefoxUserPrefs: { ...firefoxAudioOptions.firefoxUserPrefs, 'ui.prefersReducedMotion': 1 },
};

export default defineConfig({
  testDir: './e2e',
  // Screen reader checks need VoiceOver and run with playwright.voiceover.config.ts.
  testIgnore: '**/*.voiceover.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    // Set in the test workers from the started server's output (webServer.wait below).
    baseURL: process.env.E2E_SERVER_URL,
    headless: true,
    viewport: { width: 1280, height: 800 },
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // iPhone Safari draws pages with WebKit; only WebKit shows Hangul without a font as missing-glyph boxes.
    { name: 'webkit', testMatch: portableTests, use: { browserName: 'webkit' } },
    // Scales only the device stream after the Web Audio graph, so the analyser still measures the signal.
    // Firefox also counts text that spills into a button's side padding as overflow, so the home page runs here too.
    // On a busy Mac, about one Firefox audio output in 60 stayed suspended for good: the main process started
    // the device, but its callbacks never reached the page's process, so the context stayed on its fallback
    // clock and a later resume or suspend did not recover it. The page process opens the device itself here.
    // Firefox honours that only with the content sandbox off. This is a test-only launch setting.
    { name: 'firefox', timeout: 90_000, testMatch: ['play-open-failure.spec.ts', 'store-keyboard.spec.ts', 'store-connection.spec.ts', 'store-labels.spec.ts', 'store-direct-download.spec.ts', 'store-download-accounting.spec.ts', 'analytics-collection.spec.ts', 'storage-migration.spec.ts', 'storage-seed.spec.ts', 'import-compatibility.spec.ts', 'import-failure.spec.ts', 'audio-visibility.spec.ts', 'play.spec.ts', 'home.spec.ts', 'pack-list.spec.ts', 'pack-list-narrow.spec.ts', 'pack-list-focus.spec.ts', 'pack-folders.spec.ts', 'pack-list-play-label.spec.ts', 'pack-detail-play-button.spec.ts', 'playback-settings.spec.ts', 'autoplay-mapping.spec.ts', 'multi-touch.spec.ts', 'pad-layout.spec.ts', 'large-text.spec.ts', 'sound-loading.spec.ts', 'sound-formats-opus.spec.ts', 'vorbis-end-trim.spec.ts', 'socket-failure-record.spec.ts', 'playback-transitions.spec.ts', 'firefox-motion.spec.ts', 'audio-start-notice.spec.ts', 'audio-output-timing.spec.ts', 'first-touch-audio.spec.ts', 'top-bar.spec.ts'], use: { browserName: 'firefox', reducedMotion: 'no-preference', launchOptions: firefoxAudioOptions } },
    { name: 'firefox-grid', timeout: 90_000, testMatch: ['rectangular-pad-layout.spec.ts'], use: { browserName: 'firefox', reducedMotion: 'no-preference', launchOptions: firefoxGridOptions } },
    // The Windows runner supplies these installed channels; local Macs still run all three engines.
    ...(process.platform === 'win32' ? [
      { name: 'chrome', testMatch: windowsPlaybackTests, use: { browserName: 'chromium' as const, channel: 'chrome' } },
      { name: 'msedge', testMatch: windowsPlaybackTests, use: { browserName: 'chromium' as const, channel: 'msedge' } },
    ] : []),
  ],
  webServer: {
    // E2E_PORT pins the port when needed; by default each run gets a free one.
    command: serverCommand(process.env.E2E_PORT || undefined),
    wait: { stdout: serverReady },
    reuseExistingServer: false,
  },
});
