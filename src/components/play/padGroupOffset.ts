export interface PadGroupLayout {
  /** Width of the whole play screen. */
  screenWidth: number;
  /** Where the pad stage starts, measured from the screen's left edge (after the menu strip). */
  stageLeft: number;
  stageWidth: number;
  padWidth: number;
  leftChainWidth: number;
  rightChainWidth: number;
}

/**
 * Distance from the pad stage's left edge to the left chain column (or the pads, without one).
 *
 * The pad grid sits on the screen's centre line, as on Android and iOS. It moves only as far as
 * needed to keep the chain columns inside the stage, clear of the menu strip on the left and of
 * the screen edge on the right.
 */
export function padGroupOffsetX({
  screenWidth,
  stageLeft,
  stageWidth,
  padWidth,
  leftChainWidth,
  rightChainWidth,
}: PadGroupLayout): number {
  const groupWidth = leftChainWidth + padWidth + rightChainWidth;
  const centred = screenWidth / 2 - stageLeft - padWidth / 2 - leftChainWidth;
  return Math.round(Math.max(0, Math.min(centred, stageWidth - groupWidth)));
}

/**
 * Size of one pad cell, in whole pixels, that fits `columns` x `rows` cells into the given box.
 * Whole pixels keep the cells from leaving thin seams between neighbouring pads.
 */
export function fitPadUnit(width: number, height: number, columns: number, rows: number): number {
  if (width <= 0 || height <= 0) return 0;
  return Math.max(1, Math.floor(Math.min(width / columns, height / rows)));
}

export interface BesidePadsLayout {
  screenWidth: number;
  /** Right edge of the pads and their chain columns, from the screen's left edge. */
  padGroupRight: number;
  /** Top edge of the pads and their chain rows. */
  padGroupTop: number;
  /** Bottom of what the right column already holds above the indicator (the logo), from the top. */
  reservedTop: number;
  /** The page's root text size in px: the indicator is sized in rem, so it needs more room with larger text. */
  rem?: number;
}

/** Margin to the screen edge, gap to the pads, and the height of one row of the indicator at 16 px text. */
const BESIDE_EDGE = 16;
const BESIDE_GAP = 8;
const BESIDE_ROW = 44;
/** Narrower than this at 16 px text, the free column beside the pads cannot hold even a bar and its close button. */
export const BESIDE_MIN_WIDTH = 104;

/**
 * Width the audio start indicator may take in the top right corner without reaching the pads: the free
 * column right of them, under the logo. Where that column is too narrow (a tablet held upright), the
 * space above the pads takes it when it is tall enough; otherwise the column's own width is all there is.
 */
export function besidePadsWidth({ screenWidth, padGroupRight, padGroupTop, reservedTop, rem = 16 }: BesidePadsLayout): number {
  const scale = rem / 16;
  const beside = Math.floor(screenWidth - padGroupRight - BESIDE_EDGE - BESIDE_GAP);
  if (beside >= BESIDE_MIN_WIDTH * scale) return beside;
  if (padGroupTop - BESIDE_GAP >= reservedTop + BESIDE_ROW * scale) return Math.max(0, screenWidth - 2 * BESIDE_EDGE);
  return Math.max(0, beside);
}

/** Each menu column's narrowest width at 16 px text: on a small window, and where the window has room. */
const MENU_SIDE_MIN = 160;
const MENU_SIDE_ROOMY = 224;

/**
 * Width kept free on each side of the pads for a column of the open menu. The pads keep their size and
 * place where both sides already have it, and otherwise move, then shrink, only as far as needed.
 * Large text (`rem`) widens it, but never past a third of the window, so the pads stay in view.
 */
export function menuSideWidth(screenWidth: number, rem = 16): number {
  const scale = rem / 16;
  const wanted = Math.max(MENU_SIDE_MIN * scale, Math.min(MENU_SIDE_ROOMY * scale, screenWidth * 0.1875));
  return Math.round(Math.min(screenWidth * 0.32, wanted));
}
