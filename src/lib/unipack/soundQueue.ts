import type { Sound } from './types';

/**
 * The `num`-th sound written for a pad, counting round its queue. Pressing a pad rotates its queue,
 * so a sound is found by the order it was written in, never by where the rotation left it.
 */
export function soundByNum(sounds: readonly Sound[] | null | undefined, num: number): Sound | null {
  if (!sounds || sounds.length === 0) return null;
  const target = num % sounds.length;
  return sounds.find(sound => sound.num === target) ?? null;
}
