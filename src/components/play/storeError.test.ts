import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { StoreDownloadError } from '../../lib/store';
import { describeStoreError } from './storeError';

function toastMessages(locale: string): Record<string, string> {
  const file = join(process.cwd(), 'src/i18n/messages', `${locale}.json`);
  return JSON.parse(readFileSync(file, 'utf8')).play.toast;
}

const missingPack = new StoreDownloadError('http_404', 'Store download failed (HTTP 404).');

/** Each kind of failure, as the download code throws it, and the one line it shows. */
const failures: Array<[string, unknown, string, string]> = [
  ['a timeout', new StoreDownloadError('network', 'Store connection timed out.'), '연결하지 못했어요', "Couldn't connect"],
  ['a dropped connection', new StoreDownloadError('network', 'Network error while downloading store item: Failed to fetch'), '연결하지 못했어요', "Couldn't connect"],
  ['an address that could not be refreshed', new StoreDownloadError('network', 'Could not refresh the pack file address.'), '연결하지 못했어요', "Couldn't connect"],
  ['a server error', new StoreDownloadError('http_5xx', 'Store download failed (HTTP 503).'), '스토어 서버에 문제가 있어요', 'Store server error'],
  ['a blocked address', new StoreDownloadError('http_403', 'Store download failed (HTTP 403).'), '받을 수 없는 팩이에요', "This pack can't be downloaded"],
  ['a file that is not a pack', new StoreDownloadError('invalid_pack', 'End of central directory not found'), '팩 파일이 아니에요', 'Not a pack file'],
  ['a pack missing on the server', missingPack, '서버에서 팩을 찾을 수 없습니다.', 'Pack not found on server.'],
  ['a missing file address', new StoreDownloadError('http_404', 'Pack file address is unavailable.'), '서버에서 팩을 찾을 수 없습니다.', 'Pack not found on server.'],
  ['a save that failed', new StoreDownloadError('storage', 'QuotaExceededError'), '받지 못했어요', 'Download failed'],
  ['another HTTP status', new StoreDownloadError('http_other', 'Store download failed (HTTP 418).'), '받지 못했어요', 'Download failed'],
  ['an untyped server error', new Error('Store download failed (HTTP 502).'), '스토어 서버에 문제가 있어요', 'Store server error'],
  ['an untyped network error', new Error('Network error while downloading store item'), '연결하지 못했어요', "Couldn't connect"],
  ['a Firefox fetch failure', new TypeError('NetworkError when attempting to fetch resource.'), '연결하지 못했어요', "Couldn't connect"],
  ['a Safari fetch failure', new TypeError('Load failed'), '연결하지 못했어요', "Couldn't connect"],
  ['an unreadable JSON reply', new SyntaxError('JSON.parse: unexpected character at line 1 column 1 of the JSON data'), '받지 못했어요', 'Download failed'],
  ['anything else', 'something else', '받지 못했어요', 'Download failed'],
];

for (const [name, error, ko, en] of failures) {
  test(`${name} shows one translated line`, () => {
    const { toastKey } = describeStoreError(error);
    assert.ok(toastKey, 'a failure is shown');
    assert.equal(toastMessages('ko')[toastKey], ko);
    assert.equal(toastMessages('en')[toastKey], en);
  });
}

test('a download the person canceled shows nothing', () => {
  assert.equal(describeStoreError(new Error('Download was canceled.')).toastKey, null);
  // The page's own cancel wins whatever the error says.
  assert.equal(describeStoreError(new StoreDownloadError('network', 'Network error'), true).toastKey, null);
  // A typed network failure is not a cancel even when the browser's wording says "aborted".
  assert.equal(
    describeStoreError(new StoreDownloadError('network', 'Network error while downloading store item: The operation was aborted')).toastKey,
    'downloadConnectionFailed',
  );
});

test('analytics keep the English message whatever the page language', () => {
  assert.equal(describeStoreError(missingPack).message, 'Pack not found on server.');
  assert.equal(describeStoreError(new Error('Store download failed (HTTP 503).')).message, 'Store server is temporarily unavailable.');
  assert.equal(describeStoreError(new StoreDownloadError('network', 'Store connection timed out.')).message, 'Store connection timed out.');
  assert.equal(describeStoreError(new Error('Download was canceled.')).message, 'Download canceled.');
  assert.equal(describeStoreError(new Error('Store download failed (HTTP 403).')).message, 'Download source is blocked by server policy.');
  assert.equal(describeStoreError(new Error('Invalid UniPack')).message, 'Downloaded file is not a valid UniPack.');
  assert.equal(describeStoreError('something else').message, 'something else');
});
