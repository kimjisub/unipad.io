import { test, expect } from './browser';

const locales = [
  {
    browserLocale: 'en-US',
    lang: 'en',
    terms: 'Terms of Use',
    docs: 'Documentation',
    intro: 'Review the privacy policy and the app usage scope.',
    privacy: 'Privacy Policy',
    privacyBody: 'In short',
    tableHeaders: ['Data', 'What it is', 'Why'],
    diagnostics: 'Diagnostics',
    retention: 'usually about two months',
    storeRequests: 'Store list requests',
    notice: 'To continue counting pack downloads, apps that include this counting (installed from Google Play or the App Store)',
    backup: 'This limit does not apply to backups: copies of these records may remain in our daily database backups and be kept indefinitely.',
    pending: "if you don't open it again, they stay on the device.",
    request: 'this request may be sent even if the download is cancelled or fails.',
    packDownloads: 'Pack downloads',
    download: 'On the website, your browser downloads it directly from the same server.',
    privacyDescription: 'Review the privacy policy of the UniPad app.',
    effectiveDate: 'Effective date: December 3, 2026',
    usage: 'App Usage Scope Notice',
    usageDescription: 'Review the commercial and non-commercial usage scope of the UniPad app.',
    usageBody: 'Permitted Usage Examples',
  },
  {
    browserLocale: 'ko-KR',
    lang: 'ko',
    terms: '이용약관',
    docs: '문서',
    intro: '개인정보 처리방침 및 앱 사용 범위를 확인할 수 있습니다.',
    privacy: '개인정보 처리방침',
    privacyBody: '요약',
    tableHeaders: ['정보', '내용', '쓰는 곳'],
    diagnostics: '진단 정보',
    retention: '보통 2개월 안팎',
    storeRequests: '스토어 목록 요청 기록',
    notice: '팩 받기 수를 이어서 집계하기 위해, 이 집계가 들어간 앱(Google Play나 App Store에서 설치한 판)',
    backup: '이 기간은 백업에는 적용되지 않습니다. 매일 만드는 데이터베이스 백업에 이 기록의 사본이 남아 기한 없이 보관될 수 있습니다.',
    pending: '다시 열지 않으면 기기에 남아 있습니다.',
    request: '받기가 취소되거나 실패해도 이 요청은 나갈 수 있습니다.',
    packDownloads: '팩 받기',
    download: '웹사이트에서 내려받을 때도 브라우저가 같은 서버에서 바로 받습니다.',
    privacyDescription: 'UniPad 앱의 개인정보 처리방침을 확인하세요.',
    effectiveDate: '시행일: 2026년 12월 3일',
    usage: '앱 사용 범위 고지',
    usageDescription: 'UniPad 앱의 상업적/비상업적 사용 범위를 확인하세요.',
    usageBody: '허용되는 사용 예시',
  },
];

for (const l of locales) {
  test.describe(`${l.lang} terms`, () => {
    test.use({ locale: l.browserLocale });

    test('the terms list, usage scope and privacy pages are in the page language', async ({ page }, testInfo) => {
      await page.goto('/docs/terms');
      await expect(page.locator('html')).toHaveAttribute('lang', l.lang);
      const main = page.locator('main');
      await expect(main.getByRole('link', { name: l.docs })).toBeVisible();
      await expect(main.getByRole('heading', { level: 1, name: l.terms })).toBeVisible();
      await expect(main.getByText(l.intro)).toBeVisible();
      await expect(main.getByRole('heading', { level: 2, name: l.privacy })).toBeVisible();
      await expect(main.getByText(l.privacyDescription)).toBeVisible();
      await expect(main.getByRole('heading', { level: 2, name: l.usage })).toBeVisible();
      await expect(main.getByText(l.usageDescription)).toBeVisible();

      await main.getByRole('link', { name: l.usage }).click();
      await expect(page).toHaveURL(/\/docs\/terms\/usage$/);
      await expect(main.getByRole('heading', { level: 1, name: l.usage })).toBeVisible();
      await expect(main.getByRole('heading', { level: 2, name: l.usageBody })).toBeVisible();
      await main.getByRole('link', { name: l.terms }).click();
      await expect(page).toHaveURL(/\/docs\/terms$/);

      await main.getByRole('link', { name: l.privacy }).click();
      await expect(page).toHaveURL(/\/docs\/terms\/privacy$/);
      await expect(main.getByRole('heading', { level: 1, name: l.privacy })).toBeVisible();
      await expect(main.getByText(l.effectiveDate)).toBeVisible();
      await expect(main.getByRole('heading', { level: 2, name: l.privacyBody, exact: true })).toBeVisible();
      const body = main.locator('.prose');
      await expect(body.getByRole('table')).toHaveCount(1);
      await expect(body.getByRole('columnheader')).toHaveText(l.tableHeaders);
      await expect(body.getByRole('row')).toHaveCount(7);
      await expect(body).not.toContainText('##');
      await expect(body.getByRole('row').filter({ has: page.getByRole('cell', { name: l.diagnostics, exact: true }) }))
        .toContainText('Firebase Performance Monitoring');
      await expect(body).toContainText(l.retention);
      await expect(body).toContainText(l.storeRequests);
      await expect(body).toContainText('Remote Config');
      await expect(body).toContainText('Realtime Database');
      const links = body.getByRole('link');
      const hrefs = await links.evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
      expect(hrefs.filter(href => href === 'mailto:0226unipad@gmail.com')).toHaveLength(2);
      expect(hrefs.some(href => href?.startsWith('https://policies.google.com/privacy'))).toBe(true);
      expect(hrefs).toContain('https://vercel.com/legal/privacy-policy');
      // Exercise real clicks without opening a mail client or leaving the local page.
      for (const link of await links.all()) {
        await link.evaluate(node => {
          node.addEventListener('click', event => {
            event.preventDefault();
            node.setAttribute('data-clicked', 'true');
          }, { once: true });
        });
        await link.click();
        await expect(link).toHaveAttribute('data-clicked', 'true');
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await testInfo.attach(`${l.lang}-privacy`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
      await expect(body).toContainText(l.download);
      await expect(body).toContainText(l.notice);
      await expect(body).toContainText(l.backup);
      await expect(body).toContainText(l.pending);
      await expect(body).toContainText(l.request);
      await expect(body).toContainText('Google Cloud Functions');
      await expect(body.getByRole('cell', { name: l.packDownloads, exact: true })).toBeVisible();
      await expect(main.getByRole('link', { name: l.terms })).toBeVisible();
    });
  });
}
