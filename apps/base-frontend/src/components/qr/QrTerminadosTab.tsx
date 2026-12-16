import React from 'react';
import { ArrowRight, CheckCircle2, MessageSquare, QrCode, Send } from 'lucide-react';
import type { PlaneacionCard } from '../../types/planeacion';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { CardTimestamp, splitHourAndDate } from '../common/CardTimestamp';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import {
  resolveCardTimestampMeta,
} from '../../utils/cardStatusMeta';

interface QrTerminadosTabProps {
  terminados: PlaneacionCard[];
  currentUserId?: string | null;
  currentZoneId?: string | null;
  focusProcesoId?: string | null;
  busyAsignacionProcesoId?: string | null;
  loading: boolean;
  onCompleteAsignacion?: (procesoId: string) => void;
  onSelectTerminado: (card: PlaneacionCard) => void;
}

function formatFinishTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? `${parts.hour} ${parts.date}` : '';
}

export const QrTerminadosTab: React.FC<QrTerminadosTabProps> = ({
  terminados,
  currentUserId = null,
  currentZoneId = null,
  focusProcesoId = null,
  busyAsignacionProcesoId = null,
  loading,
  onCompleteAsignacion,
  onSelectTerminado,
}) => {
  if (!loading && terminados.length === 0) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center space-y-3 shadow-xs">
        <div className="w-12 h-12 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-600 flex items-center justify-center text-slate-600 dark:text-slate-300">
          <CheckCircle2 className="w-6 h-6" strokeWidth={2} aria-hidden="true" focusable="false" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Sin unidades terminadas
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Cuando finalices una unidad o quede pendiente de entrega a otra zona aparecerá aquí.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {terminados.map((card) => {
        const hasTractor = Boolean(card.tractor_plate);
        const hasSemi = Boolean(card.semi_plate);
        const notesCount = card.notes_count ?? card.notes?.length ?? 0;
        const nextDestName =
          card.siguiente_destino?.zone_name || card.entregado_destino_zone_name || null;
        const isEntregado = Boolean(card.entregado_at);
        const isMyZoneCard = Boolean(!currentZoneId || card.zone_id === currentZoneId);
        const isFocused = Boolean(focusProcesoId && card.proceso_id === focusProcesoId);
        const hasOwnOpenTask = Boolean(
          isMyZoneCard &&
            currentUserId &&
            card.asignaciones_zona?.some(
              (a) => a.encargado_id === currentUserId && a.estado !== 'TERMINADO' && !a.termino_at
            )
        );
        const tzMeta = resolveCardTimestampMeta({
          isHold: false,
          isReservado: false,
          isTrabajando: false,
          isFinalizado: true,
          salidaAt: card.salida_at,
        });

        return (
          <article
            key={card.proceso_id}
            data-qr-card-id={card.proceso_id}
            className={`w-full text-left rounded-2xl bg-white dark:bg-[#11161F] border p-3.5 shadow-xs space-y-2.5 transition-all ${
              isFocused
                ? 'ring-2 ring-[#047857] border-[#047857] dark:ring-emerald-400 dark:border-emerald-400'
                : hasOwnOpenTask
                ? 'border-amber-600/80 dark:border-amber-400/70'
                : isEntregado
                ? 'border-sky-700/70 dark:border-sky-400/70 hover:border-sky-600 dark:hover:border-sky-300'
                : nextDestName
                ? 'border-amber-600/80 dark:border-amber-400/70 hover:border-amber-700 dark:hover:border-amber-300'
                : 'border-slate-400 dark:border-slate-600 hover:border-slate-500 dark:hover:border-slate-400'
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectTerminado(card)}
              className="w-full text-left space-y-2.5 cursor-pointer active:scale-[0.99] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] rounded-xl"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap min-w-0 text-xs">
                  <span className="inline-flex items-center gap-1 font-mono font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-300">
                    <CheckCircle2 size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                    <span>{card.box_name || 'Terminado'}</span>
                  </span>

                  {hasOwnOpenTask && (
                    <span className="font-mono text-[11.5px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                      · Tarea pendiente
                    </span>
                  )}

                  {isEntregado && nextDestName ? (
                    <span className="inline-flex items-center gap-1 font-medium text-sky-800 dark:text-sky-300 flex-wrap">
                      <Send size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                      <span>Entregado</span>
                      <ArrowRight size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                      <span>
                        {nextDestName}
                        {card.entregado_at ? ` · ${formatFinishTime(card.entregado_at)}` : ''}
                      </span>
                    </span>
                  ) : nextDestName ? (
                    <span className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300">
                      <ArrowRight size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                      <span>Siguiente: {nextDestName}</span>
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {hasTractor && (
                    <span
                      aria-hidden="true"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-400 dark:border-slate-500 bg-slate-50 dark:bg-slate-800/80 text-xs font-mono font-bold text-[#0F172A] dark:text-slate-100 leading-none"
                    >
                      <QrCode size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                      <span>QR</span>
                    </span>
                  )}
                  <CardTimestamp
                    iso={tzMeta.iso}
                    theme="auto"
                    size="sm"
                    minimalRepose
                    title={tzMeta.tooltip}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-2 min-w-0">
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

              {(notesCount > 0 || isEntregado) && (
                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isEntregado && (
                      <span className="truncate text-sky-800 dark:text-sky-300 font-medium">
                        Entregó {card.entregado_por_nombre || 'Encargado'} · Esperando recibido
                      </span>
                    )}
                  </div>

                  {notesCount > 0 && (
                    <span className="inline-flex items-center gap-1 font-numeric shrink-0">
                      <MessageSquare size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                      <span>{notesCount}</span>
                    </span>
                  )}
                </div>
              )}
            </button>

            {isMyZoneCard && card.asignaciones_zona && card.asignaciones_zona.length > 0 && (
              <ZoneAsignacionesChecklist
                asignaciones={card.asignaciones_zona}
                currentUserId={currentUserId}
                interactive={Boolean(onCompleteAsignacion)}
                isZoneActive={false}
                busyProcesoId={busyAsignacionProcesoId}
                theme="auto"
                compact
                onCompleteOwn={onCompleteAsignacion}
              />
            )}
          </article>
        );
      })}
    </div>
  );
};
