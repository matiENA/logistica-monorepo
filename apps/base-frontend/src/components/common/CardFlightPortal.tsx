import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UnitLicensePlate } from './UnitLicensePlate';
import { computeFlightDelta, type FlightDelta, type FlightRect } from '../../utils/flightGeometry';

export interface CardFlightPortalProps {
  tractorPlate?: string | null;
  semiPlate?: string | null;
  tractorN?: string | null;
  semiN?: string | null;
  fallbackLabel?: string;
  originRect: FlightRect;
  getTargetRect: () => FlightRect | null;
  theme?: 'light' | 'dark';
  mode?: 'craft-and-fly' | 'direct-fly';
  cardWidth?: number;
  cardHeight?: number;
  accent?: 'emerald' | 'amber' | 'blue' | 'rose';
  onComplete: () => void;
}

const ACCENT_SURFACE: Record<
  'light' | 'dark',
  Record<'emerald' | 'amber' | 'blue' | 'rose', { craft: string; fly: string }>
> = {
  light: {
    emerald: {
      craft: 'bg-white border border-zinc-300 shadow-xl ring-2 ring-emerald-600/45',
      fly: 'bg-white border border-zinc-300 shadow-md ring-1 ring-emerald-600/25',
    },
    amber: {
      craft: 'bg-[#FFFBEB] border border-amber-400 shadow-xl ring-2 ring-amber-500/45',
      fly: 'bg-[#FFFBEB] border border-amber-400/90 shadow-md ring-1 ring-amber-500/25',
    },
    blue: {
      craft: 'bg-[#EFF6FF] border border-blue-400 shadow-xl ring-2 ring-blue-500/45',
      fly: 'bg-[#EFF6FF] border border-blue-400/90 shadow-md ring-1 ring-blue-500/25',
    },
    rose: {
      craft: 'bg-white border border-rose-400 shadow-xl ring-2 ring-rose-500/45',
      fly: 'bg-white border border-rose-300 shadow-md ring-1 ring-rose-500/25',
    },
  },
  dark: {
    emerald: {
      craft: 'bg-[#0E131E] border border-emerald-400/70 shadow-2xl ring-2 ring-emerald-400/45',
      fly: 'bg-[#0E131E] border border-emerald-400/50 shadow-lg ring-1 ring-emerald-400/25',
    },
    amber: {
      craft: 'bg-[#0E131E] border border-amber-400/70 shadow-2xl ring-2 ring-amber-400/45',
      fly: 'bg-[#0E131E] border border-amber-400/50 shadow-lg ring-1 ring-amber-400/25',
    },
    blue: {
      craft: 'bg-[#0E131E] border border-blue-400/70 shadow-2xl ring-2 ring-blue-400/45',
      fly: 'bg-[#0E131E] border border-blue-400/50 shadow-lg ring-1 ring-blue-400/25',
    },
    rose: {
      craft: 'bg-[#0E131E] border border-rose-400/70 shadow-2xl ring-2 ring-rose-400/45',
      fly: 'bg-[#0E131E] border border-rose-400/50 shadow-lg ring-1 ring-rose-400/25',
    },
  },
};

/**
 * Portal GPU de vuelo espacial para cards (100% `translate3d`/`scale`, 0 dependencias).
 * Soporta modo `craft-and-fly` (Ingresar Unidad) y `direct-fly` (Drops y Confirmaciones
 * en /coordinacion y /taller) con degradación automática para `prefers-reduced-motion`.
 */
export const CardFlightPortal: React.FC<CardFlightPortalProps> = ({
  tractorPlate = null,
  semiPlate = null,
  tractorN = null,
  semiN = null,
  fallbackLabel = 'Unidad',
  originRect,
  getTargetRect,
  theme = 'light',
  mode = 'direct-fly',
  cardWidth = 128,
  cardHeight = 76,
  accent = 'emerald',
  onComplete,
}) => {
  const [phase, setPhase] = useState<'initial' | 'crafting' | 'flying'>(
    mode === 'craft-and-fly' ? 'initial' : 'crafting'
  );
  const [flightDelta, setFlightDelta] = useState<FlightDelta>({ dx: 0, dy: 0, sx: 1, sy: 1 });

  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const getTargetRectRef = useRef(getTargetRect);
  getTargetRectRef.current = getTargetRect;
  const completedRef = useRef(false);

  const finishOnce = () => {
    if (completedRef.current) return;
    completedRef.current = true;
    onCompleteRef.current();
  };

  const startLeft = originRect.left + (originRect.width - cardWidth) / 2;
  const startTop = originRect.top + (originRect.height - cardHeight) / 2;

  useLayoutEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      const t = window.setTimeout(finishOnce, 16);
      return () => window.clearTimeout(t);
    }

    let raf1 = 0;
    let raf2 = 0;
    let craftTimer: ReturnType<typeof setTimeout> | null = null;
    let doneTimer: ReturnType<typeof setTimeout> | null = null;

    if (mode === 'craft-and-fly') {
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setPhase('crafting');
        });
      });

      craftTimer = setTimeout(() => {
        const target = getTargetRectRef.current();
        setFlightDelta(computeFlightDelta(startLeft, startTop, cardWidth, cardHeight, target));
        setPhase('flying');
        doneTimer = setTimeout(finishOnce, 410);
      }, 220);
    } else {
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          const target = getTargetRectRef.current();
          if (!target) {
            finishOnce();
            return;
          }
          setFlightDelta(computeFlightDelta(startLeft, startTop, cardWidth, cardHeight, target));
          setPhase('flying');
          doneTimer = setTimeout(finishOnce, 350);
        });
      });
    }

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      if (craftTimer) clearTimeout(craftTimer);
      if (doneTimer) clearTimeout(doneTimer);
    };
  }, [startLeft, startTop, cardWidth, cardHeight, mode]);

  useEffect(() => {
    const safety = window.setTimeout(finishOnce, 1100);
    return () => window.clearTimeout(safety);
  }, []);

  const transformStyle =
    phase === 'initial'
      ? 'translate3d(0px, 0px, 0) scale(0.94)'
      : phase === 'crafting'
      ? mode === 'craft-and-fly'
        ? 'translate3d(0px, 0px, 0) scale(1.08)'
        : 'translate3d(0px, 0px, 0) scale(1.03)'
      : `translate3d(${flightDelta.dx}px, ${flightDelta.dy}px, 0) scale(${flightDelta.sx}, ${flightDelta.sy})`;

  const transitionStyle =
    phase === 'crafting'
      ? 'transform 210ms cubic-bezier(0.22, 1.28, 0.36, 1), background-color 180ms ease, border-color 180ms ease, box-shadow 180ms ease'
      : phase === 'flying'
      ? `transform ${mode === 'craft-and-fly' ? '400ms' : '340ms'} cubic-bezier(0.22, 1, 0.36, 1), box-shadow 300ms ease, border-color 300ms ease`
      : 'none';

  const surfaceTone = ACCENT_SURFACE[theme][accent];
  const hasTractor = Boolean(tractorPlate?.trim());
  const hasSemi = Boolean(semiPlate?.trim());

  return createPortal(
    <div
      aria-hidden="true"
      style={{
        position: 'fixed',
        left: `${startLeft}px`,
        top: `${startTop}px`,
        width: `${cardWidth}px`,
        height: `${cardHeight}px`,
        zIndex: 80,
        pointerEvents: 'none',
        transformOrigin: 'top left',
        transform: transformStyle,
        transition: transitionStyle,
        willChange: 'transform',
      }}
      className={`rounded-xl px-2 py-1.5 flex flex-col items-center justify-center gap-1 select-none ${
        phase === 'initial'
          ? 'bg-transparent border border-transparent shadow-none'
          : phase === 'crafting'
          ? surfaceTone.craft
          : surfaceTone.fly
      }`}
    >
      {hasTractor && (
        <UnitLicensePlate
          plate={tractorPlate!}
          label="Tractor"
          size="sm"
          numberValue={tractorN}
        />
      )}
      {hasSemi && (
        <UnitLicensePlate
          plate={semiPlate!}
          label="Semi"
          size="sm"
          numberValue={semiN}
        />
      )}
      {!hasTractor && !hasSemi && (
        <span
          className={`font-mono text-xs font-extrabold truncate ${
            theme === 'dark' ? 'text-white' : 'text-zinc-900'
          }`}
        >
          {fallbackLabel}
        </span>
      )}
    </div>,
    document.body
  );
};
