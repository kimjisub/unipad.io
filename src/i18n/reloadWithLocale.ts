import { localeCookie } from './routing';

/** Remembers the language and loads this address again in it. */
export function reloadWithLocale(locale: string) {
  document.cookie = `${localeCookie.name}=${locale}; path=/; max-age=${localeCookie.maxAge}; samesite=lax`;
  window.location.reload();
}
