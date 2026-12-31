import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useIsPresent } from 'framer-motion';
import { useWindowKeyDown } from './useWindowKeyDown';
import { isSearchShortcut, isTextEntryTarget } from '../components/play/keyboardShortcuts';

interface ModalEntry {
  element: HTMLElement;
  focus: () => void;
  /** Present when the dialog names a safe control for when a dialog over it closes. */
  focusUncovered?: () => void;
  /** Set when a dialog above closes, until a fresh key press: a key held for that dialog must not repeat here. */
  ignoreRepeats: boolean;
  /** Where focus was before this dialog; if that went with the dialog it covered, where focus was before that one. */
  returnFocus: () => HTMLElement | null;
  restoreFocus?: () => void;
}

// All guarded dialogs share one order for focus and keyboard input.
const openModals: ModalEntry[] = [];
// The top dialog that closed in the commit now running. One that opens in its place, as a menu's
// choice does, finds focus already lost and returns it to where this one would have.
let replacedModal: ModalEntry | undefined;
// Painting order also counts closing dialogs, which have left `openModals` but still fade out.
const paintedLayers = new Set<HTMLElement>();
const focusable = 'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), [href], [tabindex="0"]';
// Keep the closing layer briefly for the second click of a double click, even if its exit stalls.
const CLOSING_POINTER_GUARD_MS = 500;
const CLOSING_VISIBILITY_POLL_MS = 100;
const pointerEvents = ['pointerdown', 'mousedown', 'click', 'dblclick', 'auxclick', 'contextmenu'] as const;

// The sequence belongs to the closed dialog even when there is no dialog left underneath.
// Keep one guard across closures; remove it on the next first click that can reach live content.
let releaseClickSequence: (() => void) | undefined;
function guardClosingClickSequence() {
  releaseClickSequence?.();
  const clicks = ['mousedown', 'click', 'dblclick'] as const;
  const release = () => {
    for (const type of clicks) window.removeEventListener(type, keepClickSequence, true);
    releaseClickSequence = undefined;
  };
  const keepClickSequence = (event: MouseEvent) => {
    if (event.detail === 1 && event.target instanceof window.Node) {
      const target = event.target;
      const closing = Array.from(paintedLayers).some(layer => layer.getAttribute('aria-hidden') === 'true' && layer.contains(target));
      const top = openModals.at(-1);
      // A first click swallowed by a closing layer cannot start a new sequence underneath.
      if (!closing && (!top || top.element.contains(target))) release();
    }
    if (event.detail < 2) return; // Keyboard activation (detail 0) stays available too.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  releaseClickSequence = release;
  for (const type of clicks) window.addEventListener(type, keepClickSequence, true);
}

interface ModalKeyboardOptions {
  dialogRef: RefObject<HTMLDivElement | null>;
  layerRef: RefObject<HTMLDivElement | null>;
  initialFocusRef: RefObject<HTMLElement | null>;
  /** A persistent component can register its dialog only while visible. */
  enabled?: boolean;
  /** Select a non-input target on touch devices without opening the on-screen keyboard. */
  initialFocusTarget?: () => HTMLElement | null;
  /** Return true when the dialog handled a key before the shared defaults. */
  onKeyDown?: (event: KeyboardEvent) => boolean;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
  /**
   * Takes focus when a dialog over this one closes, instead of the control selected before it
   * opened. A dialog whose selected control can be destructive names a safe one, so a second press
   * meant for the dialog that just closed cannot confirm this one.
   */
  uncoveredFocusRef?: RefObject<HTMLButtonElement | null>;
  /** Chooses where focus returns when the dialog closes, over the element focused when it opened. */
  returnFocusTarget?: () => HTMLElement | null;
  /** Held Enter or Space activates the focused button once, not again with each repeat. */
  ignoreRepeatedActivation?: boolean;
  onEscape: () => void;
  onEnter?: (event: KeyboardEvent, inside: boolean) => void;
}

/**
 * Only the newest dialog may guard focus or receive keys, even across dialog types.
 *
 * Inside `AnimatePresence`, a dialog that starts to close hands focus and keys to what it covered
 * at once and leaves the accessibility tree, while its exit animation keeps it painted. Keys never
 * wait for that animation, which a busy device can hold for seconds. A brief pointer guard keeps
 * a double click from landing underneath. A transparent stalled exit releases later clicks, but a
 * painted closing dialog must still catch them so its visible button cannot press another below it.
 */
export function useModalKeyboard({
  dialogRef, layerRef, initialFocusRef, returnFocusRef, uncoveredFocusRef, returnFocusTarget, ignoreRepeatedActivation,
  onEscape, onEnter, enabled = true, initialFocusTarget, onKeyDown,
}: ModalKeyboardOptions) {
  const entryRef = useRef<ModalEntry | null>(null);
  const returnFocusTargetRef = useRef(returnFocusTarget);
  useLayoutEffect(() => { returnFocusTargetRef.current = returnFocusTarget; });
  const present = useIsPresent() && enabled;
  const initialFocusTargetRef = useRef(initialFocusTarget);
  useLayoutEffect(() => { initialFocusTargetRef.current = initialFocusTarget; });
  const focusInitial = useCallback(() => {
    const entry = entryRef.current;
    if (entry && openModals.at(-1) === entry) entry.focus();
  }, []);

  // The painting order lasts until the layer unmounts, so a closing dialog fades above what it covered.
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!enabled || !layer) return;
    const originalZIndex = layer.style.zIndex;
    layer.style.zIndex = String(Math.max(99, ...Array.from(paintedLayers, painted => Number(painted.style.zIndex))) + 1);
    paintedLayers.add(layer);
    return () => {
      paintedLayers.delete(layer);
      layer.style.zIndex = originalZIndex;
    };
  }, [layerRef, enabled]);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (present || !enabled || !layer) return;
    const contents = Array.from(layer.children).filter(child => child instanceof HTMLElement);
    // Leave focus before hiding, so assistive technology never sees focus inside a hidden layer.
    if (document.activeElement instanceof HTMLElement && layer.contains(document.activeElement)) document.activeElement.blur();
    for (const child of contents) child.inert = true;
    layer.setAttribute('aria-hidden', 'true');
    // Inert contents let the pointer fall through to the layer itself during the double-click guard.
    const originalPointerEvents = layer.style.pointerEvents;
    const releaseWhenTransparent = () => {
      // A painted Install button must never expose a Delete button at the same point.
      // Opacity can reach zero while the exit lifecycle remains stalled.
      if (window.getComputedStyle(layer).opacity === '0') layer.style.pointerEvents = 'none';
      else pointerGuard = setTimeout(releaseWhenTransparent, CLOSING_VISIBILITY_POLL_MS);
    };
    let pointerGuard = setTimeout(releaseWhenTransparent, CLOSING_POINTER_GUARD_MS);
    const swallow = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of pointerEvents) layer.addEventListener(type, swallow, true);
    return () => {
      clearTimeout(pointerGuard);
      layer.style.pointerEvents = originalPointerEvents;
      for (const type of pointerEvents) layer.removeEventListener(type, swallow, true);
      for (const child of contents) child.inert = false;
      layer.removeAttribute('aria-hidden');
    };
  }, [layerRef, present, enabled]);

  useLayoutEffect(() => {
    const element = dialogRef.current;
    const layer = layerRef.current;
    if (!present || !element || !layer) return;
    const active = replacedModal ? replacedModal.returnFocus()
      : document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previous = openModals.at(-1);
    // A covered dialog's selected control takes priority over an explicit background opener.
    const returnFocus = active && previous?.element.contains(active) ? active : (returnFocusRef?.current ?? active);
    const entry: ModalEntry = {
      element,
      focus: () => (initialFocusTargetRef.current?.() ?? initialFocusRef.current)?.focus({ preventScroll: true }),
      focusUncovered: uncoveredFocusRef && (() => uncoveredFocusRef.current?.focus({ preventScroll: true })),
      ignoreRepeats: false,
      returnFocus: () => {
        const target = returnFocusTargetRef.current?.() ?? returnFocus;
        if (target?.isConnected) return target;
        return previous && !openModals.includes(previous) ? previous.returnFocus() : null;
      },
    };
    entryRef.current = entry;
    openModals.push(entry);
    entry.focus();
    const keepFocus = (event: FocusEvent) => {
      if (openModals.at(-1) === entry && !element.contains(event.target as Node)) entry.focus();
    };
    window.addEventListener('focusin', keepFocus);
    return () => {
      window.removeEventListener('focusin', keepFocus);
      const wasTop = openModals.at(-1) === entry;
      const index = openModals.indexOf(entry);
      if (index !== -1) openModals.splice(index, 1);
      entryRef.current = null;
      const uncovered = openModals.at(-1);
      if (wasTop) {
        replacedModal = entry;
        if (uncovered) uncovered.ignoreRepeats = true;
        guardClosingClickSequence();
      }
      entry.restoreFocus = () => {
        replacedModal = undefined;
        // A dialog mounted in the same commit already owns focus.
        if (!wasTop || openModals.at(-1) !== uncovered) return;
        if (uncovered?.focusUncovered) {
          uncovered.focusUncovered();
          return;
        }
        const target = entry.returnFocus();
        if (target) target.focus({ preventScroll: true });
        else uncovered?.focus();
      };
    };
  }, [dialogRef, layerRef, initialFocusRef, returnFocusRef, uncoveredFocusRef, present]);

  useEffect(() => {
    const entry = entryRef.current;
    // React must finish removing inert from a covered parent before it can take focus.
    return () => entry?.restoreFocus?.();
  }, [dialogRef, layerRef, initialFocusRef, returnFocusRef, uncoveredFocusRef, present]);

  useWindowKeyDown(event => {
    const entry = entryRef.current;
    if (!entry || openModals.at(-1) !== entry) return;
    // Native defaults (button activation, copy, zoom, refresh) remain available.
    event.stopImmediatePropagation();
    if (entry.ignoreRepeats && event.repeat) {
      event.preventDefault();
      return;
    }
    entry.ignoreRepeats = false;
    if (onKeyDown?.(event)) return;
    const inside = event.target instanceof window.Node && entry.element.contains(event.target);
    if (ignoreRepeatedActivation && event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
    } else if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const targets = Array.from(entry.element.querySelectorAll<HTMLElement>(focusable));
      const index = targets.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (index <= 0 ? targets.length - 1 : index - 1) : (index + 1) % targets.length;
      targets[next]?.focus({ preventScroll: true });
    } else if (isSearchShortcut(event) && !isTextEntryTarget(event)) {
      // Propagation alone does not stop Firefox quick find or native search shortcuts.
      event.preventDefault();
    } else if (event.key === 'Enter') {
      onEnter?.(event, inside);
    }
  }, { capture: true });

  return { focusInitial };
}
