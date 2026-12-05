'use client';

import { memo, useCallback, useRef, useEffect, useMemo, useState } from 'react';
import type { PadState, TraceLogStyle } from './useUniPadEngine';
import type { ThemeAssets } from '@/lib/unipack';
import { SkinImage } from './SkinImage';

/** The default skin's tap order numbers: light text with a thin dark edge, readable on an unlit pad. */
const DEFAULT_TRACE_NUMBER_COLOR = '#E6E9ED';
const DEFAULT_TRACE_NUMBER_SHADOW = '0 0.5px 1px #161E2B';

interface PadGridProps {
  buttonX: number;
  buttonY: number;
  padStates: PadState[][];
  squareButton: boolean;
  theme: ThemeAssets | null;
  traceLogSequence?: { x: number; y: number }[];
  /** Defaults to numbers. */
  traceLogStyle?: TraceLogStyle;
  /** Off (the default): a finger stays on the pad it went down on until it lifts. */
  slideMode?: boolean;
  /** True while a panel covers the pads: fingers already down are let go and play nothing until
   *  lifted, and new ones are ignored. */
  inputBlocked?: boolean;
  /** `input` names the pointer, so two fingers on one pad are two presses; `pointerType` is the
   *  pointer's (`touch`, `pen`, `mouse`). */
  onPadDown: (x: number, y: number, input: string, pointerType: string) => void;
  onPadUp: (x: number, y: number, input: string) => void;
  /** The pointer is done with the pads, after its last `onPadUp`: `lifted` when it was lifted
   *  (inside that lift's event), otherwise cancelled or let go (hidden page, lost focus, a turned screen). */
  onPointerEnd?: (input: string, lifted: boolean) => void;
}

interface PadCellProps {
  x: number;
  y: number;
  buttonX: number;
  buttonY: number;
  squareButton: boolean;
  theme: ThemeAssets | null;
  bgColor: string;
  isPressed: boolean;
  pressedIsWinning: boolean;
  isGuide: boolean;
  guideTargetWallTimeMs: number | null;
  guideNowMs: number;
  /** The 1-based order of every tap on this pad ("1 5"), or null. */
  traceNumbers: string | null;
  traceNumberColor: string | null;
}

// Lights often change only one pad. Keep the other pads' skin and guide layers out of the
// synchronous light commit, even when an engine snapshot contains new pad objects.
const PadCell = memo(function PadCell({
  x, y, buttonX, buttonY, squareButton, theme, bgColor, isPressed,
  pressedIsWinning, isGuide, guideTargetWallTimeMs, guideNowMs, traceNumbers, traceNumberColor,
}: PadCellProps) {
  const hasThemeBtn = theme?.btn || theme?.btnPressed;
  const centerX = Math.floor(buttonX / 2) - 1;
  const centerY = Math.floor(buttonY / 2) - 1;
  let phantomImage: string | null = null;
  let phantomRotation = 0;
  // Android: phantom is only shown when grid is smaller than 16x16
  phantomImage = (buttonX < 16 && buttonY < 16) ? (theme?.phantom ?? null) : null;
  // Android parity: phantom_ is only used for center 2x2 in even square grids.
  if (
    theme?.phantomVariant
    && squareButton
    && buttonX % 2 === 0
    && buttonY % 2 === 0
  ) {
    if (x === centerX && y === centerY) {
      phantomImage = theme.phantomVariant;
    } else if (x === centerX + 1 && y === centerY) {
      phantomImage = theme.phantomVariant;
      phantomRotation = 270;
    } else if (x === centerX && y === centerY + 1) {
      phantomImage = theme.phantomVariant;
      phantomRotation = 90;
    } else if (x === centerX + 1 && y === centerY + 1) {
      phantomImage = theme.phantomVariant;
      phantomRotation = 180;
    }
  }

  // Android PadView order:
  // background(btn) -> led(color or btn_) -> phantom -> traceLog
  const hasLedColor = bgColor !== 'transparent';
  const buttonBase = theme?.btn;
  const ledPressedOverlay = pressedIsWinning && theme?.btnPressed ? theme.btnPressed : null;
  const guideRemaining = guideTargetWallTimeMs ? Math.max(0, guideTargetWallTimeMs - guideNowMs) : 0;
  const guideProgress = guideTargetWallTimeMs ? Math.min(1, Math.max(0, 1 - guideRemaining / 800)) : 0;
  return (
    <div
      data-pad={`${x},${y}`}
      className={`
        relative overflow-hidden
        ${!hasThemeBtn ? 'rounded-[2px] sm:rounded-[3px]' : ''}
        ${!hasThemeBtn ? 'transition-[filter] duration-75' : ''}
        ${!hasThemeBtn && isPressed ? 'brightness-125' : ''}
      `}
      style={{
        aspectRatio: squareButton ? '1' : undefined,
        minHeight: squareButton ? undefined : 0,
      }}
    >
      {/* Layer 1: button base */}
      {buttonBase ? (
        <SkinImage
          src={buttonBase}
          className="absolute inset-0 w-full h-full object-fill pointer-events-none z-0"
        />
      ) : (
        <div
          className="absolute inset-0 z-0"
          style={{ background: 'rgba(255,255,255,0.03)' }}
        />
      )}

      {/* Layer 2: color overlay */}
      {ledPressedOverlay ? (
        <SkinImage
          src={ledPressedOverlay}
          className="absolute inset-0 w-full h-full object-fill pointer-events-none z-10"
        />
      ) : hasLedColor ? (
        <div
          className="absolute inset-0 pointer-events-none z-10"
          style={{ backgroundColor: bgColor }}
        />
      ) : null}

      {/* Layer 3: Phantom overlay for guide state */}
      {phantomImage && (
        <SkinImage
          src={phantomImage}
          className="absolute inset-0 w-full h-full object-fill pointer-events-none z-20"
          style={{ transform: `rotate(${phantomRotation}deg)` }}
        />
      )}

      {/* GuideTimingView: dark rect that shrinks toward center (Android parity) */}
      {isGuide && (() => {
        const insetPct = guideProgress * 50;
        return (
          <div
            className="absolute pointer-events-none z-[25]"
            style={{
              top: `${insetPct}%`,
              left: `${insetPct}%`,
              right: `${insetPct}%`,
              bottom: `${insetPct}%`,
              backgroundColor: 'rgba(0,0,0,0.87)',
            }}
          />
        );
      })()}

      {traceNumbers && (
        <span
          data-trace-numbers
          className="absolute inset-0 m-auto h-fit text-center text-[10px] leading-tight break-words pointer-events-none z-30 p-0.5"
          style={{
            color: traceNumberColor ?? DEFAULT_TRACE_NUMBER_COLOR,
            textShadow: traceNumberColor ? undefined : DEFAULT_TRACE_NUMBER_SHADOW,
          }}
        >
          {traceNumbers}
        </span>
      )}

    </div>
  );
});

/** The 1-based index of every tap, per pad, as the classic trace log shows it. */
function traceNumbersByPad(sequence: { x: number; y: number }[]) {
  const orders = new Map<string, number[]>();
  sequence.forEach(({ x, y }, index) => {
    const key = `${x},${y}`;
    const order = orders.get(key);
    if (order) order.push(index + 1);
    else orders.set(key, [index + 1]);
  });
  return new Map(Array.from(orders, ([key, order]) => [key, order.join(' ')]));
}

export function PadGrid({
  buttonX,
  buttonY,
  padStates,
  squareButton,
  theme,
  traceLogSequence,
  traceLogStyle = 'numbers',
  slideMode = false,
  inputBlocked = false,
  onPadDown,
  onPadUp,
  onPointerEnd,
}: PadGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  // pointer id -> pad currently held ("x,y"), or null while the finger is down but over a gap
  // or the chain bar; it used to be dropped from the map there and the rest of the slide was dead.
  const pointerPadMap = useRef(new Map<number, string | null>());
  const [guideNowMs, setGuideNowMs] = useState(0);
  const [gridSize, setGridSize] = useState({ width: 0, height: 0 });

  const hasActiveGuideAnimation = useMemo(
    () => padStates.some((row) => row.some((pad) => pad.guide && (pad.guideTargetWallTimeMs ?? 0) > 0)),
    [padStates],
  );

  const getPadFromPoint = useCallback((clientX: number, clientY: number): [number, number] | null => {
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) return null;
    const padEl = el.closest('[data-pad]');
    if (!padEl) return null;
    const [x, y] = (padEl as HTMLElement).dataset.pad!.split(',').map(Number);
    return [x, y];
  }, []);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    const pointers = pointerPadMap.current;
    const input = (pointerId: number) => `pointer-${pointerId}`;
    const releasePointer = (pointerId: number, lifted = false) => {
      if (!pointers.has(pointerId)) return;
      const prevKey = pointers.get(pointerId);
      if (prevKey) {
        const [px, py] = prevKey.split(',').map(Number);
        onPadUp(px, py, input(pointerId));
      }
      pointers.delete(pointerId);
      onPointerEnd?.(input(pointerId), lifted);
    };

    const handlePointerDown = (e: PointerEvent) => {
      e.preventDefault();
      if (inputBlocked) return;
      try { grid.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      const pad = getPadFromPoint(e.clientX, e.clientY);
      pointers.set(e.pointerId, pad ? `${pad[0]},${pad[1]}` : null);
      if (pad) onPadDown(pad[0], pad[1], input(e.pointerId), e.pointerType);
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (!slideMode || !pointers.has(e.pointerId)) return;
      const pad = getPadFromPoint(e.clientX, e.clientY);
      const prevKey = pointers.get(e.pointerId) ?? null;
      const newKey = pad ? `${pad[0]},${pad[1]}` : null;
      if (prevKey === newKey) return;
      if (prevKey) {
        const [px, py] = prevKey.split(',').map(Number);
        onPadUp(px, py, input(e.pointerId));
      }
      pointers.set(e.pointerId, newKey);
      if (pad) onPadDown(pad[0], pad[1], input(e.pointerId), e.pointerType);
    };

    const handlePointerUp = (e: PointerEvent) => {
      releasePointer(e.pointerId, true);
      try { grid.releasePointerCapture(e.pointerId); } catch { /* */ }
    };

    // pointercancel, and a capture lost to the browser (gesture, re-parenting), both end the
    // press; otherwise the pad and an infinite-loop sample stayed on.
    const handlePointerCancel = (e: PointerEvent) => releasePointer(e.pointerId);
    const handleLostCapture = (e: PointerEvent) => releasePointer(e.pointerId);

    // A finger still down when the app goes to the background (notification shade, app switch,
    // another window) may never send its pointerup; release it as the keyboard path does.
    const releaseAllPointers = () => {
      for (const id of Array.from(pointers.keys())) releasePointer(id);
    };
    const handleVisibility = () => { if (document.hidden) releaseAllPointers(); };
    // A turned screen lays the pads out again under fingers that are still down. They are
    // released and, since they are no longer tracked, stay released until they lift.
    const orientation = typeof screen !== 'undefined' ? screen.orientation : undefined;

    const handleContextMenu = (e: Event) => e.preventDefault();

    grid.addEventListener('pointerdown', handlePointerDown);
    grid.addEventListener('pointermove', handlePointerMove);
    grid.addEventListener('pointerup', handlePointerUp);
    grid.addEventListener('pointercancel', handlePointerCancel);
    grid.addEventListener('lostpointercapture', handleLostCapture);
    grid.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('blur', releaseAllPointers);
    window.addEventListener('orientationchange', releaseAllPointers);
    orientation?.addEventListener('change', releaseAllPointers);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      // The grid unmounts on hideUI toggles, and a changed slide setting or a panel opened over the
      // pads starts over; pads still held here would never get their release.
      releaseAllPointers();
      grid.removeEventListener('pointerdown', handlePointerDown);
      grid.removeEventListener('pointermove', handlePointerMove);
      grid.removeEventListener('pointerup', handlePointerUp);
      grid.removeEventListener('pointercancel', handlePointerCancel);
      grid.removeEventListener('lostpointercapture', handleLostCapture);
      grid.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('blur', releaseAllPointers);
      window.removeEventListener('orientationchange', releaseAllPointers);
      orientation?.removeEventListener('change', releaseAllPointers);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [onPadDown, onPadUp, onPointerEnd, getPadFromPoint, slideMode, inputBlocked]);

  useEffect(() => {
    if (!hasActiveGuideAnimation) return;
    let frame = 0;
    const tick = () => {
      setGuideNowMs(performance.now());
      frame = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(frame);
  }, [hasActiveGuideAnimation]);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    const updateSize = () => {
      const rect = grid.getBoundingClientRect();
      setGridSize((prev) => (
        prev.width === rect.width && prev.height === rect.height
          ? prev
          : { width: rect.width, height: rect.height }
      ));
    };

    updateSize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
    observer?.observe(grid);
    window.addEventListener('resize', updateSize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, []);

  const padCellWidth = buttonY > 0 ? gridSize.width / buttonY : 0;
  const padCellHeight = buttonX > 0 ? gridSize.height / buttonX : 0;
  const padCellMin = Math.min(padCellWidth || 0, padCellHeight || 0);

  const traceNumbers = useMemo(
    () => (traceLogStyle === 'numbers' && traceLogSequence ? traceNumbersByPad(traceLogSequence) : null),
    [traceLogStyle, traceLogSequence],
  );
  // A skin's own trace colour is used as it is; without one the numbers get their own colour.
  const traceNumberColor = theme?.colors?.traceLog ?? null;

  const tracePoints = useMemo(() => {
    if (traceLogStyle !== 'lines' || !traceLogSequence || traceLogSequence.length === 0 || gridSize.width === 0 || gridSize.height === 0) return [];
    const cellW = gridSize.width / buttonY;
    const cellH = gridSize.height / buttonX;
    const maxOffset = Math.min(cellW, cellH) * 0.3;
    const padVisitTotal = new Map<string, number>();
    for (const p of traceLogSequence) {
      const key = `${p.x},${p.y}`;
      padVisitTotal.set(key, (padVisitTotal.get(key) ?? 0) + 1);
    }

    const visitIndex = new Map<string, number>();
    return traceLogSequence.map((p) => {
      const key = `${p.x},${p.y}`;
      const total = padVisitTotal.get(key) ?? 1;
      const idx = visitIndex.get(key) ?? 0;
      visitIndex.set(key, idx + 1);

      let ox = 0;
      let oy = 0;
      if (total > 1) {
        const t = total === 1 ? 0 : idx / (total - 1) - 0.5;
        ox = t * maxOffset;
        oy = t * maxOffset;
      }

      return {
        cx: p.y * cellW + cellW / 2 + ox,
        cy: p.x * cellH + cellH / 2 + oy,
      };
    });
  }, [traceLogStyle, traceLogSequence, gridSize, buttonX, buttonY]);

  const traceLinePath = useMemo(() => {
    if (tracePoints.length < 2) return '';
    return tracePoints
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.cx},${p.cy}`)
      .join(' ');
  }, [tracePoints]);

  return (
    <div className="relative w-full h-full">
      <div
        ref={gridRef}
        className="grid select-none touch-none w-full h-full"
        style={{
          gridTemplateColumns: `repeat(${buttonY}, 1fr)`,
          gridTemplateRows: `repeat(${buttonX}, 1fr)`,
          gap: '0px',
        }}
      >
      {Array.from({ length: buttonX }, (_, x) =>
        Array.from({ length: buttonY }, (_, y) => {
          const pad = padStates[x]?.[y];
          return (
            <PadCell
              key={`${x}-${y}`}
              x={x} y={y} buttonX={buttonX} buttonY={buttonY}
              squareButton={squareButton} theme={theme}
              bgColor={pad?.color || 'transparent'}
              isPressed={pad?.pressed || false}
              pressedIsWinning={pad?.pressedIsWinning || false}
              isGuide={pad?.guide || false}
              guideTargetWallTimeMs={pad?.guideTargetWallTimeMs ?? null}
              guideNowMs={pad?.guide ? guideNowMs : 0}
              traceNumbers={traceNumbers?.get(`${x},${y}`) ?? null}
              traceNumberColor={traceNumberColor}
            />
          );
        }),
      )}
      </div>
      {/* TraceLog: SVG overlay with lines and dots */}
      {tracePoints.length > 0 && (
        <svg
          className="absolute inset-0 w-full h-full pointer-events-none z-40"
          viewBox={`0 0 ${gridSize.width} ${gridSize.height}`}
          preserveAspectRatio="none"
        >
          {traceLinePath && (
            <path
              d={traceLinePath}
              fill="none"
              stroke={theme?.colors?.traceLog ?? '#ffffff'}
              strokeWidth={Math.max(1.5, padCellMin * 0.04)}
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity={0.85}
            />
          )}
          {tracePoints.map((p, i) => (
            <circle
              key={i}
              cx={p.cx}
              cy={p.cy}
              r={Math.max(2.5, padCellMin * 0.06)}
              fill={theme?.colors?.traceLog ?? '#ffffff'}
              opacity={0.95}
            />
          ))}
        </svg>
      )}
    </div>
  );
}
