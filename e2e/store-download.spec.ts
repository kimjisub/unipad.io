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
  {
    locale: 'ko-KR', store: '팩 받기', failed: '받지 못했어요.', retry: '다시 시도',
    lines: { notFound: '서버에서 팩을 찾을 수 없습니다.', server: '스토어 서버에 문제가 있어요', connection: '연결하지 못했어요' },
  },
  {
    locale: 'en-US', store: 'Get a pack', failed: 'Download failed.', retry: 'Retry',
    lines: { notFound: 'Pack not found on server.', server: 'Store server error', connection: "Couldn't connect" },
  },
];

/** How the pack file answers, and which line the failure shows. */
const failures = [
  { name: 'the pack is missing on the server', line: 'notFound', answer: { status: 404, body: 'Not Found' } },
  { name: 'the store server fails', line: 'server', answer: { status: 503, body: 'Unavailable' } },
  { name: 'the connection drops', line: 'connection', answer: null },
] as const;

for (const l of locales) {
  test.describe(`${l.locale} store download`, () => {
    test.use({ locale: l.locale });

    for (const failure of failures) {
      test(`shows one line in the person's language when ${failure.name}`, async ({ page, context }, testInfo) => {
        const database = await connectStore(context, 1, { [MISSING_PACK.code]: MISSING_PACK });
        await page.route(MISSING_PACK.url, route => failure.answer ? route.fulfill(failure.answer) : route.abort('failed'));
        await markFirstPlayDone(page);
        await database.publish(1);
        await page.getByRole('button', { name: l.store, exact: true }).click();
        const store = page.getByRole('dialog');
        await expect(store.getByText(MISSING_PACK.title).first()).toBeVisible({ timeout: 15000 });
        await store.getByRole('button', { name: /^(다운로드|Download)$/ }).click();

        // The reason stays in the failed row, on its own line apart from Retry; Retry itself shows it
        // failed, and only the status region says so in words.
        const row = store.getByRole('option', { name: /^Missing Pack/ });
        const line = l.lines[failure.line];
        await expect(row.getByText(line, { exact: true })).toBeVisible();
        await expect(row.getByText(l.failed, { exact: true })).toHaveCount(0);
        const shot = `${l.locale}-${failure.line}`;
        await testInfo.attach(shot, { body: await page.screenshot({ path: testInfo.outputPath(`${shot}.png`) }), contentType: 'image/png' });
        await expect(row.getByRole('button', { name: l.retry })).toBeVisible();
        await expect(store.getByRole('status')).toHaveText(`Missing Pack ${l.failed} ${line}`);
      });
    }
  });
}
