import React, { useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronsRight, Plus, QrCode } from 'lucide-react';
import type { EstadoBox, PlaneacionCard } from '../../types/planeacion';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { CardTimestamp } from '../common/CardTimestamp';
import { CardEncargadoBadge } from '../common/CardEncargadoBadge';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import {
  areAllZoneAsignacionesCompleted,
  resolveCardTimestampMeta,
} from '../../utils/cardStatusMeta';

interface QrSwipeableBoxUnitRowProps {
  card: PlaneacionCard;
  estado: EstadoBox;
  /** Número de box ("01", "02") renderizado únicamente en la primera unidad del box */
  boxShortCode?: string | null;
  onQuickAddToBox?: () => void;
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
  boxShortCode = null,
  onQuickAddToBox,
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
  const showReadyQrBadge = hasTractor && areAllZoneAsignacionesCompleted(card.asignaciones_zona);
  const swipingRight = offsetX > 0;
  const thresholdReached = Math.abs(offsetX) >= SWIPE_THRESHOLD_PX;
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
            ? 'bg-[#065F46] text-white'
            : 'bg-[#047857] text-white'
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider">
          <CheckCircle2 className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
          {thresholdReached ? (
            <span className="inline-flex items-center gap-1.5">
              <span>Soltar</span>
              <ArrowRight size={16} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
              <span>Terminados</span>
            </span>
          ) : (
            <span>Terminados</span>
          )}
        </div>
      </div>

      {/* Contenido deslizable de la unidad (con affordance lateral visible) */}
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
        className="relative bg-white dark:bg-[#11161F] hover:bg-slate-50 dark:hover:bg-slate-800/60 px-3.5 py-3 space-y-2 cursor-pointer border-r-[3px] border-r-emerald-600/45 dark:border-r-emerald-400/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400"
      >
        {/* Fila 1: [00 solo 1ª unidad] + [adentro/afuera] (izq) | hh:mm dd/mm + [+] (der) */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {boxShortCode && (
              <span className="text-xl leading-none font-numeric font-bold text-slate-900 dark:text-white tabular-nums shrink-0">
                {boxShortCode}
              </span>
            )}
            <span
              className={`px-2 py-0.5 rounded-md font-mono text-[11.5px] font-bold uppercase tracking-wider shrink-0 ${
                estado === 'adentro'
                  ? 'bg-emerald-100 text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-200'
                  : 'bg-amber-100 text-[#78350F] dark:bg-amber-500/20 dark:text-amber-200'
              }`}
            >
              {estado}
            </span>
            {!(card.asignaciones_zona && card.asignaciones_zona.length > 0) &&
              card.encargado_nombre && (
                <CardEncargadoBadge
                  name={card.encargado_nombre}
                  confirmed
                  theme="auto"
                  size="xs"
                  className="max-w-[110px]"
                />
              )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {showReadyQrBadge && (
              <span
                aria-label="QR de entrega listo"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-400 dark:border-slate-500 bg-slate-50 dark:bg-slate-800/80 text-xs font-mono font-bold text-[#0F172A] dark:text-slate-100 leading-none"
              >
                <QrCode size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>QR</span>
              </span>
            )}
            <CardTimestamp
              iso={timestampMeta.iso}
              theme="auto"
              size="sm"
              minimalRepose
              title={timestampMeta.tooltip}
            />
            {onQuickAddToBox && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickAddToBox();
                }}
                aria-label="Agregar otra unidad a este box"
                className="w-8 h-8 rounded-lg border border-slate-400 dark:border-slate-600 bg-white dark:bg-[#0B1018] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400"
              >
                <Plus className="w-4 h-4" strokeWidth={2} aria-hidden="true" focusable="false" />
              </button>
            )}
          </div>
        </div>

        {/* Fila 2: 2 Patentes lado a lado + chevron sutil de deslizable */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex flex-row flex-wrap items-end gap-2 min-w-0">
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

          <ChevronsRight
            size={16}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className="text-emerald-700/70 dark:text-emerald-400/70 shrink-0"
          />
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
            showHeader={false}
            onCompleteOwn={onCompleteAsignacion}
          />
        )}
      </div>
    </div>
  );
};
