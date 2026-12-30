/**
 * Whether the home page's pads light by themselves. Both pad pictures follow this one choice: the visitor's
 * last press of a pause/play button, or until then their reduced-motion setting.
 */
let chosen: boolean | null = null;
const listeners = new Set<() => void>();

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)');

export const isAutoPlaying = () => chosen ?? !reducedMotion().matches;

/** Null follows the reduced-motion setting again. */
export function setAutoPlaying(playing: boolean | null) {
	chosen = playing;
	listeners.forEach((listener) => listener());
}

export function subscribeAutoPlay(listener: () => void) {
	const query = reducedMotion();
	listeners.add(listener);
	// Safari before 14 has no addEventListener here; the setting is then read once.
	query.addEventListener?.('change', listener);
	return () => {
		listeners.delete(listener);
		query.removeEventListener?.('change', listener);
	};
}
