// Which browser each VoiceOver test's page opens in, run by the real test runner in a headless
// Firefox without a screen reader: a resized Firefox window gets a browser of its own, with the
// test's own options, closed when the test ends; any other window stays in the worker's browser.
import { expect, type Browser } from '@playwright/test';
import { voiceOverTest as test } from './voiceover-test';

let ownBrowser: Browser | null = null;

test('a window of the project size opens in the worker browser', async ({ page, browser }) => {
  expect(page.context().browser()).toBe(browser);
  expect(page.viewportSize()).toEqual({ width: 1280, height: 720 });
});

test.describe('a resized window', () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: 'ko-KR', baseURL: 'http://example.invalid/' });

  test('opens in a browser of its own, with the test options', async ({ page, context, browser }) => {
    ownBrowser = page.context().browser();
    expect(context).toBe(page.context());
    expect(ownBrowser).not.toBeNull();
    expect(ownBrowser).not.toBe(browser);
    expect(browser.contexts()).toHaveLength(0);
    expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
    expect(await page.evaluate(() => navigator.language)).toBe('ko-KR');
    await page.route('http://example.invalid/**', route => route.fulfill({ body: '<title>Own</title>' }));
    await page.goto('/');
    await expect(page).toHaveTitle('Own');
  });

  test('the earlier own browser was closed when its test ended', async ({ page, browser }) => {
    expect(ownBrowser?.isConnected()).toBe(false);
    expect(page.context().browser()).not.toBe(browser);
  });
});

test('after resized windows, a window of the project size is back in the worker browser', async ({ page, browser }) => {
  expect(page.context().browser()).toBe(browser);
});
