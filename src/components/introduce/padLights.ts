/**
 * The light pattern of the home page's pads: one press at a time spreads three pads outward in one colour,
 * and the next press comes only after every pad has gone dark, so two lights never overlap.
 * Times are in milliseconds of the pattern's own clock, which stands still while the pads are off screen.
 */
export const GRID = 8;
const AUTO_INTERVAL = 1000;
/** Delay before the light reaches the next ring of pads. */
const RING_DELAY = 130;
/** How long one pad stays lit. */
const PAD_LIFE = 400;
const REACH = 3;
const TAP_RING_LIFE = 320;
/** One press has spread and gone dark after this long. */
export const WAVE_LIFE = REACH * RING_DELAY + PAD_LIFE;
/** Dark pause between the end of a visitor's press and the next automatic one. */
export const REST_AFTER_PRESS = 1000;
/** The pattern starts here: the same moment is drawn in play.webp, so the first drawn frame changes nothing. */
export const STILL_TIME = 330;

export const UNLIT = '#283446';
/** Brightest to darkest, per colour. */
export const PALETTES = [
	['#fff4dc', '#ffc04d', '#ff8f00', '#b85c0a', '#5b3a1f'],
	['#e6fbff', '#58dbee', '#00b8d4', '#0b7d93', '#1c4c5a'],
] as const;

interface Press {
	row: number;
	col: number;
	palette: number;
}

const AUTO_PRESSES: readonly Press[] = [
	[5, 2, 0], [2, 5, 0], [4, 3, 0], [3, 6, 0], [5, 5, 1], [2, 2, 1], [4, 4, 1], [3, 1, 1],
].map(([row, col, palette]) => ({ row, col, palette }));

export interface PadFrame {
	/** Shade index (0 brightest) of each pad row by row, or -1 for an unlit pad. */
	shades: number[];
	palette: number;
	/** White ring at the pressed pad; `progress` runs from 0 to 1. */
	tap: { row: number; col: number; progress: number } | null;
}

/** The pads `age` ms after `press`. */
export function waveFrame({ row, col, palette }: Press, age: number): PadFrame {
	const shades = Array.from({ length: GRID * GRID }, (_, i) => {
		const ring = Math.round(Math.hypot(Math.floor(i / GRID) - row, (i % GRID) - col));
		const lit = age - ring * RING_DELAY;
		if (ring > REACH || lit < 0 || lit >= PAD_LIFE) return -1;
		return Math.min(4, Math.floor((lit / PAD_LIFE) * 4) + Math.min(ring, 2));
	});
	return { shades, palette, tap: age < TAP_RING_LIFE ? { row, col, progress: age / TAP_RING_LIFE } : null };
}

/** Holds at most one press, so a new one replaces what was still lit. */
export class PadLights {
	/** Whether presses come by themselves. While off, the clock moves only for a visitor's press. */
	playing = false;
	private time = STILL_TIME;
	private step = 0;
	private press: Press = AUTO_PRESSES[0];
	private pressedAt = 0;
	private nextAutoAt = AUTO_INTERVAL;
	private byVisitor = false;

	/** Whether the picture changes as time passes. */
	get moving() {
		return this.playing || this.byVisitor;
	}

	advance(ms: number) {
		if (!this.moving) return;
		this.time += ms;
		if (this.byVisitor && this.time - this.pressedAt >= WAVE_LIFE) this.byVisitor = false;
		if (!this.playing || this.time < this.nextAutoAt) return;
		this.step = (this.step + 1) % AUTO_PRESSES.length;
		this.press = AUTO_PRESSES[this.step];
		this.pressedAt = this.time;
		this.nextAutoAt = this.time + AUTO_INTERVAL;
	}

	/** A visitor's press: it cuts off the automatic light and keeps its colour. */
	pressPad(row: number, col: number) {
		this.press = { row, col, palette: this.press.palette };
		this.pressedAt = this.time;
		this.nextAutoAt = this.time + WAVE_LIFE + REST_AFTER_PRESS;
		this.byVisitor = true;
	}

	frame(): PadFrame {
		return waveFrame(this.press, this.time - this.pressedAt);
	}
}
