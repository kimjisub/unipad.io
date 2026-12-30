import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { AppleLogo } from '@/components/icons/AppleLogo';
import { GooglePlayLogo } from '@/components/icons/GooglePlayLogo';
import { Link } from '@/i18n/navigation';
import { APP_STORE_URL, GOOGLE_PLAY_URL, SCROLL_TOP_AVOID } from '@/lib/constants';

import type { AppStoreLink } from './visitorStore';

const STORES = {
	google_play: { href: GOOGLE_PLAY_URL, Logo: GooglePlayLogo, name: 'googlePlay', action: 'getOnGooglePlay' },
	app_store: { href: APP_STORE_URL, Logo: AppleLogo, name: 'appStore', action: 'getOnAppStore' },
} as const;

const newTab = { target: '_blank', rel: 'noopener noreferrer' } as const;

// Heights and side padding stay in px so that large text keeps its room on a narrow screen.
const BUTTON_CLASS =
	'inline-flex min-h-[56px] min-w-0 items-center justify-center gap-2.5 rounded-full bg-white px-[12px] py-2 text-[1.0625rem] font-semibold leading-tight tracking-[-0.01em] text-[#11151d] transition-colors hover:bg-white/90 sm:pl-[24px] sm:pr-[28px]';
const LINK_CLASS = 'inline-flex min-h-[44px] items-center text-[#d5dde9] transition-colors hover:text-foreground';

function StoreButton({ store, label, className }: { store: AppStoreLink; label: 'name' | 'action'; className: string }) {
	const t = useTranslations('stores');
	const { href, Logo, ...labels } = STORES[store];
	return (
		<a href={href} data-start-link={store} {...newTab} className={`${BUTTON_CLASS} ${className}`}>
			<Logo className="h-[1.375rem] w-[1.375rem] shrink-0" aria-hidden />
			<span className="min-w-0 [overflow-wrap:anywhere]">{t(labels[label])}</span>
		</a>
	);
}

/**
 * Both stores alike, then the web player: computers, tablets, and phones whose system is unknown. On a phone the
 * two stack before the longer name would need a second line, even in a wide system font.
 */
function BothStores() {
	const t = useTranslations('stores');
	return (
		<div className="stores-both flex-wrap items-stretch gap-[12px]">
			<StoreButton store="google_play" label="name" className="flex-1 basis-[10.25rem] sm:flex-none" />
			{/* The space before the web link sits on this button, so the link is not indented on a line of its own. */}
			<StoreButton store="app_store" label="name" className="flex-1 basis-[10.25rem] sm:mr-[16px] sm:flex-none" />
			<Link
				href="/play"
				data-start-link="web"
				className={`${LINK_CLASS} basis-full justify-center gap-1 self-center text-[0.9375rem] sm:basis-auto sm:text-base`}
			>
				<span className="min-w-0">{t('webWithoutInstall')}</span>
				<ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
			</Link>
		</div>
	);
}

/** The phone's own store as the one large button, with the web player and the other store as small links. */
function OwnStore({ store }: { store: AppStoreLink }) {
	const t = useTranslations('stores');
	const otherStore = store === 'google_play' ? 'app_store' : 'google_play';
	const other = STORES[otherStore];
	return (
		<div className={`stores-own stores-own-${store}`}>
			<StoreButton store={store} label="action" className="w-full" />
			<div className="mt-[4px] flex flex-wrap justify-center gap-x-[28px] text-[0.9375rem]">
				<Link href="/play" data-start-link="web" className={LINK_CLASS}>{t('web')}</Link>
				<a href={other.href} data-start-link={otherStore} {...newTab} className={LINK_CLASS}>{t(other.name)}</a>
			</div>
		</div>
	);
}

/**
 * The three ways to start. All three arrangements are in the page and home.css shows exactly one, by the
 * screen and by the mark `VisitorStoreScope` leaves. The others are `display: none`, so they take no focus and
 * screen readers skip them, and in each arrangement the source order is the order on screen.
 */
export function StoreButtons({ className = '' }: { className?: string }) {
	return (
		<div {...SCROLL_TOP_AVOID} className={className}>
			<BothStores />
			<OwnStore store="google_play" />
			<OwnStore store="app_store" />
		</div>
	);
}
