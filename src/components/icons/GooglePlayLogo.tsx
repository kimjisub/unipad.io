import type { SVGProps } from 'react';

/** The Google Play mark in the store's own four colours. */
export function GooglePlayLogo(props: SVGProps<SVGSVGElement>) {
	return (
		<svg viewBox="0 0 24 24" {...props}>
			<path fill="#00d0ff" d="M4.1 2.3c-.4.3-.6.8-.6 1.4v16.6c0 .6.2 1.1.6 1.4L13.4 12z" />
			<path fill="#00f076" d="M16.6 8.8 6 2.5c-.7-.4-1.4-.5-1.9-.2L13.4 12z" />
			<path fill="#ff3a44" d="M4.1 21.7c.5.3 1.2.2 1.9-.2l10.6-6.3L13.4 12z" />
			<path fill="#ffc900" d="m20.2 10.9-3.6-2.1-3.2 3.2 3.2 3.2 3.6-2.1c1-.6 1-1.6 0-2.2z" />
		</svg>
	);
}
