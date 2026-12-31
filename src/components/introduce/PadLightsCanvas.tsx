'use client';

import { type PointerEvent, useEffect, useRef } from 'react';

import { isAutoPlaying, subscribeAutoPlay } from './padAutoPlay';
import { GRID, PadLights, PALETTES, type PadFrame, UNLIT } from './padLights';

const STAGE = '#161e2b';
const FIELD_UNLIT = '#1e2736';
/** Pad size against the distance between pads, as in the app. */
const PAD_RATIO = 0.888;
/** Sharper than this is not visible on pads this large, and costs a phone four times the pixels of 1. */
const MAX_PIXEL_RATIO = 2;
/** Shades bright enough to glow. */
const GLOWING_SHADES = 3;

interface PadLightsCanvasProps {
	/** device: the 8x8 grid drawn exactly over the app picture. field: larger pads that run off the edges. */
	variant: 'device' | 'field';
	className: string;
}

interface Layout {
	pitch: number;
	left: number;
	top: number;
}

function layoutOf(variant: PadLightsCanvasProps['variant'], width: number): Layout {
	if (variant === 'device') return { pitch: width / GRID, left: 0, top: 0 };
	if (window.matchMedia('(min-width: 1024px)').matches) return { pitch: 96, left: 20, top: -24 };
	const pitch = width / 7.4;
	// Tablets fit three rows; show the middle ones, where the lights are.
	return { pitch, left: -pitch * 0.2, top: width < 640 ? 0 : -pitch * 2.1 };
}

/** CanvasRenderingContext2D.roundRect is missing before Chrome 99 and Safari 16. */
function padPath(context: CanvasRenderingContext2D, x: number, y: number, size: number) {
	const radius = size * 0.11;
	context.beginPath();
	context.moveTo(x + radius, y);
	context.arcTo(x + size, y, x + size, y + size, radius);
	context.arcTo(x + size, y + size, x, y + size, radius);
	context.arcTo(x, y + size, x, y, radius);
	context.arcTo(x, y, x + size, y, radius);
	context.closePath();
}

/** A pad's glow, blurred once per colour and size and then only copied, never blurred while the lights move. */
function drawGlow(color: string, pitch: number, scale: number) {
	const sprite = document.createElement('canvas');
	sprite.width = sprite.height = Math.ceil(pitch * 1.6 * scale);
	const context = sprite.getContext('2d');
	if (!context) return sprite;
	context.scale(scale, scale);
	context.shadowColor = color;
	context.shadowBlur = pitch * 0.18 * scale;
	context.fillStyle = color;
	const size = pitch * PAD_RATIO;
	padPath(context, (pitch * 1.6 - size) / 2, (pitch * 1.6 - size) / 2, size);
	context.fill();
	return sprite;
}

/**
 * Pads that light up by themselves and wherever they are pressed. They make no sound and carry no information,
 * so they are hidden from screen readers. Frames are requested only while the lights move on screen, and the
 * canvas is redrawn only when a pad changes shade or the ring of a fresh press is growing.
 */
export function PadLightsCanvas({ variant, className }: PadLightsCanvasProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const pressRef = useRef<(x: number, y: number) => void>(() => {});

	useEffect(() => {
		const canvas = canvasRef.current;
		const context = canvas?.getContext('2d');
		if (!canvas || !context) return;
		const lights = new PadLights();
		const glows = new Map<string, HTMLCanvasElement>();
		let layout: Layout = { pitch: 0, left: 0, top: 0 };
		let width = 0;
		let height = 0;
		let scale = 1;
		let visible = false;
		let request: number | null = null;
		let lastTime: number | null = null;
		let drawn = '';

		const paint = ({ shades, palette, tap }: PadFrame) => {
			const { pitch, left, top } = layout;
			const size = pitch * PAD_RATIO;
			const gap = (pitch - size) / 2;
			const device = variant === 'device';
			context.setTransform(scale, 0, 0, scale, 0, 0);
			context.clearRect(0, 0, width, height);
			if (device) {
				// Covers the pads in the picture underneath.
				context.fillStyle = STAGE;
				context.fillRect(0, 0, width, height);
				context.globalAlpha = 0.55;
				shades.forEach((shade, i) => {
					if (shade < 0 || shade >= GLOWING_SHADES) return;
					const color = PALETTES[palette][shade];
					let glow = glows.get(color);
					if (!glow) glows.set(color, (glow = drawGlow(color, pitch, scale)));
					context.drawImage(glow, ((i % GRID) - 0.3) * pitch, (Math.floor(i / GRID) - 0.3) * pitch, pitch * 1.6, pitch * 1.6);
				});
				context.globalAlpha = 1;
			}
			shades.forEach((shade, i) => {
				const x = left + (i % GRID) * pitch + gap;
				const y = top + Math.floor(i / GRID) * pitch + gap;
				if (x > width || y > height) return;
				padPath(context, x, y, size);
				context.fillStyle = shade >= 0 ? PALETTES[palette][shade] : device ? UNLIT : FIELD_UNLIT;
				context.fill();
			});
			if (!device) return;
			// The four middle pads lose their inner corners to one diamond.
			const middle = (pitch * GRID) / 2;
			const reach = gap * 2 + size * 0.27;
			context.beginPath();
			context.moveTo(middle, middle - reach);
			context.lineTo(middle + reach, middle);
			context.lineTo(middle, middle + reach);
			context.lineTo(middle - reach, middle);
			context.fillStyle = STAGE;
			context.fill();
			if (!tap) return;
			context.beginPath();
			context.arc((tap.col + 0.5) * pitch, (tap.row + 0.5) * pitch, pitch * (0.2 + 0.28 * tap.progress), 0, Math.PI * 2);
			context.lineWidth = pitch * 0.05;
			context.strokeStyle = `rgba(255,255,255,${0.95 * (1 - tap.progress)})`;
			context.stroke();
		};

		const draw = () => {
			const frame = lights.frame();
			const signature = `${frame.palette}:${frame.shades.join()}:${variant === 'device' ? frame.tap?.progress : ''}`;
			if (signature === drawn || !width) return;
			drawn = signature;
			paint(frame);
		};

		const step = (now: number) => {
			request = null;
			lights.advance(lastTime === null ? 0 : now - lastTime);
			lastTime = now;
			draw();
			update();
		};

		/** Asks for the next frame, or stops asking and leaves the clock where it is. */
		const update = () => {
			if (visible && !document.hidden && lights.moving) {
				request ??= requestAnimationFrame(step);
				return;
			}
			if (request !== null) cancelAnimationFrame(request);
			request = null;
			lastTime = null;
		};

		const fit = () => {
			width = canvas.offsetWidth;
			height = canvas.offsetHeight;
			scale = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
			canvas.width = Math.round(width * scale);
			canvas.height = Math.round(height * scale);
			layout = layoutOf(variant, width);
			glows.clear();
			drawn = '';
			draw();
		};

		const followChoice = () => {
			lights.playing = isAutoPlaying();
			update();
		};

		pressRef.current = (x, y) => {
			const col = Math.floor((x - layout.left) / layout.pitch);
			const row = Math.floor((y - layout.top) / layout.pitch);
			if (col < 0 || row < 0 || col >= GRID || row >= GRID) return;
			lights.pressPad(row, col);
			draw();
			update();
		};

		fit();
		followChoice();
		const unsubscribe = subscribeAutoPlay(followChoice);
		const resizeObserver = new ResizeObserver(fit);
		resizeObserver.observe(canvas);
		const intersectionObserver = new IntersectionObserver((entries) => {
			visible = entries[entries.length - 1].isIntersecting;
			update();
		});
		intersectionObserver.observe(canvas);
		document.addEventListener('visibilitychange', update);

		return () => {
			visible = false;
			update();
			pressRef.current = () => {};
			unsubscribe();
			resizeObserver.disconnect();
			intersectionObserver.disconnect();
			document.removeEventListener('visibilitychange', update);
		};
	}, [variant]);

	const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
		if (event.button !== 0) return;
		const box = event.currentTarget.getBoundingClientRect();
		pressRef.current(event.clientX - box.left, event.clientY - box.top);
	};

	// Touches keep their default action, so a swipe that starts on the pads still scrolls the page.
	return (
		<canvas
			ref={canvasRef}
			aria-hidden
			data-pad-lights={variant}
			onPointerDown={handlePointerDown}
			className={`cursor-pointer select-none [-webkit-tap-highlight-color:transparent] ${className}`}
		/>
	);
}
