import { memo } from 'react';
import { decodeCover } from '@/lib/unipack/packCover';
import storeCovers from './storeCovers.json';

const STORE_COVERS: Readonly<Record<string, string | undefined>> = storeCovers;
const PAD = 9.6;
const PITCH = 11;

/** The cover of a store pack, bundled because the store list carries none. */
export function storeCover(code: string | undefined): string | undefined {
  return code ? STORE_COVERS[code] : undefined;
}

/** The four middle pads of the board, each cut at the corner that faces the centre, as on a Launchpad. */
const NOTCHED_PAD = `M1.1 0H${PAD - 1.1}Q${PAD} 0 ${PAD} 1.1V${PAD - 2.6}L${PAD - 2.6} ${PAD}H1.1Q0 ${PAD} 0 ${PAD - 1.1}V1.1Q0 0 1.1 0Z`;

function notchTurn(row: number, column: number, rows: number, columns: number): number | null {
  if (rows % 2 || columns % 2) return null;
  const below = row - rows / 2;
  const right = column - columns / 2;
  if (below < -1 || below > 0 || right < -1 || right > 0) return null;
  if (below === -1) return right === -1 ? 0 : 90;
  return right === 0 ? 180 : 270;
}

interface PackCoverProps {
  cover?: string;
  rows?: number;
  columns?: number;
  /** The large board of the wide pack screen, whose unlit pads stand out more from the page. */
  board?: boolean;
  className?: string;
}

/** A pack's lights as a small board. Decorative: the pack's name is always written beside it. */
export const PackCover = memo(function PackCover({ cover, rows = 8, columns = 8, board = false, className }: PackCoverProps) {
  const lit = new Map(decodeCover(cover).map(({ row, column, color }) => [row * columns + column, `#${color}`]));
  return (
    <svg
      aria-hidden
      className={className}
      viewBox={`0 0 ${columns * PITCH - (PITCH - PAD)} ${rows * PITCH - (PITCH - PAD)}`}
    >
      {Array.from({ length: rows * columns }, (_, index) => {
        const row = Math.floor(index / columns);
        const column = index % columns;
        const x = column * PITCH;
        const y = row * PITCH;
        const fill = lit.get(index) ?? (board ? '#222d3f' : '#1c2636');
        const turn = board ? notchTurn(row, column, rows, columns) : null;
        return turn === null
          ? <rect key={index} x={x} y={y} width={PAD} height={PAD} rx={board ? 1.1 : 1.6} fill={fill} />
          : <path key={index} d={NOTCHED_PAD} transform={`translate(${x} ${y}) rotate(${turn} ${PAD / 2} ${PAD / 2})`} fill={fill} />;
      })}
    </svg>
  );
});
