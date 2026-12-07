import { test, expect } from './browser';
import { connectStore } from './database';
import { markFirstPlayDone } from './saved-packs';

const MISSING_PACK = {
  code: 'missing-pack',
  title: 'Missing Pack',
  producerName: 'Browser Test',
  isAutoPlay: false,
  isLED: true,
  downloadCount: 1,
  url: 'https://unipad-browser-test.invalid/missing-pack.zip',
};

const locales = [
  { locale: 'ko-KR', store: '팩 받기', failed: '받지 못했어요.', notFound: '서버에서 팩을 찾을 수 없습니다.', retry: '다시 시도' },
  { locale: 'en-US', store: 'Get a pack', failed: 'Download failed.', notFound: 'Pack not found on server.', retry: 'Retry' },
];

for (const l of locales) {
  test.describe(`${l.locale} store download`, () => {
    test.use({ locale: l.locale });

    test('tells the person in their language when the pack is missing on the server', async ({ page, context }, testInfo) => {
      const database = await connectStore(context, 1, { [MISSING_PACK.code]: MISSING_PACK });
      await page.route(MISSING_PACK.url, route => route.fulfill({ status: 404, body: 'Not Found' }));
      await markFirstPlayDone(page);
      await database.publish(1);
      await page.getByRole('button', { name: l.store, exact: true }).click();
      const store = page.getByRole('dialog');
      await expect(store.getByText(MISSING_PACK.title).first()).toBeVisible({ timeout: 15000 });
      await store.getByRole('button', { name: /^(다운로드|Download)$/ }).click();

      // The reason stays in the failed row, on its own line apart from Retry; Retry itself shows it
      // failed, and only the status region says so in words.
      const row = store.getByRole('option', { name: /^Missing Pack/ });
      await expect(row.getByText(l.notFound, { exact: true })).toBeVisible();
      await expect(row.getByText(l.failed, { exact: true })).toHaveCount(0);
      await testInfo.attach(`${l.locale}-pack-not-found`, { body: await page.screenshot({ path: testInfo.outputPath(`${l.locale}-pack-not-found.png`) }), contentType: 'image/png' });
      await expect(row.getByRole('button', { name: l.retry })).toBeVisible();
      await expect(store.getByRole('status')).toHaveText(`Missing Pack ${l.failed} ${l.notFound}`);
    });
  });
}
