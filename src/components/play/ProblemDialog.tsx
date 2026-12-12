'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

/** A problem list owns focus until its back action returns to the player. */
export function ProblemDialog({ title, children, onBack, onDismiss = onBack, action, failure = false, compact = false }: {
  title: string; children: ReactNode; onBack?: () => void; onDismiss?: () => void; action?: ReactNode; failure?: boolean; compact?: boolean;
}) {
  const t = useTranslations('play.common');
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => {
      // WebKit does not focus a button on a pointer click. The persistent status is the
      // return point for these lists, including when their menu row has unmounted.
      const status = document.querySelector<HTMLElement>('[data-pack-problems]');
      if (status) status.focus();
      else if (previous?.isConnected) previous.focus();
    };
  }, []);
  return <>
    <div className="fixed inset-0 bg-black/60 z-[60]" onClick={onDismiss} />
    <div className={`fixed inset-0 z-[60] flex items-center ${compact ? 'justify-center' : 'justify-end'} pointer-events-none`}>
      <div ref={panel} tabIndex={-1} role={failure ? 'alertdialog' : 'dialog'} aria-modal="true" aria-label={title}
        className={failure
          ? "bg-[#161E2B] text-white w-full h-full flex flex-col justify-center gap-6 p-6 pointer-events-auto outline-none"
          : `bg-[#F1F2F4] text-[#1E2530] p-6 max-w-full ${compact ? 'w-[320px] rounded-xl' : 'w-[280px] h-full'} flex flex-col gap-4 pointer-events-auto outline-none`}
        onKeyDown={event => {
          if (event.key === 'Escape' && onDismiss) { event.preventDefault(); event.stopPropagation(); onDismiss(); }
          if (event.key !== 'Tab') return;
          const controls = panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex="0"]');
          if (!controls?.length) { event.preventDefault(); return; }
          // WebKit can skip links and leave the dialog with its native Tab order.
          // Include the scroll area and cycle explicitly in both directions.
          event.preventDefault();
          const index = Array.from(controls).indexOf(document.activeElement as HTMLElement);
          const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
            : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
          controls[next].focus();
        }}>
        <div className={failure ? "flex flex-col items-center gap-6 mt-4 text-center shrink-0" : "flex items-center gap-2 shrink-0"}>
          {failure && <span aria-hidden="true" className="inline-flex w-12 h-12 rounded-full items-center justify-center bg-[#FF6B4E] text-[#161E2B] text-3xl font-bold">!</span>}
          {onBack && <button className="min-w-11 min-h-11 -ml-3 flex items-center justify-center rounded-lg hover:bg-black/5" aria-label={t('back')} onClick={onBack}>
            <span aria-hidden="true" className="text-xl">←</span>
          </button>}
          <h2 className={`${failure ? 'text-xl' : 'text-base'} leading-snug font-medium`}>{title}</h2>
        </div>
        <div tabIndex={!failure && !compact ? 0 : undefined} role={!failure && !compact ? 'region' : undefined}
          aria-label={!failure && !compact ? title : undefined}
          onKeyDown={event => {
            // Leave descendant controls and modified shortcuts to their own handlers.
            if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
            const area = event.currentTarget;
            let top: number;
            switch (event.key) {
              case 'PageUp': top = area.scrollTop - area.clientHeight; break;
              case 'PageDown': top = area.scrollTop + area.clientHeight; break;
              case 'Home': top = 0; break;
              case 'End': top = area.scrollHeight - area.clientHeight; break;
              default: return;
            }
            event.preventDefault();
            event.stopPropagation();
            // Native smooth keyboard scrolling can discard the next navigation key.
            area.scrollTo({ top: Math.max(0, Math.min(top, area.scrollHeight - area.clientHeight)), behavior: 'instant' });
          }}
          className={failure ? "shrink-0" : "min-h-0 overflow-y-auto flex-1"}>{children}</div>
        {action}
      </div>
    </div>
  </>;
}

export function ProblemMark() {
  return <span aria-hidden="true" className="inline-flex w-5 h-5 rounded-full items-center justify-center bg-[#FF6B4E] text-[#161E2B] text-sm font-bold shrink-0">!</span>;
}
