import React, { useEffect, useRef } from 'react';
import { useDragAutoScroll, useIsCardDragging } from '../../hooks/useDragAutoScroll';

interface AutoScrollColumnProps {
  children: React.ReactNode;
  itemsCount: number;
  isHovered: boolean;
  isPaused?: boolean;
  autoScrollTv?: boolean;
  className?: string;
  ariaLabel?: string;
}

export const AutoScrollColumn: React.FC<AutoScrollColumnProps> = ({
  children,
  itemsCount,
  isHovered,
  isPaused = false,
  autoScrollTv = false,
  className = '',
  ariaLabel,
}) => {
  const { setRef, nodeRef: containerRef } = useDragAutoScroll<HTMLDivElement>({
    vertical: true,
    edgePx: 110,
    maxSpeedPxPerSec: 560,
    topAllowancePx: 46,
    bottomAllowancePx: 18,
  });
  const isCardDragging = useIsCardDragging();
  const directionRef = useRef<1 | -1>(1);
  const pauseUntilRef = useRef<number>(0);

  useEffect(() => {
    // Apagado por defecto en PCs de oficina: 0 rAF loops en reposo (sin layout thrashing).
    if (!autoScrollTv || isHovered || isPaused || isCardDragging) return;
    const el = containerRef.current;
    if (!el) return;

    let maxScroll = el.scrollHeight - el.clientHeight;
    const ro = new ResizeObserver(() => {
      maxScroll = el.scrollHeight - el.clientHeight;
    });
    ro.observe(el);

    if (maxScroll <= 4) {
      return () => ro.disconnect();
    }

    let rafId: number;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(now - lastTime, 64);
      lastTime = now;

      if (maxScroll > 4 && now > pauseUntilRef.current) {
        const delta = (dt / 1000) * 18 * directionRef.current;
        el.scrollTop += delta;

        if (el.scrollTop >= maxScroll - 1 && directionRef.current === 1) {
          directionRef.current = -1;
          pauseUntilRef.current = now + 1800;
        } else if (el.scrollTop <= 1 && directionRef.current === -1) {
          directionRef.current = 1;
          pauseUntilRef.current = now + 1800;
        }
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [autoScrollTv, isHovered, isPaused, isCardDragging, itemsCount, containerRef]);

  return (
    <div
      ref={setRef}
      aria-label={ariaLabel}
      className={`flex-1 min-h-0 overflow-y-auto no-scrollbar ${className}`}
    >
      {children}
    </div>
  );
};
