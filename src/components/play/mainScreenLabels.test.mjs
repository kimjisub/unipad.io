import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
for (const [locale, expected] of [
  ['ko', { sort: ['제목', '제작자', '추가한 날짜'], import: '가져오기', autoplay: '자동재생' }],
  ['en', { sort: ['Title', 'Producer', 'Date added'], import: 'Import', autoplay: 'Autoplay' }],
]) {
  test(`${locale}: pack list copy identifies importing, the sort fields and autoplay`, () => {
    const { main, badge } = require(`../../i18n/messages/${locale}.json`).play;
    assert.equal(badge.autoPlay, expected.autoplay);
    assert.equal(main.import, expected.import);
    assert.deepEqual([main.sortTitle, main.sortProducer, main.sortDateAdded], expected.sort);
  });
}
