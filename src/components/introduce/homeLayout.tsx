import type { ReactNode } from 'react';

/** The home page's column. Its side margins are in px so that large text does not narrow it further. */
export const COLUMN_CLASS = 'mx-auto max-w-[1240px] px-[20px] sm:px-[40px]';

/** Space above each part of the page. */
export const SECTION_GAP_CLASS = 'pt-[88px] lg:pt-[150px]';

export const BODY_TEXT_CLASS = 'text-base leading-[1.65] text-muted-foreground lg:text-lg lg:leading-[1.65]';

export function SectionTitle({ id, children }: { id: string; children: ReactNode }) {
	return (
		<h2 id={id} className="text-[min(1.875rem,12vw)] font-bold leading-[1.2] tracking-[-0.035em] text-foreground [overflow-wrap:anywhere] lg:text-[2.875rem]">
			{children}
		</h2>
	);
}

/** Look of a quiet link inside a section: the label is underlined, the pressable area is 44px high. */
export const QUIET_LINK_CLASS =
	'inline-flex min-h-[44px] items-center text-base font-medium text-foreground underline decoration-muted underline-offset-[0.4em] transition-colors hover:decoration-foreground';
