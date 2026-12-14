import React, { useRef, useState } from 'react';
import { CheckCircle2, ChevronsRight, MapPin, MessageSquare } from 'lucide-react';
import type { EstadoBox, PlaneacionCard } from '../../types/planeacion';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { CardTimestamp } from '../common/CardTimestamp';
import { CardEncargadoBadge } from '../common/CardEncargadoBadge';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import { resolveCardTimestampMeta, resolveLocationMeta } from '../../utils/cardStatusMeta';

interface QrSwipeableBoxUnitRowProps {
  card: PlaneacionCard;
  estado: EstadoBox;
  currentUserId?: string | null;
  isFocused?: boolean;
  busyAsignacionProcesoId?: string | null;
  onCompleteAsignacion?: (procesoId: string) => void;
  onTapUnit: () => void;
  onSwipeToTerminados: () => void;
}

const SWIPE_THRESHOLD_PX = 92;
const MAX_SWIPE_PX = 148;
const LOCK_DELTA_PX = 10;

export const QrSwipeableBoxUnitRow: React.FC<QrSwipeableBoxUnitRowProps> = ({
  card,
  estado,
  currentUserId = null,
  isFocused = false,
  busyAsignacionProcesoId = null,
  onCompleteAsignacion,
  onTapUnit,
  onSwipeToTerminados,
}) => {
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const axisLockRef = useRef<'none' | 'x' | 'y'>('none');
  const didSwipeRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    startXRef.current = e.clientX;
    startYRef.current = e.clientY;
    axisLockRef.current = 'none';
    didSwipeRef.current = false;
    pointerIdRef.current = e.pointerId;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    const dx = e.clientX - startXRef.current;
    const dy = e.clientY - startYRef.current;

    if (axisLockRef.current === 'none') {
      if (Math.abs(dx) < LOCK_DELTA_PX && Math.abs(dy) < LOCK_DELTA_PX) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        axisLockRef.current = 'y';
        return;
      }
      axisLockRef.current = 'x';
      didSwipeRef.current = true;
      setIsDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer capture unavailable
      }
    }

    if (axisLockRef.current !== 'x') return;
    const clamped = Math.max(-MAX_SWIPE_PX, Math.min(MAX_SWIPE_PX, dx));
    setOffsetX(clamped);
  };

  const finishSwipe = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    const reached = Math.abs(offsetX) >= SWIPE_THRESHOLD_PX;
    pointerIdRef.current = null;
    axisLockRef.current = 'none';
    setIsDragging(false);
    setOffsetX(0);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (reached) {
      onSwipeToTerminados();
    }
  };

  const handleClick = () => {
    if (didSwipeRef.current) {
      didSwipeRef.current = false;
      return;
    }
    onTapUnit();
  };

  const hasTractor = Boolean(card.tractor_plate);
  const hasSemi = Boolean(card.semi_plate);
  const notesCount = card.notes_count ?? card.notes?.length ?? 0;
  const swipingRight = offsetX > 0;
  const thresholdReached = Math.abs(offsetX) >= SWIPE_THRESHOLD_PX;
  const locationMeta = resolveLocationMeta({
    isHold: false,
    isFinalizado: false,
    isReservado: false,
    isTrabajando: true,
    currentZone: card.zone_name,
  });
  const timestampMeta = resolveCardTimestampMeta({
    isHold: false,
    isReservado: false,
    isTrabajando: true,
    isFinalizado: false,
    inicioAt: card.inicio_at,
    llegadaAt: card.llegada_at,
  });

  return (
    <div
      data-qr-card-id={card.proceso_id}
      className={`relative overflow-hidden select-none ${
        isFocused ? 'ring-2 ring-inset ring-emerald-500 dark:ring-emerald-400' : ''
      }`}
    >
      {/* Fondo revelado al deslizar -> Pasar a Terminados */}
      <div
        aria-hidden="true"
        className={`absolute inset-0 flex items-center px-4 transition-colors ${
          swipingRight ? 'justify-start' : 'justify-end'
        } ${
          thresholdReached
            ? 'bg-[#047857] text-white'
            : 'bg-emerald-600/85 text-white'
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider">
          <CheckCircle2 className="w-5 h-5 shrink-0" strokeWidth={2} />
          <span>{thresholdReached ? 'Soltar → Terminados' : 'Pasar a Terminados'}</span>
        </div>
      </div>

      {/* Contenido deslizable de la unidad */}
      <div
        role="button"
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishSwipe}
        onPointerCancel={finishSwipe}
        onClick={handleClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onTapUnit();
          }
        }}
        style={{
          transform: `translate3d(${offsetX}px, 0, 0)`,
          transition: isDragging ? 'none' : 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
          touchAction: 'pan-y',
        }}
        className="relative bg-white dark:bg-[#11161F] hover:bg-slate-50 dark:hover:bg-slate-800/60 px-3.5 py-3 space-y-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
      >
        <div className="flex flex-wrap items-end gap-2">
          {hasTractor && (
            <UnitLicensePlate
              plate={card.tractor_plate}
              label="Tractor"
              size="sm"
              numberValue={card.tractor_n}
            />
          )}
          {hasSemi && (
            <UnitLicensePlate
              plate={card.semi_plate}
              label="Semi"
              size="sm"
              numberValue={card.semi_n}
            />
          )}
        </div>

        {/* Fila de ubicación actual y estado con títulos WCAG 2.2 AA */}
        <div className="flex items-center justify-between gap-2 text-[11px] leading-tight">
          <span className="inline-flex items-center gap-1 min-w-0">
            <MapPin
              size={11}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="text-[#166534] dark:text-emerald-300 shrink-0"
            />
            <span className="font-mono text-[9.5px] font-extrabold uppercase tracking-wider text-[#166534] dark:text-emerald-300 shrink-0">
              {locationMeta.shortLabel}
            </span>
            <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate">
              {card.zone_name || 'Sin Zona'}
              {card.box_name ? ` · ${card.box_name}` : ''}
            </span>
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide ${
                estado === 'adentro'
                  ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-300'
                  : 'bg-amber-100 text-amber-950 dark:bg-amber-950/80 dark:text-amber-200'
              }`}
            >
              {estado}
            </span>

            <CardTimestamp
              iso={timestampMeta.iso}
              theme="auto"
              size="sm"
              label={timestampMeta.label}
              labelTone={timestampMeta.tone}
              icon={timestampMeta.icon}
              title={timestampMeta.tooltip}
            />

            {!(card.asignaciones_zona && card.asignaciones_zona.length > 0) &&
              card.encargado_nombre && (
                <CardEncargadoBadge
                  name={card.encargado_nombre}
                  confirmed
                  theme="auto"
                  size="xs"
                />
              )}

            {notesCount > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-numeric text-slate-600 dark:text-slate-300">
                <MessageSquare className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                <span>{notesCount}</span>
              </span>
            )}
          </div>

          <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
            <ChevronsRight className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
            <span>Deslizar</span>
          </span>
        </div>

        {card.asignaciones_zona && card.asignaciones_zona.length > 0 && (
          <ZoneAsignacionesChecklist
            asignaciones={card.asignaciones_zona}
            currentUserId={currentUserId}
            interactive
            isZoneActive
            busyProcesoId={busyAsignacionProcesoId}
            theme="auto"
            compact
            onCompleteOwn={onCompleteAsignacion}
          />
        )}
      </div>
    </div>
  );
};
