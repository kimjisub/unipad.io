import { defineConfig } from '@playwright/test';

// Browser input/cleanup evidence only: no real screen reader or production server is started.
export default defineConfig({
  testDir: './e2e', testMatch: 'voiceover-entry.probe.ts',
  timeout: 15_000, retries: 0, workers: 1, forbidOnly: true,
  reporter: [['list'], ['json', { outputFile: 'voiceover-isolated/probe/results.json' }]],
  outputDir: 'voiceover-isolated/probe/output',
  use: { headless: true, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: ['chromium', 'webkit', 'firefox'].map(browser => ({
    name: browser, use: { browserName: browser as 'chromium' | 'webkit' | 'firefox' },
  })),
});
