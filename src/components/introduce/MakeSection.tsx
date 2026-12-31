import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/navigation';
import { EXTERNAL_LINKS } from '@/lib/constants';

import { COLUMN_CLASS, QUIET_LINK_CLASS } from './homeLayout';

const guides = [
	{ key: 'packGuide', href: '/docs/unipack' },
	{ key: 'skinGuide', href: '/docs/guide#skins' },
	{ key: 'connectGuide', href: '/docs/guide#launchpad' },
] as const;

const communities = [
	{ name: 'Discord', href: EXTERNAL_LINKS.discord },
	{ name: 'Facebook', href: EXTERNAL_LINKS.facebook },
	{ name: 'YouTube', href: EXTERNAL_LINKS.youtube },
	{ name: 'GitHub', href: EXTERNAL_LINKS.github },
];

const TITLE_CLASS = 'text-[1.3125rem] font-bold leading-[1.3] tracking-[-0.02em] text-foreground [overflow-wrap:anywhere] lg:text-2xl lg:leading-[1.3]';
const TEXT_CLASS = 'mt-[12px] text-base leading-[1.65] text-muted-foreground lg:text-[1.0625rem] lg:leading-[1.65]';
const LINKS_CLASS = 'mt-[8px] flex flex-wrap gap-x-[24px]';

export const MakeSection = () => {
	const t = useTranslations('make');

	return (
		<section id="make" aria-labelledby="make-title" className="mt-[88px] lg:mt-[150px]">
			<div className={COLUMN_CLASS}>
				<div className="grid grid-cols-1 gap-[40px] border-t border-border pt-[36px] md:grid-cols-2 lg:gap-[72px] lg:pt-[56px]">
					<div className="min-w-0">
						<h2 id="make-title" className={TITLE_CLASS}>{t('title')}</h2>
						<p className={TEXT_CLASS}>{t('description')}</p>
						<div className={LINKS_CLASS}>
							{guides.map(({ key, href }) => (
								<Link key={key} href={href} className={QUIET_LINK_CLASS}>{t(key)}</Link>
							))}
						</div>
					</div>
					<div className="min-w-0">
						<h2 className={TITLE_CLASS}>{t('share.title')}</h2>
						<p className={TEXT_CLASS}>{t('share.description')}</p>
						<div className={LINKS_CLASS}>
							{communities.map(({ name, href }) => (
								<a key={name} href={href} target="_blank" rel="noopener noreferrer" className={QUIET_LINK_CLASS}>{name}</a>
							))}
						</div>
					</div>
				</div>
			</div>
		</section>
	);
};
