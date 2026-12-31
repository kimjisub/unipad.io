import { test, expect } from './browser';

const locales = [
  { browserLocale: 'ko-KR', lang: 'ko', nav: '메인 내비게이션', title: '페이지를 찾을 수 없어요', home: '첫 화면으로', homeTitle: '좋아하는 곡을 손끝으로 연주하세요' },
  { browserLocale: 'en-US', lang: 'en', nav: 'Main navigation', title: 'Page not found', home: 'Go to home', homeTitle: 'Play the songs you love with your fingertips' },
];

for (const l of locales) {
  test.describe(`${l.lang} unknown address`, () => {
    test.use({ locale: l.browserLocale });

    for (const path of ['/no-such-page', '/docs/no-such-doc', '/notices/no-such-notice', '/play/no-such-page']) {
      test(`${path} answers 404 inside the site's header and footer`, async ({ page }) => {
        const response = await page.goto(path);
        expect(response?.status()).toBe(404);
        await expect(page.locator('html')).toHaveAttribute('lang', l.lang);
        await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
        await expect(page.getByRole('navigation', { name: l.nav }).first()).toBeVisible();
        await expect(page.locator('footer')).toBeVisible();
        const main = page.locator('main');
        await expect(main.getByRole('heading', { level: 1 })).toHaveText(l.title);
        // The state line and one action: nothing else is written on the page.
        await expect(main).toHaveText(l.title + l.home);
      });
    }

    test('the home button opens the home page in the same language', async ({ page }) => {
      await page.goto('/no-such-page');
      await page.locator('main').getByRole('link', { name: l.home, exact: true }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.locator('html')).toHaveAttribute('lang', l.lang);
      const title = page.locator('#hero').getByRole('heading', { level: 1 });
      await expect(title).toBeVisible();
      expect((await title.innerText()).replace(/\s+/g, ' ')).toContain(l.homeTitle);
    });
  });
}
