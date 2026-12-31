import type { LedAnimation, UniPackData } from './types';

/**
 * A pack's cover: one moment of its own light show, as lit pads.
 *
 * Kept as text so it fits in a list record and in the bundled store covers: eight characters a pad,
 * row and column in base 36 from 0, then the colour as RRGGBB.
 */
export interface CoverPad {
  row: number;
  column: number;
  color: string;
}

const PAD_LENGTH = 8;
/** Pads that hold a sound, drawn when the pack has no light pattern to show. */
const SOUND_PAD_COLOR = '5e7090';
/** Bounds the search in packs with thousands of animations; the rest look alike. */
const MAX_ANIMATIONS = 150;
const MAX_FRAMES = 6000;
const FEWEST_PADS = 10;
const MOST_PADS = 48;
const IDEAL_PADS = 28;

export function encodeCover(pads: readonly CoverPad[]): string {
  return pads
    .filter(({ row, column }) => row >= 0 && row < 36 && column >= 0 && column < 36)
    .map(({ row, column, color }) => `${row.toString(36)}${column.toString(36)}${color}`)
    .join('');
}

/** Reads a cover; anything that is not a whole pad is left out. */
export function decodeCover(cover: string | null | undefined): CoverPad[] {
  const pads: CoverPad[] = [];
  for (let start = 0; cover && start + PAD_LENGTH <= cover.length; start += PAD_LENGTH) {
    const pad = cover.slice(start, start + PAD_LENGTH);
    if (!/^[0-9a-z]{2}[0-9a-f]{6}$/.test(pad)) continue;
    pads.push({ row: parseInt(pad[0], 36), column: parseInt(pad[1], 36), color: pad.slice(2) });
  }
  return pads;
}

type Frame = Map<number, string>;

/** Higher is a clearer picture: symmetric, in the middle, about half the board, two to five colours. */
function frameScore(frame: Frame, rows: number, columns: number): number {
  const size = frame.size;
  if (size < FEWEST_PADS || size > MOST_PADS) return -Infinity;
  const matches = [0, 0, 0, 0];
  const colors = new Set<string>();
  let rowSum = 0;
  let columnSum = 0;
  for (const [key, color] of frame) {
    const row = Math.floor(key / columns);
    const column = key % columns;
    colors.add(color);
    rowSum += row;
    columnSum += column;
    if (frame.get(row * columns + (columns - 1 - column)) === color) matches[0]++;
    if (frame.get((rows - 1 - row) * columns + column) === color) matches[1]++;
    if (rows !== columns) continue;
    if (frame.get(column * columns + row) === color) matches[2]++;
    if (frame.get((columns - 1 - column) * columns + (rows - 1 - row)) === color) matches[3]++;
  }
  const colorPenalty = colors.size === 1 ? 0.5 : Math.max(0, colors.size - 5) * 0.15;
  // 0 with the lights centred, 1 with them in a corner: a corner is symmetric about its diagonal too.
  const offCenter = Math.max(
    Math.abs(rowSum / size - (rows - 1) / 2) / (rows / 2),
    Math.abs(columnSum / size - (columns - 1) / 2) / (columns / 2),
  );
  return 2 * Math.max(...matches) / size - 2 * Math.max(0, offCenter - 0.2) - Math.abs(size - IDEAL_PADS) / IDEAL_PADS - colorPenalty;
}

function framePads(frame: Frame, columns: number): CoverPad[] {
  return [...frame].sort(([a], [b]) => a - b)
    .map(([key, color]) => ({ row: Math.floor(key / columns), column: key % columns, color }));
}

/** The clearest moment among the pack's light animations, or its sound pads when it has none. */
export function packCover(pack: Pick<UniPackData, 'info' | 'ledAnimationTable' | 'soundTable'>): string {
  const { buttonX: rows, buttonY: columns } = pack.info;
  const animations: LedAnimation[] = (pack.ledAnimationTable ?? []).flatMap((chain) =>
    chain.flatMap((row) => row.flatMap((cell) => cell ?? [])));
  const step = Math.max(1, Math.floor(animations.length / MAX_ANIMATIONS));
  let best: CoverPad[] | null = null;
  let bestScore = -Infinity;
  let frames = 0;
  for (let index = 0; index < animations.length && frames < MAX_FRAMES; index += step) {
    const frame: Frame = new Map();
    for (const event of animations[index].ledEvents) {
      if (event.type === 'delay') {
        if (++frames > MAX_FRAMES) break;
        const score = frameScore(frame, rows, columns);
        if (score > bestScore) {
          bestScore = score;
          best = framePads(frame, columns);
        }
      } else if (event.type !== 'chain' && event.x >= 0 && event.x < rows && event.y >= 0 && event.y < columns) {
        const key = event.x * columns + event.y;
        const rgb = event.type === 'on' && event.color > 0xffffff ? event.color % 0x1000000 : 0;
        if (rgb) frame.set(key, rgb.toString(16).padStart(6, '0'));
        else frame.delete(key);
      }
    }
  }
  return encodeCover(best ?? soundPads(pack));
}

/** Pads with a sound in the chain that has the most of them. */
function soundPads(pack: Pick<UniPackData, 'soundTable'>): CoverPad[] {
  let most: CoverPad[] = [];
  for (const chain of pack.soundTable) {
    const pads = chain.flatMap((rowPads, row) => rowPads.flatMap((cell, column) => (
      cell?.length ? [{ row, column, color: SOUND_PAD_COLOR }] : [])));
    if (pads.length > most.length) most = pads;
  }
  return most;
}
