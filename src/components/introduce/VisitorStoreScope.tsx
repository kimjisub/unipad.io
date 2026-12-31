'use client';

import { type ReactNode, useLayoutEffect, useRef } from 'react';

import { VISITOR_STORE_ATTRIBUTE, VISITOR_STORE_SCRIPT, visitorStore } from './visitorStore';

/**
 * Marks its element with the visitor's store. The page is prerendered once for everyone, so the server cannot
 * know it: a script at the start of the element adds the mark while the page is still being read, before the
 * buttons are drawn. React never runs scripts it adds itself, so when the page is opened by a link inside the
 * site the effect adds the mark instead, also before drawing. Without scripts there is no mark and both
 * stores are shown alike.
 */
export function VisitorStoreScope({ className, children }: { className?: string; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const store = visitorStore(navigator);
		if (store) ref.current?.setAttribute(VISITOR_STORE_ATTRIBUTE, store);
	}, []);

	return (
		// The mark is on the element before React takes it over.
		<div ref={ref} className={className} suppressHydrationWarning>
			<script
				// React warns about an executable script it creates in the browser, where it would not run anyway.
				type={typeof window === 'undefined' ? 'text/javascript' : 'text/plain'}
				suppressHydrationWarning
				dangerouslySetInnerHTML={{ __html: VISITOR_STORE_SCRIPT }}
			/>
			{children}
		</div>
	);
}
