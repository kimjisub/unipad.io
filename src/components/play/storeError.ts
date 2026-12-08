import { storeDownloadErrorType } from '../../lib/store';

/** The line under `play.toast` that a failed store download shows, one per kind of failure. */
export type StoreErrorToastKey =
  | 'downloadConnectionFailed'
  | 'storeServerError'
  | 'packBlocked'
  | 'notPackFile'
  | 'packNotFound'
  | 'downloadFailed';

/**
 * A store download failure, classified. `message` stays in English so the failure
 * analytics do not split by language; `toastKey` names the translated line the person
 * sees instead, and is null for a download the person canceled, which shows nothing.
 */
export interface StoreErrorDescription {
  message: string;
  toastKey: StoreErrorToastKey | null;
}

function analyticsMessage(error: unknown, raw: string): string {
  if (/timed out/i.test(raw)) return 'Store connection timed out.';
  if (/aborted|canceled/i.test(raw)) return 'Download canceled.';
  if (/HTTP 403|Host not allowed/i.test(raw)) return 'Download source is blocked by server policy.';
  if (storeDownloadErrorType(error) === 'http_404') return 'Pack not found on server.';
  if (/HTTP 5\d\d/i.test(raw)) return 'Store server is temporarily unavailable.';
  if (/Network error/i.test(raw)) return 'Network error. Please check your connection.';
  if (/Invalid UniPack|parse/i.test(raw)) return 'Downloaded file is not a valid UniPack.';
  return raw;
}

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

/** `canceled` is whether the person's own cancel stopped the download. */
export function describeStoreError(error: unknown, canceled = false): StoreErrorDescription {
  const raw = error instanceof Error ? error.message : String(error);
  const message = analyticsMessage(error, raw);
  // A typed failure is never a cancel, even if the browser's own wording says "aborted".
  const untypedCancel = storeDownloadErrorType(error) === 'other' && message === 'Download canceled.';
  if (canceled || untypedCancel) return { message, toastKey: null };
  return { message, toastKey: toastKeyFor(error, raw) };
}
