import { useTranslations } from 'next-intl';

import { SCROLL_TOP_AVOID_AREA_ATTRIBUTE } from '@/lib/constants';

import { DeviceScreen } from './DeviceScreen';
import { COLUMN_CLASS } from './homeLayout';
import { HomeStartClicks } from './HomeStartClicks';
import { PadLightsCanvas } from './PadLightsCanvas';
import { PadLightsToggle } from './PadLightsToggle';
import { StoreButtons } from './StoreButtons';

const PORTRAIT_SCROLL_AVOID = { [SCROLL_TOP_AVOID_AREA_ATTRIBUTE]: '(max-width: 639px) and (orientation: portrait)' };

/**
 * The first screen: what UniPad does, how to get it, and the playing screen. All of it is in the server's
 * HTML, so it shows at once and works without scripts; only the lights on the pads need the browser.
 * The narrowest phones are also the shortest: up to 340px wide the gaps shrink to keep most of the pads in view.
 * Presses of the start links are recorded by HomeStartClicks.
 */
export const HeroSection = () => {
	const t = useTranslations('hero');

	return (
		<section id="hero" aria-labelledby="hero-title" className="overflow-x-clip" {...PORTRAIT_SCROLL_AVOID}>
			<div className={`${COLUMN_CLASS} flex flex-wrap items-end justify-between gap-x-[40px] pt-[20px] max-[340px]:pt-[12px] sm:pt-[48px] lg:pt-[72px]`}>
				<h1
					id="hero-title"
					className="min-w-0 text-[min(clamp(2rem,9.6vw,2.5rem),16vw)] font-bold leading-[1.16] tracking-[-0.04em] text-foreground [overflow-wrap:anywhere] sm:text-[min(3.5rem,14vw)] sm:leading-[1.12] lg:text-[4rem] lang-en:text-[min(clamp(1.625rem,8vw,2.25rem),14vw)] sm:lang-en:text-[min(3rem,12vw)] lg:lang-en:text-[3.25rem]"
				>
					{t('headline1')}<br />{t('headline2')}
				</h1>
				<div className="w-full min-w-0 sm:w-auto">
					<p className="mt-[12px] text-base leading-[1.6] text-muted-foreground lg:mt-[20px] lg:text-[1.1875rem] lg:leading-[1.6]">{t('description')}</p>
					<StoreButtons className="mt-[22px] max-[340px]:mt-[16px] sm:mt-[24px]" />
				</div>
			</div>

			<div className="relative mx-auto mt-[18px] max-w-[1240px] max-[340px]:mt-[12px] sm:mt-[40px] sm:px-[40px] lg:mt-[56px]">
				<div className="device-stage">
					<DeviceScreen first src="/img/home/play.webp" alt={t('screenAlt')} className="device-live">
						<PadLightsCanvas variant="device" className="" />
					</DeviceScreen>
				</div>
				<PadLightsToggle className="absolute right-[8px] top-full sm:bottom-[24px] sm:left-[72px] sm:right-auto sm:top-auto" />
			</div>
			<HomeStartClicks rootId="hero" />
		</section>
	);
};
