'use client';

import { useEffect, useState } from 'react';

interface Box { left: number; top: number; width: number; height: number }

const sameBox = (a: Box | null, b: Box | null) => a === b || Boolean(
  a && b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height,
);

/**
 * Outlines one pad, over the pads and taking no room of its own, so nothing moves when it comes or
 * goes. It takes no input: presses on the outlined pad reach the pad itself.
 */
export function FirstPadGuide({ target }: { target: { x: number; y: number } }) {
  const [box, setBox] = useState<Box | null>(null);
  const { x, y } = target;

  // The pad moves when the window turns or resizes; follow it each frame, and render again only when
  // it actually moved.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      const rect = document.querySelector(`[data-pad="${x},${y}"]`)?.getBoundingClientRect();
      const next = rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
      setBox((current) => (sameBox(current, next) ? current : next));
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [x, y]);

  if (!box) return null;
  return (
    <>
      <div
        aria-hidden
        data-first-pad-outline={`${x},${y}`}
        className="fixed z-40 pointer-events-none rounded-[4px] motion-safe:animate-[first-pad_1.6s_ease-in-out_infinite]"
        style={{
          left: box.left - 4, top: box.top - 4, width: box.width + 8, height: box.height + 8,
          boxShadow: '0 0 0 3px #FFFFFF, 0 0 0 5px #161E2B',
        }}
      />
      <style>{'@keyframes first-pad{0%,100%{opacity:1}50%{opacity:.45}}'}</style>
    </>
  );
}
