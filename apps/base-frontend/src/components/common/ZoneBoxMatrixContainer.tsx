import React from 'react';
import { useDragAutoScroll } from '../../hooks/useDragAutoScroll';
import { DragScrollContainer } from './DragScrollContainer';
import {
  TallerUnitCard,
  type TallerCardItem,
  type TallerColumnId,
} from '../taller/TallerUnitCard';
import type { CircuitoTimelineStep, EstadoBox, ProcesoNota } from '../../types/planeacion';

export interface ZoneBoxSlotItem {
  boxId: string | null;
  boxName: string;
  permiteAdentro?: boolean;
  permiteAfuera?: boolean;
  maxPorEstado?: number;
  adentro: TallerCardItem[];
  afuera: TallerCardItem[];
}

export interface ZoneDropTarget {
  col: TallerColumnId;
  boxId?: string | null;
  estado?: EstadoBox;
}

export interface ZoneBoxMatrixContainerProps {
  zoneLabel: string;
  totalCount: number;
  slots: ZoneBoxSlotItem[];
  circuitosTimelines?: Record<string, CircuitoTimelineStep[]>;
  colSpanClass?: string;
  borderIdle?: string;
  borderOver?: string;
  countClass?: string;
  defaultDropBoxId?: string | null;
  readOnly?: boolean;
  nowMs?: number;
  busyIds?: Record<string, boolean>;
  isDragging?: boolean;
  dragOverTarget?: ZoneDropTarget | null;
  canDropOnTarget?: (target: ZoneDropTarget) => boolean;
  resolveDropTarget?: (slotBoxId: string | null, estado: EstadoBox) => ZoneDropTarget;
  onTargetDragOver?: (e: React.DragEvent<HTMLElement>, target: ZoneDropTarget) => void;
  onTargetDrop?: (e: React.DragEvent<HTMLElement>, target: ZoneDropTarget) => void;
  onClearDragOver?: (target?: ZoneDropTarget) => void;
  onNoteAdded?: (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => void;
  onUndoCard?: (item: TallerCardItem) => void;
  onDragStart?: (e: React.DragEvent<HTMLElement>, item: TallerCardItem) => void;
  onDragEnd?: () => void;
  currentUserId?: string | null;
  highlightedCardId?: string | null;
  justLandedCardId?: string | null;
  busyAsignacionProcesoId?: string | null;
  onCompleteAsignacion?: (procesoId: string) => void;
}

const ZoneBoxMatrixContainerImpl: React.FC<ZoneBoxMatrixContainerProps> = ({
  zoneLabel,
  totalCount,
  slots,
  circuitosTimelines,
  colSpanClass = 'min-w-0',
  borderIdle = 'border-slate-700 bg-[#0A0E15]/80',
  borderOver = 'border-emerald-400 bg-emerald-500/10',
  countClass = 'text-emerald-300',
  defaultDropBoxId = null,
  readOnly = false,
  busyIds = {},
  isDragging = false,
  dragOverTarget = null,
  canDropOnTarget,
  resolveDropTarget,
  onTargetDragOver,
  onTargetDrop,
  onClearDragOver,
  onNoteAdded,
  onUndoCard,
  onDragStart,
  onDragEnd,
  currentUserId = null,
  highlightedCardId = null,
  justLandedCardId = null,
  busyAsignacionProcesoId = null,
  onCompleteAsignacion,
}) => {
  const { setRef: setMatrixScrollRef, nodeRef: matrixScrollRef } =
    useDragAutoScroll<HTMLDivElement>({
      horizontal: true,
      edgeRatio: 1.5 / 7,
      minEdgePx: 110,
      edgePx: 250,
      maxSpeedPxPerSec: 620,
      leftAllowancePx: 28,
      rightAllowancePx: 28,
    });

  const handleMatrixWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = matrixScrollRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      const target = e.target as HTMLElement | null;
      const verticalScrollable = target?.closest<HTMLElement>('.overflow-y-auto');
      if (verticalScrollable && verticalScrollable.scrollHeight > verticalScrollable.clientHeight + 2) {
        return;
      }
      el.scrollLeft += e.deltaY;
    }
  };

  const resolveTarget = (slotBoxId: string | null, estado: EstadoBox): ZoneDropTarget => {
    if (resolveDropTarget) return resolveDropTarget(slotBoxId, estado);
    return { col: 'INICIO', boxId: slotBoxId, estado };
  };

  const sectionFallbackTarget = resolveTarget(defaultDropBoxId, 'adentro');

  const isOverSection =
    !readOnly &&
    isDragging &&
    dragOverTarget?.col === 'INICIO' &&
    Boolean(canDropOnTarget?.(dragOverTarget));

  const noopDragStart = () => {};
  const noopDragEnd = () => {};

  return (
    <section
      onDragOver={
        readOnly ? undefined : (e) => onTargetDragOver?.(e, sectionFallbackTarget)
      }
      onDragLeave={
        readOnly
          ? undefined
          : (e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                if (dragOverTarget?.col === 'INICIO') {
                  onClearDragOver?.();
                }
              }
            }
      }
      onDrop={
        readOnly ? undefined : (e) => onTargetDrop?.(e, sectionFallbackTarget)
      }
      className={`h-full min-h-[280px] md:min-h-0 min-w-0 rounded-2xl p-3.5 flex flex-col transition-colors ${colSpanClass} ${
        isOverSection ? `ui-stroke-dashed ${borderOver}` : `border ${borderIdle}`
      }`}
    >
      {/* Header limpio de Zona */}
      <div className="flex items-center justify-between gap-2 pb-2.5 mb-3 border-b border-slate-800 shrink-0">
        <h2 className="font-helvetica font-bold text-sm tracking-wide text-white uppercase truncate leading-tight">
          {zoneLabel}
        </h2>

        <span
          key={`zone-total-${totalCount}`}
          className={`animate-counter-bump font-numeric tabular-nums text-xs font-semibold shrink-0 ${countClass}`}
        >
          {totalCount}
        </span>
      </div>

      {/* Matriz Relacional de Boxes Contenidos en la Zona */}
      <div
        ref={setMatrixScrollRef}
        onWheel={handleMatrixWheel}
        className="flex-1 min-h-0 flex overflow-x-auto overflow-y-hidden divide-x divide-slate-700 no-scrollbar"
      >
        {slots.map((slot) => {
          const targetAdentro = resolveTarget(slot.boxId, 'adentro');
          const targetAfuera = resolveTarget(slot.boxId, 'afuera');
          const maxPorEstado = slot.maxPorEstado ?? 2;
          const allowsAdentro = slot.permiteAdentro !== false;
          const allowsAfuera = slot.permiteAfuera !== false;
          const adentroFull = slot.boxId !== null && slot.adentro.length >= maxPorEstado;
          const afueraFull = slot.boxId !== null && slot.afuera.length >= maxPorEstado;
          const adentroDisponible = allowsAdentro && !adentroFull;
          const afueraDisponible = allowsAfuera && !afueraFull;

          const isOverAdentro =
            !readOnly &&
            adentroDisponible &&
            isDragging &&
            dragOverTarget?.col === 'INICIO' &&
            dragOverTarget?.boxId === slot.boxId &&
            dragOverTarget?.estado === 'adentro' &&
            Boolean(canDropOnTarget?.(dragOverTarget));

          const isOverAfuera =
            !readOnly &&
            afueraDisponible &&
            isDragging &&
            dragOverTarget?.col === 'INICIO' &&
            dragOverTarget?.boxId === slot.boxId &&
            dragOverTarget?.estado === 'afuera' &&
            Boolean(canDropOnTarget?.(dragOverTarget));

          return (
            <div
              key={slot.boxId ?? `sin-box-${slot.boxName}`}
              data-box-id={slot.boxId ?? '__SIN_BOX__'}
              className="flex-1 min-w-[268px] h-full min-h-0 flex flex-col"
            >
              {/* Encabezado limpio del Box */}
              <div className="px-2.5 pb-2 flex items-center justify-between gap-2 shrink-0 min-w-0">
                <h3 className="font-numeric font-bold text-lg tracking-wide text-white tabular-nums truncate">
                  {slot.boxName}
                </h3>
              </div>

              {/* Mitad Superior: ADENTRO (65%) */}
              <div
                onDragOver={
                  readOnly
                    ? undefined
                    : (e) => {
                        if (!adentroDisponible) return;
                        onTargetDragOver?.(e, targetAdentro);
                      }
                }
                onDragLeave={
                  readOnly
                    ? undefined
                    : (e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                          if (
                            dragOverTarget?.col === 'INICIO' &&
                            dragOverTarget?.boxId === slot.boxId &&
                            dragOverTarget?.estado === 'adentro'
                          ) {
                            onClearDragOver?.(targetAdentro);
                          }
                        }
                      }
                }
                onDrop={
                  readOnly
                    ? undefined
                    : (e) => {
                        if (!adentroDisponible) {
                          e.preventDefault();
                          return;
                        }
                        onTargetDrop?.(e, targetAdentro);
                      }
                }
                aria-disabled={!adentroDisponible}
                className={`flex-[65] min-h-0 flex flex-col px-2 py-1.5 transition-colors rounded-t-lg ${
                  !allowsAdentro
                    ? 'bg-slate-900/60 cursor-not-allowed'
                    : adentroFull
                    ? 'bg-slate-900/40'
                    : isOverAdentro
                    ? 'bg-emerald-500/10 ring-1 ring-inset ring-emerald-400/60'
                    : 'bg-transparent'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5 shrink-0">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono font-bold uppercase tracking-widest text-slate-300">
                    <span
                      aria-hidden="true"
                      title={adentroDisponible ? 'Lugar disponible' : 'Sin lugar disponible'}
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        adentroDisponible ? 'bg-emerald-400' : 'bg-slate-500'
                      }`}
                    />
                    <span>ADENTRO</span>
                  </span>
                  {!allowsAdentro ? (
                    <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-400">
                      NO DISP.
                    </span>
                  ) : adentroFull ? (
                    <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-400">
                      COMPLETO
                    </span>
                  ) : (
                    <span className="font-numeric tabular-nums text-[11px] font-semibold text-slate-300">
                      {slot.adentro.length}
                    </span>
                  )}
                </div>

                <div
                  aria-hidden={!isOverAdentro}
                  className={`grid transition-[grid-template-rows,opacity,margin] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none shrink-0 ${
                    isOverAdentro
                      ? 'grid-rows-[1fr] opacity-100 mb-2'
                      : 'grid-rows-[0fr] opacity-0 mb-0 pointer-events-none'
                  }`}
                >
                  <div className="overflow-hidden min-h-0">
                    <div className="px-2 py-1 rounded-lg ui-stroke-dashed-subtle border-emerald-400/60 bg-emerald-500/10 text-[11px] font-semibold text-center text-emerald-200">
                      Soltar en {slot.boxName} · Adentro
                    </div>
                  </div>
                </div>

                <DragScrollContainer
                  vertical
                  edgePx={96}
                  maxSpeedPxPerSec={520}
                  topAllowancePx={32}
                  bottomAllowancePx={0}
                  className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5 no-scrollbar"
                >
                  {slot.adentro.length === 0 ? (
                    !allowsAdentro ? (
                      <div className="h-full min-h-[72px] rounded-lg border border-dashed border-slate-700 flex items-center justify-center text-[11px] font-mono text-slate-400 select-none">
                        No disponible
                      </div>
                    ) : null
                  ) : (
                    slot.adentro.map((item) => (
                      <TallerUnitCard
                        key={item.id}
                        item={item}
                        timelineSteps={
                          item.circuito_id ? circuitosTimelines?.[item.circuito_id] : undefined
                        }
                        compact
                        isBusy={Boolean(busyIds[item.id])}
                        currentUserId={currentUserId}
                        isHighlighted={Boolean(highlightedCardId && highlightedCardId === item.id)}
                        isJustLanded={Boolean(justLandedCardId && justLandedCardId === item.id)}
                        busyAsignacionProcesoId={busyAsignacionProcesoId}
                        onCompleteAsignacion={onCompleteAsignacion}
                        onNoteAdded={onNoteAdded}
                        onUndoCard={readOnly ? undefined : onUndoCard}
                        onDragStart={readOnly ? noopDragStart : onDragStart ?? noopDragStart}
                        onDragEnd={readOnly ? noopDragEnd : onDragEnd ?? noopDragEnd}
                      />
                    ))
                  )}
                </DragScrollContainer>
              </div>

              {/* Línea Divisoria Horizontal Neutra: ADENTRO / AFUERA */}
              <div className="border-t border-dashed border-slate-600 shrink-0" />

              {/* Mitad Inferior: AFUERA (35%) */}
              <div
                onDragOver={
                  readOnly
                    ? undefined
                    : (e) => {
                        if (!afueraDisponible) return;
                        onTargetDragOver?.(e, targetAfuera);
                      }
                }
                onDragLeave={
                  readOnly
                    ? undefined
                    : (e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                          if (
                            dragOverTarget?.col === 'INICIO' &&
                            dragOverTarget?.boxId === slot.boxId &&
                            dragOverTarget?.estado === 'afuera'
                          ) {
                            onClearDragOver?.(targetAfuera);
                          }
                        }
                      }
                }
                onDrop={
                  readOnly
                    ? undefined
                    : (e) => {
                        if (!afueraDisponible) {
                          e.preventDefault();
                          return;
                        }
                        onTargetDrop?.(e, targetAfuera);
                      }
                }
                aria-disabled={!afueraDisponible}
                className={`flex-[35] min-h-0 flex flex-col px-2 py-1.5 transition-colors rounded-b-lg ${
                  !allowsAfuera
                    ? 'bg-slate-900/60 cursor-not-allowed'
                    : afueraFull
                    ? 'bg-slate-900/40'
                    : isOverAfuera
                    ? 'bg-amber-500/10 ring-1 ring-inset ring-amber-400/60'
                    : 'bg-transparent'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5 shrink-0">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono font-bold uppercase tracking-widest text-slate-300">
                    <span
                      aria-hidden="true"
                      title={afueraDisponible ? 'Lugar disponible' : 'Sin lugar disponible'}
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        afueraDisponible ? 'bg-emerald-400' : 'bg-slate-500'
                      }`}
                    />
                    <span>AFUERA</span>
                  </span>
                  {!allowsAfuera ? (
                    <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-400">
                      NO DISP.
                    </span>
                  ) : afueraFull ? (
                    <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-400">
                      COMPLETO
                    </span>
                  ) : (
                    <span className="font-numeric tabular-nums text-[11px] font-semibold text-slate-300">
                      {slot.afuera.length}
                    </span>
                  )}
                </div>

                <div
                  aria-hidden={!isOverAfuera}
                  className={`grid transition-[grid-template-rows,opacity,margin] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none shrink-0 ${
                    isOverAfuera
                      ? 'grid-rows-[1fr] opacity-100 mb-2'
                      : 'grid-rows-[0fr] opacity-0 mb-0 pointer-events-none'
                  }`}
                >
                  <div className="overflow-hidden min-h-0">
                    <div className="px-2 py-1 rounded-lg ui-stroke-dashed-subtle border-amber-400/60 bg-amber-500/10 text-[11px] font-semibold text-center text-amber-200">
                      Soltar en {slot.boxName} · Afuera
                    </div>
                  </div>
                </div>

                <DragScrollContainer
                  vertical
                  edgePx={72}
                  maxSpeedPxPerSec={480}
                  topAllowancePx={26}
                  bottomAllowancePx={14}
                  className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5 no-scrollbar"
                >
                  {slot.afuera.length === 0 ? (
                    !allowsAfuera ? (
                      <div className="h-full min-h-[56px] rounded-lg border border-dashed border-slate-700 flex items-center justify-center text-[11px] font-mono text-slate-400 select-none">
                        No disponible
                      </div>
                    ) : null
                  ) : (
                    slot.afuera.map((item) => (
                      <TallerUnitCard
                        key={item.id}
                        item={item}
                        timelineSteps={
                          item.circuito_id ? circuitosTimelines?.[item.circuito_id] : undefined
                        }
                        compact
                        isBusy={Boolean(busyIds[item.id])}
                        currentUserId={currentUserId}
                        isHighlighted={Boolean(highlightedCardId && highlightedCardId === item.id)}
                        isJustLanded={Boolean(justLandedCardId && justLandedCardId === item.id)}
                        busyAsignacionProcesoId={busyAsignacionProcesoId}
                        onCompleteAsignacion={onCompleteAsignacion}
                        onNoteAdded={onNoteAdded}
                        onUndoCard={readOnly ? undefined : onUndoCard}
                        onDragStart={readOnly ? noopDragStart : onDragStart ?? noopDragStart}
                        onDragEnd={readOnly ? noopDragEnd : onDragEnd ?? noopDragEnd}
                      />
                    ))
                  )}
                </DragScrollContainer>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export const ZoneBoxMatrixContainer = React.memo(ZoneBoxMatrixContainerImpl);
