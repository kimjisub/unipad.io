import Image from 'next/image';
import type { ReactNode } from 'react';

interface DeviceScreenProps {
	src: string;
	alt: string;
	/** On the first screen: loaded at once instead of when scrolled near. */
	first?: boolean;
	className?: string;
	children?: ReactNode;
}

/** An app screen inside a phone. Every screen is 2622x1206; the files are already small, so they are served as they are. */
export function DeviceScreen({ src, alt, first = false, className = '', children }: DeviceScreenProps) {
	return (
		<div className={`device ${className}`}>
			<Image
				src={src}
				alt={alt}
				width={2622}
				height={1206}
				unoptimized
				draggable={false}
				loading={first ? 'eager' : 'lazy'}
				fetchPriority={first ? 'high' : undefined}
			/>
			{children}
		</div>
	);
}
