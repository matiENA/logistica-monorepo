import React from 'react';
import { ArrowRight, CheckCircle2, MessageSquare, QrCode, Send } from 'lucide-react';
import type { PlaneacionCard } from '../../types/planeacion';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { splitHourAndDate } from '../common/CardTimestamp';
import { CardInterventionBadge } from '../common/CardInterventionBadge';
import {
  formatPendientesPillLabel,
  resolveCardResponsable,
  resolveCardTimestampMeta,
  resolveFinalizadoBadgeAccent,
  resolveLocationMeta,
} from '../../utils/cardStatusMeta';

interface QrTerminadosTabProps {
  terminados: PlaneacionCard[];
  loading: boolean;
  onSelectTerminado: (card: PlaneacionCard) => void;
}

function formatFinishTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? `${parts.hour} ${parts.date}` : '';
}

export const QrTerminadosTab: React.FC<QrTerminadosTabProps> = ({
  terminados,
  loading,
  onSelectTerminado,
}) => {
  if (!loading && terminados.length === 0) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center space-y-3 shadow-xs">
        <div className="w-12 h-12 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300">
          <CheckCircle2 className="w-6 h-6" strokeWidth={2} aria-hidden="true" />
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
        const locMeta = resolveLocationMeta({
          isHold: false,
          isFinalizado: true,
          isReservado: false,
          isTrabajando: false,
          currentZone: card.zone_name,
        });
        const tzMeta = resolveCardTimestampMeta({
          isHold: false,
          isReservado: false,
          isTrabajando: false,
          isFinalizado: true,
          salioConPendientes: Boolean(card.salio_con_pendientes),
          salidaAt: card.salida_at,
        });
        const responsableLabel = resolveCardResponsable({
          encargadoNombre: card.encargado_nombre,
          usuariosNombres: card.usuarios_nombres,
          ubicacionResponsable: card.ubicacion_responsable,
        });
        const badgeAccent = resolveFinalizadoBadgeAccent({
          isEntregado,
          salioConPendientes: Boolean(card.salio_con_pendientes),
        });

        return (
          <button
            key={card.proceso_id}
            type="button"
            onClick={() => onSelectTerminado(card)}
            className={`w-full text-left rounded-2xl bg-white dark:bg-[#11161F] border p-3.5 shadow-xs space-y-2.5 transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
              isEntregado
                ? 'border-sky-300 dark:border-sky-700/80 hover:border-sky-500'
                : nextDestName
                ? 'border-amber-300 dark:border-amber-700/70 hover:border-amber-500'
                : 'border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-300">
                  <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                  <span>{card.box_name || 'Terminado'}</span>
                </span>

                {card.salio_con_pendientes && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-amber-700/40 bg-amber-100 text-[#78350F] dark:border-amber-400/50 dark:bg-amber-500/20 dark:text-amber-200">
                    {formatPendientesPillLabel('salida', card.tareas_pendientes_count)}
                  </span>
                )}

                {isEntregado && nextDestName ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-900 dark:bg-sky-950/80 dark:text-sky-200">
                    <Send className="w-3 h-3" strokeWidth={2} aria-hidden="true" />
                    <span>
                      Entregado → {nextDestName}
                      {card.entregado_at ? ` · ${formatFinishTime(card.entregado_at)}` : ''}
                    </span>
                  </span>
                ) : nextDestName ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200">
                    <ArrowRight className="w-3 h-3" strokeWidth={2} aria-hidden="true" />
                    <span>Siguiente: {nextDestName}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    Última etapa
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-wrap items-end gap-2 min-w-0 flex-1">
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

              {hasTractor && (
                <div
                  aria-hidden="true"
                  className="w-12 h-12 rounded-xl bg-slate-50 dark:bg-white border border-slate-300 flex flex-col items-center justify-center text-slate-950 shrink-0"
                >
                  <QrCode className="w-6 h-6" strokeWidth={2} />
                  <span className="text-[9px] font-mono font-bold leading-none mt-0.5">QR</span>
                </div>
              )}
            </div>

            {/* Badge unificado de última ubicación: ZONA + BOX + TZ TERMINADO + Usuario responsable */}
            <CardInterventionBadge
              theme="auto"
              accent={badgeAccent}
              density="comfortable"
              locationLabel={locMeta.shortLabel}
              locationKind="last_intervention"
              zoneName={card.zone_name || 'Sin Zona'}
              boxName={card.box_name}
              timestampMeta={tzMeta}
              userName={responsableLabel}
            />

            {(notesCount > 0 || isEntregado) && (
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-1.5 min-w-0">
                  {isEntregado && (
                    <span className="truncate text-sky-800 dark:text-sky-300 font-medium">
                      Entregó {card.entregado_por_nombre || 'Encargado'} · Esperando recibido
                    </span>
                  )}
                </div>

                {notesCount > 0 && (
                  <span className="inline-flex items-center gap-1 font-numeric shrink-0">
                    <MessageSquare className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                    <span>{notesCount}</span>
                  </span>
                )}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
};
