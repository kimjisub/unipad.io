/**
 * A pack's download count for its details. Korean counts large numbers in ten thousands (1,653만), cut
 * rather than rounded so it never says more than there were; other languages show the full number.
 */
export function formatDownloadCount(count: number, locale: string): string {
  if (!locale.startsWith('ko') || count < 10_000) return count.toLocaleString(locale);
  const tenThousands = count / 10_000;
  const shown = tenThousands < 100 ? Math.floor(tenThousands * 10) / 10 : Math.floor(tenThousands);
  return `${shown.toLocaleString(locale)}만`;
}
