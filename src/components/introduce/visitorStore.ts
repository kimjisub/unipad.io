import type { HomeStartLink } from '@/lib/analytics/homeStartClicks';

export type AppStoreLink = Exclude<HomeStartLink, 'web'>;

/** Carries the visitor's store to home.css, which picks the one large phone button from it. */
export const VISITOR_STORE_ATTRIBUTE = 'data-visitor-store';

/** The store of the visitor's phone or tablet, or null when it cannot be told. */
export function visitorStore({ userAgent, maxTouchPoints }: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): AppStoreLink | null {
	if (/Android/.test(userAgent)) return 'google_play';
	// An iPad asks for desktop pages by default and then calls itself a Mac, but no Mac has a touch screen.
	if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'app_store';
	return null;
}

/** `visitorStore` for the element around the script, run by the browser before it draws what follows. */
export const VISITOR_STORE_SCRIPT = `(function(n,s){s=/Android/.test(n.userAgent)?'google_play':/iPhone|iPad|iPod/.test(n.userAgent)||/Macintosh/.test(n.userAgent)&&n.maxTouchPoints>1?'app_store':'';s&&document.currentScript.parentElement.setAttribute('${VISITOR_STORE_ATTRIBUTE}',s)})(navigator)`;
