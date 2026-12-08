import { useLayoutEffect } from 'react';

/** Set on the root element only in browsers without dynamic viewport units; see screenHeight.ts. */
export const VISIBLE_HEIGHT_PROPERTY = '--visible-height';

/**
 * Browsers without `dvh` (Chrome before 108, Safari before 15.4) size `100vh` as if the address bar
 * were hidden, so a full-screen page loses its bottom edge while the bar shows: on a Chrome 101 phone
 * in landscape, most of the bottom pad row sat below the screen. `innerHeight` follows the bar, and
 * these browsers fire `resize` as it shows or hides. Browsers with `dvh` are left alone.
 */
export function useVisibleHeightFallback() {
  useLayoutEffect(() => {
    // Every browser has CSS.supports; only test documents without style support lack it.
    if (typeof CSS === 'undefined' || CSS.supports('height', '100dvh')) return;
    const root = document.documentElement;
    const update = () => root.style.setProperty(VISIBLE_HEIGHT_PROPERTY, `${window.innerHeight}px`);
    update();
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      root.style.removeProperty(VISIBLE_HEIGHT_PROPERTY);
    };
  }, []);
}
