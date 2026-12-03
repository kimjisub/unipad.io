'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';

/** Inline, server-rendered copy with progressive enhancement for native popovers. */
export function VersionNote({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const panel = note.current;
    const trigger = button.current;
    if (!panel || !trigger || !('showPopover' in panel)) return;

    const position = () => {
      if (!panel.matches(':popover-open')) return;
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const anchor = trigger.getBoundingClientRect();
      panel.style.maxWidth = `${Math.max(0, width - 16)}px`;
      panel.style.maxHeight = `${Math.max(0, height - 16)}px`;
      const bounds = panel.getBoundingClientRect();
      const below = anchor.bottom + 4;
      const y = below + bounds.height <= top + height - 8 ? below : anchor.top - bounds.height - 4;
      panel.style.left = `${Math.max(left + 8, Math.min(anchor.left, left + width - bounds.width - 8))}px`;
      panel.style.top = `${Math.max(top + 8, Math.min(y, top + height - bounds.height - 8))}px`;
    };
    let returnFocus = true;
    let pointerDismissal = false;
    const restoreFocus = () => {
      if (returnFocus && trigger.isConnected && !panel.matches(':popover-open')
        && !document.querySelector('[popover]:popover-open')) {
        trigger.focus({ preventScroll: true });
      }
    };
    const pointerDown = (event: PointerEvent) => {
      if (!panel.matches(':popover-open') || !(event.target instanceof Element)
        || panel.contains(event.target)) return;
      const control = event.target.closest('a[href], button, input, select, textarea, [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])');
      // Respect a real activation of another control, rather than guessing from
      // whatever element the browser happens to focus during light dismissal.
      returnFocus = !control || trigger.contains(event.target);
      pointerDismissal = true;
    };
    const click = () => {
      if (!pointerDismissal) return;
      pointerDismissal = false;
      // Touch can move focus again when its compatibility mouse events arrive.
      // A blank-page dismissal returns focus after those events as well.
      restoreFocus();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && panel.matches(':popover-open')) {
        returnFocus = true;
        pointerDismissal = false;
      }
    };
    const toggle = () => {
      const expanded = panel.matches(':popover-open');
      setOpen(expanded);
      if (expanded) {
        returnFocus = true;
        position();
        panel.focus({ preventScroll: true });
      } else {
        restoreFocus();
      }
    };
    panel.addEventListener('toggle', toggle);
    document.addEventListener('pointerdown', pointerDown, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', keyDown, true);
    window.addEventListener('resize', position);
    // Capture also catches a horizontally scrolling table without moving the page.
    window.addEventListener('scroll', position, true);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      panel.removeEventListener('toggle', toggle);
      document.removeEventListener('pointerdown', pointerDown, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  }, []);

  return (
    <span className="version-note">
      <button ref={button} type="button" className="version-note-trigger" aria-label={label}
        aria-expanded={open} aria-controls={id} popoverTarget={id}>
        <Info size={16} aria-hidden="true" />
      </button>
      <span ref={note} id={id} className="version-note-content" popover="auto" role="note"
        aria-label={label} tabIndex={-1}>
        {children}
      </span>
    </span>
  );
}
