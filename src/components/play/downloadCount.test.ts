import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDownloadCount } from './downloadCount';

test('Korean counts downloads in ten thousands, never more than there were', () => {
  assert.equal(formatDownloadCount(16_539_999, 'ko'), '1,653만');
  assert.equal(formatDownloadCount(14_077, 'ko'), '1.4만');
  assert.equal(formatDownloadCount(10_000, 'ko'), '1만');
  assert.equal(formatDownloadCount(9_999, 'ko'), '9,999');
});

test('English shows the full number', () => {
  assert.equal(formatDownloadCount(16_539_999, 'en'), '16,539,999');
});
