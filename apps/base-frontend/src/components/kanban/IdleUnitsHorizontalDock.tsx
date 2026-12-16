import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  normalizePlateKey,
  type CatalogUnitItem,
} from '../../hooks/usePlaneacionKanban';
import type {
  CircuitoTimelineStep,
  IdleDockItem,
  IdleHierarchyTier,
  ProcesoNota,
} from '../../types/planeacion';
import { useDragAutoScroll, useIsCardDragging } from '../../hooks/useDragAutoScroll';
import { IdleHorizontalCard } from './IdleHorizontalCard';
import {
  IDLE_DOCK_STATE_SPEC,
  IDLE_SMOOTH_EASE,
  resolveIdleDockState,
} from './idleDockStates';
import type { OriginRect } from './NewIngresoModal';

export interface IdleCounts {
  SIN_ASIGNACION: number;
  TERMINADO: number;
  ESPERANDO_BOX: number;
  PREASIGNADO: number;
  total: number;
}

export interface IdleDockHandle {
  scrollToStart: () => void;
  focusTier: (tier: IdleHierarchyTier) => void;
  getSlotRectForUnit: (unit: CatalogUnitItem) => OriginRect | null;
}

interface IdleUnitsHorizontalDockProps {
  items: IdleDockItem[];
  counts: IdleCounts;
  circuitosTimelines?: Record<string, CircuitoTimelineStep[]>;
  onReorderTimeline?: (circuitoId: string, orderedPreasignadoIds: string[]) => void;
  flyingUnit: CatalogUnitItem | null;
  justLandedUnitKey: string | null;
  onNoteAdded?: (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => void;
  onUpdateCircuitoNumeros?: (
    circuitoId: string,
    patch: { tractorN?: string | null; semiN?: string | null }
  ) => Promise<void> | void;
}

const EMPTY_IDLES_LABEL =
  'No hay unidades esperando asignación · Sumá una desde "+ Ingresar Unidad"';

export function buildUnitFlightSignature(unit: {
  unidad_id?: string | null;
  tractor_id?: string | null;
  semi_id?: string | null;
  tractor_plate?: string | null;
  semi_plate?: string | null;
}): string {
  const tr = normalizePlateKey(unit.tractor_plate);
  const sm = normalizePlateKey(unit.semi_plate);
  return `${unit.unidad_id || ''}|${unit.tractor_id || ''}|${unit.semi_id || ''}|${tr}|${sm}`;
}

function itemMatchesUnit(item: IdleDockItem, unit: CatalogUnitItem): boolean {
  if (unit.unidad_id && item.unidad_id === unit.unidad_id) return true;
  if (unit.tractor_id && item.tractor_id === unit.tractor_id) return true;
  if (unit.semi_id && item.semi_id === unit.semi_id) return true;
  const uTr = normalizePlateKey(unit.tractor_plate);
  const uSm = normalizePlateKey(unit.semi_plate);
  const iTr = normalizePlateKey(item.tractor_plate);
  const iSm = normalizePlateKey(item.semi_plate);
  if (uTr && iTr && uTr === iTr) return true;
  if (uSm && iSm && uSm === iSm) return true;
  return false;
}

export const IdleUnitsHorizontalDock = forwardRef<IdleDockHandle, IdleUnitsHorizontalDockProps>(
  (
    {
      items,
      counts: _counts,
      circuitosTimelines,
      onReorderTimeline,
      flyingUnit,
      justLandedUnitKey,
      onNoteAdded,
      onUpdateCircuitoNumeros,
    },
    ref
  ) => {
    const [isHovered, setIsHovered] = useState(false);
    const [isDraggingCard, setIsDraggingCard] = useState(false);
    const [pinnedKeys, setPinnedKeys] = useState<Record<string, boolean>>({});
    const [editingBadgeKeys, setEditingBadgeKeys] = useState<Record<string, boolean>>({});

    const { setRef: setScrollContainerRef, nodeRef: scrollContainerRef } =
      useDragAutoScroll<HTMLDivElement>({
        horizontal: true,
        edgeRatio: 1.5 / 9,
        minEdgePx: 120,
        edgePx: 240,
        maxSpeedPxPerSec: 620,
        leftAllowancePx: 28,
        rightAllowancePx: 28,
      });
    const isGlobalCardDragging = useIsCardDragging();
    const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cardElsRef = useRef<Map<string, HTMLElement>>(new Map());

    // Cards sin siguiente asignación: SIN_ASIGNACION + TERMINADO sin hold pendiente
    const dockItems = useMemo(
      () =>
        items.filter(
          (item) => item.tier === 'SIN_ASIGNACION' || item.tier === 'TERMINADO'
        ),
      [items]
    );
    const sinAsignarCount = useMemo(
      () => dockItems.filter((item) => item.tier === 'SIN_ASIGNACION').length,
      [dockItems]
    );
    const finalizoCount = dockItems.length - sinAsignarCount;

    useEffect(() => {
      if (!isGlobalCardDragging) {
        setIsDraggingCard(false);
      }
    }, [isGlobalCardDragging]);

    useEffect(() => {
      return () => {
        if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      };
    }, []);

    const hasPinned = Object.keys(pinnedKeys).length > 0;
    const hasEditingBadge = Object.keys(editingBadgeKeys).length > 0;
    const dockState = resolveIdleDockState({
      isHovered: isHovered || hasEditingBadge,
      hasPinned,
      isDraggingCard,
    });
    const dockSpec = IDLE_DOCK_STATE_SPEC[dockState];

    const handleMouseEnter = useCallback(() => {
      if (leaveTimerRef.current) {
        clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
      setIsHovered(true);
    }, []);

    const handleMouseLeave = useCallback(() => {
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = setTimeout(() => {
        setIsHovered(false);
      }, 150);
    }, []);

    const handlePinChange = useCallback((cardKey: string, isPinned: boolean) => {
      setPinnedKeys((prev) => {
        const current = Boolean(prev[cardKey]);
        if (current === isPinned) return prev;
        const next = { ...prev };
        if (isPinned) next[cardKey] = true;
        else delete next[cardKey];
        return next;
      });
    }, []);

    const handleBadgeEditStateChange = useCallback((cardKey: string, isEditing: boolean) => {
      setEditingBadgeKeys((prev) => {
        const current = Boolean(prev[cardKey]);
        if (current === isEditing) return prev;
        const next = { ...prev };
        if (isEditing) next[cardKey] = true;
        else delete next[cardKey];
        return next;
      });
    }, []);

    const registerCardRef = useCallback((item: IdleDockItem, el: HTMLElement | null) => {
      const sig = buildUnitFlightSignature(item);
      if (el) {
        cardElsRef.current.set(item.key, el);
        cardElsRef.current.set(sig, el);
      } else {
        cardElsRef.current.delete(item.key);
        if (cardElsRef.current.get(sig) === el) {
          cardElsRef.current.delete(sig);
        }
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        scrollToStart: () => {
          if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollLeft = 0;
          }
        },
        focusTier: (_tier: IdleHierarchyTier) => {
          if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollLeft = 0;
          }
        },
        getSlotRectForUnit: (unit: CatalogUnitItem): OriginRect | null => {
          const sig = buildUnitFlightSignature(unit);
          let el = cardElsRef.current.get(sig) || null;
          if (!el) {
            const matchedItem = dockItems.find((it) => itemMatchesUnit(it, unit));
            if (matchedItem) {
              el = cardElsRef.current.get(matchedItem.key) || null;
            }
          }
          if (!el) return null;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return null;
          return {
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
          };
        },
      }),
      [dockItems, scrollContainerRef]
    );

    const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current;
      if (!el) return;
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
      }
    };

    // shortcut: alto del dock zoom-out (187px con cards, 143px vacío); si cambia IDLE_CARD_STATE_SPEC, ajustar
    return (
      <div className={`relative w-full shrink-0 ${dockItems.length === 0 ? 'h-[143px]' : 'h-[187px]'}`}>
      <section
        aria-label="Contenedor horizontal de unidades sin siguiente asignación"
        data-dock-state={dockState}
        data-active-tier="IDLE"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className={`absolute inset-x-0 bottom-0 z-30 w-full rounded-xl border transition-[border-color,background-color,box-shadow] ${IDLE_SMOOTH_EASE} flex flex-col overflow-hidden ${dockSpec.heightClass} ${dockSpec.surfaceClass}`}
      >
        {/* Panel de Patentes sin siguiente asignación */}
        <div
          ref={setScrollContainerRef}
          aria-label="Unidades sin siguiente asignación"
          onWheel={handleWheel}
          className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden no-scrollbar"
        >
          <div
            className={`min-w-full w-max px-3 py-2 flex flex-row gap-2.5 ${
              dockItems.length === 0 ? 'min-h-[84px] items-center justify-center' : 'items-start'
            }`}
          >
            {dockItems.length === 0 ? (
              <div className="flex items-center justify-center text-xs font-mono text-slate-600 select-none">
                <span>{EMPTY_IDLES_LABEL}</span>
              </div>
            ) : (
              dockItems.map((item) => {
                const isHiddenForFlight = Boolean(flyingUnit && itemMatchesUnit(item, flyingUnit));
                const isJustLanded =
                  Boolean(justLandedUnitKey) &&
                  buildUnitFlightSignature(item) === justLandedUnitKey;

                const circId =
                  item.circuito_id || (item.tier === 'SIN_ASIGNACION' ? item.targetId : undefined);
                const timelineSteps = circId ? circuitosTimelines?.[circId] : undefined;

                return (
                  <IdleHorizontalCard
                    key={item.key}
                    item={item}
                    dockState={dockState}
                    timelineSteps={timelineSteps}
                    onReorderTimeline={onReorderTimeline}
                    isHiddenForFlight={isHiddenForFlight}
                    isJustLanded={isJustLanded}
                    registerCardRef={registerCardRef}
                    onPinChange={handlePinChange}
                    onNoteAdded={onNoteAdded}
                    onDragStateChange={setIsDraggingCard}
                    onUpdateCircuitoNumeros={onUpdateCircuitoNumeros}
                    onBadgeEditStateChange={handleBadgeEditStateChange}
                  />
                );
              })
            )}
          </div>
        </div>

        {/* Footer del dock: indicadores Sin asignar y Finalizó */}
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setIsHovered((prev) => !prev);
            }
          }}
          className="h-10 px-3 flex items-center justify-between gap-2 border-t border-slate-300 shrink-0 select-none"
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0 bg-emerald-700"
                aria-hidden="true"
              />
              <span className="text-xs font-mono font-semibold text-[#0F172A] tracking-wide uppercase truncate">
                Sin asignar
              </span>
              <span className="font-numeric text-xs font-bold tabular-nums text-emerald-900">
                ({sinAsignarCount})
              </span>
            </div>

            <span className="h-3.5 w-px bg-slate-300 shrink-0 mx-1" aria-hidden="true" />

            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0 bg-slate-600"
                aria-hidden="true"
              />
              <span className="text-xs font-mono font-semibold text-[#0F172A] tracking-wide uppercase truncate">
                Finalizó
              </span>
              <span className="font-numeric text-xs font-bold tabular-nums text-slate-800">
                ({finalizoCount})
              </span>
            </div>
          </div>

          <span
            className="font-numeric tabular-nums text-xs font-bold px-2.5 py-0.5 rounded-full bg-white border border-slate-400 text-[#0F172A] shrink-0"
            title="Total de unidades sin siguiente asignación"
          >
            {dockItems.length}
          </span>
        </div>
      </section>
      </div>
    );
  }
);

IdleUnitsHorizontalDock.displayName = 'IdleUnitsHorizontalDock';
