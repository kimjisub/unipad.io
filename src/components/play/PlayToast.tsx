'use client';

import { motion } from 'framer-motion';

/** One button that undoes what the notice reports. */
export interface PlayToastAction {
  label: string;
  onPress: () => void;
}

export interface PlayToastNotice {
  message: string;
  action?: PlayToastAction;
}

interface PlayToastProps {
  notice: PlayToastNotice | null;
  /** Widths in px taken by the open menu's columns; the notice centres in the space between them. */
  leftInset?: number;
  rightInset?: number;
}

/**
 * Bottom notice shared by the main and playback screens. The horizontal centering offset
 * is part of the animated transform: framer-motion writes `transform` inline, which would
 * drop a `-translate-x-1/2` class and leave the notice starting at the screen's middle.
 * It sits above the shared dialog layers (starting at 100) so notices raised from the store
 * and settings stay readable. Only its action button takes presses, so presses
 * elsewhere on it reach the pads and buttons under it while it is shown. Its region is a
 * status, so screen readers read each notice.
 */
export function PlayToast({ notice, leftInset = 0, rightInset = 0 }: PlayToastProps) {
  return (
    // Keep the live region, but remove obsolete text immediately without waiting for an exit animation.
    <div role="status" aria-live="polite" aria-atomic="true">
      {notice && (
        <motion.div
          className="pointer-events-none fixed bottom-6 z-[200] w-max flex items-center gap-3 px-4 py-2 rounded-2xl bg-black/80 text-xs text-center text-white border border-white/15"
          style={{ left: `calc(50% + ${(leftInset - rightInset) / 2}px)`, maxWidth: `calc(100% - ${leftInset + rightInset}px - 2rem)` }}
          initial={{ opacity: 0, x: '-50%', y: 10, scale: 0.97 }}
          animate={{ opacity: 1, x: '-50%', y: 0, scale: 1 }}
          transition={{ duration: 0.2 }}
        >
          <span>{notice.message}</span>
          {notice.action && (
            <button
              type="button"
              className="pointer-events-auto -my-1.5 -mr-2 shrink-0 rounded-xl px-2 py-1.5 font-semibold text-sky-300 hover:bg-white/10 transition-colors"
              onClick={notice.action.onPress}
            >
              {notice.action.label}
            </button>
          )}
        </motion.div>
      )}
    </div>
  );
}
