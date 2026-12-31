'use client';

import { Pause, Play } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';

import { SCROLL_TOP_AVOID } from '@/lib/constants';

import { isAutoPlaying, setAutoPlaying, subscribeAutoPlay } from './padAutoPlay';

const onServer = () => null;

/** Stops or restarts the lights that move by themselves. Without scripts nothing moves, so it is not drawn. */
export function PadLightsToggle({ className }: { className: string }) {
	const t = useTranslations('lights');
	const playing = useSyncExternalStore<boolean | null>(subscribeAutoPlay, isAutoPlaying, onServer);
	if (playing === null) return null;
	const Icon = playing ? Pause : Play;

	return (
		<div {...SCROLL_TOP_AVOID} className={className}>
			<button
				type="button"
				data-lights-toggle
				aria-label={playing ? t('pause') : t('play')}
				onClick={() => setAutoPlaying(!playing)}
				className="flex h-[44px] w-[44px] items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
			>
				<Icon className="h-4 w-4 fill-current" aria-hidden />
			</button>
		</div>
	);
}
