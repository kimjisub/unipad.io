'use client';

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';

import type { AudioStartNotice as Notice } from './audioStart';

interface AudioStartNoticeProps {
  notice: Notice;
  onRetry: () => void;
  /** The close button and Escape alike: nothing that was asked for starts. */
  onCancel: () => void;
  /** Where focus goes when the indicator closes while it holds focus, and the control a failure may take focus from. */
  returnFocusTarget: () => HTMLElement | null;
  /** The width of the free space beside the pads; see besidePadsWidth. */
  maxWidth: number;
  /** The height from its top edge to the screen's bottom margin. */
  maxHeight: number;
  /** The widest it may grow where the free column cannot hold it: over the pads, never over the controls. */
  padsWidth: number;
  /** The page's root text size in px: every size here is in rem and follows it. */
  rem: number;
}

/** Its smallest form at 16 px text, a short bar and the close button: never drawn narrower than that. */
const SMALLEST_WIDTH = 92;
/** Narrower than this at 16 px text, a failure stacks its line and Try again under the icon and close button. */
const WIDE_FAILURE_WIDTH = 200;
/** That stacked form's height at 16 px text. */
const STACKED_FAILURE_HEIGHT = 132;
/** How long a state must hold before it is announced: a Try again refused at once passes through preparing in an instant. */
const STATE_SETTLE_MS = 250;

/**
 * The small indicator beside the pads, under the logo, while the audio a start needs is prepared for longer
 * than a moment, or when that failed. It covers nothing where the space allows (large text in a small
 * window may leave none): the pads stay in view. Preparing shows a bar
 * with no end (starting the browser's output has no measurable progress); a failure shows one line
 * with Try again. The close button cancels or dismisses.
 */
export function AudioStartNotice({ notice, onRetry, onCancel, returnFocusTarget, maxWidth, maxHeight, padsWidth, rem }: AudioStartNoticeProps) {
  const t = useTranslations('play.audioStart');
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const pending = notice.phase === 'preparing';
  const words = pending ? t('preparing') : t('failed');

  // The state is said once it holds, through the status line only: the visible line is hidden from
  // screen readers so it is not read twice. Each state arrives as a new notice and empties the line
  // first. VoiceOver in Chrome skips a status given the words it last read, so every other
  // announcement ends in a no-break space: a refusal that comes back at once is read again.
  const [announcement, setAnnouncement] = useState({ notice, announced: 0, text: '' });
  if (announcement.notice !== notice) setAnnouncement({ ...announcement, notice, text: '' });
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(shown => ({
      ...shown, announced: shown.announced + 1, text: shown.announced % 2 ? `${words} ` : words,
    })), STATE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [notice, words]);

  // A failure takes focus to Try again only from the control that asked or from the indicator itself
  // (a refused Try again): a player whose focus is elsewhere keeps it.
  useEffect(() => {
    if (pending) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (rootRef.current?.contains(active) || active === returnFocusTarget()) retryRef.current?.focus({ preventScroll: true });
  }, [notice, pending, returnFocusTarget]);

  // Closing while it holds focus hands focus back to what asked, never to the page body.
  const returnFocusTargetRef = useRef(returnFocusTarget);
  useLayoutEffect(() => { returnFocusTargetRef.current = returnFocusTarget; });
  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      if (root && root.contains(document.activeElement)) returnFocusTargetRef.current()?.focus({ preventScroll: true });
    };
  }, []);

  // Held Enter or Space activates once: a repeat must not press the close button that takes Try again's place.
  const ignoreRepeats = (event: KeyboardEvent) => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  };

  const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white';
  const scale = rem / 16;
  const width = Math.max(maxWidth, SMALLEST_WIDTH * scale);
  // A failure reads its line beside the icon and puts Try again beside the close button where the free
  // column allows; in a narrow one the icon and close button share the top, the line and Try again
  // follow. Every part keeps its place among the children, so the close button stays the same element
  // (and keeps focus) from one state to the next. Where even that is wider than the free column
  // (large text in a small window) or the window is too short to stack, it grows past the column
  // rather than cut a button.
  const cramped = !pending && width < WIDE_FAILURE_WIDTH * scale;
  const narrow = cramped && maxHeight >= STACKED_FAILURE_HEIGHT * scale;
  const grid = pending
    ? { gridTemplateAreas: '"icon bar close"', gridTemplateColumns: 'auto minmax(1.5rem, 3rem) 2.75rem' }
    : narrow
      ? { gridTemplateAreas: '"icon . close" "line line line" "retry retry retry"', gridTemplateColumns: 'auto 1fr 2.75rem' }
      : { gridTemplateAreas: '"icon line line" "retry retry close"', gridTemplateColumns: 'auto auto 2.75rem' };

  return (
    <div ref={rootRef} data-audio-start-notice={notice.phase} onKeyDown={ignoreRepeats}
      style={{ ...grid, maxWidth: cramped && !narrow ? Math.max(width, padsWidth) : width, width: narrow ? width : undefined, minWidth: 'min-content' }}
      className={`pointer-events-auto grid ${narrow ? '' : 'w-max'} items-center ${pending ? 'rounded-[22px]' : 'rounded-2xl'} border border-white/15 bg-black/75 text-[0.8125rem] leading-tight text-white backdrop-blur-md`}>
      <svg aria-hidden="true" style={{ gridArea: 'icon' }} className={`ml-3 h-4 w-4 ${pending ? 'text-white/70' : `text-[#ff8f00] ${narrow ? '' : 'mt-3'}`}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 5 6 9H3v6h3l5 4V5Z" />
        {pending ? <path d="M15.5 8.5a5 5 0 0 1 0 7" /> : <path d="m16 9 5 6m0-6-5 6" />}
      </svg>
      {pending ? (
        <span aria-hidden="true" data-audio-start-progress="" style={{ gridArea: 'bar' }} className="relative ml-2.5 h-1 overflow-hidden rounded-full bg-white/20">
          <span className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-[#ff8f00] animate-[audio-start-sweep_1.2s_ease-in-out_infinite] motion-reduce:left-[30%] motion-reduce:animate-none" />
        </span>
      ) : (
        <span aria-hidden="true" style={{ gridArea: 'line' }} className={`min-w-0 [overflow-wrap:anywhere] [word-break:keep-all] ${narrow ? 'px-3' : 'ml-2 mt-3 pr-4'}`}>{words}</span>
      )}
      {!pending && (
        // 44 px tall to press; the filled part is drawn smaller inside, 6 px from the button's top and bottom
        // even when large text wraps its words. Stacked, it starts 12 px in, as the icon and the line do, and
        // ends 12 px above the bottom edge.
        <button ref={retryRef} type="button" style={{ gridArea: 'retry' }}
          onClick={() => {
            // Try again gives way to preparing: focus moves to the close button, which stays.
            closeRef.current?.focus({ preventScroll: true });
            onRetry();
          }}
          className={`group flex min-h-11 min-w-11 items-center rounded-full px-1 py-1.5 outline-none ${narrow ? 'mb-1.5 ml-2 justify-self-start' : 'justify-self-end'}`}>
          {/* Its words wrap only where large text leaves no wider column. */}
          <span className="flex min-h-8 items-center rounded-full bg-[#ff8f00] px-3 py-1 text-center font-semibold text-[#17120b] group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-white">
            {t('retry')}
          </span>
        </button>
      )}
      {/* One button in every state, so focus stays on it when Try again gives way to preparing. */}
      <button ref={closeRef} type="button" aria-label={pending ? t('cancel') : t('dismiss')} style={{ gridArea: 'close' }}
        onClick={onCancel}
        className={`flex h-11 w-11 items-center justify-center rounded-full text-white/70 hover:text-white ${focusRing}`}>
        <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement.text}</span>
    </div>
  );
}
