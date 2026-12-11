'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useLayoutEffect } from 'react';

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
  /** Width in px taken by a sheet on the right edge (the open menu); the notice centres in the space left of it. */
  rightInset?: number;
  onPresenceChange?: (present: boolean) => void;
}

/** Mounted inside the retained notice, so removal follows the real exit animation. */
function ToastPresence({ onPresenceChange }: Pick<PlayToastProps, 'onPresenceChange'>) {
  useLayoutEffect(() => {
    onPresenceChange?.(true);
    return () => onPresenceChange?.(false);
  }, [onPresenceChange]);
  return null;
}

/**
 * Bottom notice shared by the main and playback screens. The horizontal centering offset
 * is part of the animated transform: framer-motion writes `transform` inline, which would
 * drop a `-translate-x-1/2` class and leave the notice starting at the screen's middle.
 * It sits above the Launchpad settings dialog (85) so a notice raised from it stays readable,
 * and below the portrait rotation hint (90). Only its action button takes presses, so presses
 * elsewhere on it reach the pads and buttons under it while it is shown. Its region is a
 * status, so screen readers read each notice.
 */
export function PlayToast({ notice, rightInset = 0, onPresenceChange }: PlayToastProps) {
  return (
    // The region stays in place while notices come and go, so each new one is read.
    <div role="status" aria-live="polite" aria-atomic="true">
      <AnimatePresence>
        {notice && (
          <motion.div
            className="pointer-events-none fixed bottom-6 z-[88] w-max flex items-center gap-3 px-4 py-2 rounded-2xl bg-black/80 text-xs text-center text-white border border-white/15"
            style={{ left: `calc(50% - ${rightInset / 2}px)`, maxWidth: `calc(100% - ${rightInset}px - 2rem)` }}
            initial={{ opacity: 0, x: '-50%', y: 10, scale: 0.97 }}
            animate={{ opacity: 1, x: '-50%', y: 0, scale: 1 }}
            exit={{ opacity: 0, x: '-50%', y: 8, scale: 0.98 }}
            transition={{ duration: 0.2 }}
          >
            <ToastPresence onPresenceChange={onPresenceChange} />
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
      </AnimatePresence>
    </div>
  );
}
