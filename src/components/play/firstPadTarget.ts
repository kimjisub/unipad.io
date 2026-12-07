export type SoundTable = ({ audioBuffer: unknown }[] | null)[][][];

/** A pad sounds when one of its sounds decoded: the sound engine attaches a buffer only to those. */
export function padHasReadySound(soundTable: SoundTable, chain: number, x: number, y: number): boolean {
  return Boolean(soundTable[chain]?.[x]?.[y]?.some((sound) => sound.audioBuffer));
}

/** The pad with a decoded sound in this chain nearest the grid's centre, or null when this chain has none. */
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
