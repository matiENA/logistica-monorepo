import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, LogOut } from 'lucide-react';
import { useDragAutoScroll } from '../../hooks/useDragAutoScroll';
import { UnitPlaneacionCard } from './UnitPlaneacionCard';
import type {
  CircuitoTimelineStep,
  PlaneacionCard,
  PlaneacionCatalog,
  ProcesoNota,
} from '../../types/planeacion';

const MAX_ACTIVE_PER_BOX_ESTADO = 2;
const MIN_FIXED_GRID_COLUMNS = 11;
const PENDIENTES_COL_KEY = '__PENDIENTES__';
const FINALIZADOS_COL_KEY = '__FINALIZADOS__';

interface ZoneMatrixSlot {
  boxKey: string;
  boxId: string | null;
  boxName: string;
  permiteAdentro: boolean;
  permiteAfuera: boolean;
  maxPorEstado?: number;
  adentro: PlaneacionCard[];
  afuera: PlaneacionCard[];
}

export interface CoordinacionZoneMatrixViewProps {
  zones: Array<{ id: string; zone_name: string }>;
  activeZoneId: string;
  onSelectZone: (zoneId: string) => void;
  onBack: () => void;
  boxes: PlaneacionCatalog['boxes'];
  zoneCards: PlaneacionCard[];
  circuitosTimelines: Record<string, CircuitoTimelineStep[]>;
  coordUserName: string;
  onLogout: () => void;
  isDropOverlayOpen: boolean;
  hasBlockingModalOpen: boolean;
  justLandedZoneKey: string | null;
  onCardDragStart: (e: React.DragEvent) => void;
  onReorderTimeline: (circuitoId: string, orderedPreasignadoIds: string[]) => void;
  onNoteAdded: (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => void;
  onUndoCard: (card: PlaneacionCard) => void;
  onUpdateCircuitoNumeros: (
    circuitoId: string,
    patch: { tractorN?: string | null; semiN?: string | null }
  ) => Promise<void> | void;
}

export const CoordinacionZoneMatrixView: React.FC<CoordinacionZoneMatrixViewProps> = ({
  zones,
  activeZoneId,
  onSelectZone,
  onBack,
  boxes,
  zoneCards,
  circuitosTimelines,
  coordUserName,
  onLogout,
  isDropOverlayOpen,
  hasBlockingModalOpen,
  justLandedZoneKey,
  onCardDragStart,
  onReorderTimeline,
  onNoteAdded,
  onUndoCard,
  onUpdateCircuitoNumeros,
}) => {
  const [hoveredBoxKey, setHoveredBoxKey] = useState<string | null>(null);
  const [focusedBoxKey, setFocusedBoxKey] = useState<string | null>(null);
  const [pinnedByBox, setPinnedByBox] = useState<Record<string, Record<string, boolean>>>({});
  const [slideDir, setSlideDir] = useState<'next' | 'prev' | null>(null);

  const hoverEnterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelCooldownUntilRef = useRef<number>(0);

  const { setRef: setMatrixScrollRef, nodeRef: matrixScrollRef } =
    useDragAutoScroll<HTMLDivElement>({
      horizontal: true,
      edgeRatio: 1.5 / 9,
      minEdgePx: 100,
      edgePx: 220,
      maxSpeedPxPerSec: 560,
      leftAllowancePx: 24,
      rightAllowancePx: 24,
    });

  const currentZoneIndex = useMemo(
    () => zones.findIndex((z) => z.id === activeZoneId),
    [zones, activeZoneId]
  );
  const activeZone = currentZoneIndex >= 0 ? zones[currentZoneIndex] : zones[0] ?? null;

  // Ancho constante por box en todas las zonas (base = máximo de boxes en planta, hoy 11 en TALLER)
  const maxGridColumns = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of boxes) {
      counts.set(b.zone_id, (counts.get(b.zone_id) || 0) + 1);
    }
    let maxCount = MIN_FIXED_GRID_COLUMNS;
    for (const count of counts.values()) {
      if (count > maxCount) maxCount = count;
    }
    return maxCount;
  }, [boxes]);

  const { slots, pendientesCards, finalizadosCards } = useMemo(() => {
    if (!activeZone) {
      return {
        slots: [] as ZoneMatrixSlot[],
        pendientesCards: [] as PlaneacionCard[],
        finalizadosCards: [] as PlaneacionCard[],
      };
    }

    const zoneBoxes = boxes
      .filter((b) => b.zone_id === activeZone.id)
      .sort((a, b) =>
        a.box_name.localeCompare(b.box_name, 'es', { numeric: true, sensitivity: 'base' })
      );

    const cardsInZone = zoneCards.filter((c) => c.zone_id === activeZone.id);
    const isHoldCard = (c: PlaneacionCard) =>
      Boolean(c.hold_id || c.etapa_ciclo === 'PLANIFICADO_HOLD');

    // Zonas sin boxes físicos muestran unidades presentes en zona (llegada_at) por restricción chk_procesos_box_if_ingreso
    const zoneActivos = cardsInZone.filter((c) => {
      if (isHoldCard(c) || c.salida_at) return false;
      if (zoneBoxes.length === 0) return Boolean(c.inicio_at || c.llegada_at);
      return Boolean(c.inicio_at);
    });

    const assignedBoxIds = new Set(zoneBoxes.map((b) => b.id));
    const built: ZoneMatrixSlot[] = zoneBoxes.map((b) => {
      const boxCards = zoneActivos.filter((c) => c.box_id === b.id);
      return {
        boxKey: b.id,
        boxId: b.id,
        boxName: b.box_name,
        permiteAdentro: b.permite_adentro !== false,
        permiteAfuera: b.permite_afuera !== false,
        maxPorEstado: MAX_ACTIVE_PER_BOX_ESTADO,
        adentro: boxCards.filter((c) => c.estado !== 'afuera'),
        afuera: boxCards.filter((c) => c.estado === 'afuera'),
      };
    });

    const unmapped = zoneActivos.filter((c) => !c.box_id || !assignedBoxIds.has(c.box_id));
    if (built.length === 0 || unmapped.length > 0) {
      built.push({
        boxKey: built.length === 0 ? `virtual-${activeZone.id}` : `sin-box-${activeZone.id}`,
        boxId: null,
        boxName: built.length === 0 ? activeZone.zone_name : 'SIN BOX',
        permiteAdentro: true,
        permiteAfuera: true,
        adentro: unmapped.filter((c) => c.estado !== 'afuera'),
        afuera: unmapped.filter((c) => c.estado === 'afuera'),
      });
    }

    // Pendientes (top-left): reservadas esperando box (solo si la zona tiene boxes físicos) + preasignadas
    const reservadoCards =
      zoneBoxes.length > 0
        ? cardsInZone.filter(
            (c) => !isHoldCard(c) && Boolean(c.llegada_at && !c.inicio_at && !c.salida_at)
          )
        : [];
    const preasignadoCards = cardsInZone.filter(isHoldCard);
    const pendientes = [
      ...reservadoCards,
      ...preasignadoCards.filter((c) => !c.en_proceso_activo),
      ...preasignadoCards.filter((c) => Boolean(c.en_proceso_activo)),
    ];

    // Finalizados (top-right): cerradas en esta zona, orden descendente por salida_at
    const finalizados = cardsInZone
      .filter((c) => !isHoldCard(c) && Boolean(c.salida_at))
      .sort((a, b) => {
        const tA = a.salida_at ? new Date(a.salida_at).getTime() : 0;
        const tB = b.salida_at ? new Date(b.salida_at).getTime() : 0;
        return tB - tA;
      });

    return {
      slots: built,
      pendientesCards: pendientes,
      finalizadosCards: finalizados,
    };
  }, [activeZone, boxes, zoneCards]);

  const clearHoverTimers = useCallback(() => {
    if (hoverEnterTimerRef.current) {
      clearTimeout(hoverEnterTimerRef.current);
      hoverEnterTimerRef.current = null;
    }
    if (hoverLeaveTimerRef.current) {
      clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearHoverTimers, [clearHoverTimers]);

  useEffect(() => {
    clearHoverTimers();
    setHoveredBoxKey(null);
    setFocusedBoxKey(null);
    setPinnedByBox({});
  }, [activeZoneId, clearHoverTimers]);

  useEffect(() => {
    if (isDropOverlayOpen) {
      clearHoverTimers();
      setHoveredBoxKey(null);
      setFocusedBoxKey(null);
    }
  }, [isDropOverlayOpen, clearHoverTimers]);

  const stepZone = useCallback(
    (direction: 'prev' | 'next') => {
      if (zones.length <= 1 || currentZoneIndex < 0) return;
      const delta = direction === 'next' ? 1 : -1;
      const nextIdx = (currentZoneIndex + delta + zones.length) % zones.length;
      setSlideDir(direction);
      onSelectZone(zones[nextIdx].id);
    },
    [zones, currentZoneIndex, onSelectZone]
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (hasBlockingModalOpen || isDropOverlayOpen) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepZone('prev');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepZone('next');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasBlockingModalOpen, isDropOverlayOpen, stepZone, onBack]);

  const handleMatrixWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = matrixScrollRef.current;
      const hasHorizontalOverflow = Boolean(el && el.scrollWidth > el.clientWidth + 2);

      if (hasHorizontalOverflow && el) {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          const target = e.target as HTMLElement | null;
          const verticalScroller = target?.closest<HTMLElement>('.overflow-y-auto');
          if (
            verticalScroller &&
            el.contains(verticalScroller) &&
            verticalScroller.scrollHeight > verticalScroller.clientHeight + 2
          ) {
            return;
          }
          el.scrollLeft += e.deltaY;
        }
        return;
      }

      if (zones.length <= 1 || isDropOverlayOpen) return;
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 36) return;
      const now = Date.now();
      if (now < wheelCooldownUntilRef.current) return;
      wheelCooldownUntilRef.current = now + 320;
      stepZone(e.deltaX > 0 ? 'next' : 'prev');
    },
    [matrixScrollRef, zones.length, isDropOverlayOpen, stepZone]
  );

  const handleBoxMouseEnter = useCallback(
    (boxKey: string) => {
      if (isDropOverlayOpen) return;
      if (hoverLeaveTimerRef.current) {
        clearTimeout(hoverLeaveTimerRef.current);
        hoverLeaveTimerRef.current = null;
      }
      if (hoverEnterTimerRef.current) {
        clearTimeout(hoverEnterTimerRef.current);
        hoverEnterTimerRef.current = null;
      }
      hoverEnterTimerRef.current = setTimeout(() => {
        setHoveredBoxKey(boxKey);
      }, 90);
    },
    [isDropOverlayOpen]
  );

  const handleBoxMouseLeave = useCallback((boxKey: string) => {
    if (hoverEnterTimerRef.current) {
      clearTimeout(hoverEnterTimerRef.current);
      hoverEnterTimerRef.current = null;
    }
    if (hoverLeaveTimerRef.current) {
      clearTimeout(hoverLeaveTimerRef.current);
    }
    hoverLeaveTimerRef.current = setTimeout(() => {
      setHoveredBoxKey((prev) => (prev === boxKey ? null : prev));
    }, 120);
  }, []);

  const handleBoxCardPinChange = useCallback(
    (boxKey: string, cardId: string, isPinned: boolean) => {
      setPinnedByBox((prev) => {
        const currentBoxPins = prev[boxKey] || {};
        if (Boolean(currentBoxPins[cardId]) === isPinned) return prev;
        const nextBoxPins = { ...currentBoxPins };
        if (isPinned) nextBoxPins[cardId] = true;
        else delete nextBoxPins[cardId];
        const next = { ...prev };
        if (Object.keys(nextBoxPins).length > 0) next[boxKey] = nextBoxPins;
        else delete next[boxKey];
        return next;
      });
    },
    []
  );

  const renderBoxCard = (card: PlaneacionCard, boxKey: string, isBoxExpanded: boolean) => {
    const landMatch =
      justLandedZoneKey !== null &&
      (justLandedZoneKey === `${card.zone_id}:${card.circuito_id || ''}` ||
        justLandedZoneKey === `${card.zone_id}:${card.tractor_plate || card.semi_plate || ''}`);

    return (
      <UnitPlaneacionCard
        key={card.proceso_id}
        card={card}
        isZoneExpanded={isBoxExpanded}
        collapsedPlateSize="xs"
        hideBoxContextBadges
        isJustLanded={landMatch}
        timelineSteps={card.circuito_id ? circuitosTimelines[card.circuito_id] : undefined}
        onDragStart={onCardDragStart}
        onReorderTimeline={onReorderTimeline}
        onPinChange={(cardId, isPinned) => handleBoxCardPinChange(boxKey, cardId, isPinned)}
        onNoteAdded={onNoteAdded}
        onUndoCard={onUndoCard}
        onUpdateCircuitoNumeros={onUpdateCircuitoNumeros}
      />
    );
  };

  const renderSideCard = (card: PlaneacionCard, colKey: string, isExpanded: boolean) => {
    const landMatch =
      justLandedZoneKey !== null &&
      (justLandedZoneKey === `${card.zone_id}:${card.circuito_id || ''}` ||
        justLandedZoneKey === `${card.zone_id}:${card.tractor_plate || card.semi_plate || ''}`);

    return (
      <UnitPlaneacionCard
        key={card.proceso_id}
        card={card}
        isZoneExpanded={isExpanded}
        collapsedPlateSize="xs"
        isJustLanded={landMatch}
        timelineSteps={card.circuito_id ? circuitosTimelines[card.circuito_id] : undefined}
        onDragStart={onCardDragStart}
        onReorderTimeline={onReorderTimeline}
        onPinChange={(cardId, isPinned) => handleBoxCardPinChange(colKey, cardId, isPinned)}
        onNoteAdded={onNoteAdded}
        onUndoCard={onUndoCard}
        onUpdateCircuitoNumeros={onUpdateCircuitoNumeros}
      />
    );
  };

  if (!activeZone) return null;

  const isPendientesExpanded =
    !isDropOverlayOpen &&
    (hoveredBoxKey === PENDIENTES_COL_KEY ||
      focusedBoxKey === PENDIENTES_COL_KEY ||
      Boolean(
        pinnedByBox[PENDIENTES_COL_KEY] &&
          Object.keys(pinnedByBox[PENDIENTES_COL_KEY]).length > 0
      ));

  const isFinalizadosExpanded =
    !isDropOverlayOpen &&
    (hoveredBoxKey === FINALIZADOS_COL_KEY ||
      focusedBoxKey === FINALIZADOS_COL_KEY ||
      Boolean(
        pinnedByBox[FINALIZADOS_COL_KEY] &&
          Object.keys(pinnedByBox[FINALIZADOS_COL_KEY]).length > 0
      ));

  return (
    <div className="flex-1 min-h-0 flex flex-col select-none bg-[#F1F5F9] text-[#0F172A] font-sans overflow-hidden">
      {/* Header minimalista (/ui-design-system: icon-only btn-sm 32px desktop / 44px mobile, gap 8px) */}
      <header className="w-full px-4 md:px-6 py-2 flex items-center justify-between gap-2 min-h-[52px] shrink-0 bg-[#F1F5F9] border-b border-slate-300">
        {/* Top-left: Volver */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onBack}
            title="Volver al tablero"
            aria-label="Volver al tablero"
            className="w-11 h-11 sm:w-8 sm:h-8 rounded-md border border-slate-500 bg-white hover:bg-slate-100 active:scale-[0.98] text-[#0F172A] inline-flex items-center justify-center transition-[background-color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
          >
            <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
          </button>
        </div>

        {/* Centro: Slide horizontal entre zonas (sin autoavance) */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => stepZone('prev')}
            disabled={zones.length <= 1}
            aria-disabled={zones.length <= 1}
            title="Zona anterior"
            aria-label="Zona anterior"
            className="w-11 h-11 sm:w-8 sm:h-8 rounded-md border border-slate-500 bg-white hover:bg-slate-100 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-[#0F172A] inline-flex items-center justify-center transition-[background-color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 shrink-0"
          >
            <ChevronLeft size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
          </button>

          <h2 className="font-mono font-extrabold text-sm md:text-base tracking-wide text-[#0F172A] uppercase truncate min-w-[136px] text-center">
            {activeZone.zone_name}
          </h2>

          <button
            type="button"
            onClick={() => stepZone('next')}
            disabled={zones.length <= 1}
            aria-disabled={zones.length <= 1}
            title="Zona siguiente"
            aria-label="Zona siguiente"
            className="w-11 h-11 sm:w-8 sm:h-8 rounded-md border border-slate-500 bg-white hover:bg-slate-100 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-[#0F172A] inline-flex items-center justify-center transition-[background-color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 shrink-0"
          >
            <ChevronRight size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
          </button>
        </div>

        {/* Top-right: Sesión de Coordinación */}
        <div className="flex items-center gap-2 pl-1 shrink-0">
          <span className="hidden md:inline-block text-xs font-semibold text-[#0F172A] tracking-tight font-mono select-none">
            {coordUserName}
          </span>
          <button
            type="button"
            onClick={onLogout}
            title="Cerrar sesión"
            aria-label="Cerrar sesión"
            className="w-11 h-11 sm:w-8 sm:h-8 rounded-md border border-transparent hover:border-red-300 text-slate-700 hover:text-red-700 hover:bg-red-50/80 active:scale-[0.98] inline-flex items-center justify-center transition-[background-color,border-color,color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
          >
            <LogOut size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
          </button>
        </div>
      </header>

      {/* Cuerpo de Zona directo: [ PENDIENTES (izq) | MATRIZ DE BOXES (centro) | FINALIZADOS (der) ] · Cards en Estado 1 inicial */}
      <main className="flex-1 min-h-0 w-full p-2.5 md:p-3 flex flex-row items-stretch gap-2.5 overflow-hidden">
        {/* Contenedor Directo Izquierdo: PENDIENTES */}
        <aside
          data-zone-side-col="PENDIENTES"
          data-col-expanded={isPendientesExpanded ? 'true' : 'false'}
          aria-label={`Pendientes de ${activeZone.zone_name}`}
          onMouseEnter={() => handleBoxMouseEnter(PENDIENTES_COL_KEY)}
          onMouseLeave={() => handleBoxMouseLeave(PENDIENTES_COL_KEY)}
          onFocusCapture={() => setFocusedBoxKey(PENDIENTES_COL_KEY)}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setFocusedBoxKey((prev) => (prev === PENDIENTES_COL_KEY ? null : prev));
            }
          }}
          style={{ contain: 'layout paint' }}
          className={`shrink-0 h-full min-h-0 rounded-2xl border border-slate-300 flex flex-col overflow-hidden transition-[width,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
            isPendientesExpanded
              ? 'w-[340px] bg-slate-50/45 ring-1 ring-inset ring-slate-500 z-10'
              : 'w-[132px] bg-white'
          }`}
        >
          <div className="px-2 pt-2 pb-1.5 border-b border-slate-200 flex items-center justify-between gap-1 shrink-0 min-w-0 h-[37px]">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  pendientesCards.length > 0 ? 'bg-amber-600' : 'bg-slate-400'
                }`}
              />
              <h3 className="font-mono font-bold text-[11px] uppercase tracking-wide text-[#0F172A] truncate">
                PENDIENTES
              </h3>
            </span>
            <span className="font-numeric tabular-nums text-[11px] font-bold text-slate-700 shrink-0">
              {pendientesCards.length}
            </span>
          </div>
          <div
            className={`flex-1 min-h-0 overflow-y-auto py-1.5 space-y-1.5 no-scrollbar ${
              isPendientesExpanded ? 'px-2' : 'px-1.5'
            }`}
          >
            {pendientesCards.length === 0 ? (
              <div className="h-full min-h-[72px] flex items-center justify-center text-[10.5px] font-mono text-slate-600 italic select-none text-center px-1">
                Sin pendientes
              </div>
            ) : (
              pendientesCards.map((card) =>
                renderSideCard(card, PENDIENTES_COL_KEY, isPendientesExpanded)
              )
            )}
          </div>
        </aside>

        <div
          key={activeZone.id}
          ref={setMatrixScrollRef}
          onWheel={handleMatrixWheel}
          data-zone-matrix-view={activeZone.id}
          className={`flex-1 min-w-0 h-full min-h-0 flex flex-row items-stretch bg-white border border-slate-300 rounded-2xl overflow-x-auto overflow-y-hidden no-scrollbar ${
            slideDir === 'next'
              ? 'animate-idle-tab-next'
              : slideDir === 'prev'
              ? 'animate-idle-tab-prev'
              : ''
          }`}
        >
          {slots.map((slot, slotIdx) => {
            const hasPinnedInBox = Boolean(
              pinnedByBox[slot.boxKey] && Object.keys(pinnedByBox[slot.boxKey]).length > 0
            );
            const isBoxExpanded =
              !isDropOverlayOpen &&
              (hoveredBoxKey === slot.boxKey ||
                focusedBoxKey === slot.boxKey ||
                hasPinnedInBox);

            const maxPorEstado = slot.maxPorEstado ?? MAX_ACTIVE_PER_BOX_ESTADO;
            const allowsAdentro = slot.permiteAdentro !== false;
            const allowsAfuera = slot.permiteAfuera !== false;
            const adentroFull = slot.boxId !== null && slot.adentro.length >= maxPorEstado;
            const afueraFull = slot.boxId !== null && slot.afuera.length >= maxPorEstado;
            const adentroDisponible = allowsAdentro && !adentroFull;
            const afueraDisponible = allowsAfuera && !afueraFull;
            const hasRightBorder =
              slotIdx < slots.length - 1 || slots.length < maxGridColumns;

            return (
              <section
                key={slot.boxKey}
                data-zone-box-slot={slot.boxId ?? '__VIRTUAL__'}
                data-box-expanded={isBoxExpanded ? 'true' : 'false'}
                onMouseEnter={() => handleBoxMouseEnter(slot.boxKey)}
                onMouseLeave={() => handleBoxMouseLeave(slot.boxKey)}
                onFocusCapture={() => setFocusedBoxKey(slot.boxKey)}
                onBlurCapture={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setFocusedBoxKey((prev) => (prev === slot.boxKey ? null : prev));
                  }
                }}
                style={{
                  contain: 'layout paint',
                  ...(isBoxExpanded
                    ? { flex: '0 0 340px', width: '340px' }
                    : slots.length < maxGridColumns
                    ? {
                        flex: '1 1 0%',
                        minWidth: '114px',
                        maxWidth: `${100 / maxGridColumns}%`,
                      }
                    : { flex: '1 1 0%', minWidth: '114px' }),
                }}
                className={`h-full min-h-0 flex flex-col overflow-hidden transition-[flex-basis,width,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                  hasRightBorder ? 'border-r border-slate-300' : ''
                } ${
                  isBoxExpanded ? 'bg-slate-50/45 ring-1 ring-inset ring-slate-500 z-10' : 'bg-white'
                }`}
              >
                  {/* Encabezado limpio de Box */}
                  <div className="px-2 pt-2 pb-1.5 border-b border-slate-200 flex items-center justify-between gap-1 shrink-0 min-w-0">
                    <h3 className="font-numeric font-bold text-base tracking-wide text-[#0F172A] tabular-nums truncate">
                      {slot.boxName}
                    </h3>
                  </div>

                  {/* Mitad Superior: ADENTRO (65%) */}
                  <div
                    className={`flex-[65] min-h-0 flex flex-col py-1.5 ${
                      isBoxExpanded ? 'px-1.5' : 'px-1'
                    } ${
                      !allowsAdentro
                        ? 'bg-slate-100/80'
                        : adentroFull
                        ? 'bg-slate-50/80'
                        : 'bg-transparent'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1.5 shrink-0 min-w-0">
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-mono font-bold uppercase tracking-wide text-slate-600 min-w-0">
                        <span
                          aria-hidden="true"
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            adentroDisponible ? 'bg-[#047857]' : 'bg-slate-400'
                          }`}
                        />
                        <span className="truncate">ADENTRO</span>
                      </span>
                      {!allowsAdentro ? (
                        <span className="text-[10px] font-mono font-semibold uppercase text-slate-600 shrink-0">
                          NO DISP.
                        </span>
                      ) : adentroFull ? (
                        <span className="text-[10px] font-mono font-semibold uppercase text-slate-600 shrink-0">
                          COMPLETO
                        </span>
                      ) : (
                        <span className="font-numeric tabular-nums text-[11px] font-semibold text-slate-600 shrink-0">
                          {slot.adentro.length}
                        </span>
                      )}
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 no-scrollbar">
                      {slot.adentro.length === 0 ? (
                        !allowsAdentro ? (
                          <div className="h-full min-h-[56px] rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[10.5px] font-mono text-slate-600 select-none text-center px-1">
                            No disponible
                          </div>
                        ) : null
                      ) : (
                        slot.adentro.map((card) =>
                          renderBoxCard(card, slot.boxKey, isBoxExpanded)
                        )
                      )}
                    </div>
                  </div>

                  {/* Divisor Horizontal ADENTRO / AFUERA */}
                  <div className="border-t border-dashed border-slate-300 shrink-0" />

                  {/* Mitad Inferior: AFUERA (35%) */}
                  <div
                    className={`flex-[35] min-h-0 flex flex-col py-1.5 ${
                      isBoxExpanded ? 'px-1.5' : 'px-1'
                    } ${
                      !allowsAfuera
                        ? 'bg-slate-100/80'
                        : afueraFull
                        ? 'bg-slate-50/80'
                        : 'bg-transparent'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1.5 shrink-0 min-w-0">
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-mono font-bold uppercase tracking-wide text-slate-600 min-w-0">
                        <span
                          aria-hidden="true"
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            afueraDisponible ? 'bg-[#047857]' : 'bg-slate-400'
                          }`}
                        />
                        <span className="truncate">AFUERA</span>
                      </span>
                      {!allowsAfuera ? (
                        <span className="text-[10px] font-mono font-semibold uppercase text-slate-600 shrink-0">
                          NO DISP.
                        </span>
                      ) : afueraFull ? (
                        <span className="text-[10px] font-mono font-semibold uppercase text-slate-600 shrink-0">
                          COMPLETO
                        </span>
                      ) : (
                        <span className="font-numeric tabular-nums text-[11px] font-semibold text-slate-600 shrink-0">
                          {slot.afuera.length}
                        </span>
                      )}
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 no-scrollbar">
                      {slot.afuera.length === 0 ? (
                        !allowsAfuera ? (
                          <div className="h-full min-h-[44px] rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[10.5px] font-mono text-slate-600 select-none text-center px-1">
                            No disponible
                          </div>
                        ) : null
                      ) : (
                        slot.afuera.map((card) =>
                          renderBoxCard(card, slot.boxKey, isBoxExpanded)
                        )
                      )}
                    </div>
                  </div>
                </section>
            );
          })}
        </div>

        {/* Contenedor Directo Derecho: FINALIZADOS */}
        <aside
          data-zone-side-col="FINALIZADOS"
          data-col-expanded={isFinalizadosExpanded ? 'true' : 'false'}
          aria-label={`Finalizados de ${activeZone.zone_name}`}
          onMouseEnter={() => handleBoxMouseEnter(FINALIZADOS_COL_KEY)}
          onMouseLeave={() => handleBoxMouseLeave(FINALIZADOS_COL_KEY)}
          onFocusCapture={() => setFocusedBoxKey(FINALIZADOS_COL_KEY)}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setFocusedBoxKey((prev) => (prev === FINALIZADOS_COL_KEY ? null : prev));
            }
          }}
          style={{ contain: 'layout paint' }}
          className={`shrink-0 h-full min-h-0 rounded-2xl border border-slate-300 flex flex-col overflow-hidden transition-[width,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
            isFinalizadosExpanded
              ? 'w-[340px] bg-slate-50/45 ring-1 ring-inset ring-slate-500 z-10'
              : 'w-[132px] bg-white'
          }`}
        >
          <div className="px-2 pt-2 pb-1.5 border-b border-slate-200 flex items-center justify-between gap-1 shrink-0 min-w-0 h-[37px]">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  finalizadosCards.length > 0 ? 'bg-emerald-700' : 'bg-slate-400'
                }`}
              />
              <h3 className="font-mono font-bold text-[11px] uppercase tracking-wide text-[#0F172A] truncate">
                FINALIZADOS
              </h3>
            </span>
            <span className="font-numeric tabular-nums text-[11px] font-bold text-slate-700 shrink-0">
              {finalizadosCards.length}
            </span>
          </div>
          <div
            className={`flex-1 min-h-0 overflow-y-auto py-1.5 space-y-1.5 no-scrollbar ${
              isFinalizadosExpanded ? 'px-2' : 'px-1.5'
            }`}
          >
            {finalizadosCards.length === 0 ? (
              <div className="h-full min-h-[72px] flex items-center justify-center text-[10.5px] font-mono text-slate-600 italic select-none text-center px-1">
                Sin finalizados
              </div>
            ) : (
              finalizadosCards.map((card) =>
                renderSideCard(card, FINALIZADOS_COL_KEY, isFinalizadosExpanded)
              )
            )}
          </div>
        </aside>
      </main>
    </div>
  );
};
