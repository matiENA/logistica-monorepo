import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  MapPin,
  Send,
  XCircle,
} from 'lucide-react';
import type { QrResolveTractorResult } from '../../services/qrApi';
import type { EstacionamientoOption } from '../../types/planeacion';
import {
  UnitLicensePlate,
  sanitizeCircuitoNumeroInput,
} from '../common/UnitLicensePlate';
import { splitHourAndDate } from '../common/CardTimestamp';
import type { FieldTab } from './QrMobileShell';

export interface PostScanDoneFeedback {
  title: string;
  subtitle: string;
  dominio: string;
  semiDominio: string | null;
  tractorN: string | null;
  semiN: string | null;
  nextTabHint?: 'boxes' | 'pendientes' | 'terminados' | null;
}

interface QrPostScanViewProps {
  resolved: QrResolveTractorResult;
  zoneLabel: string;
  currentUserId?: string | null;
  submitting: boolean;
  confirmError: string | null;
  doneFeedback: PostScanDoneFeedback | null;
  onConfirmIngreso: (options: {
    tractorN: string | null;
    semiN: string | null;
    registrarLlegadaZona: boolean;
    estacionamientoId?: string | null;
    estacionamientoNombre?: string | null;
  }) => Promise<void>;
  onConfirmLlegada: () => Promise<void>;
  onConfirmSalida: (options?: { completarMiTarea?: boolean }) => Promise<void>;
  onConfirmEntrega: (destinoZoneId?: string | null) => Promise<void>;
  onResetScan: () => void;
  onNavigateTab: (tab: FieldTab) => void;
}

type PostScanStep =
  | 'choose'
  | 'pick_estacionamiento'
  | 'confirm_salida'
  | 'pick_entrega_zone';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]';

const PRIMARY_BTN = `w-full min-h-[50px] px-4 py-3 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 transition-transform ${FOCUS_RING}`;

const SECONDARY_BTN = `w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed text-[#0F172A] dark:text-slate-100 font-semibold text-base flex items-center justify-center gap-2 transition-transform ${FOCUS_RING}`;

const GHOST_BTN = `w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/70 active:scale-[0.98] disabled:opacity-45 text-slate-600 dark:text-slate-300 font-medium text-base flex items-center justify-center gap-2 transition-transform ${FOCUS_RING}`;

export const QrPostScanView: React.FC<QrPostScanViewProps> = ({
  resolved,
  zoneLabel,
  currentUserId = null,
  submitting,
  confirmError,
  doneFeedback,
  onConfirmIngreso,
  onConfirmLlegada,
  onConfirmSalida,
  onConfirmEntrega,
  onResetScan,
  onNavigateTab,
}) => {
  const [step, setStep] = useState<PostScanStep>('choose');
  const [otOpen, setOtOpen] = useState(false);
  const [selectedEstacionamiento, setSelectedEstacionamiento] =
    useState<EstacionamientoOption | null>(null);
  const [selectedEntregaZoneId, setSelectedEntregaZoneId] = useState<string | null>(null);
  const [completeOwnTaskOnSalida, setCompleteOwnTaskOnSalida] = useState(true);
  const [tractorNInput, setTractorNInput] = useState('');
  const [semiNInput, setSemiNInput] = useState('');

  useEffect(() => {
    setStep('choose');
    setOtOpen(false);
    setSelectedEstacionamiento(null);
    setSelectedEntregaZoneId(null);
    setCompleteOwnTaskOnSalida(true);
    setTractorNInput('');
    setSemiNInput('');
  }, [resolved.dominio_normalizado, resolved.circuito_abierto_id]);

  if (doneFeedback) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 text-center space-y-4 shadow-xs">
        <div className="w-12 h-12 mx-auto rounded-full bg-emerald-100 dark:bg-emerald-500/20 border border-emerald-300 dark:border-emerald-500/40 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-7 h-7" strokeWidth={2} aria-hidden="true" focusable="false" />
        </div>

        <div className="space-y-1">
          <p className="text-base font-semibold text-slate-900 dark:text-white">
            {doneFeedback.title}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">{doneFeedback.subtitle}</p>
        </div>

        <div className="flex flex-row flex-wrap items-end justify-center gap-2">
          <UnitLicensePlate
            plate={doneFeedback.dominio}
            label="Tractor"
            size="sm"
            numberValue={doneFeedback.tractorN}
          />
          {doneFeedback.semiDominio && (
            <UnitLicensePlate
              plate={doneFeedback.semiDominio}
              label="Semi"
              size="sm"
              numberValue={doneFeedback.semiN}
            />
          )}
        </div>

        <div className="flex flex-col gap-2.5 pt-1">
          <button type="button" onClick={onResetScan} className={PRIMARY_BTN}>
            Escanear otra unidad
          </button>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() =>
                onNavigateTab(
                  doneFeedback.nextTabHint === 'terminados' ? 'terminados' : 'pendientes'
                )
              }
              className={SECONDARY_BTN}
            >
              {doneFeedback.nextTabHint === 'terminados' ? 'Terminados' : 'Pendientes'}
            </button>
            <button type="button" onClick={() => onNavigateTab('boxes')} className={SECONDARY_BTN}>
              Boxes
            </button>
          </div>
        </div>
      </div>
    );
  }

  const displayDominio = resolved.dominio_registrado || resolved.dominio_normalizado;
  const hasSemiAsset = Boolean(resolved.found && (resolved.semi_id || resolved.semi_dominio));
  const miZona = resolved.mi_zona;
  const userZoneLabel = miZona?.zone_name || zoneLabel;

  const renderErrorAlert = () =>
    confirmError ? (
      <div
        role="alert"
        className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-2.5 text-sm text-red-900 dark:text-red-100 flex items-start gap-2.5"
      >
        <XCircle
          className="w-5 h-5 shrink-0 mt-0.5 text-red-600 dark:text-red-400"
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
        />
        <span>{confirmError}</span>
      </div>
    ) : null;

  if (!resolved.found) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-4 shadow-xs">
        <div className="flex flex-row items-center justify-center">
          <UnitLicensePlate plate={displayDominio} label="Tractor" size="md" />
        </div>

        <div className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 p-3.5 flex items-start gap-3">
          <XCircle
            className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5"
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
          />
          <div className="text-sm text-red-900 dark:text-red-100 space-y-0.5">
            <p className="font-semibold">Patente no registrada</p>
            <p className="text-xs text-red-800 dark:text-red-200">
              Revisá si está bien escrita o avisale a Coordinación.
            </p>
          </div>
        </div>

        <button type="button" onClick={onResetScan} className={SECONDARY_BTN}>
          Escanear otra unidad
        </button>
      </div>
    );
  }

  // Caso A: Unidad NO ingresada a Base todavía -> 1 sola pantalla con acordeón OT colapsado (∨)
  if (!resolved.ya_en_circuito) {
    if (resolved.semi_ya_en_circuito) {
      return (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-4 shadow-xs">
          <div className="flex flex-row flex-wrap items-end justify-center gap-2">
            <UnitLicensePlate plate={displayDominio} label="Tractor" size="sm" />
            {hasSemiAsset && resolved.semi_dominio && (
              <UnitLicensePlate plate={resolved.semi_dominio} label="Semi" size="sm" />
            )}
          </div>

          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-600/80 p-3.5 flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5"
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
            />
            <div className="text-sm text-amber-950 dark:text-amber-100 space-y-0.5">
              <p className="font-semibold">El semi acoplado ya está en Base</p>
              <p className="text-xs text-amber-900 dark:text-amber-200">
                El semi <strong>{resolved.semi_dominio}</strong> tiene una estadía activa. Avisale a Coordinación.
              </p>
            </div>
          </div>

          <button type="button" onClick={onResetScan} className={SECONDARY_BTN}>
            Escanear otra unidad
          </button>
        </div>
      );
    }

    const estacionamientosDisponibles = resolved.estacionamientos_disponibles ?? [];
    const cleanTractorN = sanitizeCircuitoNumeroInput(tractorNInput) || null;
    const cleanSemiN = hasSemiAsset ? sanitizeCircuitoNumeroInput(semiNInput) || null : null;

    if (step === 'pick_estacionamiento') {
      return (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden shadow-xs flex flex-col max-h-[calc(100dvh-10.5rem)]">
          <div className="shrink-0 px-4 pt-4 pb-3 border-b border-slate-200 dark:border-slate-800 flex flex-row flex-wrap items-end justify-center gap-2">
            <UnitLicensePlate
              plate={displayDominio}
              label="Tractor"
              size="sm"
              numberValue={cleanTractorN}
            />
            {hasSemiAsset && resolved.semi_dominio && (
              <UnitLicensePlate
                plate={resolved.semi_dominio}
                label="Semi"
                size="sm"
                numberValue={cleanSemiN}
              />
            )}
          </div>

          {/* Scroll interno de opciones + CTA SIEMPRE FIJO abajo */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2">
            {estacionamientosDisponibles.length === 0 ? (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700/70 p-4 text-center text-sm text-amber-950 dark:text-amber-100">
                No hay playas de estacionamiento disponibles.
              </div>
            ) : (
              estacionamientosDisponibles.map((est) => {
                const isSelected = selectedEstacionamiento?.id === est.id;
                return (
                  <button
                    key={est.id}
                    type="button"
                    disabled={submitting}
                    onClick={() => setSelectedEstacionamiento(est)}
                    aria-pressed={isSelected}
                    className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left text-base font-semibold flex items-center justify-between gap-2 transition-colors ${FOCUS_RING} ${
                      isSelected
                        ? 'border-[#047857] bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-400 text-[#065F46] dark:text-emerald-200 ring-1 ring-[#047857] dark:ring-emerald-400'
                        : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-[#0B1018] hover:bg-slate-50 dark:hover:bg-slate-800/80 text-[#0F172A] dark:text-white'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <MapPin
                        className="w-4 h-4 shrink-0 text-sky-700 dark:text-sky-300"
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                      />
                      <span className="truncate">{est.nombre}</span>
                    </span>
                    {isSelected && (
                      <Check
                        className="w-5 h-5 shrink-0 text-[#047857] dark:text-emerald-400"
                        strokeWidth={2.25}
                        aria-hidden="true"
                        focusable="false"
                      />
                    )}
                  </button>
                );
              })
            )}
            {renderErrorAlert()}
          </div>

          <div className="shrink-0 px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161F] flex flex-col gap-2">
            <button
              type="button"
              disabled={!selectedEstacionamiento || submitting}
              onClick={() =>
                selectedEstacionamiento &&
                void onConfirmIngreso({
                  tractorN: cleanTractorN,
                  semiN: cleanSemiN,
                  registrarLlegadaZona: false,
                  estacionamientoId: selectedEstacionamiento.id,
                  estacionamientoNombre: selectedEstacionamiento.nombre,
                })
              }
              className={PRIMARY_BTN}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Confirmando...</span>
                </>
              ) : (
                <span>Confirmar</span>
              )}
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setSelectedEstacionamiento(null);
                setStep('choose');
              }}
              className={GHOST_BTN}
            >
              <ArrowLeft className="w-4 h-4" strokeWidth={2} aria-hidden="true" focusable="false" />
              <span>Volver</span>
            </button>
          </div>
        </div>
      );
    }

    // Pantalla única de Ingreso a Base: 2 patentes lado a lado + acordeón OT (∨/∧) + 4 acciones directas
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-4 space-y-3.5 shadow-xs">
        <div className="flex flex-row flex-wrap items-end justify-center gap-2 pt-0.5">
          <UnitLicensePlate
            plate={displayDominio}
            label="Tractor"
            size="sm"
            numberValue={cleanTractorN}
            showEmptyBadge={otOpen}
          />
          {hasSemiAsset && resolved.semi_dominio && (
            <UnitLicensePlate
              plate={resolved.semi_dominio}
              label="Semi"
              size="sm"
              numberValue={cleanSemiN}
              showEmptyBadge={otOpen}
            />
          )}
        </div>

        {/* Acordeón OT opcional (1 sola vez en Ingreso a Base) */}
        <div className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-[#070A0F] overflow-hidden">
          {otOpen && (
            <div className="p-3 pb-2 space-y-2.5">
              <input
                id="qr-ot-tractor"
                type="text"
                aria-label="OT Tractor (opcional)"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={5}
                autoComplete="off"
                disabled={submitting}
                value={tractorNInput}
                onChange={(e) => setTractorNInput(sanitizeCircuitoNumeroInput(e.target.value))}
                placeholder="OT Tractor (opcional)"
                className={`w-full h-11 rounded-xl bg-white dark:bg-[#11161F] border border-slate-500 dark:border-slate-500 px-3 text-base font-slashed-zero font-semibold tracking-[0.12em] text-center text-slate-900 dark:text-white placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-500 dark:placeholder:text-slate-400 ${FOCUS_RING}`}
              />
              {hasSemiAsset && (
                <input
                  id="qr-ot-semi"
                  type="text"
                  aria-label="OT Semi (opcional)"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={5}
                  autoComplete="off"
                  disabled={submitting}
                  value={semiNInput}
                  onChange={(e) => setSemiNInput(sanitizeCircuitoNumeroInput(e.target.value))}
                  placeholder="OT Semi (opcional)"
                  className={`w-full h-11 rounded-xl bg-white dark:bg-[#11161F] border border-slate-500 dark:border-slate-500 px-3 text-base font-slashed-zero font-semibold tracking-[0.12em] text-center text-slate-900 dark:text-white placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-500 dark:placeholder:text-slate-400 ${FOCUS_RING}`}
                />
              )}
            </div>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={() => setOtOpen((prev) => !prev)}
            aria-expanded={otOpen}
            aria-label={otOpen ? 'Ocultar carga de OT' : 'Agregar número de OT'}
            className={`w-full min-h-[44px] px-3 flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors ${FOCUS_RING}`}
          >
            {otOpen ? (
              <ChevronUp className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
            ) : (
              <>
                <span>{cleanTractorN || cleanSemiN ? `OT ${cleanTractorN || cleanSemiN}` : 'OT'}</span>
                <ChevronDown className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
              </>
            )}
          </button>
        </div>

        {renderErrorAlert()}

        <div className="flex flex-col gap-2.5" role="group" aria-label="Acciones de ingreso">
          <button
            type="button"
            disabled={submitting}
            onClick={() =>
              void onConfirmIngreso({
                tractorN: cleanTractorN,
                semiN: cleanSemiN,
                registrarLlegadaZona: true,
              })
            }
            className={PRIMARY_BTN}
          >
            {submitting ? (
              <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
            ) : null}
            <span>Ingreso + {userZoneLabel}</span>
          </button>

          <button
            type="button"
            disabled={submitting || estacionamientosDisponibles.length === 0}
            onClick={() => {
              setSelectedEstacionamiento(estacionamientosDisponibles[0] ?? null);
              setStep('pick_estacionamiento');
            }}
            className={`w-full min-h-[50px] px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white dark:text-slate-950 active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 transition-transform ${FOCUS_RING}`}
          >
            <span>Ingreso + Estacionamiento</span>
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={() =>
              void onConfirmIngreso({
                tractorN: cleanTractorN,
                semiN: cleanSemiN,
                registrarLlegadaZona: false,
              })
            }
            className={SECONDARY_BTN}
          >
            <span>Solo ingreso a Base</span>
          </button>

          <button type="button" disabled={submitting} onClick={onResetScan} className={GHOST_BTN}>
            <span>Cancelar</span>
          </button>
        </div>
      </div>
    );
  }

  // Caso B: Unidad YA está en Base -> Llegada, Salida o Entrega contextual de mi zona
  const isInMyZone =
    miZona?.estado_en_zona === 'RESERVADO' || miZona?.estado_en_zona === 'TRABAJANDO';
  const isFinishedInMyZone = miZona?.estado_en_zona === 'TERMINADO';
  const isRemoteFinishedInMyZone = miZona?.estado_en_zona === 'TERMINADO_OTRA_ZONA';
  const remoteDoneTime = isRemoteFinishedInMyZone ? splitHourAndDate(miZona?.termino_at) : null;
  const hasPendientesEnZona = Boolean(
    isFinishedInMyZone &&
      (miZona?.hold_pendiente_id ||
        (miZona?.asignaciones_zona?.some((a) => a.estado !== 'TERMINADO') ?? false))
  );
  const siguienteDestino = miZona?.siguiente_destino ?? null;
  const deliveredDestinoName =
    miZona?.entregado_destino_zone_name || siguienteDestino?.zone_name || null;
  const isAlreadyDelivered = Boolean(isFinishedInMyZone && miZona?.entregado_at);
  const entregaEntrante = resolved.entrega_entrante ?? null;
  const zonasDisponibles = resolved.zonas_disponibles ?? [];
  const openAsignacionesMiZona = (miZona?.asignaciones_zona || []).filter(
    (a) => Boolean(a.encargado_id) && a.estado !== 'TERMINADO' && !a.termino_at
  );
  const ownOpenTaskMiZona = currentUserId
    ? openAsignacionesMiZona.find((a) => a.encargado_id === currentUserId) || null
    : null;
  const otherPendingEncargadosMiZona = openAsignacionesMiZona
    .filter((a) => a.encargado_id !== currentUserId)
    .map((a) => a.encargado_nombre?.trim() || 'Encargado');

  // Selector de zona de entrega con scroll interno + CTA fijo abajo (Crop 4 Figma)
  if (isFinishedInMyZone && step === 'pick_entrega_zone') {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden shadow-xs flex flex-col max-h-[calc(100dvh-10.5rem)]">
        <div className="shrink-0 px-4 pt-4 pb-3 border-b border-slate-200 dark:border-slate-800 flex flex-row flex-wrap items-end justify-center gap-2">
          <UnitLicensePlate
            plate={displayDominio}
            label="Tractor"
            size="sm"
            numberValue={resolved.tractor_n}
          />
          {hasSemiAsset && resolved.semi_dominio && (
            <UnitLicensePlate
              plate={resolved.semi_dominio}
              label="Semi"
              size="sm"
              numberValue={resolved.semi_n}
            />
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2">
          {zonasDisponibles.map((z) => {
            const isSelected = selectedEntregaZoneId === z.id;
            return (
              <button
                key={z.id}
                type="button"
                disabled={submitting}
                onClick={() => setSelectedEntregaZoneId(z.id)}
                aria-pressed={isSelected}
                className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left text-base font-semibold flex items-center justify-between gap-2 transition-colors ${FOCUS_RING} ${
                  isSelected
                    ? 'border-[#047857] bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-400 text-[#065F46] dark:text-emerald-200 ring-1 ring-[#047857] dark:ring-emerald-400'
                    : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-[#0B1018] hover:bg-slate-50 dark:hover:bg-slate-800/80 text-[#0F172A] dark:text-white'
                }`}
              >
                <span className="truncate">{z.zone_name}</span>
                {isSelected && (
                  <Check
                    className="w-5 h-5 shrink-0 text-[#047857] dark:text-emerald-400"
                    strokeWidth={2.25}
                    aria-hidden="true"
                    focusable="false"
                  />
                )}
              </button>
            );
          })}
          {renderErrorAlert()}
        </div>

        <div className="shrink-0 px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161F] flex flex-col gap-2">
          <button
            type="button"
            disabled={!selectedEntregaZoneId || submitting}
            onClick={() => selectedEntregaZoneId && void onConfirmEntrega(selectedEntregaZoneId)}
            className={PRIMARY_BTN}
          >
            {submitting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>Confirmando...</span>
              </>
            ) : (
              <span>Confirmar</span>
            )}
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={() => setStep('choose')}
            className={GHOST_BTN}
          >
            Volver
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-4 space-y-4 shadow-xs">
      <div className="flex flex-row flex-wrap items-end justify-center gap-2 pt-0.5">
        <UnitLicensePlate
          plate={displayDominio}
          label="Tractor"
          size="sm"
          numberValue={resolved.tractor_n}
        />
        {hasSemiAsset && resolved.semi_dominio && (
          <UnitLicensePlate
            plate={resolved.semi_dominio}
            label="Semi"
            size="sm"
            numberValue={resolved.semi_n}
          />
        )}
      </div>

      {/* Estado contextual mínimo (badge ancho con ligero gutter solo cuando identifica otra zona / entrega / estacionamiento) */}
      {isInMyZone ? (
        <div className="text-center text-sm font-semibold text-slate-900 dark:text-white">
          {miZona?.estado_en_zona === 'TRABAJANDO'
            ? `${miZona.box_name || 'Box'}${miZona.estado_box ? ` · ${miZona.estado_box.toUpperCase()}` : ''}`
            : `Acercándose a ${miZona?.zone_name || zoneLabel}`}
        </div>
      ) : isFinishedInMyZone ? (
        <div className="text-center space-y-1">
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Terminado · {miZona?.box_name || zoneLabel}
          </p>
          {isAlreadyDelivered ? (
            <p className="text-xs text-sky-800 dark:text-sky-300">
              Entregada a <strong>{deliveredDestinoName || 'siguiente zona'}</strong>
            </p>
          ) : siguienteDestino ? (
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Siguiente: <strong>{siguienteDestino.zone_name}</strong>
            </p>
          ) : null}
        </div>
      ) : isRemoteFinishedInMyZone ? (
        <div className="rounded-xl border border-[#047857] dark:border-emerald-400/75 bg-emerald-50 dark:bg-emerald-950/60 p-3 text-center space-y-1">
          <p className="text-sm font-semibold text-[#065F46] dark:text-emerald-200 inline-flex items-center justify-center gap-1.5">
            <Check className="w-4 h-4 shrink-0" strokeWidth={2.25} aria-hidden="true" focusable="false" />
            <span>Terminado en otra zona</span>
          </p>
          {remoteDoneTime && (
            <p className="text-xs text-emerald-900 dark:text-emerald-100/90">
              {miZona?.encargado_nombre ? `${miZona.encargado_nombre} · ` : ''}
              {remoteDoneTime.hour} {remoteDoneTime.date}
            </p>
          )}
          {miZona?.en_otra_zona && (
            <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
              En {miZona.en_otra_zona}
            </p>
          )}
        </div>
      ) : (
        <>
          {(entregaEntrante || miZona?.en_otra_zona || resolved.estacionamiento_actual?.estacionamiento_nombre) && (
            <div
              className={`rounded-xl border p-3 text-center space-y-1 ${
                miZona?.en_otra_zona
                  ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400/75 dark:border-amber-500/70'
                  : 'bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-700/60'
              }`}
            >
              {entregaEntrante && (
                <p className="text-sm font-semibold text-sky-950 dark:text-sky-100">
                  Desde {entregaEntrante.desde_zone_name}
                  {entregaEntrante.entregado_por_nombre ? ` · ${entregaEntrante.entregado_por_nombre}` : ''}
                </p>
              )}
              {miZona?.en_otra_zona && (
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  Trabajando en {miZona.en_otra_zona} · Disponible apenas terminen allá
                </p>
              )}
              {!miZona?.en_otra_zona && resolved.estacionamiento_actual?.estacionamiento_nombre && (
                <p className="text-xs font-semibold text-sky-900 dark:text-sky-200">
                  Estacionado en {resolved.estacionamiento_actual.estacionamiento_nombre}
                </p>
              )}
            </div>
          )}
        </>
      )}

      {renderErrorAlert()}

      {isInMyZone ? (
        step === 'confirm_salida' ? (
          <div className="space-y-3">
            {ownOpenTaskMiZona && (
              <button
                type="button"
                role="checkbox"
                aria-checked={completeOwnTaskOnSalida}
                disabled={submitting}
                onClick={() => setCompleteOwnTaskOnSalida((prev) => !prev)}
                className={`w-full min-h-[48px] text-left rounded-xl p-3 border flex items-center gap-3 transition-all active:scale-[0.99] ${FOCUS_RING} ${
                  completeOwnTaskOnSalida
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-600/70 dark:border-emerald-400/75'
                    : 'bg-white dark:bg-[#070A0F] border-slate-500 dark:border-slate-500'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-[22px] h-[22px] rounded border-2 shrink-0 inline-flex items-center justify-center ${
                    completeOwnTaskOnSalida
                      ? 'bg-[#047857] border-[#047857] text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-500 dark:border-slate-500 text-transparent'
                  }`}
                >
                  <Check size={15} strokeWidth={2} aria-hidden="true" focusable="false" />
                </span>
                <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {ownOpenTaskMiZona.encargado_nombre || 'Marcar mi tarea'}
                </span>
              </button>
            )}

            {otherPendingEncargadosMiZona.length > 0 && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/70 px-3 py-2 flex items-center gap-2 text-xs text-amber-950 dark:text-amber-100">
                <Bell className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span className="truncate">
                  Pendiente: <strong>{otherPendingEncargadosMiZona.join(', ')}</strong>
                </span>
              </div>
            )}

            <button
              type="button"
              disabled={submitting}
              onClick={() =>
                void onConfirmSalida({
                  completarMiTarea: Boolean(ownOpenTaskMiZona && completeOwnTaskOnSalida),
                })
              }
              className={PRIMARY_BTN}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Confirmando...</span>
                </>
              ) : (
                <span>Confirmar salida</span>
              )}
            </button>

            <button type="button" disabled={submitting} onClick={() => setStep('choose')} className={GHOST_BTN}>
              Cancelar
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => setStep('confirm_salida')}
              className={`w-full min-h-[50px] px-4 py-3 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] active:scale-[0.98] border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 transition-transform ${FOCUS_RING}`}
            >
              <span>Salida de {zoneLabel}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onNavigateTab(miZona?.estado_en_zona === 'TRABAJANDO' ? 'boxes' : 'pendientes')
              }
              className={SECONDARY_BTN}
            >
              {miZona?.estado_en_zona === 'TRABAJANDO' ? 'Ver en Boxes' : 'Ver en Pendientes'}
            </button>

            <button type="button" onClick={onResetScan} className={GHOST_BTN}>
              Cancelar
            </button>
          </div>
        )
      ) : isFinishedInMyZone ? (
        <div className="flex flex-col gap-2.5">
          {!isAlreadyDelivered && siguienteDestino ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void onConfirmEntrega(siguienteDestino.zone_id)}
              className={PRIMARY_BTN}
            >
              {submitting ? (
                <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
              ) : (
                <Send className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
              )}
              <span>Entregar a {siguienteDestino.zone_name}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setSelectedEntregaZoneId(zonasDisponibles[0]?.id ?? null);
                setStep('pick_entrega_zone');
              }}
              className={!isAlreadyDelivered ? PRIMARY_BTN : SECONDARY_BTN}
            >
              <Send className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
              <span>{isAlreadyDelivered ? 'Reasignar entrega' : 'Entregar a zona'}</span>
            </button>
          )}

          {!isAlreadyDelivered && siguienteDestino && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setSelectedEntregaZoneId(zonasDisponibles[0]?.id ?? null);
                setStep('pick_entrega_zone');
              }}
              className={SECONDARY_BTN}
            >
              Entregar a otra zona
            </button>
          )}

          <button type="button" onClick={() => onNavigateTab('terminados')} className={SECONDARY_BTN}>
            Ver en Terminados
          </button>

          {hasPendientesEnZona && (
            <button
              type="button"
              disabled={submitting || Boolean(miZona?.en_otra_zona)}
              onClick={() => void onConfirmLlegada()}
              className={`w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-amber-700/70 dark:border-amber-400/70 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/60 active:scale-[0.98] disabled:opacity-50 text-amber-950 dark:text-amber-100 font-semibold text-base transition-transform ${FOCUS_RING}`}
            >
              Retomar en {miZona?.zone_name || zoneLabel}
            </button>
          )}

          <button type="button" disabled={submitting} onClick={onResetScan} className={GHOST_BTN}>
            Cancelar
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <button
            type="button"
            disabled={submitting || Boolean(miZona?.en_otra_zona)}
            onClick={() => void onConfirmLlegada()}
            className={PRIMARY_BTN}
          >
            {submitting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>Confirmando...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>Recibir en {miZona?.zone_name || zoneLabel}</span>
              </>
            )}
          </button>

          <button type="button" disabled={submitting} onClick={onResetScan} className={GHOST_BTN}>
            Cancelar
          </button>
        </div>
      )}
    </div>
  );
};
