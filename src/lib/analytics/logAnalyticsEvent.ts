import { logEvent } from 'firebase/analytics';
import { initFirebaseAnalytics } from '@/lib/firebase';

/**
 * Sends one event to Firebase Analytics; failures never reach the caller.
 * It waits only for analytics to start, not for the other Firebase services: remote config can take
 * up to its fetch timeout, and a press on a link that replaces the page would be lost meanwhile.
 */
export function logAnalyticsEvent(name: string, params?: Record<string, string | number | boolean>): void {
  initFirebaseAnalytics().then((analytics) => {
    if (!analytics) return;
    logEvent(analytics, name, params);
  }).catch(() => {
    // ignore analytics failures
  });
}
