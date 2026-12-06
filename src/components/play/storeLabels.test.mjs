import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
for (const [locale, expected] of [
  ['ko', { autoplay: '자동재생', noFeatures: 'LED / 자동재생 없음' }],
  ['en', { autoplay: 'Autoplay', noFeatures: 'No LED / Autoplay' }],
]) {
  test(`${locale}: the store names autoplay as the pack list does`, () => {
    const { store, badge } = require(`../../i18n/messages/${locale}.json`).play;
    assert.equal(badge.autoPlay, expected.autoplay);
    assert.equal(store.noLedOrAutoPlay, expected.noFeatures);
  });
}

test('the store autoplay filter takes its label from the messages', () => {
  const source = readFileSync(new URL('./StoreModal.tsx', import.meta.url), 'utf8');
  const chip = source.match(/<FilterChip active=\{filter === 'autoplay'\}.*?color="secondary">(.*?)<\/FilterChip>/);
  assert.ok(chip, 'the autoplay filter chip is in StoreModal.tsx');
  assert.equal(chip[1], "{tBadge('autoPlay')}");
});
