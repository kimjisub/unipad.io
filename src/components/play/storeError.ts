import { storeDownloadErrorType } from '../../lib/store';

/** The line under `play.toast` that a failed store download shows, one per kind of failure. */
export type StoreErrorToastKey =
  | 'downloadConnectionFailed'
  | 'storeServerError'
  | 'packBlocked'
  | 'notPackFile'
  | 'packNotFound'
  | 'downloadFailed';

function toastKeyFor(error: unknown, raw: string): StoreErrorToastKey {
  switch (storeDownloadErrorType(error)) {
    case 'network': return 'downloadConnectionFailed';
    case 'http_403': return 'packBlocked';
    case 'http_404': return 'packNotFound';
    case 'http_5xx': return 'storeServerError';
    case 'invalid_pack': return 'notPackFile';
    case 'http_other':
    case 'storage': return 'downloadFailed';
    case 'other': break;
  }
  // An error without a type is read from its message: Chrome, Firefox and Safari each
  // word a failed fetch differently.
  if (/timed out|Network error|Failed to fetch|NetworkError|\bLoad failed/i.test(raw)) return 'downloadConnectionFailed';
  if (/HTTP 403|Host not allowed/i.test(raw)) return 'packBlocked';
  if (/HTTP 404/i.test(raw)) return 'packNotFound';
  if (/HTTP 5\d\d/i.test(raw)) return 'storeServerError';
  // A pack that cannot be read arrives typed; a bare "parse" is more often a JSON reply.
  if (/Invalid UniPack/i.test(raw)) return 'notPackFile';
  return 'downloadFailed';
}

/** An untyped error worded as a cancel. A typed failure is never one, even if the browser's own wording says "aborted". */
function isUntypedCancel(error: unknown, raw: string): boolean {
  return storeDownloadErrorType(error) === 'other' && !/timed out/i.test(raw) && /aborted|canceled/i.test(raw);
}

/**
 * The translated line a store download failure shows, or null for a download the person
 * canceled, which shows nothing. `canceled` is whether the person's own cancel stopped it.
 */
export function storeErrorToastKey(error: unknown, canceled = false): StoreErrorToastKey | null {
  const raw = error instanceof Error ? error.message : String(error);
  if (canceled || isUntypedCancel(error, raw)) return null;
  return toastKeyFor(error, raw);
}
