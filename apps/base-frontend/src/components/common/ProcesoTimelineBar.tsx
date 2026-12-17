import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, GripVertical } from 'lucide-react';
import type { CircuitoTimelineStep, ProcesoTimelineStatus } from '../../types/planeacion';
import { splitHourAndDate } from './CardTimestamp';

export type ProcesoTimelineMode = 'compact' | 'expanded';

export interface ProcesoTimelineBarProps {
  steps: CircuitoTimelineStep[];
  theme: 'light' | 'dark';
  mode?: ProcesoTimelineMode;
  canReorder?: boolean;
  onReorder?: (orderedPreasignadoIds: string[]) => void;
  className?: string;
}

const TIMELINE_STEP_DRAG_MIME = 'application/x-proceso-timeline-step';
const MAX_COMPACT_SLOTS = 5;

const STEP_STYLE_BY_THEME: Record<
  'light' | 'dark',
  Record<ProcesoTimelineStatus, string>
> = {
  light: {
    TERMINADO: 'bg-emerald-700 text-white font-bold',
    TERMINADO_OTRA_ZONA: 'bg-emerald-100 text-[#065F46] border border-[#047857] font-bold',
    INTERRUMPIDO: 'bg-[#DC2626] text-white font-bold',
    EN_CURSO: 'bg-blue-700 text-white font-semibold',
    PREASIGNADO: 'bg-zinc-700 text-white font-medium',
  },
  dark: {
    TERMINADO: 'bg-emerald-800 text-emerald-50 font-bold ring-1 ring-inset ring-emerald-400/30',
    TERMINADO_OTRA_ZONA: 'bg-emerald-950/85 text-emerald-200 border border-emerald-400/80 font-bold',
    INTERRUMPIDO: 'bg-[#991B1B] text-red-50 font-bold ring-1 ring-inset ring-red-400/35',
    EN_CURSO: 'bg-blue-800 text-blue-50 font-semibold ring-1 ring-inset ring-blue-400/35',
    PREASIGNADO: 'bg-zinc-700 text-zinc-100 font-medium ring-1 ring-inset ring-white/15',
  },
};

const STATUS_LABEL: Record<ProcesoTimelineStatus, string> = {
  TERMINADO: 'Terminado',
  TERMINADO_OTRA_ZONA: 'Terminado en otra zona',
  INTERRUMPIDO: 'Interrumpido',
  EN_CURSO: 'En curso',
  PREASIGNADO: 'Preasignado',
};

function resolveIndexPillClass(theme: 'light' | 'dark', status: ProcesoTimelineStatus): string {
  if (status === 'TERMINADO_OTRA_ZONA') {
    return theme === 'light'
      ? 'bg-[#047857] text-white'
      : 'bg-emerald-400/20 text-emerald-100';
  }
  return theme === 'light' ? 'bg-black/20 text-white/95' : 'bg-black/30 text-white/95';
}

function buildStepMeta(step: CircuitoTimelineStep, isStepDraggable: boolean) {
  const remoteTime =
    step.status === 'TERMINADO_OTRA_ZONA' ? splitHourAndDate(step.termino_at) : null;
  const extraDetails =
    step.status === 'INTERRUMPIDO'
      ? [
          step.cerrado_por_coordinacion ? 'Cerrado por Coordinación' : null,
          step.box_name ? `Box ${step.box_name}` : null,
          step.encargado_nombre ? `Resp.: ${step.encargado_nombre}` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : step.status === 'TERMINADO_OTRA_ZONA'
      ? [
          step.encargado_nombre ? `Resp.: ${step.encargado_nombre}` : null,
          remoteTime ? `${remoteTime.hour} ${remoteTime.date}` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';

  const zoneLabel = step.zone_name || 'Zona';
  const stepTitle = isStepDraggable
    ? `${zoneLabel} · ${STATUS_LABEL[step.status]} (Arrastrar o ←/→ para reordenar)`
    : extraDetails
    ? `${zoneLabel} · ${STATUS_LABEL[step.status]} (${extraDetails})`
    : `${zoneLabel} · ${STATUS_LABEL[step.status]}`;

  const ariaLabel = `${zoneLabel} (${STATUS_LABEL[step.status]})${
    extraDetails ? ` · ${extraDetails}` : ''
  }${isStepDraggable ? ' · Reordenable con flechas o arrastrando' : ''}`;

  return { zoneLabel, stepTitle, ariaLabel };
}

/**
 * Timeline dual de procesos con diseño unificado de badges (sin chevrones poligonales ni Shift+Scroll):
 * - mode="compact" (Estado 2 · Hover): 1 fila de badges redondeados con índice secuencial y conector ›;
 *   si supera 5 pasos, condensa los TERMINADO iniciales en un badge resumen `✓ ×N`.
 * - mode="expanded" (Estado 3 · Fijada): mismos badges en flex-wrap multilínea dentro del mismo ancho
 *   de card (preserva comparativa multi-card), lectura completa sin hover y reordenamiento directo
 *   de PREASIGNADO (Drag & Drop + botones flat ←/→ + teclado).
 */
export const ProcesoTimelineBar: React.FC<ProcesoTimelineBarProps> = ({
  steps,
  theme,
  mode = 'compact',
  canReorder = false,
  onReorder,
  className = '',
}) => {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const stepElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const prevStepRectsRef = useRef<Map<string, { left: number; top: number }>>(new Map());
  const stepOrderSig = (steps || []).map((s) => s.proceso_id).join('|');

  // Micro-FLIP espacial cuando cambian de posición los pasos en modo expanded
  useLayoutEffect(() => {
    if (mode !== 'expanded') {
      prevStepRectsRef.current.clear();
      return;
    }

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const nextRects = new Map<string, { left: number; top: number }>();
    stepElsRef.current.forEach((el, id) => {
      const r = el.getBoundingClientRect();
      nextRects.set(id, { left: r.left, top: r.top });
    });

    if (!prefersReduced && prevStepRectsRef.current.size > 0) {
      stepElsRef.current.forEach((el, id) => {
        const prev = prevStepRectsRef.current.get(id);
        const next = nextRects.get(id);
        if (!prev || !next) return;
        const dx = prev.left - next.left;
        const dy = prev.top - next.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

        el.style.transition = 'none';
        el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
        void el.offsetWidth;
        el.style.transition = 'transform 260ms cubic-bezier(0.22, 1.28, 0.36, 1)';
        el.style.transform = 'translate3d(0, 0, 0)';
      });
    }

    prevStepRectsRef.current = nextRects;
  }, [mode, stepOrderSig]);

  if (!steps || steps.length === 0) return null;

  const preasignadoSteps = steps.filter((s) => s.status === 'PREASIGNADO');
  const preasignadoIds = preasignadoSteps.map((s) => s.proceso_id);
  const canDragPreasignados = canReorder && Boolean(onReorder) && preasignadoSteps.length > 1;

  const commitMove = (fromProcesoId: string, toProcesoId: string) => {
    if (!onReorder || fromProcesoId === toProcesoId) return;
    const fromIdx = preasignadoIds.indexOf(fromProcesoId);
    const toIdx = preasignadoIds.indexOf(toProcesoId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;

    const next = [...preasignadoIds];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onReorder(next);
  };

  const shiftPreasignado = (procesoId: string, delta: -1 | 1) => {
    const idx = preasignadoIds.indexOf(procesoId);
    if (idx === -1) return;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= preasignadoIds.length) return;
    commitMove(procesoId, preasignadoIds[targetIdx]);
  };

  const handleKeyboardShift = (
    e: React.KeyboardEvent<HTMLDivElement>,
    step: CircuitoTimelineStep
  ) => {
    if (!canDragPreasignados || step.status !== 'PREASIGNADO') return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;

    e.preventDefault();
    e.stopPropagation();
    shiftPreasignado(step.proceso_id, e.key === 'ArrowLeft' ? -1 : 1);
  };

  const themeMap = STEP_STYLE_BY_THEME[theme];
  const containerThemeClass =
    theme === 'light'
      ? 'border-slate-300 bg-slate-100/80'
      : 'border-slate-700 bg-black/30';
  const separatorClass = theme === 'light' ? 'text-slate-500' : 'text-slate-400';

  // ============================================================================
  // MODO EXPANDED (Estado 3 · Fijada): Flex-wrap multilínea con lectura completa
  // ============================================================================
  if (mode === 'expanded') {

    return (
      <div
        role="list"
        aria-label="Recorrido de la unidad en planta"
        data-timeline-mode="expanded"
        onClick={(e) => e.stopPropagation()}
        className={`w-full border-t ${containerThemeClass} px-2.5 py-2 ${className}`}
      >
        <div className="flex flex-wrap items-center gap-y-2 gap-x-1.5 w-full">
          {steps.map((step, idx) => {
            const isPreasignado = step.status === 'PREASIGNADO';
            const isStepDraggable = canDragPreasignados && isPreasignado;
            const isBeingDragged = draggingId === step.proceso_id;
            const isDropTarget =
              dragOverId === step.proceso_id && draggingId !== step.proceso_id;
            const preIdx = isPreasignado ? preasignadoIds.indexOf(step.proceso_id) : -1;
            const canMoveLeft = isStepDraggable && preIdx > 0;
            const canMoveRight =
              isStepDraggable && preIdx !== -1 && preIdx < preasignadoIds.length - 1;
            const { zoneLabel, stepTitle, ariaLabel } = buildStepMeta(
              step,
              isStepDraggable
            );

            return (
              <React.Fragment key={step.proceso_id}>
                {idx > 0 && (
                  <ChevronRight
                    size={14}
                    strokeWidth={2}
                    aria-hidden="true"
                    focusable="false"
                    className={`shrink-0 ${separatorClass}`}
                  />
                )}
                <div
                  ref={(el) => {
                    if (el) stepElsRef.current.set(step.proceso_id, el);
                    else stepElsRef.current.delete(step.proceso_id);
                  }}
                  role="listitem"
                  tabIndex={isStepDraggable ? 0 : undefined}
                  draggable={isStepDraggable}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => handleKeyboardShift(e, step)}
                  onDragStart={(e) => {
                    if (!isStepDraggable) {
                      e.preventDefault();
                      return;
                    }
                    e.stopPropagation();
                    setDraggingId(step.proceso_id);
                    try {
                      e.dataTransfer.setData(TIMELINE_STEP_DRAG_MIME, step.proceso_id);
                      e.dataTransfer.setData('text/plain', step.proceso_id);
                      e.dataTransfer.effectAllowed = 'move';
                    } catch {
                      // ignore dataTransfer restrictions
                    }
                  }}
                  onDragOver={(e) => {
                    if (!isStepDraggable || !draggingId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverId !== step.proceso_id) {
                      setDragOverId(step.proceso_id);
                    }
                  }}
                  onDragLeave={(e) => {
                    e.stopPropagation();
                    if (dragOverId === step.proceso_id) {
                      setDragOverId(null);
                    }
                  }}
                  onDrop={(e) => {
                    if (!isStepDraggable) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const droppedId =
                      e.dataTransfer.getData(TIMELINE_STEP_DRAG_MIME) || draggingId;
                    setDraggingId(null);
                    setDragOverId(null);
                    if (droppedId) {
                      commitMove(droppedId, step.proceso_id);
                    }
                  }}
                  onDragEnd={(e) => {
                    e.stopPropagation();
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  title={stepTitle}
                  aria-label={ariaLabel}
                  className={`inline-flex items-center gap-1.5 min-h-[28px] max-w-full rounded-md px-2 py-0.5 select-none transition-[opacity,transform,filter,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                    themeMap[step.status]
                  } ${
                    isStepDraggable
                      ? 'cursor-grab active:cursor-grabbing hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-1'
                      : 'cursor-default'
                  } ${isBeingDragged ? 'opacity-45 scale-95' : ''} ${
                    isDropTarget ? 'ring-2 ring-amber-300 brightness-125' : ''
                  }`}
                >
                  {isStepDraggable && (
                    <GripVertical
                      size={14}
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                      className="opacity-80 shrink-0 -ml-0.5"
                    />
                  )}
                  <span
                    className={`inline-flex items-center justify-center min-w-[16px] h-[16px] px-1 rounded font-mono text-[10.5px] font-bold leading-none shrink-0 ${resolveIndexPillClass(
                      theme,
                      step.status
                    )}`}
                    aria-hidden="true"
                  >
                    {idx + 1}
                  </span>
                  <span className="text-xs leading-tight whitespace-nowrap">
                    {zoneLabel}
                  </span>
                  {step.status === 'TERMINADO_OTRA_ZONA' && (
                    <Check
                      size={13}
                      strokeWidth={2.25}
                      aria-hidden="true"
                      focusable="false"
                      className="shrink-0"
                    />
                  )}

                  {isStepDraggable && (
                    <span className="inline-flex items-center gap-2 ml-1 pl-1.5 border-l border-white/25 shrink-0">
                      <button
                        type="button"
                        draggable={false}
                        disabled={!canMoveLeft}
                        onDragStart={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          shiftPreasignado(step.proceso_id, -1);
                        }}
                        aria-label={`Mover ${zoneLabel} antes en el circuito`}
                        title="Mover antes"
                        className="inline-flex items-center justify-center w-6 h-6 rounded text-white/95 hover:bg-white/20 active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                      >
                        <ChevronLeft
                          size={14}
                          strokeWidth={2}
                          aria-hidden="true"
                          focusable="false"
                        />
                      </button>
                      <button
                        type="button"
                        draggable={false}
                        disabled={!canMoveRight}
                        onDragStart={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          shiftPreasignado(step.proceso_id, 1);
                        }}
                        aria-label={`Mover ${zoneLabel} después en el circuito`}
                        title="Mover después"
                        className="inline-flex items-center justify-center w-6 h-6 rounded text-white/95 hover:bg-white/20 active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                      >
                        <ChevronRight
                          size={14}
                          strokeWidth={2}
                          aria-hidden="true"
                          focusable="false"
                        />
                      </button>
                    </span>
                  )}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    );
  }

  // ============================================================================
  // MODO COMPACT (Estado 2 · Hover): 1 fila sin Shift+Scroll, comprime TERMINADO
  // ============================================================================
  let collapsedTerminados: CircuitoTimelineStep[] = [];
  let visibleCompactSteps = steps;

  if (steps.length > MAX_COMPACT_SLOTS) {
    let leadingTerminados = 0;
    while (
      leadingTerminados < steps.length &&
      (steps[leadingTerminados].status === 'TERMINADO' ||
        steps[leadingTerminados].status === 'TERMINADO_OTRA_ZONA')
    ) {
      leadingTerminados++;
    }
    const excess = steps.length - (MAX_COMPACT_SLOTS - 1);
    if (leadingTerminados >= 2 && excess > 0) {
      const safeCollapseCount = Math.min(
        leadingTerminados,
        Math.max(2, excess),
        steps.length - 1
      );
      collapsedTerminados = steps.slice(0, safeCollapseCount);
      visibleCompactSteps = steps.slice(safeCollapseCount);
    }
  }

  const hasCollapsedSummary = collapsedTerminados.length > 0;
  const collapsedSummaryTitle = hasCollapsedSummary
    ? `${collapsedTerminados.length} terminados: ${collapsedTerminados
        .map((s) =>
          s.status === 'TERMINADO_OTRA_ZONA'
            ? `${s.zone_name || 'Zona'} (otra zona)`
            : s.zone_name || 'Zona'
        )
        .join(' → ')} (Hacé clic en la unidad para ver todo el recorrido)`
    : '';
  const collapsedOffset = collapsedTerminados.length;

  return (
    <div
      role="list"
      aria-label="Recorrido de la unidad en planta"
      data-timeline-mode="compact"
      onClick={(e) => e.stopPropagation()}
      className={`flex items-center w-full overflow-hidden border-t ${containerThemeClass} px-2.5 py-2 ${className}`}
    >
      <div className="flex items-center gap-1 min-w-0 w-full">
        {hasCollapsedSummary && (
          <div
            role="listitem"
            title={collapsedSummaryTitle}
            aria-label={`${collapsedTerminados.length} procesos terminados previos`}
            className={`inline-flex items-center justify-center gap-1 shrink-0 h-[26px] rounded-md px-2 select-none cursor-default ${themeMap.TERMINADO}`}
          >
            <Check
              size={14}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="shrink-0"
            />
            <span className="font-mono text-[11px] leading-none font-bold">
              {collapsedTerminados.length}
            </span>
          </div>
        )}

        {visibleCompactSteps.map((step, idx) => {
          const showLeadingChevron = hasCollapsedSummary || idx > 0;
          const realStepNumber = collapsedOffset + idx + 1;
          const isPreasignado = step.status === 'PREASIGNADO';
          const isStepDraggable = canDragPreasignados && isPreasignado;
          const isBeingDragged = draggingId === step.proceso_id;
          const isDropTarget =
            dragOverId === step.proceso_id && draggingId !== step.proceso_id;
          const { zoneLabel, stepTitle, ariaLabel } = buildStepMeta(
            step,
            isStepDraggable
          );

          return (
            <React.Fragment key={step.proceso_id}>
              {showLeadingChevron && (
                <ChevronRight
                  size={14}
                  strokeWidth={2}
                  aria-hidden="true"
                  focusable="false"
                  className={`shrink-0 ${separatorClass}`}
                />
              )}
              <div
                role="listitem"
                tabIndex={isStepDraggable ? 0 : undefined}
                draggable={isStepDraggable}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => handleKeyboardShift(e, step)}
                onDragStart={(e) => {
                  if (!isStepDraggable) {
                    e.preventDefault();
                    return;
                  }
                  e.stopPropagation();
                  setDraggingId(step.proceso_id);
                  try {
                    e.dataTransfer.setData(TIMELINE_STEP_DRAG_MIME, step.proceso_id);
                    e.dataTransfer.setData('text/plain', step.proceso_id);
                    e.dataTransfer.effectAllowed = 'move';
                  } catch {
                    // ignore dataTransfer restrictions
                  }
                }}
                onDragOver={(e) => {
                  if (!isStepDraggable || !draggingId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverId !== step.proceso_id) {
                    setDragOverId(step.proceso_id);
                  }
                }}
                onDragLeave={(e) => {
                  e.stopPropagation();
                  if (dragOverId === step.proceso_id) {
                    setDragOverId(null);
                  }
                }}
                onDrop={(e) => {
                  if (!isStepDraggable) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const droppedId =
                    e.dataTransfer.getData(TIMELINE_STEP_DRAG_MIME) || draggingId;
                  setDraggingId(null);
                  setDragOverId(null);
                  if (droppedId) {
                    commitMove(droppedId, step.proceso_id);
                  }
                }}
                onDragEnd={(e) => {
                  e.stopPropagation();
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                title={stepTitle}
                aria-label={ariaLabel}
                className={`inline-flex items-center justify-center gap-1 flex-1 min-w-0 h-[26px] rounded-md px-1.5 select-none transition-[opacity,transform,filter,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                  themeMap[step.status]
                } ${
                  isStepDraggable
                    ? 'cursor-grab active:cursor-grabbing hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-1'
                    : 'cursor-default'
                } ${isBeingDragged ? 'opacity-45 scale-95' : ''} ${
                  isDropTarget ? 'ring-2 ring-amber-300 brightness-125' : ''
                }`}
              >
                <span
                  className={`inline-flex items-center justify-center min-w-[16px] h-[16px] px-0.5 rounded font-mono text-[10.5px] font-bold leading-none shrink-0 ${resolveIndexPillClass(
                    theme,
                    step.status
                  )}`}
                  aria-hidden="true"
                >
                  {realStepNumber}
                </span>
                <span className="text-[11px] leading-none tracking-tight truncate">
                  {zoneLabel}
                </span>
                {step.status === 'TERMINADO_OTRA_ZONA' && (
                  <Check
                    size={12}
                    strokeWidth={2.25}
                    aria-hidden="true"
                    focusable="false"
                    className="shrink-0"
                  />
                )}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
