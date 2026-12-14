import React from 'react';
import { Clock, MapPin, QrCode, Send } from 'lucide-react';
import type { EstadoBox, PlaneacionCard, PlaneacionHold } from '../../types/planeacion';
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

function formatHandoverTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? parts.hour : '';
}

function isHoldAssignedToEncargado(hold: PlaneacionHold, currentUserId?: string | null): boolean {
  if (!currentUserId) return false;
  if (hold.asignaciones_zona && hold.asignaciones_zona.length > 0) {
    return hold.asignaciones_zona.some(
      (a) => a.encargado_id === currentUserId && a.estado === 'PENDIENTE'
    );
  }
  return Boolean(hold.encargado_id && hold.encargado_id === currentUserId);
}

interface QrPendientesReservadosTabProps {
  reservados: PlaneacionCard[];
  pendientes: PlaneacionHold[];
  currentUserId?: string | null;
  focusHoldId?: string | null;
  busyAsignacionProcesoId?: string | null;
  loading: boolean;
  onCompleteAsignacion?: (procesoId: string) => void;
  onAssignBoxFromReservado: (card: PlaneacionCard, preferredEstado: EstadoBox) => void;
  onOpenReservadoActions: (card: PlaneacionCard) => void;
  onOpenPendienteActions: (hold: PlaneacionHold) => void;
  onGoToScanner: () => void;
}

export const QrPendientesReservadosTab: React.FC<QrPendientesReservadosTabProps> = ({
  reservados,
  pendientes,
  currentUserId,
  focusHoldId = null,
  busyAsignacionProcesoId = null,
  loading,
  onCompleteAsignacion,
  onAssignBoxFromReservado,
  onOpenReservadoActions,
  onOpenPendienteActions,
  onGoToScanner,
}) => {
  if (!loading && reservados.length === 0 && pendientes.length === 0) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center space-y-4 shadow-xs">
        <div className="w-12 h-12 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-200">
          <Clock className="w-6 h-6" strokeWidth={2} aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Sin unidades pendientes ni en zona
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Escaneá un QR al llegar una unidad o esperá una preasignación de Coordinación.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToScanner}
          className="w-full h-12 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-700 active:scale-[0.98] text-white font-semibold text-base inline-flex items-center justify-center gap-2 transition-transform"
        >
          <QrCode className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
          <span>Ir al Escáner QR</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Grupo 1: En zona (esperando ingreso a box) */}
      {reservados.length > 0 && (
        <section aria-label="Unidades en zona" className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              En zona ({reservados.length})
            </h2>
          </div>

          {reservados.map((card) => {
            const hasTractor = Boolean(card.tractor_plate);
            const hasSemi = Boolean(card.semi_plate);
            const isFocused = Boolean(focusHoldId && card.proceso_id === focusHoldId);
            const locMeta = resolveLocationMeta({
              isHold: false,
              isFinalizado: false,
              isReservado: true,
              isTrabajando: false,
              currentZone: card.zone_name,
            });
            const tzMeta = resolveCardTimestampMeta({
              isHold: false,
              isReservado: true,
              isTrabajando: false,
              isFinalizado: false,
              llegadaAt: card.llegada_at,
            });

            return (
              <article
                key={card.proceso_id}
                data-qr-card-id={card.proceso_id}
                className={`rounded-2xl bg-white dark:bg-[#11161F] border p-3.5 shadow-xs space-y-3 ${
                  isFocused
                    ? 'border-emerald-500 ring-2 ring-emerald-500/35 dark:border-emerald-400'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="min-w-0 space-y-2">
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

                  {/* Título de zona actual + hora en zona (WCAG 2.2 AA) */}
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] leading-tight">
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <MapPin
                        size={11}
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                        className="text-[#1E40AF] dark:text-blue-300 shrink-0"
                      />
                      <span className="font-mono text-[9.5px] font-extrabold uppercase tracking-wider text-[#1E40AF] dark:text-blue-300 shrink-0">
                        {locMeta.shortLabel}
                      </span>
                      <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                        {card.zone_name || 'Sin Zona'}
                      </span>
                    </span>
                    <CardTimestamp
                      iso={tzMeta.iso}
                      theme="auto"
                      size="xs"
                      label={tzMeta.label}
                      labelTone={tzMeta.tone}
                      icon={tzMeta.icon}
                      title={tzMeta.tooltip}
                    />
                  </div>

                  {/* Badge con accent color si llegó desde otra zona con última intervención */}
                  {card.salida_origen_zone &&
                    card.salida_origen_zone.toLowerCase() !== (card.zone_name || '').toLowerCase() &&
                    card.salida_previa_at && (
                      <CardInterventionBadge
                        theme="auto"
                        accent="emerald"
                        density="compact"
                        locationLabel="ÚLT. INTERVENCIÓN"
                        locationKind="last_intervention"
                        zoneName={card.salida_origen_zone}
                        boxName={card.salida_origen_box}
                        userName={card.salida_origen_responsable}
                        timestampMeta={{
                          iso: card.salida_previa_at,
                          label: 'FINALIZÓ',
                          tone: 'success',
                          icon: 'check',
                          tooltip: `Finalizó intervención previa en ${card.salida_origen_zone}`,
                        }}
                      />
                    )}

                  {/* Checklist unificado de intervenciones de la zona (>= 1 encargado) */}
                  {card.asignaciones_zona && card.asignaciones_zona.length > 0 ? (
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
                  ) : (
                    card.encargado_nombre && (
                      <div className="flex items-center gap-1.5">
                        <CardEncargadoBadge
                          name={card.encargado_nombre}
                          confirmed={isCardEncargadoConfirmed({
                            isHold: false,
                            encargadoConfirmadoAt: card.encargado_confirmado_at,
                          })}
                          theme="auto"
                          size="sm"
                        />
                      </div>
                    )
                  )}

                  {/* Acción principal única: Asignar Box */}
                  {(() => {
                    const hasMerged = Boolean(card.asignaciones_zona && card.asignaciones_zona.length > 1);
                    const isUserInMerged =
                      hasMerged &&
                      Boolean(
                        currentUserId &&
                          card.asignaciones_zona!.some((a) => a.encargado_id === currentUserId)
                      );
                    const isOtherEncargado = hasMerged
                      ? Boolean(currentUserId && !isUserInMerged)
                      : Boolean(
                          currentUserId && card.encargado_id && card.encargado_id !== currentUserId
                        );
                    return (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          disabled={isOtherEncargado}
                          onClick={() => onAssignBoxFromReservado(card, 'adentro')}
                          className="w-full h-12 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.98] text-white font-semibold text-base inline-flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
                        >
                          {isOtherEncargado
                            ? `Asignada a ${card.encargado_nombre || 'otro encargado'}`
                            : 'Asignar Box'}
                        </button>
                      </div>
                    );
                  })()}
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Grupo 2: Pendientes (Preasignados por Coordinación — Mis asignaciones + Todas) */}
      {pendientes.length > 0 && (() => {
        const misAsignaciones = pendientes.filter((h) =>
          isHoldAssignedToEncargado(h, currentUserId)
        );
        const renderHoldCard = (hold: PlaneacionHold, sectionKey: string) => {
          const hasTractor = Boolean(hold.tractor_plate);
          const hasSemi = Boolean(hold.semi_plate);
          const isEnCamino = Boolean(hold.entrega_en_camino);
          const isFocused = Boolean(focusHoldId && hold.hold_id === focusHoldId);
          const originZone = hold.ubicacion_actual_zone || hold.salida_origen_zone || null;
          const originBox = hold.ubicacion_actual_box || hold.salida_origen_box || null;
          const isEnOtraZona = Boolean(hold.en_proceso_activo);
          const isFreed = !isEnOtraZona && Boolean(hold.liberado_circuito);
          const locMeta = resolveLocationMeta({
            isHold: true,
            isFinalizado: false,
            isReservado: false,
            isTrabajando: false,
            enProcesoActivo: isEnOtraZona,
            originZone,
            currentZone: hold.zone_name,
          });
          const tzMeta = resolveCardTimestampMeta({
            isHold: true,
            isReservado: false,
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
            isEnOtraZona || Boolean(originZone || hold.salida_previa_at);
          const interventionAccent = isEnOtraZona
            ? 'amber'
            : isEnCamino
            ? 'sky'
            : hold.ubicacion_interrumpida
            ? 'danger'
            : isFreed
            ? 'emerald'
            : 'neutral';

          return (
            <article
              key={`${sectionKey}-${hold.hold_id}`}
              data-qr-card-id={hold.hold_id}
              className={`rounded-2xl bg-white dark:bg-[#11161F] border p-3.5 shadow-xs space-y-3 ${
                isFocused
                  ? 'border-emerald-500 ring-2 ring-emerald-500/35 dark:border-emerald-400'
                  : isEnCamino
                  ? 'border-sky-400 dark:border-sky-600'
                  : 'border-amber-300/80 dark:border-amber-700/60'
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

                {/* Badge con accent color si está en otra zona o conserva última intervención */}
                {hasPriorOrOtherBoxInfo ? (
                  <CardInterventionBadge
                    theme="auto"
                    accent={interventionAccent}
                    density="comfortable"
                    locationLabel={locMeta.shortLabel}
                    locationKind={
                      locMeta.mode === 'ACTIVA_OTRA_ZONA' ? 'other_zone' : 'last_intervention'
                    }
                    zoneName={originZone || hold.zone_name || 'Sin Zona'}
                    boxName={originBox}
                    timestampMeta={tzMeta}
                    userName={hold.ubicacion_responsable}
                  />
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] leading-tight">
                    <span className="font-mono text-[9.5px] font-extrabold uppercase tracking-wider text-[#475569] dark:text-slate-300">
                      {locMeta.shortLabel}
                    </span>
                    <CardTimestamp
                      iso={tzMeta.iso}
                      theme="auto"
                      size="xs"
                      label={tzMeta.label}
                      labelTone={tzMeta.tone}
                      icon={tzMeta.icon}
                      title={tzMeta.tooltip}
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {isEnCamino ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-900 dark:bg-sky-950/80 dark:text-sky-200">
                      <Send className="w-3 h-3 shrink-0" strokeWidth={2} aria-hidden="true" />
                      <span>
                        En camino desde {hold.entregado_desde_zone_name || 'zona previa'}
                        {hold.entregado_at ? ` · ${formatHandoverTime(hold.entregado_at)}` : ''}
                      </span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200">
                      Preasignado
                    </span>
                  )}
                  {!(hold.asignaciones_zona && hold.asignaciones_zona.length > 0) &&
                    hold.encargado_nombre && (
                      <CardEncargadoBadge
                        name={hold.encargado_nombre}
                        confirmed={isCardEncargadoConfirmed({
                          isHold: true,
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
                    isZoneActive={false}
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
                    <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                      {notePreview}
                    </p>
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
                      className="w-full h-12 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.98] text-white font-semibold text-base inline-flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
                    >
                      {isOtherEncargado
                        ? `Asignada a ${hold.encargado_nombre || 'otro encargado'}`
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
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-400">
                  Sin preasignaciones asignadas a tu usuario.
                </div>
              ) : (
                misAsignaciones.map((hold) => renderHoldCard(hold, 'mine'))
              )}
            </section>

            <section aria-label="Todas las unidades pendientes de la zona" className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  Todas en la zona ({pendientes.length})
                </h2>
              </div>
              {pendientes.map((hold) => renderHoldCard(hold, 'all'))}
            </section>
          </div>
        );
      })()}
    </div>
  );
};
