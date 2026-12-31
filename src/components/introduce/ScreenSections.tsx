import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/navigation';
import { GET_STARTED_PATH } from '@/lib/constants';

import { DeviceScreen } from './DeviceScreen';
import { BODY_TEXT_CLASS, COLUMN_CLASS, QUIET_LINK_CLASS, SECTION_GAP_CLASS, SectionTitle } from './homeLayout';

/** Choosing a pack. On a phone the screen runs off the right edge, so its text stays large enough to read. */
export const ChooseSection = () => {
	const t = useTranslations('choose');

	return (
		<section id="choose" aria-labelledby="choose-title" className={`overflow-x-clip ${SECTION_GAP_CLASS}`}>
			<div className={COLUMN_CLASS}>
				<SectionTitle id="choose-title">{t('title')}</SectionTitle>
				<p className={`mt-[12px] max-w-[30em] lg:mt-[16px] ${BODY_TEXT_CLASS}`}>{t('description')}</p>
				<DeviceScreen src="/img/home/pack-list.webp" alt={t('screenAlt')} className="mr-[-150px] mt-[28px] sm:mr-0 lg:mt-[52px]" />
			</div>
		</section>
	);
};

/** Playing along with a new song. On a wide screen the phone runs off the right edge. */
export const PracticeSection = () => {
	const t = useTranslations('practice');

	return (
		<section id="practice" aria-labelledby="practice-title" className={`overflow-x-clip ${SECTION_GAP_CLASS}`}>
			<div className={`${COLUMN_CLASS} lg:grid lg:grid-cols-[minmax(0,0.62fr)_minmax(0,1fr)] lg:items-center lg:gap-[72px]`}>
				<div className="min-w-0">
					<SectionTitle id="practice-title">{t('title')}</SectionTitle>
					<p className={`mt-[12px] max-w-[30em] lg:mt-[16px] ${BODY_TEXT_CLASS}`}>{t('description')}</p>
					<Link href={GET_STARTED_PATH} className={`mt-[4px] lg:mt-[12px] ${QUIET_LINK_CLASS}`}>{t('guide')}</Link>
				</div>
				<DeviceScreen src="/img/home/practice.webp" alt={t('screenAlt')} className="mt-[20px] lg:mr-[-180px] lg:mt-0" />
			</div>
		</section>
	);
};
