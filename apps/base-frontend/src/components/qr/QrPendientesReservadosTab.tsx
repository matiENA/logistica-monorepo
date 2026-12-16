import React from 'react';
import { Clock, QrCode, Send } from 'lucide-react';
import type { PlaneacionHold } from '../../types/planeacion';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { CardTimestamp, splitHourAndDate } from '../common/CardTimestamp';
import { CardEncargadoBadge } from '../common/CardEncargadoBadge';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import { CardInterventionBadge } from '../common/CardInterventionBadge';
import {
  isCardEncargadoConfirmed,
  resolveCardTimestampMeta,
  resolveLocationMeta,
} from '../../utils/cardStatusMeta';
import { partitionPendientesByUserUuid } from '../../utils/pendientesPartition';

function formatHandoverTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? parts.hour : '';
}

interface QrPendientesReservadosTabProps {
  pendientes: PlaneacionHold[];
  currentUserId?: string | null;
  zoneName?: string | null;
  focusHoldId?: string | null;
  busyAsignacionProcesoId?: string | null;
  loading: boolean;
  onCompleteAsignacion?: (procesoId: string) => void;
  onOpenPendienteActions: (hold: PlaneacionHold) => void;
  onGoToScanner: () => void;
}

export const QrPendientesReservadosTab: React.FC<QrPendientesReservadosTabProps> = ({
  pendientes,
  currentUserId,
  zoneName = null,
  focusHoldId = null,
  busyAsignacionProcesoId = null,
  loading,
  onCompleteAsignacion,
  onOpenPendienteActions,
  onGoToScanner,
}) => {
  if (!loading && pendientes.length === 0) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center space-y-4 shadow-xs">
        <div className="w-12 h-12 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-600 flex items-center justify-center text-slate-700 dark:text-slate-200">
          <Clock className="w-6 h-6" strokeWidth={2} aria-hidden="true" focusable="false" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Sin unidades pendientes
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Escaneá un QR al llegar una unidad o esperá una preasignación de Coordinación.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToScanner}
          className="w-full h-12 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] border border-transparent text-white font-semibold text-base inline-flex items-center justify-center gap-2 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
        >
          <QrCode className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
          <span>Ir al Escáner QR</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Pendientes (Acercándose primero + Preasignados — partición disjunta Mis asignaciones + Zona) */}
      {pendientes.length > 0 && (() => {
        const { mine: misAsignaciones, zone: zonaPendientes } = partitionPendientesByUserUuid(
          pendientes,
          currentUserId
        );
        const resolvedZoneLabel =
          zoneName?.trim() ||
          pendientes.find((h) => h.zone_name?.trim())?.zone_name?.trim() ||
          'Zona';
        const renderHoldCard = (hold: PlaneacionHold) => {
          const hasTractor = Boolean(hold.tractor_plate);
          const hasSemi = Boolean(hold.semi_plate);
          const isApproaching = hold.ubicacion_actual_estado === 'RESERVADO';
          const isEnCamino = Boolean(hold.entrega_en_camino);
          const isFocused = Boolean(focusHoldId && hold.hold_id === focusHoldId);
          const originZone = hold.ubicacion_actual_zone || hold.salida_origen_zone || null;
          const originBox = hold.ubicacion_actual_box || hold.salida_origen_box || null;
          const isEnOtraZona = Boolean(hold.en_proceso_activo);
          const isEstacionado =
            !isApproaching &&
            !isEnOtraZona &&
            (hold.ubicacion_actual_estado === 'ESTACIONADO' || Boolean(hold.estacionamiento_nombre));
          const isFreed = !isApproaching && !isEnOtraZona && Boolean(hold.liberado_circuito);
          const locMeta = resolveLocationMeta({
            isHold: true,
            isEstacionado,
            isApproaching,
            isFinalizado: false,
            isReservado: isApproaching,
            isTrabajando: false,
            enProcesoActivo: isEnOtraZona,
            originZone,
            currentZone: hold.zone_name,
          });
          const tzMeta = resolveCardTimestampMeta({
            isHold: true,
            isReservado: isApproaching,
            isTrabajando: false,
            isFinalizado: false,
            isInterrumpido: Boolean(hold.ubicacion_interrumpida),
            enProcesoActivo: isEnOtraZona,
            liberadoCircuito: isFreed,
            salidaPreviaAt: hold.salida_previa_at,
            ubicacionActualAt: hold.ubicacion_actual_at,
            ubicacionActualEstado: hold.ubicacion_actual_estado,
            createdAt: hold.created_at,
          });
          const hasPriorOrOtherBoxInfo =
            isApproaching || isEnOtraZona || isEstacionado || Boolean(originZone || hold.salida_previa_at);
          const interventionAccent = isApproaching
            ? 'sky'
            : isEnOtraZona
            ? 'amber'
            : isEstacionado || isEnCamino
            ? 'sky'
            : hold.ubicacion_interrumpida
            ? 'danger'
            : isFreed
            ? 'emerald'
            : 'neutral';

          return (
            <article
              key={hold.hold_id}
              data-qr-card-id={hold.hold_id}
              className={`rounded-2xl border p-3.5 shadow-xs space-y-3 ${
                isFocused
                  ? 'bg-white dark:bg-[#11161F] border-[#047857] ring-2 ring-emerald-500/35 dark:border-emerald-400'
                  : isApproaching
                  ? 'border-[#2563EB] dark:border-blue-400/70 bg-blue-50/70 dark:bg-[#101C33]'
                  : isEnOtraZona
                  ? 'bg-white dark:bg-[#11161F] border-amber-600/80 dark:border-amber-400/70'
                  : isEnCamino
                  ? 'bg-white dark:bg-[#11161F] border-sky-700/70 dark:border-sky-400/70'
                  : isFreed
                  ? 'border-[#047857] dark:border-emerald-400/70 bg-emerald-50/60 dark:bg-[#072E24]'
                  : 'bg-white dark:bg-[#11161F] border-slate-400 dark:border-slate-600 border-l-[3px] border-l-amber-600 dark:border-l-amber-400'
              }`}
            >
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-end gap-2">
                  {hasTractor && (
                    <UnitLicensePlate
                      plate={hold.tractor_plate}
                      label="Tractor"
                      size="sm"
                      numberValue={hold.tractor_n}
                    />
                  )}
                  {hasSemi && (
                    <UnitLicensePlate
                      plate={hold.semi_plate}
                      label="Semi"
                      size="sm"
                      numberValue={hold.semi_n}
                    />
                  )}
                </div>

                {/* Badge con accent color si se acerca, está en otra zona, estacionado o conserva última intervención */}
                {hasPriorOrOtherBoxInfo ? (
                  <CardInterventionBadge
                    theme="auto"
                    accent={interventionAccent}
                    density="comfortable"
                    locationLabel={locMeta.shortLabel}
                    locationKind={
                      isApproaching
                        ? 'approaching'
                        : locMeta.mode === 'ACTIVA_OTRA_ZONA'
                        ? 'other_zone'
                        : locMeta.mode === 'ESTACIONADO'
                        ? 'parked'
                        : 'last_intervention'
                    }
                    zoneName={
                      isApproaching
                        ? hold.acercandose_zone_name || originZone || hold.zone_name || 'Sin Zona'
                        : originZone || hold.zone_name || 'Sin Zona'
                    }
                    boxName={isApproaching || isEstacionado ? '' : originBox}
                    timestampMeta={tzMeta}
                    userName={hold.ubicacion_responsable}
                  />
                ) : (
                  <div className="flex items-center justify-end text-xs leading-tight">
                    <CardTimestamp
                      iso={tzMeta.iso}
                      theme="auto"
                      size="sm"
                      minimalRepose
                      title={tzMeta.tooltip}
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {isApproaching ? (
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#1E40AF] dark:text-blue-300">
                      Acercándose
                    </span>
                  ) : isEnCamino ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-800 dark:text-sky-300">
                      <Send size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                      <span>
                        En camino desde {hold.entregado_desde_zone_name || 'zona previa'}
                        {hold.entregado_at ? ` · ${formatHandoverTime(hold.entregado_at)}` : ''}
                      </span>
                    </span>
                  ) : (
                    <span
                      className={`font-mono text-xs font-semibold uppercase tracking-wider ${
                        isFreed
                          ? 'text-[#065F46] dark:text-emerald-300'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Preasignado
                    </span>
                  )}
                  {!(hold.asignaciones_zona && hold.asignaciones_zona.length > 0) &&
                    hold.encargado_nombre && (
                      <CardEncargadoBadge
                        name={hold.encargado_nombre}
                        confirmed={isCardEncargadoConfirmed({
                          isHold: !isApproaching,
                          encargadoConfirmadoAt: hold.encargado_confirmado_at,
                        })}
                        theme="auto"
                        size="sm"
                      />
                    )}
                </div>

                {hold.asignaciones_zona && hold.asignaciones_zona.length > 0 && (
                  <ZoneAsignacionesChecklist
                    asignaciones={hold.asignaciones_zona}
                    currentUserId={currentUserId}
                    interactive={Boolean(onCompleteAsignacion)}
                    isZoneActive={isApproaching}
                    busyProcesoId={busyAsignacionProcesoId}
                    theme="auto"
                    compact
                    onCompleteOwn={onCompleteAsignacion}
                  />
                )}

                {(() => {
                  const notePreview =
                    (hold.notes && hold.notes.length > 0
                      ? hold.notes[hold.notes.length - 1]?.texto
                      : null) || hold.nota_planificacion;
                  if (!notePreview) return null;
                  return (
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-300 dark:border-slate-700 px-2.5 py-2 text-[13px] leading-snug line-clamp-2 text-slate-800 dark:text-slate-200">
                      {notePreview}
                    </div>
                  );
                })()}

                {(() => {
                  const hasMerged = Boolean(hold.asignaciones_zona && hold.asignaciones_zona.length > 1);
                  const isUserInMerged =
                    hasMerged &&
                    Boolean(
                      currentUserId &&
                        hold.asignaciones_zona!.some(
                          (a) => a.encargado_id === currentUserId && a.estado === 'PENDIENTE'
                        )
                    );
                  const isOtherEncargado = hasMerged
                    ? Boolean(currentUserId && !isUserInMerged)
                    : Boolean(
                        currentUserId && hold.encargado_id && hold.encargado_id !== currentUserId
                      );
                  return (
                    <button
                      type="button"
                      disabled={isOtherEncargado}
                      onClick={() => onOpenPendienteActions(hold)}
                      className={`w-full h-12 px-4 rounded-xl font-semibold text-base inline-flex items-center justify-center transition-all active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] ${
                        isFocused && !isOtherEncargado
                          ? 'bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] text-white border border-transparent'
                          : 'border border-slate-500 dark:border-slate-500 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-[#0F172A] dark:text-white'
                      }`}
                    >
                      {isOtherEncargado
                        ? `Asignada a ${hold.encargado_nombre || 'otro encargado'}`
                        : isApproaching
                        ? 'Asignar Box'
                        : 'Confirmar'}
                    </button>
                  );
                })()}
              </div>
            </article>
          );
        };

        return (
          <div className="space-y-4">
            <section aria-label="Mis asignaciones pendientes" className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  Mis asignaciones ({misAsignaciones.length})
                </h2>
              </div>
              {misAsignaciones.length === 0 ? (
                <div className="rounded-xl ui-stroke-dashed-subtle border-slate-400 dark:border-slate-600 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300">
                  Sin preasignaciones asignadas a tu usuario.
                </div>
              ) : (
                misAsignaciones.map(renderHoldCard)
              )}
            </section>

            <section aria-label={`Unidades pendientes en ${resolvedZoneLabel}`} className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  {resolvedZoneLabel} ({zonaPendientes.length})
                </h2>
              </div>
              {zonaPendientes.length === 0 ? (
                <div className="rounded-xl ui-stroke-dashed-subtle border-slate-400 dark:border-slate-600 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300">
                  Sin otras preasignaciones en {resolvedZoneLabel}.
                </div>
              ) : (
                zonaPendientes.map(renderHoldCard)
              )}
            </section>
          </div>
        );
      })()}
    </div>
  );
};
