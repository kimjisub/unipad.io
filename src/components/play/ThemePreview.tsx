import { memo } from 'react';
import type { ThemeAssets } from '@/lib/unipack/ThemeManager';
import { PackCover } from './PackCover';

const SIZE = 8;
const PAD = 20;
const LIGHT_INSET = 0.8;
/** Pads fall between whole pixels at most sizes; each reaches a little over the next, or the seams show as lines. */
const OVERLAP = 0.5;
/** A cross of lights by distance from its centre, so a preview also shows how the theme looks lit. */
const LIGHTS = ['#fafafa', '#ffee58', '#00dafe', '#8453fd'];
const LIGHTS_CENTRE = 4;

function lightAt(row: number, column: number): string | undefined {
  if (row !== LIGHTS_CENTRE && column !== LIGHTS_CENTRE) return undefined;
  return LIGHTS[Math.abs(row - LIGHTS_CENTRE) + Math.abs(column - LIGHTS_CENTRE)];
}

/** How far the four middle pads turn a theme's own centre picture, as PadGrid does; null for other pads. */
function centreTurn(row: number, column: number): number | null {
  const [below, right] = [row - SIZE / 2, column - SIZE / 2];
  if (below < -1 || below > 0 || right < -1 || right > 0) return null;
  if (below === -1) return right === -1 ? 0 : 90;
  return right === 0 ? 180 : 270;
}

/**
 * A theme as the player draws it: its background, and a small board from its button and phantom
 * pictures. Without a theme, an unlit board. Decorative: the theme's name is written under it.
 */
export const ThemePreview = memo(function ThemePreview({ theme }: { theme: ThemeAssets | null }) {
  if (!theme) {
    return (
      <div aria-hidden data-theme-preview="none" className="flex h-full items-center justify-center bg-well">
        <PackCover className="aspect-square h-[86%]" />
      </div>
    );
  }
  return (
    <div
      aria-hidden
      data-theme-preview="theme"
      className="flex h-full items-center justify-center bg-black bg-cover bg-center"
      style={{ backgroundImage: theme.playbg ? `url("${theme.playbg}")` : undefined }}
    >
      <svg className="aspect-square h-[86%]" viewBox={`0 0 ${SIZE * PAD} ${SIZE * PAD}`}>
        {Array.from({ length: SIZE * SIZE }, (_, index) => {
          const row = Math.floor(index / SIZE);
          const column = index % SIZE;
          const light = lightAt(row, column);
          const turn = theme.phantomVariant ? centreTurn(row, column) : null;
          const phantom = turn === null ? theme.phantom : theme.phantomVariant;
          const picture = { x: -OVERLAP, y: -OVERLAP, width: PAD + 2 * OVERLAP, height: PAD + 2 * OVERLAP, preserveAspectRatio: 'none' };
          return (
            <g key={index} transform={`translate(${column * PAD} ${row * PAD})`}>
              {/* A light covers the button and lies under the phantom, whose frame hides the light's edge. */}
              {light
                ? <rect x={LIGHT_INSET} y={LIGHT_INSET} width={PAD - 2 * LIGHT_INSET} height={PAD - 2 * LIGHT_INSET} fill={light} />
                : theme.btn && <image href={theme.btn} {...picture} />}
              {phantom && <image href={phantom} {...picture} transform={turn ? `rotate(${turn} ${PAD / 2} ${PAD / 2})` : undefined} />}
            </g>
          );
        })}
      </svg>
    </div>
  );
});
