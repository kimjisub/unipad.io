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
      {Array.from({ length: rows * columns }, (_, index) => (
        <rect
          key={index}
          x={(index % columns) * PITCH}
          y={Math.floor(index / columns) * PITCH}
          width={PAD}
          height={PAD}
          rx={board ? 1.1 : 1.6}
          fill={lit.get(index) ?? (board ? '#222d3f' : '#1c2636')}
        />
      ))}
    </svg>
  );
});
