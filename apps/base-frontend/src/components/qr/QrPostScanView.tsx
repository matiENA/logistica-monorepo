import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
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
  | 'ot_form'
  | 'confirm_salida'
  | 'pick_entrega_zone';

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
  const [registrarLlegadaZona, setRegistrarLlegadaZona] = useState(true);
  const [selectedEstacionamiento, setSelectedEstacionamiento] =
    useState<EstacionamientoOption | null>(null);
  const [completeOwnTaskOnSalida, setCompleteOwnTaskOnSalida] = useState(true);
  const [tractorNInput, setTractorNInput] = useState('');
  const [semiNInput, setSemiNInput] = useState('');

  useEffect(() => {
    setStep('choose');
    setRegistrarLlegadaZona(true);
    setSelectedEstacionamiento(null);
    setCompleteOwnTaskOnSalida(true);
    setTractorNInput('');
    setSemiNInput('');
  }, [resolved.dominio_normalizado, resolved.circuito_abierto_id]);

  if (doneFeedback) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center space-y-5 shadow-xs">
        <div className="w-14 h-14 mx-auto rounded-full bg-emerald-100 dark:bg-emerald-500/20 border border-emerald-300 dark:border-emerald-500/40 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-8 h-8" strokeWidth={2} aria-hidden="true" focusable="false" />
        </div>

        <div className="space-y-1.5">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
            {doneFeedback.title}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">{doneFeedback.subtitle}</p>
        </div>

        <div className="flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:items-end sm:gap-3">
          <UnitLicensePlate
            plate={doneFeedback.dominio}
            label="Tractor"
            size="md"
            numberValue={doneFeedback.tractorN}
          />
          {doneFeedback.semiDominio && (
            <UnitLicensePlate
              plate={doneFeedback.semiDominio}
              label="Semi"
              size="md"
              numberValue={doneFeedback.semiN}
            />
          )}
        </div>

        <div className="flex flex-col gap-3 pt-1">
          <button
            type="button"
            onClick={onResetScan}
            className="w-full h-12 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] border border-transparent text-white font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            Escanear otra unidad
          </button>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() =>
                onNavigateTab(
                  doneFeedback.nextTabHint === 'terminados' ? 'terminados' : 'pendientes'
                )
              }
              className="h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              {doneFeedback.nextTabHint === 'terminados' ? 'Terminados' : 'Pendientes'}
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('boxes')}
              className="h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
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

  if (!resolved.found) {
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-5 shadow-xs">
        <div className="flex flex-col items-center justify-center">
          <UnitLicensePlate plate={displayDominio} label="Tractor" size="md" />
        </div>

        <div className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 p-4 flex items-start gap-3">
          <XCircle
            className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5"
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
          />
          <div className="text-sm text-red-900 dark:text-red-100 space-y-1">
            <p className="font-semibold">Patente no registrada</p>
            <p className="text-xs text-red-800 dark:text-red-200">
              Esta patente no figura en el sistema. Revisá si está bien escrita o avisale a Coordinación.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onResetScan}
          className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
        >
          Escanear otra unidad
        </button>
      </div>
    );
  }

  // Caso A: Unidad NO ingresada a Base todavía -> Paso 1 (Decisión) -> Paso 2 (OT Opcional)
  if (!resolved.ya_en_circuito) {
    if (resolved.semi_ya_en_circuito) {
      return (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-5 shadow-xs">
          <div className="flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:items-end sm:gap-3">
            <UnitLicensePlate plate={displayDominio} label="Tractor" size="md" />
            {hasSemiAsset && resolved.semi_dominio && (
              <UnitLicensePlate plate={resolved.semi_dominio} label="Semi" size="md" />
            )}
          </div>

          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/70 border border-amber-300 dark:border-amber-600/80 p-4 flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5"
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
            />
            <div className="text-sm text-amber-950 dark:text-amber-100 space-y-1">
              <p className="font-semibold">El semi acoplado ya está en Base</p>
              <p className="text-xs text-amber-900 dark:text-amber-200">
                El semi <strong>{resolved.semi_dominio}</strong> todavía figura con una estadía activa en planta. Avisale a Coordinación para actualizar el enganche.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onResetScan}
            className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            Escanear otra unidad
          </button>
        </div>
      );
    }

    const estacionamientosDisponibles = resolved.estacionamientos_disponibles ?? [];

    if (step === 'pick_estacionamiento') {
      return (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-5 shadow-xs">
          <div className="text-center space-y-3">
            <p className="text-xs font-semibold uppercase tracking-widest text-sky-700 dark:text-sky-300">
              Seleccionar estacionamiento
            </p>

            <div className="flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:items-end sm:gap-3">
              <UnitLicensePlate plate={displayDominio} label="Tractor" size="md" />
              {hasSemiAsset && resolved.semi_dominio && (
                <UnitLicensePlate plate={resolved.semi_dominio} label="Semi" size="md" />
              )}
            </div>
          </div>

          {estacionamientosDisponibles.length === 0 ? (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700/70 p-4 text-center text-sm text-amber-950 dark:text-amber-100">
              No hay playas de estacionamiento disponibles en este momento.
            </div>
          ) : (
            <div
              className="flex flex-col gap-3"
              role="group"
              aria-label="Opciones de estacionamiento"
            >
              {estacionamientosDisponibles.map((est) => (
                <button
                  key={est.id}
                  type="button"
                  onClick={() => {
                    setRegistrarLlegadaZona(false);
                    setSelectedEstacionamiento(est);
                    setStep('ot_form');
                  }}
                  className="w-full min-h-[52px] px-4 py-3 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-[#0B1018] hover:bg-slate-50 dark:hover:bg-slate-800/80 active:scale-[0.98] text-[#0F172A] dark:text-white font-semibold text-base flex items-center justify-between gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <MapPin
                      className="w-5 h-5 shrink-0 text-sky-700 dark:text-sky-300"
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                    />
                    <span className="truncate">{est.nombre}</span>
                  </span>
                  <ChevronRight
                    className="w-5 h-5 shrink-0 text-slate-600 dark:text-slate-300"
                    strokeWidth={2}
                    aria-hidden="true"
                    focusable="false"
                  />
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setSelectedEstacionamiento(null);
              setStep('choose');
            }}
            className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 text-base font-semibold inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
            <span>Volver</span>
          </button>
        </div>
      );
    }

    if (step === 'ot_form') {
      const cleanTractorN = sanitizeCircuitoNumeroInput(tractorNInput) || null;
      const cleanSemiN = hasSemiAsset ? sanitizeCircuitoNumeroInput(semiNInput) || null : null;

      return (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-5 shadow-xs">
          <div className="text-center space-y-3">
            <p
              className={`text-xs font-semibold uppercase tracking-widest ${
                selectedEstacionamiento
                  ? 'text-sky-700 dark:text-sky-300'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {selectedEstacionamiento
                ? `Ingreso a base · Estacionar en ${selectedEstacionamiento.nombre}`
                : registrarLlegadaZona
                ? `Ingreso a base y llegada a ${userZoneLabel}`
                : 'Ingreso a base'}
            </p>

            <div className="flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:items-end sm:gap-3">
              <UnitLicensePlate
                plate={displayDominio}
                label="Tractor"
                size="md"
                numberValue={cleanTractorN}
                showEmptyBadge
              />
              {hasSemiAsset && resolved.semi_dominio && (
                <UnitLicensePlate
                  plate={resolved.semi_dominio}
                  label="Semi"
                  size="md"
                  numberValue={cleanSemiN}
                  showEmptyBadge
                />
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="qr-ot-tractor"
                className="block text-xs font-mono font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200 mb-1.5"
              >
                OT Tractor <span className="text-slate-500 dark:text-slate-400 font-normal">(opcional)</span>
              </label>
              <input
                id="qr-ot-tractor"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={5}
                autoComplete="off"
                disabled={submitting}
                value={tractorNInput}
                onChange={(e) => setTractorNInput(sanitizeCircuitoNumeroInput(e.target.value))}
                placeholder="00000"
                className="w-full h-12 rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-500 dark:border-slate-500 px-3.5 text-base font-slashed-zero font-semibold tracking-[0.12em] text-center text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
              />
            </div>

            {hasSemiAsset && (
              <div>
                <label
                  htmlFor="qr-ot-semi"
                  className="block text-xs font-mono font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  OT Semi <span className="text-slate-600 dark:text-slate-300 font-normal">(opcional)</span>
                </label>
                <input
                  id="qr-ot-semi"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={5}
                  autoComplete="off"
                  disabled={submitting}
                  value={semiNInput}
                  onChange={(e) => setSemiNInput(sanitizeCircuitoNumeroInput(e.target.value))}
                  placeholder="00000"
                  className="w-full h-12 rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-500 dark:border-slate-500 px-3.5 text-base font-slashed-zero font-semibold tracking-[0.12em] text-center text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
                />
              </div>
            )}
          </div>

          <p className="text-xs text-center text-slate-600 dark:text-slate-300">
            Si aún no tenés el número de OT, dejalo vacío: Coordinación podrá cargarlo después.
          </p>

          {confirmError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-3 text-sm text-red-900 dark:text-red-100 flex items-start gap-2.5"
            >
              <XCircle
                className="w-5 h-5 shrink-0 mt-0.5 text-red-600 dark:text-red-400"
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
              />
              <span>{confirmError}</span>
            </div>
          )}

          <div className="flex flex-col gap-3">
            <button
              type="button"
              disabled={submitting}
              onClick={() =>
                void onConfirmIngreso({
                  tractorN: cleanTractorN,
                  semiN: cleanSemiN,
                  registrarLlegadaZona,
                  estacionamientoId: selectedEstacionamiento?.id ?? null,
                  estacionamientoNombre: selectedEstacionamiento?.nombre ?? null,
                })
              }
              className="w-full h-12 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] disabled:opacity-50 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Confirmando...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Confirmar</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => setStep(selectedEstacionamiento ? 'pick_estacionamiento' : 'choose')}
              className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] disabled:opacity-50 text-[#0F172A] dark:text-slate-100 text-base font-semibold inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
              <span>Volver</span>
            </button>
          </div>
        </div>
      );
    }

    // Paso 1: Elegir acción para unidad fuera de Base (Screen 1B)
    return (
      <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-5 shadow-xs">
        <div className="text-center space-y-3">
          <p className="text-xs font-semibold uppercase tracking-widest text-slate-600 dark:text-slate-300">
            Unidad fuera de Base
          </p>

          <div className="flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:items-end sm:gap-3">
            <UnitLicensePlate plate={displayDominio} label="Tractor" size="md" />
            {hasSemiAsset && resolved.semi_dominio && (
              <UnitLicensePlate plate={resolved.semi_dominio} label="Semi" size="md" />
            )}
          </div>
        </div>

        <div className="rounded-xl bg-slate-100 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 p-3.5 text-center">
          <p className="text-sm text-slate-700 dark:text-slate-200">
            Esta unidad todavía no figura ingresada en Base. Elegí cómo registrarla:
          </p>
        </div>

        <div className="flex flex-col gap-3" role="group" aria-label="Acciones de ingreso">
          <button
            type="button"
            onClick={() => {
              setSelectedEstacionamiento(null);
              setRegistrarLlegadaZona(false);
              setStep('ot_form');
            }}
            className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] border border-transparent text-white font-semibold text-base flex items-center justify-start text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            <span>Ingreso a base</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedEstacionamiento(null);
              setRegistrarLlegadaZona(true);
              setStep('ot_form');
            }}
            className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] border border-transparent text-white font-semibold text-base flex items-center justify-start text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            <span>Ingreso a base y llegada a {userZoneLabel}</span>
          </button>

          <button
            type="button"
            disabled={estacionamientosDisponibles.length === 0}
            onClick={() => {
              setRegistrarLlegadaZona(false);
              setStep('pick_estacionamiento');
            }}
            className="w-full min-h-[52px] px-4 py-3 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-[#0B1018] hover:bg-slate-50 dark:hover:bg-slate-800/80 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-[#0F172A] dark:text-white font-semibold text-base flex items-center justify-between gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            <span className="inline-flex items-center gap-2.5">
              <MapPin
                className="w-5 h-5 shrink-0 text-sky-700 dark:text-sky-300"
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
              />
              <span>Estacionar</span>
            </span>
            <ChevronRight
              className="w-5 h-5 shrink-0 text-slate-600 dark:text-slate-300"
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
            />
          </button>

          <button
            type="button"
            onClick={onResetScan}
            className="w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/70 active:scale-[0.98] text-slate-700 dark:text-slate-300 text-base font-medium flex items-center justify-start text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            <span>Cancelar y re-escanear</span>
          </button>
        </div>
      </div>
    );
  }

  // Caso B: Unidad YA está en Base -> Llegada, Salida o Entrega contextual de mi zona
  const isInMyZone =
    miZona?.estado_en_zona === 'RESERVADO' || miZona?.estado_en_zona === 'TRABAJANDO';
  const isFinishedInMyZone = miZona?.estado_en_zona === 'TERMINADO';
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

  return (
    <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-5 space-y-5 shadow-xs">
      <div className="text-center space-y-3">
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
          Unidad en Base
        </p>

        <div className="flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:items-end sm:gap-3">
          <UnitLicensePlate
            plate={displayDominio}
            label="Tractor"
            size="md"
            numberValue={resolved.tractor_n}
          />
          {hasSemiAsset && resolved.semi_dominio && (
            <UnitLicensePlate
              plate={resolved.semi_dominio}
              label="Semi"
              size="md"
              numberValue={resolved.semi_n}
            />
          )}
        </div>
      </div>

      {isInMyZone ? (
        <div
          className={`rounded-xl border p-3.5 text-center space-y-1 ${
            miZona?.estado_en_zona === 'RESERVADO'
              ? 'bg-blue-50 dark:bg-blue-500/15 border-[#2563EB]/60 dark:border-blue-400/60'
              : 'bg-slate-100 dark:bg-slate-900/70 border-slate-300 dark:border-slate-700'
          }`}
        >
          <p
            className={`text-sm font-semibold ${
              miZona?.estado_en_zona === 'RESERVADO'
                ? 'text-[#1E40AF] dark:text-blue-300'
                : 'text-slate-900 dark:text-white'
            }`}
          >
            {miZona?.estado_en_zona === 'TRABAJANDO'
              ? `Trabajando en ${miZona.box_name || 'Box'}${miZona.estado_box ? ` · ${miZona.estado_box.toUpperCase()}` : ''}`
              : `Acercándose a ${miZona?.zone_name || zoneLabel} (en Pendientes)`}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Podés registrar la Salida de Zona o gestionarla desde {miZona?.estado_en_zona === 'TRABAJANDO' ? 'Boxes' : 'Pendientes'}.
          </p>
        </div>
      ) : isFinishedInMyZone ? (
        <div
          className={`rounded-xl border p-3.5 text-center space-y-1 ${
            isAlreadyDelivered
              ? 'bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-700/60'
              : siguienteDestino
              ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700/60'
              : 'bg-slate-100 dark:bg-slate-900/70 border-slate-300 dark:border-slate-700'
          }`}
        >
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Terminado en {miZona?.box_name || zoneLabel}
          </p>
          {isAlreadyDelivered ? (
            <p className="text-xs text-sky-900 dark:text-sky-200">
              Entregada a <strong>{deliveredDestinoName || 'siguiente zona'}</strong>
              {miZona?.entregado_por_nombre ? ` por ${miZona.entregado_por_nombre}` : ''}. Esperando confirmación de recibido.
            </p>
          ) : siguienteDestino ? (
            <p className="text-xs text-amber-900 dark:text-amber-200">
              Próxima zona asignada: <strong>{siguienteDestino.zone_name}</strong>
            </p>
          ) : (
            <p className="text-xs text-slate-600 dark:text-slate-300">
              No tiene otra zona asignada después. Podés enviarla a otra zona o verla en Terminados.
            </p>
          )}
        </div>
      ) : (
        <div
          className={`rounded-xl border p-3.5 text-center space-y-1 ${
            entregaEntrante
              ? 'bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-700/60'
              : 'bg-blue-50 dark:bg-blue-500/15 border-[#2563EB]/60 dark:border-blue-400/60'
          }`}
        >
          {entregaEntrante ? (
            <>
              <p className="text-sm font-semibold text-sky-950 dark:text-sky-100">
                Entregada desde {entregaEntrante.desde_zone_name}
              </p>
              <p className="text-xs text-sky-800 dark:text-sky-200">
                {entregaEntrante.entregado_por_nombre
                  ? `Remitente: ${entregaEntrante.entregado_por_nombre}. `
                  : ''}
                Confirmá recibido para registrarla acercándose a {miZona?.zone_name || zoneLabel}.
              </p>
            </>
          ) : (
            <p className="text-sm font-medium text-[#1E40AF] dark:text-blue-300">
              {miZona?.estado_en_zona === 'PREASIGNADO'
                ? `Preasignada en ${miZona.zone_name || zoneLabel}. Confirmá recibido para marcarla acercándose a tu zona.`
                : `Se registrará acercándose a ${miZona?.zone_name || zoneLabel} (en Pendientes).`}
            </p>
          )}
          {miZona?.en_otra_zona && (
            <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
              Todavía está trabajando en {miZona.en_otra_zona}. Vas a poder recibirla apenas terminen allá.
            </p>
          )}
          {!miZona?.en_otra_zona && resolved.estacionamiento_actual?.estacionamiento_nombre && (
            <p className="text-xs font-medium text-sky-800 dark:text-sky-200">
              Estacionado en <strong>{resolved.estacionamiento_actual.estacionamiento_nombre}</strong>. Al confirmar llegada se cerrará el estacionamiento.
            </p>
          )}
        </div>
      )}

      {confirmError && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-3 text-sm text-red-900 dark:text-red-100 flex items-start gap-2.5"
        >
          <XCircle
            className="w-5 h-5 shrink-0 mt-0.5 text-red-600 dark:text-red-400"
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
          />
          <span>{confirmError}</span>
        </div>
      )}

      {isInMyZone ? (
        step === 'confirm_salida' ? (
          <div className="rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 p-4 space-y-3">
            <p className="text-sm font-semibold text-slate-900 dark:text-white text-center">
              ¿Confirmás la Salida de {zoneLabel}? La unidad pasará a Terminado.
            </p>

            {ownOpenTaskMiZona && (
              <button
                type="button"
                role="checkbox"
                aria-checked={completeOwnTaskOnSalida}
                disabled={submitting}
                onClick={() => setCompleteOwnTaskOnSalida((prev) => !prev)}
                className={`w-full min-h-[48px] text-left rounded-xl p-3 border flex items-start gap-3 transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] ${
                  completeOwnTaskOnSalida
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-600/70 dark:border-emerald-400/75'
                    : 'bg-white dark:bg-[#070A0F] border-slate-500 dark:border-slate-500'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`mt-0.5 w-[22px] h-[22px] rounded border-2 shrink-0 inline-flex items-center justify-center ${
                    completeOwnTaskOnSalida
                      ? 'bg-[#047857] border-[#047857] text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-500 dark:border-slate-500 text-transparent'
                  }`}
                >
                  <Check size={15} strokeWidth={2} aria-hidden="true" focusable="false" />
                </span>
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                    Marcar mi tarea asignada como hecha
                  </span>
                  <span className="block text-xs text-slate-600 dark:text-slate-300">
                    {completeOwnTaskOnSalida
                      ? 'Cierra tu tarea junto con Terminado en 1 solo paso.'
                      : 'Tu tarea seguirá pendiente en esta zona.'}
                  </span>
                </span>
              </button>
            )}

            {otherPendingEncargadosMiZona.length > 0 && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/70 px-3 py-2 flex items-start gap-2 text-xs text-amber-950 dark:text-amber-100">
                <Bell className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span className="min-w-0">
                  Se notificará a <strong>{otherPendingEncargadosMiZona.join(', ')}</strong> para que puedan marcar su tarea como hecha.
                </span>
              </div>
            )}

            <div className="flex flex-col gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  void onConfirmSalida({
                    completarMiTarea: Boolean(ownOpenTaskMiZona && completeOwnTaskOnSalida),
                  })
                }
                className="w-full h-12 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] disabled:opacity-50 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                    <span>Finalizando...</span>
                  </>
                ) : (
                  <span>
                    {ownOpenTaskMiZona && completeOwnTaskOnSalida
                      ? 'Confirmar y marcar tarea'
                      : 'Confirmar Salida de Zona'}
                  </span>
                )}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep('choose')}
                className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
              >
                Cancelar
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => setStep('confirm_salida')}
              className="w-full h-12 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] active:scale-[0.98] border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              <span>Registrar Salida de {zoneLabel}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onNavigateTab(miZona?.estado_en_zona === 'TRABAJANDO' ? 'boxes' : 'pendientes')
              }
              className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              {miZona?.estado_en_zona === 'TRABAJANDO' ? 'Ver en Boxes' : 'Ver en Pendientes'}
            </button>

            <button
              type="button"
              onClick={onResetScan}
              className="w-full h-12 rounded-xl border border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/70 active:scale-[0.98] text-slate-600 dark:text-slate-300 font-medium text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              Escanear otra unidad
            </button>
          </div>
        )
      ) : isFinishedInMyZone ? (
        step === 'pick_entrega_zone' ? (
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Elegir zona destino para entregar
            </p>
            <div className="max-h-56 overflow-y-auto space-y-2 pr-0.5">
              {zonasDisponibles.map((z) => (
                <button
                  key={z.id}
                  type="button"
                  disabled={submitting}
                  onClick={() => void onConfirmEntrega(z.id)}
                  className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-slate-500 dark:border-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-left text-base font-semibold text-[#0F172A] dark:text-white flex items-center justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
                >
                  <span className="truncate">{z.zone_name}</span>
                  <ArrowRight className="w-5 h-5 shrink-0 text-slate-600 dark:text-slate-300" strokeWidth={2} aria-hidden="true" focusable="false" />
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => setStep('choose')}
              className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-slate-100 font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
            >
              Volver
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {!isAlreadyDelivered && siguienteDestino ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void onConfirmEntrega(siguienteDestino.zone_id)}
                className="w-full h-12 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] disabled:opacity-50 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                    <span>Registrando entrega...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                    <span>Confirmar entrega a {siguienteDestino.zone_name}</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep('pick_entrega_zone')}
                className={`w-full h-12 rounded-xl border font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform ${
                  !isAlreadyDelivered
                    ? 'bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] border-transparent text-white'
                    : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-slate-100'
                }`}
              >
                <Send className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>
                  {isAlreadyDelivered ? 'Reasignar entrega a otra zona...' : 'Confirmar entrega a zona...'}
                </span>
              </button>
            )}

            {!isAlreadyDelivered && siguienteDestino && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep('pick_entrega_zone')}
                className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
              >
                Entregar a otra zona...
              </button>
            )}

            <button
              type="button"
              onClick={() => onNavigateTab('terminados')}
              className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
            >
              Ver QR en Terminados
            </button>

            {hasPendientesEnZona && (
              <button
                type="button"
                disabled={submitting || Boolean(miZona?.en_otra_zona)}
                onClick={() => void onConfirmLlegada()}
                className="w-full h-12 rounded-xl border border-amber-700/70 dark:border-amber-400/70 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/60 active:scale-[0.98] disabled:opacity-50 text-amber-950 dark:text-amber-100 font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
              >
                Retomar faltantes en {miZona?.zone_name || zoneLabel}
              </button>
            )}

            <button
              type="button"
              disabled={submitting}
              onClick={onResetScan}
              className="w-full h-12 rounded-xl border border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/70 text-slate-600 dark:text-slate-300 font-medium text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
            >
              Escanear otra unidad
            </button>
          </div>
        )
      ) : (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            disabled={submitting || Boolean(miZona?.en_otra_zona)}
            onClick={() => void onConfirmLlegada()}
            className="w-full h-12 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] disabled:opacity-50 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            {submitting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>Registrando...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>
                  {entregaEntrante || miZona?.estado_en_zona === 'PREASIGNADO'
                    ? `Confirmar recibido en ${miZona?.zone_name || zoneLabel}`
                    : `Confirmar Llegada a ${miZona?.zone_name || zoneLabel}`}
                </span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={onResetScan}
            className="w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] disabled:opacity-50 text-[#0F172A] dark:text-slate-100 font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            Cancelar y re-escanear
          </button>
        </div>
      )}
    </div>
  );
};
