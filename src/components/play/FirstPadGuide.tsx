'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

/** Width of the guide's column at the right edge; the pad grid keeps clear of it. */
export const FIRST_PAD_GUIDE_WIDTH = 'min(11rem, 30vw)';

export type FirstPadMessage = 'target' | 'silentPad' | 'silentChain';

interface Box { left: number; top: number; width: number; height: number }

const sameBox = (a: Box | null, b: Box | null) => a === b || Boolean(
  a && b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height,
);

/**
 * Outlines one pad and says what to do, in a column at the right edge that the pad grid makes room
 * for, so it never covers a pad, a chain button or the menu. Only the close button takes input:
 * presses on the outlined pad reach the pad itself.
 */
export function FirstPadGuide({
  target,
  message,
  onClose,
  onWidth,
}: {
  target: { x: number; y: number } | null;
  message: FirstPadMessage;
  onClose: () => void;
  /** The column's rendered width in CSS pixels, for the pad grid to keep clear of it. */
  onWidth: (width: number) => void;
}) {
  const t = useTranslations('play.player');
  const [box, setBox] = useState<Box | null>(null);
  const [top, setTop] = useState(8);
  const columnRef = useRef<HTMLDivElement>(null);
  const tx = target?.x ?? null;
  const ty = target?.y ?? null;

  // The pad moves when the grid makes room for the column or the window turns; follow it each frame,
  // and render again only when it actually moved.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      const pad = tx !== null && ty !== null ? document.querySelector(`[data-pad="${tx},${ty}"]`) : null;
      const rect = pad?.getBoundingClientRect();
      const next = rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
      setBox((current) => (sameBox(current, next) ? current : next));
      // Keep below the skin's logo in the top right corner.
      const logo = document.querySelector('[data-skin-logo]');
      const logoBottom = logo ? logo.getBoundingClientRect().bottom : 0;
      setTop(Math.max(8, Math.ceil(logoBottom) + 8));
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [tx, ty]);

  useLayoutEffect(() => {
    const column = columnRef.current;
    if (!column) return;
    const report = () => onWidth(column.getBoundingClientRect().width);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(column);
    return () => {
      observer.disconnect();
      onWidth(0);
    };
  }, [onWidth]);

  const text = message === 'silentChain' ? t('firstPadHintSilentChain')
    : message === 'silentPad' ? t('firstPadHintSilentPad')
      : t('firstPadHint');
  const shownBox = tx !== null ? box : null;
  return (
    <>
      {shownBox && (
        <div
          aria-hidden
          data-first-pad-outline={`${tx},${ty}`}
          className="fixed z-40 pointer-events-none rounded-[4px] motion-safe:animate-[first-pad_1.6s_ease-in-out_infinite]"
          style={{
            left: shownBox.left - 4, top: shownBox.top - 4, width: shownBox.width + 8, height: shownBox.height + 8,
            boxShadow: '0 0 0 3px #FFFFFF, 0 0 0 5px #161E2B',
          }}
        />
      )}
      <div
        ref={columnRef}
        data-first-pad-guide=""
        className="fixed z-40 right-2 bottom-2 flex items-center pointer-events-none"
        style={{ top, width: FIRST_PAD_GUIDE_WIDTH }}
      >
        <div className="w-full max-h-full overflow-y-auto rounded-xl bg-[#1E2736] border border-[#414F66] p-3 text-left pointer-events-auto">
          <p role="status" className="text-sm leading-snug text-white [&:lang(ko)]:break-keep [overflow-wrap:anywhere]">{text}</p>
          <button
            className="mt-2 min-h-12 w-full px-2 rounded-lg text-sm text-white bg-[#283446] hover:bg-[#414F66] transition-colors"
            onClick={onClose}
          >
            {t('closeGuide')}
          </button>
        </div>
      </div>
      <style>{'@keyframes first-pad{0%,100%{opacity:1}50%{opacity:.45}}'}</style>
    </>
  );
}
