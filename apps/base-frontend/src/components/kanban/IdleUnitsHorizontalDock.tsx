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
  IDLE_TAB_AUTO_CYCLE_MS,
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

type IdleDockTabKey = 'SIN_ASIGNACION' | 'TERMINADO' | 'EN_ESPERA';

function mapTierToDockTab(tier: IdleHierarchyTier): IdleDockTabKey {
  if (tier === 'SIN_ASIGNACION') return 'SIN_ASIGNACION';
  if (tier === 'TERMINADO') return 'TERMINADO';
  return 'EN_ESPERA';
}

interface IdleTabSpec {
  tabKey: IdleDockTabKey;
  label: string;
  emptyLabel: string;
  dotClass: string;
  activeSurfaceClass: string;
  activeCountClass: string;
  activeBarClass: string;
}

const IDLE_TAB_SPECS: readonly IdleTabSpec[] = [
  {
    tabKey: 'SIN_ASIGNACION',
    label: 'Sin asignar',
    emptyLabel: 'Sin unidades sin asignar · Ingresá patentes desde + Ingresar Unidad',
    dotClass: 'bg-emerald-700',
    activeSurfaceClass: 'bg-emerald-50 border-emerald-700/90 text-emerald-950 shadow-2xs',
    activeCountClass: 'text-emerald-900',
    activeBarClass: 'bg-emerald-700',
  },
  {
    tabKey: 'TERMINADO',
    label: 'Finalizó',
    emptyLabel: 'Sin unidades finalizadas en el circuito',
    dotClass: 'bg-zinc-700',
    activeSurfaceClass: 'bg-white border-zinc-800 text-zinc-950 shadow-2xs',
    activeCountClass: 'text-zinc-950',
    activeBarClass: 'bg-zinc-800',
  },
  {
    tabKey: 'EN_ESPERA',
    label: 'En espera',
    emptyLabel: 'Sin unidades reservadas ni preasignadas en espera',
    dotClass: 'bg-blue-700',
    activeSurfaceClass: 'bg-blue-50 border-blue-700/90 text-blue-950 shadow-2xs',
    activeCountClass: 'text-blue-900',
    activeBarClass: 'bg-blue-700',
  },
];

const TAB_ORDER: readonly IdleDockTabKey[] = IDLE_TAB_SPECS.map((t) => t.tabKey);

const TAB_SPEC_BY_KEY: Record<IdleDockTabKey, IdleTabSpec> = {
  SIN_ASIGNACION: IDLE_TAB_SPECS[0],
  TERMINADO: IDLE_TAB_SPECS[1],
  EN_ESPERA: IDLE_TAB_SPECS[2],
};

interface IdleTabState {
  tabKey: IdleDockTabKey;
  direction: 'next' | 'prev';
  seq: number;
}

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
      counts,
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
    const tabCounts = useMemo<Record<IdleDockTabKey, number>>(
      () => ({
        SIN_ASIGNACION: counts.SIN_ASIGNACION,
        TERMINADO: counts.TERMINADO,
        EN_ESPERA: counts.ESPERANDO_BOX + counts.PREASIGNADO,
      }),
      [counts.SIN_ASIGNACION, counts.TERMINADO, counts.ESPERANDO_BOX, counts.PREASIGNADO]
    );

    const [tabState, setTabState] = useState<IdleTabState>(() => ({
      tabKey:
        TAB_ORDER.find((t) =>
          t === 'EN_ESPERA'
            ? counts.ESPERANDO_BOX + counts.PREASIGNADO > 0
            : counts[t] > 0
        ) ?? 'SIN_ASIGNACION',
      direction: 'next',
      seq: 0,
    }));

    const activeTab = tabState.tabKey;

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
    const cardElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
    const tabRefs = useRef<Partial<Record<IdleDockTabKey, HTMLButtonElement | null>>>({});
    const activeTabRef = useRef<IdleDockTabKey>(activeTab);
    activeTabRef.current = activeTab;

    // C0 in-memory grouping por tab (EN_ESPERA ordena primero ESPERANDO_BOX y luego PREASIGNADO)
    const itemsByTab = useMemo<Record<IdleDockTabKey, IdleDockItem[]>>(() => {
      const grouped: Record<IdleDockTabKey, IdleDockItem[]> = {
        SIN_ASIGNACION: [],
        TERMINADO: [],
        EN_ESPERA: [],
      };
      const reservadoItems: IdleDockItem[] = [];
      const preasignadoItems: IdleDockItem[] = [];
      for (const item of items) {
        if (item.tier === 'SIN_ASIGNACION') {
          grouped.SIN_ASIGNACION.push(item);
        } else if (item.tier === 'TERMINADO') {
          grouped.TERMINADO.push(item);
        } else if (item.tier === 'ESPERANDO_BOX') {
          reservadoItems.push(item);
        } else {
          preasignadoItems.push(item);
        }
      }
      grouped.EN_ESPERA = [...reservadoItems, ...preasignadoItems];
      return grouped;
    }, [items]);

    const nonEmptyTabs = useMemo<IdleDockTabKey[]>(
      () => TAB_ORDER.filter((t) => itemsByTab[t].length > 0),
      [itemsByTab]
    );

    const selectTab = useCallback(
      (nextTab: IdleDockTabKey, explicitDirection?: 'next' | 'prev') => {
        if (activeTabRef.current !== nextTab) {
          setPinnedKeys((prev) => (Object.keys(prev).length > 0 ? {} : prev));
        }
        setTabState((prev) => {
          if (prev.tabKey === nextTab) return prev;
          const direction =
            explicitDirection ??
            (TAB_ORDER.indexOf(nextTab) >= TAB_ORDER.indexOf(prev.tabKey) ? 'next' : 'prev');
          return {
            tabKey: nextTab,
            direction,
            seq: prev.seq + 1,
          };
        });
      },
      []
    );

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

    // Al iniciar un vuelo de alta, enfocar inmediatamente Sin asignar para aterrizar la card
    useEffect(() => {
      if (flyingUnit) {
        selectTab('SIN_ASIGNACION');
      }
    }, [flyingUnit, selectTab]);

    // Reiniciar scroll horizontal al cambiar de tab
    useEffect(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollLeft = 0;
      }
    }, [activeTab, scrollContainerRef]);

    const hasPinned = Object.keys(pinnedKeys).length > 0;
    const hasEditingBadge = Object.keys(editingBadgeKeys).length > 0;
    const dockState = resolveIdleDockState({
      isHovered: isHovered || hasEditingBadge,
      hasPinned,
      isDraggingCard,
    });
    const dockSpec = IDLE_DOCK_STATE_SPEC[dockState];

    // Recuperación automática en reposo si la tab activa queda vacía y existen otras con unidades
    useEffect(() => {
      if (
        dockState === 'zoom-out' &&
        !flyingUnit &&
        itemsByTab[activeTab].length === 0 &&
        nonEmptyTabs.length > 0
      ) {
        selectTab(nonEmptyTabs[0]);
      }
    }, [dockState, flyingUnit, itemsByTab, activeTab, nonEmptyTabs, selectTab]);

    // Rotación automática solo en reposo (zoom-out), con >1 sección con unidades y sin reduced-motion
    useEffect(() => {
      if (dockState !== 'zoom-out' || flyingUnit || nonEmptyTabs.length <= 1) {
        return;
      }
      if (
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        return;
      }

      const timer = setInterval(() => {
        setTabState((prev) => {
          const currentIdx = nonEmptyTabs.indexOf(prev.tabKey);
          const nextIdx = currentIdx === -1 ? 0 : (currentIdx + 1) % nonEmptyTabs.length;
          const nextTab = nonEmptyTabs[nextIdx];
          if (nextTab === prev.tabKey) return prev;
          return {
            tabKey: nextTab,
            direction: 'next',
            seq: prev.seq + 1,
          };
        });
      }, IDLE_TAB_AUTO_CYCLE_MS);

      return () => clearInterval(timer);
    }, [dockState, flyingUnit, nonEmptyTabs]);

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

    const registerCardRef = useCallback((item: IdleDockItem, el: HTMLDivElement | null) => {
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
        focusTier: (tier: IdleHierarchyTier) => {
          selectTab(mapTierToDockTab(tier));
          if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollLeft = 0;
          }
        },
        getSlotRectForUnit: (unit: CatalogUnitItem): OriginRect | null => {
          const sig = buildUnitFlightSignature(unit);
          let el = cardElsRef.current.get(sig) || null;
          if (!el) {
            const matchedItem = items.find((it) => itemMatchesUnit(it, unit));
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
      [items, scrollContainerRef, selectTab]
    );

    const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current;
      if (!el) return;
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
      }
    };

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
      let targetIdx: number | null = null;
      let explicitDir: 'next' | 'prev' | undefined;

      if (e.key === 'ArrowRight') {
        targetIdx = (currentIdx + 1) % TAB_ORDER.length;
        explicitDir = 'next';
      } else if (e.key === 'ArrowLeft') {
        targetIdx = (currentIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
        explicitDir = 'prev';
      } else if (e.key === 'Home') {
        targetIdx = 0;
      } else if (e.key === 'End') {
        targetIdx = TAB_ORDER.length - 1;
      }

      if (targetIdx === null) return;
      e.preventDefault();
      const targetTab = TAB_ORDER[targetIdx];
      selectTab(targetTab, explicitDir);
      tabRefs.current[targetTab]?.focus();
    };

    const activeItems = itemsByTab[activeTab];
    const activeSpec = TAB_SPEC_BY_KEY[activeTab];
    const panelAnimClass =
      !flyingUnit && tabState.seq > 0
        ? tabState.direction === 'next'
          ? 'animate-idle-tab-next'
          : 'animate-idle-tab-prev'
        : '';

    return (
      <section
        aria-label="Contenedor horizontal de unidades idle"
        data-dock-state={dockState}
        data-active-tier={activeTab}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className={`w-full shrink-0 rounded-2xl ui-stroke-dashed transition-[height,border-color,background-color] ${IDLE_SMOOTH_EASE} will-change-[height] flex flex-col overflow-hidden ${dockSpec.heightClass} ${dockSpec.surfaceClass}`}
      >
        {/* Panel de Patentes de la sección activa */}
        <div
          ref={setScrollContainerRef}
          role="tabpanel"
          id={`idle-tabpanel-${activeTab}`}
          aria-labelledby={`idle-tab-${activeTab}`}
          onWheel={handleWheel}
          className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden no-scrollbar"
        >
          <div
            key={`${activeTab}-${tabState.seq}`}
            className={`min-w-full w-max px-3 py-2 flex flex-row gap-2.5 ${
              activeItems.length === 0 ? 'min-h-[84px] items-center justify-center' : 'items-start'
            } ${panelAnimClass}`}
          >
            {activeItems.length === 0 ? (
              <div className="flex items-center justify-center text-xs font-mono text-zinc-600 select-none">
                <span>{activeSpec.emptyLabel}</span>
              </div>
            ) : (
              activeItems.map((item) => {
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

        {/* Footer del dock: 3 tabs unificadas ubicadas en el bottom (Sin asignar · Finalizó · En espera) */}
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setIsHovered((prev) => !prev);
            }
          }}
          className="h-11 px-3 flex items-center justify-between gap-2 ui-divider-dashed-subtle-t border-zinc-400/70 shrink-0 select-none"
        >
          <div
            role="tablist"
            aria-label="Estados de unidades idle"
            className="flex items-center gap-2 min-w-0 overflow-x-auto no-scrollbar py-1"
          >
            {IDLE_TAB_SPECS.map((tab, idx) => {
              const isActive = tab.tabKey === activeTab;
              const tierCount = tabCounts[tab.tabKey];
              const inactiveTextClass = tierCount > 0 ? 'text-zinc-800' : 'text-zinc-600';

              return (
                <button
                  key={tab.tabKey}
                  ref={(el) => {
                    tabRefs.current[tab.tabKey] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`idle-tab-${tab.tabKey}`}
                  aria-selected={isActive}
                  aria-controls={`idle-tabpanel-${tab.tabKey}`}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => selectTab(tab.tabKey)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={`relative h-[32px] px-3 border rounded-md inline-flex items-center gap-1.5 text-[11px] font-mono whitespace-nowrap shrink-0 cursor-pointer transition-[background-color,border-color,color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2 focus-visible:ring-offset-[#EDEDED] ${
                    isActive
                      ? tab.activeSurfaceClass
                      : `bg-transparent border-transparent hover:bg-white/60 hover:text-zinc-950 ${inactiveTextClass}`
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${tab.dotClass}`}
                    aria-hidden="true"
                  />
                  <span className={isActive ? 'font-bold' : 'font-semibold'}>{tab.label}</span>
                  <span
                    className={`font-numeric font-bold tabular-nums ${
                      isActive
                        ? tab.activeCountClass
                        : tierCount > 0
                        ? 'text-zinc-700'
                        : 'text-zinc-600'
                    }`}
                  >
                    ({tierCount})
                  </span>
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className={`absolute bottom-0 left-2 right-2 h-[2px] rounded-full ${tab.activeBarClass}`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <span
            className="font-numeric tabular-nums text-[11px] font-bold px-2 py-0.5 rounded-full bg-white/80 border border-zinc-400/80 text-zinc-900 shrink-0"
            title="Total de unidades idle"
          >
            {counts.total}
          </span>
        </div>
      </section>
    );
  }
);

IdleUnitsHorizontalDock.displayName = 'IdleUnitsHorizontalDock';
