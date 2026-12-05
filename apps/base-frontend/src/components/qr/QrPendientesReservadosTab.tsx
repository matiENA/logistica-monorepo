import React, { useState } from 'react';
import { Clock, MapPin, MoreHorizontal, QrCode, Send } from 'lucide-react';
import type { EstadoBox, PlaneacionCard, PlaneacionHold } from '../../types/planeacion';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { CardTimestamp, splitHourAndDate } from '../common/CardTimestamp';
import { CardInterventionBadge } from '../common/CardInterventionBadge';
import { resolveCardTimestampMeta, resolveLocationMeta } from '../../utils/cardStatusMeta';

function formatHandoverTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? parts.hour : '';
}

interface QrPendientesReservadosTabProps {
  reservados: PlaneacionCard[];
  pendientes: PlaneacionHold[];
  loading: boolean;
  onAssignBoxFromReservado: (card: PlaneacionCard, preferredEstado: EstadoBox) => void;
  onOpenReservadoActions: (card: PlaneacionCard) => void;
  onOpenPendienteActions: (hold: PlaneacionHold) => void;
  onGoToScanner: () => void;
}

export const QrPendientesReservadosTab: React.FC<QrPendientesReservadosTabProps> = ({
  reservados,
  pendientes,
  loading,
  onAssignBoxFromReservado,
  onOpenReservadoActions,
  onOpenPendienteActions,
  onGoToScanner,
}) => {
  const [estadoDrafts, setEstadoDrafts] = useState<Record<string, EstadoBox>>({});

  const getDraftEstado = (procesoId: string): EstadoBox =>
    estadoDrafts[procesoId] ?? 'adentro';

  const setDraftEstado = (procesoId: string, next: EstadoBox) => {
    setEstadoDrafts((prev) => ({ ...prev, [procesoId]: next }));
  };

  if (!loading && reservados.length === 0 && pendientes.length === 0) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center space-y-4 shadow-xs">
        <div className="w-12 h-12 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-200">
          <Clock className="w-6 h-6" strokeWidth={2} aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Sin unidades pendientes ni reservadas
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
      {/* Grupo 1: Reservados (ya en zona, esperando ingreso a box) */}
      {reservados.length > 0 && (
        <section aria-label="Unidades reservadas en zona" className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Reservados ({reservados.length})
            </h2>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Tocá ___ para asignar Box
            </span>
          </div>

          {reservados.map((card) => {
            const draftEstado = getDraftEstado(card.proceso_id);
            const hasTractor = Boolean(card.tractor_plate);
            const hasSemi = Boolean(card.semi_plate);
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
                className="rounded-2xl bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 p-3 shadow-xs flex items-center gap-3"
              >
                {/* Casilla táctil de Box "___" */}
                <button
                  type="button"
                  onClick={() => onAssignBoxFromReservado(card, draftEstado)}
                  aria-label={`Asignar box a ${card.tractor_plate || card.semi_plate || 'unidad'}`}
                  title="Asignar Box"
                  className="w-[60px] h-14 shrink-0 rounded-xl border-2 border-dashed border-slate-400 dark:border-slate-500 bg-slate-50 dark:bg-[#070A0F] hover:border-slate-900 dark:hover:border-white hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.97] text-slate-700 dark:text-slate-200 font-numeric font-bold text-base flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 transition-all"
                >
                  ___
                </button>

                <div className="flex-1 min-w-0 space-y-2">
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
                        timestampMeta={{
                          iso: card.salida_previa_at,
                          label: 'FINALIZÓ',
                          tone: 'success',
                          icon: 'check',
                          tooltip: `Finalizó intervención previa en ${card.salida_origen_zone}`,
                        }}
                      />
                    )}

                  {/* Toggle Pill inline Adentro | Afuera + botón de opciones */}
                  <div className="flex items-center justify-between gap-2">
                    <div
                      role="group"
                      aria-label="Ubicación inicial al asignar box"
                      className="inline-flex p-0.5 rounded-full bg-slate-200/90 dark:bg-slate-800 border border-slate-300 dark:border-slate-600"
                    >
                      <button
                        type="button"
                        onClick={() => setDraftEstado(card.proceso_id, 'adentro')}
                        aria-pressed={draftEstado === 'adentro'}
                        className={`min-h-[36px] px-3 rounded-full text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
                          draftEstado === 'adentro'
                            ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                            : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        Adentro
                      </button>
                      <button
                        type="button"
                        onClick={() => setDraftEstado(card.proceso_id, 'afuera')}
                        aria-pressed={draftEstado === 'afuera'}
                        className={`min-h-[36px] px-3 rounded-full text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
                          draftEstado === 'afuera'
                            ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                            : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        Afuera
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenReservadoActions(card)}
                      aria-label="Más acciones para esta unidad"
                      className="w-11 h-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
                    >
                      <MoreHorizontal className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Grupo 2: Pendientes (Preasignados por Coordinación) */}
      {pendientes.length > 0 && (
        <section aria-label="Unidades pendientes preasignadas" className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
              Pendientes / Preasignados ({pendientes.length})
            </h2>
          </div>

          {pendientes.map((hold) => {
            const hasTractor = Boolean(hold.tractor_plate);
            const hasSemi = Boolean(hold.semi_plate);
            const isEnCamino = Boolean(hold.entrega_en_camino);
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
                key={hold.hold_id}
                className={`rounded-2xl bg-white dark:bg-[#11161F] border p-3 shadow-xs flex items-center gap-3 ${
                  isEnCamino
                    ? 'border-sky-400 dark:border-sky-600'
                    : 'border-amber-300/80 dark:border-amber-700/60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onOpenPendienteActions(hold)}
                  aria-label={`Gestionar unidad pendiente ${hold.tractor_plate || hold.semi_plate || ''}`}
                  className={`w-[60px] h-14 shrink-0 rounded-xl border-2 border-dashed active:scale-[0.97] font-numeric font-bold text-base flex items-center justify-center focus-visible:outline-none transition-all ${
                    isEnCamino
                      ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/35 hover:bg-sky-100 dark:hover:bg-sky-950/60 text-sky-900 dark:text-sky-200 focus-visible:ring-2 focus-visible:ring-sky-700 dark:focus-visible:ring-sky-400'
                      : 'border-amber-400 dark:border-amber-500/70 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/50 text-amber-900 dark:text-amber-200 focus-visible:ring-2 focus-visible:ring-amber-700 dark:focus-visible:ring-amber-400'
                  }`}
                >
                  ___
                </button>

                <button
                  type="button"
                  onClick={() => onOpenPendienteActions(hold)}
                  className="flex-1 min-w-0 text-left space-y-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 rounded-xl p-0.5"
                >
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

                  <div className="flex items-center justify-between gap-2">
                    {isEnCamino ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-900 dark:bg-sky-950/80 dark:text-sky-200">
                        <Send className="w-3 h-3 shrink-0" strokeWidth={2} aria-hidden="true" />
                        <span>
                          En camino desde {hold.entregado_desde_zone_name || 'zona previa'}
                          {hold.entregado_at ? ` · ${formatHandoverTime(hold.entregado_at)}` : ''} · Tocar para recibir
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200">
                        Preasignado · Tocar para recibir
                      </span>
                    )}
                  </div>

                  {hold.nota_planificacion && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                      {hold.nota_planificacion}
                    </p>
                  )}
                </button>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
};
