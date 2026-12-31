import { useTranslations } from 'next-intl';

import { COLUMN_CLASS, SectionTitle } from './homeLayout';
import { PadLightsCanvas } from './PadLightsCanvas';
import { PadLightsToggle } from './PadLightsToggle';
import { StoreButtons } from './StoreButtons';

/** The start buttons again beside pads to press: under them on phones and tablets, on the right half on computers. */
export const CtaSection = () => {
	const t = useTranslations('cta');

	return (
		<section id="cta" aria-labelledby="cta-title" className="relative mt-[88px] overflow-hidden lg:mt-[150px] lg:flex lg:min-h-[460px] lg:items-center">
			<div className={`${COLUMN_CLASS} w-full pt-[20px] lg:py-[40px]`}>
				<div className="lg:max-w-[calc(50%-8px)]">
					<SectionTitle id="cta-title">{t('title')}</SectionTitle>
					<StoreButtons className="mt-[22px] lg:mt-[36px]" />
				</div>
			</div>
			<PadLightsCanvas variant="field" className="mt-[12px] block h-[230px] w-full sm:mt-[32px] sm:h-[320px] lg:absolute lg:right-0 lg:top-0 lg:mt-0 lg:h-full lg:w-1/2" />
			<PadLightsToggle className="absolute bottom-[8px] right-[8px] rounded-full bg-background/80 lg:right-[24px]" />
		</section>
	);
};
