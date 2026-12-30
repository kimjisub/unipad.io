import { Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/navigation';

import { COLUMN_CLASS, QUIET_LINK_CLASS, SECTION_GAP_CLASS, SectionTitle } from './homeLayout';

const faqKeys = ['0', '1', '2', '3', '4', '5', '6', '7'];

export const FaqSection = () => {
	const t = useTranslations('faq');

	return (
		<section id="faq" aria-labelledby="faq-title" className={SECTION_GAP_CLASS}>
			<div className={`${COLUMN_CLASS} lg:grid lg:grid-cols-[minmax(0,0.62fr)_minmax(0,1fr)] lg:gap-[72px]`}>
				<div className="min-w-0">
					<SectionTitle id="faq-title">{t('title')}</SectionTitle>
					<Link href="/docs/guide#faq" className={`mt-[4px] lg:mt-[12px] ${QUIET_LINK_CLASS}`}>{t('fullGuide')}</Link>
				</div>

				<div className="mt-[12px] min-w-0 lg:-mt-[12px]">
					{faqKeys.map((key) => (
						<details key={key} className="group border-b border-border">
							<summary className="flex cursor-pointer list-none items-center justify-between gap-[24px] py-[18px] text-base font-medium text-foreground lg:py-[22px] lg:text-lg [&::-webkit-details-marker]:hidden">
								<span className="min-w-0 [overflow-wrap:anywhere]">{t(`items.${key}.q`)}</span>
								<Plus className="h-4 w-4 shrink-0 text-muted-foreground group-open:hidden" aria-hidden />
								<Minus className="hidden h-4 w-4 shrink-0 text-muted-foreground group-open:block" aria-hidden />
							</summary>
							<p className="pb-[22px] pr-[32px] text-base leading-[1.65] text-muted-foreground [overflow-wrap:anywhere]">{t(`items.${key}.a`)}</p>
						</details>
					))}
				</div>
			</div>
		</section>
	);
};
