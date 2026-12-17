import { useCallback, useLayoutEffect, useState } from 'react';
import type React from 'react';

export interface HorizontalDockOverlayAnchor {
  left: number;
  bottom: number;
  clipPath?: string;
  isHorizontallyVisible: boolean;
}

const SAME_EPSILON_PX = 0.5;

function findDockScroller(slotEl: HTMLElement): HTMLElement | null {
  return slotEl.closest('.overflow-x-auto') as HTMLElement | null;
}

function findDockTrack(slotEl: HTMLElement, scrollerEl: HTMLElement | null): HTMLElement | null {
  const marked = slotEl.closest('[data-dock-track="true"]') as HTMLElement | null;
  if (marked) return marked;
  if (scrollerEl && scrollerEl.firstElementChild instanceof HTMLElement) {
    return scrollerEl.firstElementChild;
  }
  return slotEl.parentElement;
}

/**
 * Sincroniza un portal flotante (`position: fixed`) con su slot horizontal en flujo dentro de un dock
 * scrollable (`overflow-x-auto`):
 * - Sigue en tiempo real cambios de `left`/`bottom` cuando cards vecinas se expanden o colapsan
 *   (hover/pin en cualquier estado), evitando solapamiento horizontal.
 * - Recorta únicamente los bordes izquierdo/derecho del contenedor scrollable del dock, dejando libre
 *   el despliegue vertical hacia arriba (0 CLS).
 */
export function useHorizontalDockOverlayAnchor(
  slotRef: React.RefObject<HTMLElement | null>,
  isActive: boolean,
  layoutDepsKey?: string | number | boolean
) {
  const [anchor, setAnchor] = useState<HorizontalDockOverlayAnchor | null>(null);

  const measure = useCallback(() => {
    const slotEl = slotRef.current;
    if (!slotEl) return;

    const r = slotEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;

    const scrollerEl = findDockScroller(slotEl);
    const scrollerRect = scrollerEl?.getBoundingClientRect() ?? null;

    const left = r.left;
    const bottom = Math.max(8, window.innerHeight - r.bottom);
    const leftClip = scrollerRect ? Math.max(0, Math.ceil(scrollerRect.left - r.left)) : 0;
    const rightClip = scrollerRect ? Math.max(0, Math.ceil(r.right - scrollerRect.right)) : 0;
    const isHorizontallyVisible =
      !scrollerRect || (r.right > scrollerRect.left + 4 && r.left < scrollerRect.right - 4);
    const clipPath =
      leftClip > 0 || rightClip > 0
        ? `inset(-2000px ${rightClip}px -40px ${leftClip}px)`
        : undefined;

    setAnchor((prev) => {
      if (
        prev &&
        Math.abs(prev.left - left) < SAME_EPSILON_PX &&
        Math.abs(prev.bottom - bottom) < SAME_EPSILON_PX &&
        prev.clipPath === clipPath &&
        prev.isHorizontallyVisible === isHorizontallyVisible
      ) {
        return prev;
      }
      return { left, bottom, clipPath, isHorizontallyVisible };
    });
  }, [slotRef]);

  const scrollSlotIntoViewNearest = useCallback(() => {
    requestAnimationFrame(() => {
      const slotEl = slotRef.current;
      if (!slotEl) return;
      const scrollerEl = findDockScroller(slotEl);
      if (!scrollerEl) return;
      const r = slotEl.getBoundingClientRect();
      const scrollerRect = scrollerEl.getBoundingClientRect();
      const pad = 8;
      if (r.right > scrollerRect.right - pad) {
        scrollerEl.scrollBy({
          left: r.right - (scrollerRect.right - pad),
          behavior: 'smooth',
        });
      } else if (r.left < scrollerRect.left + pad) {
        scrollerEl.scrollBy({
          left: r.left - (scrollerRect.left + pad),
          behavior: 'smooth',
        });
      }
    });
  }, [slotRef]);

  useLayoutEffect(() => {
    if (!isActive) return;

    measure();

    const slotEl = slotRef.current;
    if (!slotEl) return;

    const scrollerEl = findDockScroller(slotEl);
    const trackEl = findDockTrack(slotEl, scrollerEl);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        measure();
      });
      ro.observe(slotEl);
      if (scrollerEl) ro.observe(scrollerEl);
      if (trackEl) {
        ro.observe(trackEl);
        // Observar cards hermanas cubre el caso donde una card izquierda colapsa y otra derecha se expande
        // simultáneamente con delta neto 0 en el ancho total del track.
        trackEl.querySelectorAll<HTMLElement>('[data-drag-card="true"]').forEach((cardEl) => {
          ro?.observe(cardEl);
        });
      }
    }

    const handleViewportChange = () => measure();
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);

    return () => {
      ro?.disconnect();
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [isActive, layoutDepsKey, measure, slotRef]);

  return {
    anchor,
    syncNow: measure,
    scrollSlotIntoViewNearest,
  };
}
