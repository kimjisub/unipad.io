import { test, expect } from './browser';
import { connectStore } from './database';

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
    locale: 'ko-KR', store: /^스토어/, retry: '다시 시도',
    lines: { notFound: '서버에서 팩을 찾을 수 없습니다.', server: '스토어 서버에 문제가 있어요', connection: '연결하지 못했어요' },
  },
  {
    locale: 'en-US', store: /^Store/, retry: 'Retry',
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
        await page.goto('/play');
        await database.publish(1);
        await page.getByRole('button', { name: l.store }).first().click();
        const store = page.getByRole('dialog');
        await expect(store.getByText(MISSING_PACK.title).first()).toBeVisible({ timeout: 15000 });
        await store.getByRole('button', { name: /^(다운로드|Download)$/ }).click();

        await expect(page.getByText(l.lines[failure.line], { exact: true })).toBeVisible();
        const shot = `${l.locale}-${failure.line}`;
        await testInfo.attach(shot, { body: await page.screenshot({ path: testInfo.outputPath(`${shot}.png`) }), contentType: 'image/png' });
        await expect(store.getByRole('button', { name: l.retry })).toBeVisible();
      });
    }
  });
}
