export type SoundTable = ({ audioBuffer: unknown }[] | null)[][][];

/**
 * A pad sounds on its next press when the first of its sounds decoded: a press plays that one and
 * moves it to the back, and the engine attaches a buffer only to sounds that decoded.
 */
export function padHasReadySound(soundTable: SoundTable, chain: number, x: number, y: number): boolean {
  return Boolean(soundTable[chain]?.[x]?.[y]?.[0]?.audioBuffer);
}

/** The pad whose next press sounds in this chain, nearest the grid's centre, or null when this chain has none. */
export function firstPadWithSound(
  soundTable: SoundTable,
  chain: number,
  buttonX: number,
  buttonY: number,
): { x: number; y: number } | null {
  const cx = (buttonX - 1) / 2;
  const cy = (buttonY - 1) / 2;
  let best: { x: number; y: number; d: number } | null = null;
  for (let x = 0; x < buttonX; x++) {
    for (let y = 0; y < buttonY; y++) {
      if (!padHasReadySound(soundTable, chain, x, y)) continue;
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (!best || d < best.d) best = { x, y, d };
    }
  }
  return best && { x: best.x, y: best.y };
}
