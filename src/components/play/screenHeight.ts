// Full literal class names, so Tailwind finds them in this file.
// `--visible-height` is set only where `dvh` is missing (useVisibleHeightFallback); without it the
// height falls back to `100vh`. Where `dvh` exists, the later `@supports` rule wins, so the screen
// still follows the visible height as a phone's address bar hides.

/** The height of a screen that fills the browser window. */
export const FULL_SCREEN_HEIGHT = 'h-[var(--visible-height,100vh)] supports-[height:100dvh]:h-dvh';
