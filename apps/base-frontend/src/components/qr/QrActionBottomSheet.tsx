import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  Bell,
  Check,
  CheckCircle2,
  Loader2,
  MapPin,
  MessageSquare,
  QrCode,
  Send,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  activarHoldQr,
  actualizarProcesoQr,
  agregarNotaProcesoQr,
  completarAsignacionProcesoQr,
  confirmarEntregaProcesoQr,
  fetchProcesoNotasQr,
  type EncargadoZonaSession,
} from '../../services/qrApi';
import type {
  EstadoBox,
  EstacionamientoOption,
  PlaneacionCard,
  PlaneacionHold,
  ProcesoNota,
  SiguienteDestinoStep,
  TallerBoxSlot,
} from '../../types/planeacion';
import { formatBoxShortCode } from '../../hooks/useQrZoneBoard';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { UnitQrCode } from '../common/UnitQrCode';
import { CardTimestamp, splitHourAndDate } from '../common/CardTimestamp';
import { CardEncargadoBadge } from '../common/CardEncargadoBadge';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import { CardInterventionBadge } from '../common/CardInterventionBadge';
import {
  areAllZoneAsignacionesCompleted,
  isCardEncargadoConfirmed,
  resolveCardTimestampMeta,
  resolveLocationMeta,
} from '../../utils/cardStatusMeta';
import { toFriendlyErrorMessage } from '../../utils/friendlyErrorCopy';

export function formatEntregarAPillText(
  siguiente: SiguienteDestinoStep | null | undefined,
  fallbackZoneName?: string | null
): string | null {
  const encargado = siguiente?.encargado_nombre?.trim() || null;
  const zone = siguiente?.zone_name?.trim() || fallbackZoneName?.trim() || null;
  if (encargado && zone) return `Entregar a ${encargado} · ${zone}`;
  if (encargado) return `Entregar a ${encargado}`;
  if (zone) return `Entregar a ${zone}`;
  return null;
}

export type QrBottomSheetState =
  | { kind: 'unit_card'; card: PlaneacionCard; estadoActual?: EstadoBox | null }
  | { kind: 'unit_hold'; hold: PlaneacionHold }
  | { kind: 'unit_terminado'; card: PlaneacionCard }
  | {
      kind: 'assign_box';
      presetBoxId?: string | null;
      presetCard?: PlaneacionCard | null;
      presetHold?: PlaneacionHold | null;
      presetEstado?: EstadoBox;
    }
  | null;

interface QrActionBottomSheetProps {
  sheet: QrBottomSheetState;
  user: EncargadoZonaSession;
  boxes: TallerBoxSlot[];
  reservados: PlaneacionCard[];
  pendientes: PlaneacionHold[];
  zonasDestino: Array<{ id: string; zone_name: string }>;
  estacionamientos: EstacionamientoOption[];
  onClose: () => void;
  onMutationSuccess: () => Promise<void>;
  onGoToScanner: () => void;
}

type ConfirmUnitAction =
  | { type: 'reabrir_box'; targetBox: TallerBoxSlot; nextEstado: EstadoBox }
  | { type: 'confirmar_entrega'; destinoZoneId: string; destinoZoneName: string }
  | null;

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]';

const PRIMARY_BTN = `w-full h-12 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed border border-transparent text-white font-semibold text-base inline-flex items-center justify-center gap-2 transition-transform ${FOCUS_RING}`;

const SECONDARY_BTN = `w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed text-[#0F172A] dark:text-slate-100 font-semibold text-base inline-flex items-center justify-center gap-2 transition-transform ${FOCUS_RING}`;

function formatNoteTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? `${parts.date} ${parts.hour}` : '';
}

interface BottomSheetFrameProps {
  ariaLabel: string;
  closeDisabled?: boolean;
  onClose: () => void;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const BottomSheetFrame: React.FC<BottomSheetFrameProps> = ({
  ariaLabel,
  closeDisabled = false,
  onClose,
  header,
  footer,
  children,
}) => {
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 w-full h-full bg-slate-950/65 flex items-end justify-center p-0 sm:p-4"
      style={{ top: 0, right: 0, bottom: 0, left: 0 }}
      onClick={() => !closeDisabled && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: 'calc(100% - 2.75rem)' }}
        className="w-full max-w-md flex flex-col bg-white dark:bg-[#11161F] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden"
      >
        {header ? (
          <div className="shrink-0 px-5 pt-2.5 pb-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
            <div
              aria-hidden="true"
              className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">{header}</div>
              <button
                type="button"
                disabled={closeDisabled}
                onClick={onClose}
                aria-label="Cerrar"
                className={`w-11 h-11 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0 ${FOCUS_RING}`}
              >
                <X className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
              </button>
            </div>
          </div>
        ) : (
          <div className="shrink-0 pt-2.5">
            <div
              aria-hidden="true"
              className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto"
            />
          </div>
        )}
        <div
          className={`flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 ${
            footer ? '' : 'pb-[max(1.25rem,env(safe-area-inset-bottom))]'
          }`}
        >
          {children}
        </div>
        {footer && (
          <div className="shrink-0 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161F] px-5 py-3 pb-[max(0.875rem,env(safe-area-inset-bottom))] space-y-2">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};

export const QrActionBottomSheet: React.FC<QrActionBottomSheetProps> = ({
  sheet,
  user,
  boxes,
  reservados,
  pendientes,
  zonasDestino,
  estacionamientos,
  onClose,
  onMutationSuccess,
  onGoToScanner,
}) => {
  const [busy, setBusy] = useState(false);
  const [busyAsignacionId, setBusyAsignacionId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmUnitAction>(null);
  const [completeOwnTaskOnFinish, setCompleteOwnTaskOnFinish] = useState(true);
  const [showChangeBoxPicker, setShowChangeBoxPicker] = useState(false);
  const [showEstacionamientoPicker, setShowEstacionamientoPicker] = useState(false);
  const [selectedEstacionamientoId, setSelectedEstacionamientoId] = useState<string>('');
  const [showDeliveryZonePicker, setShowDeliveryZonePicker] = useState(false);
  const [selectedDeliveryZoneId, setSelectedDeliveryZoneId] = useState<string>('');
  const [selectedPickerBoxId, setSelectedPickerBoxId] = useState<string>('');

  // Assign box state
  const [selectedUnitKey, setSelectedUnitKey] = useState<string>('');
  const [selectedBoxId, setSelectedBoxId] = useState<string>('');
  const [selectedEstado, setSelectedEstado] = useState<EstadoBox>('adentro');

  // Notas G3 On-Demand C2 state
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notes, setNotes] = useState<ProcesoNota[]>([]);
  const [noteText, setNoteText] = useState('');
  const [noteSending, setNoteSending] = useState(false);

  useEffect(() => {
    setBusy(false);
    setConfirmAction(null);
    setCompleteOwnTaskOnFinish(true);
    setShowChangeBoxPicker(false);
    setShowEstacionamientoPicker(false);
    setSelectedEstacionamientoId('');
    setShowDeliveryZonePicker(false);
    setSelectedDeliveryZoneId('');
    setSelectedPickerBoxId('');
    setNotesOpen(false);
    setNotes([]);
    setNoteText('');

    if (sheet?.kind === 'assign_box') {
      const presetBox = sheet.presetBoxId
        ? boxes.find((b) => b.box_id === sheet.presetBoxId) || null
        : null;
      const preferred = sheet.presetEstado || 'adentro';
      const resolvedEstado =
        presetBox && preferred === 'adentro' && presetBox.permite_adentro === false && presetBox.permite_afuera !== false
          ? 'afuera'
          : presetBox && preferred === 'afuera' && presetBox.permite_afuera === false && presetBox.permite_adentro !== false
          ? 'adentro'
          : preferred;
      setSelectedBoxId(sheet.presetBoxId || '');
      setSelectedEstado(resolvedEstado);
      if (sheet.presetCard) {
        setSelectedUnitKey(`card:${sheet.presetCard.proceso_id}`);
      } else if (sheet.presetHold) {
        setSelectedUnitKey(`hold:${sheet.presetHold.hold_id}`);
      } else {
        setSelectedUnitKey('');
      }
    }
  }, [sheet]);

  useEffect(() => {
    if (!sheet || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [sheet, busy, onClose]);

  if (!sheet) return null;

  const activeProcesoId =
    sheet.kind === 'unit_card' || sheet.kind === 'unit_terminado'
      ? sheet.card.proceso_id
      : sheet.kind === 'unit_hold'
      ? sheet.hold.hold_id
      : null;

  const physicalBoxes = boxes.filter((b) => b.box_id !== '__SIN_BOX__');

  const findLiveCardByProcesoId = (procesoId: string, fallback: PlaneacionCard): PlaneacionCard => {
    for (const b of boxes) {
      const found =
        b.adentro.find((c) => c.proceso_id === procesoId) ||
        b.afuera.find((c) => c.proceso_id === procesoId);
      if (found) return found;
    }
    return reservados.find((c) => c.proceso_id === procesoId) || fallback;
  };

  const boxAllowsEstado = (box: TallerBoxSlot | null | undefined, est: EstadoBox): boolean => {
    if (!box) return true;
    const permitted = est === 'adentro' ? box.permite_adentro !== false : box.permite_afuera !== false;
    if (!permitted) return false;
    if (box.box_id === '__SIN_BOX__') return true;
    const maxPorEstado = box.max_por_estado ?? 2;
    const list = est === 'adentro' ? box.adentro : box.afuera;
    const occupiedOther = list.filter((c) => c.proceso_id !== activeProcesoId).length;
    return occupiedOther < maxPorEstado;
  };

  const resolveEstadoForBox = (box: TallerBoxSlot | null | undefined, preferred: EstadoBox): EstadoBox => {
    if (!box) return preferred;
    if (boxAllowsEstado(box, preferred)) return preferred;
    const fallback: EstadoBox = preferred === 'adentro' ? 'afuera' : 'adentro';
    return boxAllowsEstado(box, fallback) ? fallback : preferred;
  };

  const handleToggleNotes = async () => {
    if (!activeProcesoId) return;
    if (notesOpen) {
      setNotesOpen(false);
      return;
    }
    setNotesOpen(true);
    setNotesLoading(true);
    try {
      const list = await fetchProcesoNotasQr(activeProcesoId);
      setNotes(list);
    } catch (err) {
      toast.error(toFriendlyErrorMessage(err, 'No pudimos cargar las notas.'));
    } finally {
      setNotesLoading(false);
    }
  };

  const handleSendNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProcesoId || !noteText.trim()) return;
    setNoteSending(true);
    try {
      const updatedNotes = await agregarNotaProcesoQr(activeProcesoId, noteText.trim(), user);
      setNotes(updatedNotes);
      setNoteText('');
      await onMutationSuccess();
      toast.success('Nota agregada');
    } catch (err) {
      toast.error(toFriendlyErrorMessage(err, 'No pudimos guardar la nota. Intentá de nuevo.'));
    } finally {
      setNoteSending(false);
    }
  };

  const renderNotesDrawer = () => {
    if (!notesOpen) return null;
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#070A0F] p-3.5 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            Notas de la unidad
          </p>
          {notesLoading && (
            <Loader2 className="w-4 h-4 animate-spin text-slate-600 dark:text-slate-300" strokeWidth={2} aria-hidden="true" focusable="false" />
          )}
        </div>

        {notes.length > 0 && (
          <div className="max-h-40 overflow-y-auto space-y-2">
            {notes.map((n, idx) => (
              <div
                key={n.id || `${idx}-${n.timestamp}`}
                className="rounded-lg bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {n.location || 'Zona'}
                    {n.usuario ? ` · ${n.usuario}` : ''}
                  </span>
                  <span className="font-numeric shrink-0">{formatNoteTime(n.timestamp)}</span>
                </div>
                <p className="text-slate-900 dark:text-slate-100 whitespace-pre-wrap">{n.texto}</p>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleSendNote} className="flex items-center gap-2">
          <input
            type="text"
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            disabled={noteSending}
            placeholder="Escribir nota..."
            className={`flex-1 min-w-0 h-12 rounded-xl bg-white dark:bg-[#11161F] border border-slate-500 dark:border-slate-500 px-3 text-base text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 ${FOCUS_RING}`}
          />
          <button
            type="submit"
            disabled={noteSending || !noteText.trim()}
            aria-label="Enviar nota"
            className={`w-12 h-12 shrink-0 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] border border-transparent disabled:opacity-40 text-white flex items-center justify-center ${FOCUS_RING}`}
          >
            {noteSending ? (
              <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
            ) : (
              <Send className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
            )}
          </button>
        </form>
      </div>
    );
  };

  // MODO 0c: Acciones desde Tab Terminados (QR Traspaso Mobile x Mobile + Confirmar Entrega + Reabrir + Notas C2)
  if (sheet.kind === 'unit_terminado') {
    const { card } = sheet;
    const isFromMyZone = card.zone_id === user.zone_id;
    const notesCount = card.notes_count ?? card.notes?.length ?? 0;
    const siguienteDestino = card.siguiente_destino ?? null;
    const nextDestName =
      siguienteDestino?.zone_name || card.entregado_destino_zone_name || null;
    const isEntregado = Boolean(card.entregado_at);

    const executeTerminadoAction = async () => {
      if (!confirmAction) return;
      setBusy(true);
      try {
        if (confirmAction.type === 'confirmar_entrega') {
          await confirmarEntregaProcesoQr(card.proceso_id, confirmAction.destinoZoneId);
          toast.success(`Entrega confirmada hacia ${confirmAction.destinoZoneName}`);
        } else if (confirmAction.type === 'reabrir_box') {
          await actualizarProcesoQr(card.proceso_id, {
            action: 'REABRIR',
            targetEstado: 'INICIO',
            boxId: confirmAction.targetBox.box_id,
            estado: confirmAction.nextEstado,
          });
          toast.success(
            `Unidad reabierta en ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})`
          );
        }
        await onMutationSuccess();
        onClose();
      } catch (err) {
        toast.error(toFriendlyErrorMessage(err, 'No pudimos completar el cambio. Intentá de nuevo.'));
      } finally {
        setBusy(false);
      }
    };

    const selectedZoneObj = zonasDestino.find((z) => z.id === selectedDeliveryZoneId) || null;
    const selectedReopenBox = physicalBoxes.find((b) => b.box_id === selectedPickerBoxId) || null;

    const terminadoFooter = showDeliveryZonePicker ? (
      <>
        <button
          type="button"
          disabled={!selectedZoneObj || busy}
          onClick={async () => {
            if (!selectedZoneObj) return;
            setBusy(true);
            try {
              await confirmarEntregaProcesoQr(card.proceso_id, selectedZoneObj.id);
              toast.success(`Entrega confirmada hacia ${selectedZoneObj.zone_name}`);
              await onMutationSuccess();
              onClose();
            } catch (err) {
              toast.error(toFriendlyErrorMessage(err, 'No pudimos completar la entrega.'));
            } finally {
              setBusy(false);
            }
          }}
          className={PRIMARY_BTN}
        >
          {busy && <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />}
          <span>Confirmar</span>
        </button>
        <button type="button" disabled={busy} onClick={() => setShowDeliveryZonePicker(false)} className={SECONDARY_BTN}>
          Volver
        </button>
      </>
    ) : showChangeBoxPicker ? (
      <>
        <button
          type="button"
          disabled={!selectedReopenBox || !boxAllowsEstado(selectedReopenBox, selectedEstado) || busy}
          onClick={async () => {
            if (!selectedReopenBox) return;
            setBusy(true);
            try {
              await actualizarProcesoQr(card.proceso_id, {
                action: 'REABRIR',
                targetEstado: 'INICIO',
                boxId: selectedReopenBox.box_id,
                estado: selectedEstado,
              });
              toast.success(`Unidad reabierta en ${selectedReopenBox.box_name} (${selectedEstado})`);
              await onMutationSuccess();
              onClose();
            } catch (err) {
              toast.error(toFriendlyErrorMessage(err, 'No pudimos reabrir la unidad.'));
            } finally {
              setBusy(false);
            }
          }}
          className={PRIMARY_BTN}
        >
          {busy && <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />}
          <span>Confirmar</span>
        </button>
        <button type="button" disabled={busy} onClick={() => setShowChangeBoxPicker(false)} className={SECONDARY_BTN}>
          Volver
        </button>
      </>
    ) : undefined;

    return (
      <BottomSheetFrame
        ariaLabel="Acciones de unidad terminada"
        closeDisabled={busy}
        onClose={onClose}
        footer={terminadoFooter}
        header={
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-300">
              {card.box_name || 'Terminado'}
            </span>
            {nextDestName && (
              <span
                className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full ${
                  isEntregado
                    ? 'bg-sky-100 text-sky-900 dark:bg-sky-950/80 dark:text-sky-200'
                    : 'bg-amber-100 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200'
                }`}
              >
                {isEntregado ? (
                  <Send size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                ) : (
                  <ArrowRight size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                )}
                <span>{nextDestName}</span>
              </span>
            )}
          </div>
        }
      >

          <div className="flex flex-row flex-wrap items-end justify-center gap-2">
            {card.tractor_plate && (
              <UnitLicensePlate
                plate={card.tractor_plate}
                label="Tractor"
                size="sm"
                numberValue={card.tractor_n}
              />
            )}
            {card.semi_plate && (
              <UnitLicensePlate
                plate={card.semi_plate}
                label="Semi"
                size="sm"
                numberValue={card.semi_n}
              />
            )}
          </div>

          {card.salida_at && (
            <div className="flex items-center justify-center">
              <CardTimestamp
                iso={card.salida_at}
                theme="auto"
                size="sm"
                minimalRepose
              />
            </div>
          )}

          {isFromMyZone && card.asignaciones_zona && card.asignaciones_zona.length > 0 && (
            <ZoneAsignacionesChecklist
              asignaciones={card.asignaciones_zona}
              currentUserId={user.id}
              interactive
              isZoneActive={false}
              busyProcesoId={busyAsignacionId}
              theme="auto"
              showHeader={false}
              onCompleteOwn={async (intervencionId) => {
                if (busyAsignacionId) return;
                setBusyAsignacionId(intervencionId);
                try {
                  await completarAsignacionProcesoQr(intervencionId);
                  toast.success('Tu tarea en la zona fue marcada como hecha.');
                  await onMutationSuccess();
                  onClose();
                } catch (err) {
                  toast.error(
                    toFriendlyErrorMessage(err, 'No pudimos marcar tu tarea como hecha. Intentá de nuevo.')
                  );
                } finally {
                  setBusyAsignacionId(null);
                }
              }}
            />
          )}

          {/* QR Embebido para traspaso Mobile x Mobile */}
          {!confirmAction && !showChangeBoxPicker && !showDeliveryZonePicker && (
            <div className="rounded-2xl bg-slate-50 dark:bg-[#070A0F] border border-slate-200 dark:border-slate-700 p-4 flex flex-col items-center text-center gap-2.5">
              {card.tractor_plate ? (
                <>
                  <UnitQrCode dominioTractor={card.tractor_plate} size={176} />
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">
                      Código QR para entregar a otra zona
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {nextDestName
                        ? `El encargado de ${nextDestName} puede escanear este QR para confirmar recibido.`
                        : 'Escaneable por la zona receptora para confirmar recepción.'}
                    </p>
                  </div>
                </>
              ) : (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Esta unidad no tiene tractor acoplado. Confirmá la entrega con el botón de abajo.
                </p>
              )}
            </div>
          )}

          {isEntregado && (
            <div className="rounded-xl bg-sky-50 dark:bg-sky-950/50 border border-sky-300 dark:border-sky-700/70 p-3 text-center space-y-0.5">
              <p className="text-xs font-semibold text-sky-950 dark:text-sky-100">
                Entregada a {nextDestName || 'siguiente zona'} · {formatNoteTime(card.entregado_at)}
              </p>
              <p className="text-xs text-sky-800 dark:text-sky-300">
                Responsable de entrega: {card.entregado_por_nombre || 'Encargado'} · Esperando confirmación de recibido
              </p>
            </div>
          )}

          {confirmAction ? (
            <div className="rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 p-4 space-y-3">
              <p className="text-sm font-semibold text-slate-900 dark:text-white text-center">
                {confirmAction.type === 'confirmar_entrega'
                  ? `¿Confirmás la entrega de esta unidad hacia ${confirmAction.destinoZoneName}?`
                  : confirmAction.type === 'reabrir_box'
                  ? `¿Confirmás reabrir en ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})?`
                  : ''}
              </p>
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void executeTerminadoAction()}
                  className={PRIMARY_BTN}
                >
                  {busy && <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />}
                  <span>Confirmar</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAction(null)}
                  className={SECONDARY_BTN}
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : showDeliveryZonePicker ? (
            <div className="space-y-2">
              {zonasDestino.length === 0 ? (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  No hay otras zonas disponibles.
                </p>
              ) : (
                zonasDestino.map((z) => {
                  const isSelected = selectedDeliveryZoneId === z.id;
                  return (
                    <button
                      key={z.id}
                      type="button"
                      onClick={() => setSelectedDeliveryZoneId(z.id)}
                      aria-pressed={isSelected}
                      className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left text-base font-semibold flex items-center justify-between gap-2 transition-colors ${FOCUS_RING} ${
                        isSelected
                          ? 'border-[#047857] bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-400 text-[#065F46] dark:text-emerald-200 ring-1 ring-[#047857] dark:ring-emerald-400'
                          : 'border-slate-500 dark:border-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-white'
                      }`}
                    >
                      <span className="truncate">{z.zone_name}</span>
                      {isSelected && (
                        <Check className="w-5 h-5 shrink-0 text-[#047857] dark:text-emerald-400" strokeWidth={2.25} aria-hidden="true" focusable="false" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          ) : showChangeBoxPicker ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {(['adentro', 'afuera'] as const).map((est) => (
                  <button
                    key={est}
                    type="button"
                    onClick={() => setSelectedEstado(est)}
                    className={`h-12 rounded-xl border text-base font-semibold capitalize transition-colors ${FOCUS_RING} ${
                      selectedEstado === est
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                        : 'border-slate-500 dark:border-slate-500 text-[#0F172A] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {est}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {physicalBoxes.map((box) => {
                  const allowed = boxAllowsEstado(box, selectedEstado);
                  const active = selectedPickerBoxId === box.box_id;
                  return (
                    <button
                      key={box.box_id}
                      type="button"
                      disabled={!allowed}
                      onClick={() => setSelectedPickerBoxId(box.box_id)}
                      className={`min-h-[52px] rounded-xl border disabled:opacity-35 disabled:cursor-not-allowed font-numeric font-bold text-base transition-colors ${FOCUS_RING} ${
                        active
                          ? 'border-[#047857] bg-[#047857] text-white dark:border-emerald-400'
                          : 'border-slate-500 dark:border-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-white'
                      }`}
                    >
                      {formatBoxShortCode(box.box_name)}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {isFromMyZone && !isEntregado && siguienteDestino && (
                <button
                  type="button"
                  onClick={() =>
                    setConfirmAction({
                      type: 'confirmar_entrega',
                      destinoZoneId: siguienteDestino.zone_id,
                      destinoZoneName: siguienteDestino.zone_name,
                    })
                  }
                  className={PRIMARY_BTN}
                >
                  <Send className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Confirmar entrega a {siguienteDestino.zone_name}</span>
                </button>
              )}

              {isFromMyZone && (
                <button
                  type="button"
                  onClick={() => setShowDeliveryZonePicker(true)}
                  className={!isEntregado && !siguienteDestino ? PRIMARY_BTN : SECONDARY_BTN}
                >
                  <Send className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>
                    {isEntregado
                      ? 'Reasignar entrega a otra zona...'
                      : siguienteDestino
                      ? 'Entregar a otra zona...'
                      : 'Confirmar entrega a zona...'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setSelectedEstado('adentro');
                  setShowChangeBoxPicker(true);
                }}
                className={!isFromMyZone ? PRIMARY_BTN : SECONDARY_BTN}
              >
                {isFromMyZone ? 'Reabrir en Box' : 'Ingresar en Box'}
              </button>
              <button
                type="button"
                onClick={() => void handleToggleNotes()}
                className={`w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-slate-100 font-semibold text-base inline-flex items-center justify-center gap-2 ${FOCUS_RING}`}
              >
                <MessageSquare className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>Notas ({notesCount})</span>
              </button>
              {renderNotesDrawer()}
            </div>
          )}
      </BottomSheetFrame>
    );
  }

  // MODO 1: Asignación rápida a Box (desde Box libre, + Unidad, "___" o "+")
  if (sheet.kind === 'assign_box') {
    const selectedBox = boxes.find((b) => b.box_id === selectedBoxId) || null;
    const isCard = selectedUnitKey.startsWith('card:');
    const isHold = selectedUnitKey.startsWith('hold:');
    const targetCard = isCard
      ? reservados.find((r) => `card:${r.proceso_id}` === selectedUnitKey) || sheet.presetCard || null
      : null;
    const targetHold = isHold
      ? pendientes.find((h) => `hold:${h.hold_id}` === selectedUnitKey) || sheet.presetHold || null
      : null;

    const canSubmitAssign = Boolean(
      (targetCard || targetHold) && selectedBox && boxAllowsEstado(selectedBox, selectedEstado)
    );

    const handleConfirmAssign = async () => {
      if (!selectedBox) return;
      setBusy(true);
      try {
        if (targetCard) {
          await actualizarProcesoQr(targetCard.proceso_id, {
            action: 'INICIAR',
            boxId: selectedBox.box_id,
            estado: selectedEstado,
          });
        } else if (targetHold) {
          await activarHoldQr(targetHold.hold_id, {
            boxId: selectedBox.box_id,
            iniciarInmediato: true,
            estado: selectedEstado,
          });
        }
        await onMutationSuccess();
        toast.success(`Unidad ingresada a ${selectedBox.box_name} (${selectedEstado})`);
        onClose();
      } catch (err) {
        toast.error(toFriendlyErrorMessage(err, 'No pudimos asignar la unidad al box.'));
      } finally {
        setBusy(false);
      }
    };

    const unitChoicesCount = reservados.length + pendientes.length;

    return (
      <BottomSheetFrame
        ariaLabel="Asignar unidad a Box"
        closeDisabled={busy}
        onClose={onClose}
        header={
          <span className="block text-sm font-semibold text-slate-900 dark:text-white truncate">
            {selectedBox ? `Asignar a ${selectedBox.box_name}` : 'Asignar a Box'}
          </span>
        }
        footer={
          <>
            <button
              type="button"
              disabled={!canSubmitAssign || busy}
              onClick={() => void handleConfirmAssign()}
              className={PRIMARY_BTN}
            >
              {busy ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Ingresando...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>{selectedBox ? `Confirmar · ${selectedBox.box_name}` : 'Confirmar'}</span>
                </>
              )}
            </button>
            <button type="button" disabled={busy} onClick={onClose} className={SECONDARY_BTN}>
              Cancelar
            </button>
          </>
        }
      >

          {!sheet.presetCard && !sheet.presetHold ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                1. Elegir unidad ({unitChoicesCount})
              </p>

              {unitChoicesCount === 0 ? (
                <div className="rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-300 dark:border-slate-700 p-4 text-center space-y-3">
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    No hay unidades pendientes en esta zona.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onGoToScanner();
                    }}
                    className={PRIMARY_BTN}
                  >
                    <QrCode className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                    <span>Escanear QR</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-2 pr-0.5">
                  {reservados.map((card) => {
                    const key = `card:${card.proceso_id}`;
                    const active = selectedUnitKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedUnitKey(key)}
                        className={`w-full rounded-xl border p-3 flex flex-col gap-2 text-left transition-colors ${FOCUS_RING} ${
                          active
                            ? 'border-[#047857] bg-emerald-50/70 ring-1 ring-[#047857] dark:border-emerald-400 dark:ring-emerald-400 dark:bg-emerald-950/35'
                            : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-[#0B1018] hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-[#1E40AF] dark:bg-blue-500/20 dark:text-blue-200 shrink-0">
                            En zona
                          </span>
                          {card.llegada_at && (
                            <CardTimestamp
                              iso={card.llegada_at}
                              theme="auto"
                              size="xs"
                              label="EN ZONA"
                              labelTone="primary"
                              icon="clock"
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-end gap-2">
                          {card.tractor_plate && (
                            <UnitLicensePlate
                              plate={card.tractor_plate}
                              label="Tractor"
                              size="sm"
                              numberValue={card.tractor_n}
                            />
                          )}
                          {card.semi_plate && (
                            <UnitLicensePlate
                              plate={card.semi_plate}
                              label="Semi"
                              size="sm"
                              numberValue={card.semi_n}
                            />
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {pendientes.map((hold) => {
                    const key = `hold:${hold.hold_id}`;
                    const active = selectedUnitKey === key;
                    const lockedOtherZone = Boolean(hold.en_proceso_activo);
                    const isApproaching = hold.ubicacion_actual_estado === 'RESERVADO';
                    const isFreed = !isApproaching && !lockedOtherZone && Boolean(hold.liberado_circuito);
                    const holdTz = resolveCardTimestampMeta({
                      isHold: true,
                      isReservado: isApproaching,
                      isTrabajando: false,
                      isFinalizado: false,
                      isInterrumpido: Boolean(hold.ubicacion_interrumpida),
                      enProcesoActivo: lockedOtherZone,
                      liberadoCircuito: isFreed,
                      salidaPreviaAt: hold.salida_previa_at,
                      ubicacionActualAt: hold.ubicacion_actual_at,
                      ubicacionActualEstado: hold.ubicacion_actual_estado,
                      createdAt: hold.created_at,
                    });
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={lockedOtherZone}
                        onClick={() => setSelectedUnitKey(key)}
                        className={`w-full rounded-xl border p-3 flex flex-col gap-2 text-left transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${FOCUS_RING} ${
                          active
                            ? 'border-[#047857] bg-emerald-50/70 ring-1 ring-[#047857] dark:border-emerald-400 dark:ring-emerald-400 dark:bg-emerald-950/35'
                            : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-[#0B1018] hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          {isApproaching ? (
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-[#1E40AF] dark:bg-blue-500/20 dark:text-blue-200 shrink-0">
                              Acercándose
                            </span>
                          ) : isFreed ? (
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-200 shrink-0">
                              Preasignado
                            </span>
                          ) : (
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-[#78350F] dark:bg-amber-500/20 dark:text-amber-200 shrink-0">
                              Preasignado
                            </span>
                          )}
                          {holdTz.iso && (
                            <CardTimestamp
                              iso={holdTz.iso}
                              theme="auto"
                              size="xs"
                              label={holdTz.label}
                              labelTone={holdTz.tone}
                              icon={holdTz.icon}
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-end gap-2">
                          {hold.tractor_plate && (
                            <UnitLicensePlate
                              plate={hold.tractor_plate}
                              label="Tractor"
                              size="sm"
                              numberValue={hold.tractor_n}
                            />
                          )}
                          {hold.semi_plate && (
                            <UnitLicensePlate
                              plate={hold.semi_plate}
                              label="Semi"
                              size="sm"
                              numberValue={hold.semi_n}
                            />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-200 dark:border-slate-700 p-3 flex flex-wrap items-end justify-center gap-2">
              {(targetCard?.tractor_plate || targetHold?.tractor_plate) && (
                <UnitLicensePlate
                  plate={targetCard?.tractor_plate || targetHold?.tractor_plate || ''}
                  label="Tractor"
                  size="sm"
                  numberValue={targetCard?.tractor_n ?? targetHold?.tractor_n}
                />
              )}
              {(targetCard?.semi_plate || targetHold?.semi_plate) && (
                <UnitLicensePlate
                  plate={targetCard?.semi_plate || targetHold?.semi_plate || ''}
                  label="Semi"
                  size="sm"
                  numberValue={targetCard?.semi_n ?? targetHold?.semi_n}
                />
              )}
            </div>
          )}

          {!sheet.presetBoxId && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Elegir Box
              </p>
              <div className="grid grid-cols-3 gap-2">
                {physicalBoxes.map((box) => {
                  const count = box.adentro.length + box.afuera.length;
                  const active = selectedBoxId === box.box_id;
                  const hasAdentroSlot = boxAllowsEstado(box, 'adentro');
                  const hasAfueraSlot = boxAllowsEstado(box, 'afuera');
                  const boxDisabled = !hasAdentroSlot && !hasAfueraSlot;
                  const physicallyDisabled = box.permite_adentro === false && box.permite_afuera === false;
                  return (
                    <button
                      key={box.box_id}
                      type="button"
                      disabled={boxDisabled}
                      onClick={() => {
                        setSelectedBoxId(box.box_id);
                        setSelectedEstado((prev) => resolveEstadoForBox(box, prev));
                      }}
                      className={`min-h-[52px] rounded-xl border px-2 py-2 flex flex-col items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${FOCUS_RING} ${
                        active
                          ? 'border-[#047857] bg-[#047857] text-white dark:border-emerald-400 dark:bg-[#047857]'
                          : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-[#070A0F] text-[#0F172A] dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span className="font-numeric font-bold text-base leading-none">
                        {formatBoxShortCode(box.box_name)}
                      </span>
                      <span
                        className={`text-xs mt-1 ${
                          boxDisabled
                            ? 'text-slate-600 dark:text-slate-300'
                            : active
                            ? 'text-white'
                            : count > 0
                            ? 'text-amber-800 dark:text-amber-300'
                            : 'text-[#065F46] dark:text-emerald-300'
                        }`}
                      >
                        {physicallyDisabled ? 'No disp.' : boxDisabled ? 'Completo' : count > 0 ? 'Disponible' : 'Libre'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Posición en Box
            </p>
            <div className="grid grid-cols-2 gap-2">
              {(['adentro', 'afuera'] as const).map((est) => {
                const estadoDisabled = selectedBox ? !boxAllowsEstado(selectedBox, est) : false;
                return (
                  <button
                    key={est}
                    type="button"
                    disabled={estadoDisabled}
                    onClick={() => setSelectedEstado(est)}
                    className={`h-12 rounded-xl border text-base font-semibold capitalize transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-35 disabled:cursor-not-allowed ${FOCUS_RING} ${
                      selectedEstado === est && !estadoDisabled
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                        : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent text-[#0F172A] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-2 h-2 rounded-full ${
                        estadoDisabled
                          ? 'bg-slate-400 dark:bg-slate-600'
                          : selectedEstado === est
                          ? 'bg-emerald-400'
                          : 'bg-emerald-500'
                      }`}
                    />
                    <span>{est}</span>
                  </button>
                );
              })}
            </div>
          </div>

      </BottomSheetFrame>
    );
  }

  // MODO 2: Acciones sobre unidad Pendiente (Hold / Acercándose)
  if (sheet.kind === 'unit_hold') {
    const { hold } = sheet;
    const isApproachingHold = hold.ubicacion_actual_estado === 'RESERVADO';

    const selectedHoldBox = physicalBoxes.find((b) => b.box_id === selectedPickerBoxId) || null;
    const holdPickerFooter = showChangeBoxPicker ? (
      <>
        <button
          type="button"
          disabled={!selectedHoldBox || !boxAllowsEstado(selectedHoldBox, selectedEstado) || busy}
          onClick={async () => {
            if (!selectedHoldBox) return;
            setBusy(true);
            try {
              await activarHoldQr(hold.hold_id, {
                boxId: selectedHoldBox.box_id,
                iniciarInmediato: true,
                estado: selectedEstado,
              });
              toast.success(`Unidad ingresada a ${selectedHoldBox.box_name}`);
              await onMutationSuccess();
              onClose();
            } catch (err) {
              toast.error(toFriendlyErrorMessage(err, 'No pudimos completar el cambio. Intentá de nuevo.'));
            } finally {
              setBusy(false);
            }
          }}
          className={PRIMARY_BTN}
        >
          {busy && <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} aria-hidden="true" focusable="false" />}
          <span>{selectedHoldBox ? `Confirmar · ${selectedHoldBox.box_name}` : 'Confirmar'}</span>
        </button>
        <button type="button" disabled={busy} onClick={() => setShowChangeBoxPicker(false)} className={SECONDARY_BTN}>
          Volver
        </button>
      </>
    ) : undefined;

    return (
      <BottomSheetFrame
        ariaLabel="Acciones de unidad pendiente"
        closeDisabled={busy}
        onClose={onClose}
        footer={holdPickerFooter}
        header={
          <span
            className={`inline-block text-xs font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full ${
              isApproachingHold
                ? 'bg-blue-100 text-[#1E40AF] dark:bg-blue-500/20 dark:text-blue-200'
                : 'bg-amber-100 text-[#78350F] dark:bg-amber-500/20 dark:text-amber-200'
            }`}
          >
            {isApproachingHold ? 'Pendiente · Acercándose' : 'Pendiente · Preasignado'}
          </span>
        }
      >

          <div className="flex flex-wrap items-end justify-center gap-2.5">
            {hold.tractor_plate && (
              <UnitLicensePlate
                plate={hold.tractor_plate}
                label="Tractor"
                size="md"
                numberValue={hold.tractor_n}
              />
            )}
            {hold.semi_plate && (
              <UnitLicensePlate
                plate={hold.semi_plate}
                label="Semi"
                size="md"
                numberValue={hold.semi_n}
              />
            )}
          </div>

          {hold.encargado_nombre && (
            <div className="flex items-center justify-center">
              <CardEncargadoBadge
                name={hold.encargado_nombre}
                confirmed={isCardEncargadoConfirmed({
                  isHold: true,
                  encargadoConfirmadoAt: hold.encargado_confirmado_at,
                })}
                theme="auto"
                size="sm"
              />
            </div>
          )}

          {(() => {
            const originZone = hold.ubicacion_actual_zone || hold.salida_origen_zone || null;
            const originBox = hold.ubicacion_actual_box || hold.salida_origen_box || null;
            const isEnOtraZona = Boolean(hold.en_proceso_activo);
            const isEstacionado =
              !isApproachingHold &&
              !isEnOtraZona &&
              (hold.ubicacion_actual_estado === 'ESTACIONADO' || Boolean(hold.estacionamiento_nombre));
            const isFreed = !isApproachingHold && !isEnOtraZona && Boolean(hold.liberado_circuito);
            const locMeta = resolveLocationMeta({
              isHold: true,
              isEstacionado,
              isApproaching: isApproachingHold,
              isFinalizado: false,
              isReservado: isApproachingHold,
              isTrabajando: false,
              enProcesoActivo: isEnOtraZona,
              originZone,
              currentZone: hold.zone_name,
            });
            const tzMeta = resolveCardTimestampMeta({
              isHold: true,
              isReservado: isApproachingHold,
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
            const hasPriorOrOtherBox =
              isApproachingHold || isEnOtraZona || isEstacionado || Boolean(originZone || hold.salida_previa_at);
            if (hasPriorOrOtherBox) {
              const accent = isApproachingHold
                ? 'sky'
                : isEnOtraZona
                ? 'amber'
                : isEstacionado || hold.entrega_en_camino
                ? 'sky'
                : hold.ubicacion_interrumpida
                ? 'danger'
                : isFreed
                ? 'emerald'
                : 'neutral';
              return (
                <CardInterventionBadge
                  theme="auto"
                  accent={accent}
                  density="comfortable"
                  locationLabel={locMeta.shortLabel}
                  locationKind={
                    isApproachingHold
                      ? 'approaching'
                      : locMeta.mode === 'ACTIVA_OTRA_ZONA'
                      ? 'other_zone'
                      : locMeta.mode === 'ESTACIONADO'
                      ? 'parked'
                      : 'last_intervention'
                  }
                  zoneName={
                    isApproachingHold
                      ? hold.acercandose_zone_name || originZone || hold.zone_name || null
                      : originZone || hold.zone_name || null
                  }
                  boxName={isApproachingHold || isEstacionado ? '' : originBox}
                  timestampMeta={tzMeta}
                  userName={hold.ubicacion_responsable}
                />
              );
            }
            return tzMeta.iso ? (
              <div className="flex items-center justify-center">
                <CardTimestamp
                  iso={tzMeta.iso}
                  theme="auto"
                  size="sm"
                  label={tzMeta.label}
                  labelTone={tzMeta.tone}
                  icon={tzMeta.icon}
                  title={tzMeta.tooltip}
                />
              </div>
            ) : null;
          })()}

          {hold.entrega_en_camino && (
            <div className="rounded-xl bg-sky-50 dark:bg-sky-950/50 border border-sky-300 dark:border-sky-700/70 p-3 text-center space-y-0.5">
              <p className="text-xs font-semibold text-sky-950 dark:text-sky-100">
                En camino desde {hold.entregado_desde_zone_name || 'zona previa'}
                {hold.entregado_at ? ` · ${formatNoteTime(hold.entregado_at)}` : ''}
              </p>
              {hold.entregado_por_nombre && (
                <p className="text-xs text-sky-800 dark:text-sky-300">
                  Entregó: {hold.entregado_por_nombre}
                </p>
              )}
            </div>
          )}

          {showChangeBoxPicker ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {(['adentro', 'afuera'] as const).map((est) => (
                  <button
                    key={est}
                    type="button"
                    onClick={() => setSelectedEstado(est)}
                    className={`h-12 rounded-xl border text-base font-semibold capitalize transition-colors ${FOCUS_RING} ${
                      selectedEstado === est
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                        : 'border-slate-500 dark:border-slate-500 text-[#0F172A] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {est}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {physicalBoxes.map((box) => {
                  const allowed = boxAllowsEstado(box, selectedEstado);
                  const active = selectedPickerBoxId === box.box_id;
                  return (
                    <button
                      key={box.box_id}
                      type="button"
                      disabled={!allowed}
                      onClick={() => setSelectedPickerBoxId(box.box_id)}
                      className={`min-h-[52px] rounded-xl border disabled:opacity-35 disabled:cursor-not-allowed font-numeric font-bold text-base transition-colors ${FOCUS_RING} ${
                        active
                          ? 'border-[#047857] bg-[#047857] text-white dark:border-emerald-400'
                          : 'border-slate-500 dark:border-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-white'
                      }`}
                    >
                      {formatBoxShortCode(box.box_name)}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {Boolean(hold.en_proceso_activo) && (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 px-3 py-2.5 text-xs font-medium text-amber-950 dark:text-amber-100">
                  Todavía está trabajando en {hold.ubicacion_actual_zone || 'otra zona'}. Vas a poder recibirla apenas terminen allá.
                </div>
              )}
              <button
                type="button"
                disabled={Boolean(hold.en_proceso_activo)}
                onClick={() => {
                  setSelectedEstado('adentro');
                  setShowChangeBoxPicker(true);
                }}
                className={PRIMARY_BTN}
              >
                Asignar Box
              </button>
              <button
                type="button"
                onClick={() => void handleToggleNotes()}
                className={`w-full h-12 rounded-xl border border-slate-500 dark:border-slate-500 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-slate-100 font-semibold text-base inline-flex items-center justify-center gap-2 ${FOCUS_RING}`}
              >
                <MessageSquare className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>Notas ({hold.notes_count ?? hold.notes?.length ?? 0})</span>
              </button>
              {renderNotesDrawer()}
            </div>
          )}
      </BottomSheetFrame>
    );
  }

  // MODO 3: Acciones sobre unidad activa (Trabajando en Box o Reservado)
  const card = findLiveCardByProcesoId(sheet.card.proceso_id, sheet.card);
  const isTrabajando = Boolean(card.inicio_at);
  const currentEstado: EstadoBox = sheet.estadoActual || card.estado || 'adentro';
  const notesCount = card.notes_count ?? card.notes?.length ?? 0;
  const openAsignacionesCard = (card.asignaciones_zona || []).filter(
    (a) => Boolean(a.encargado_id) && a.estado !== 'TERMINADO' && !a.termino_at
  );
  const ownOpenTaskCard = openAsignacionesCard.find((a) => a.encargado_id === user.id) || null;
  const otherPendingEncargadosCard = openAsignacionesCard
    .filter((a) => a.encargado_id !== user.id)
    .map((a) => a.encargado_nombre?.trim() || 'Encargado');
  const allCardTasksCompleted = areAllZoneAsignacionesCompleted(card.asignaciones_zona);
  const entregarAPillText = formatEntregarAPillText(
    card.siguiente_destino,
    card.entregado_destino_zone_name
  );

  const selectedEstObj =
    estacionamientos.find((e) => e.id === selectedEstacionamientoId) || null;
  const selectedCardTargetBox =
    physicalBoxes.find((b) => b.box_id === selectedPickerBoxId) || null;
  const isNoOpCardMove = Boolean(
    isTrabajando &&
      selectedCardTargetBox &&
      selectedCardTargetBox.box_id === card.box_id &&
      selectedEstado === currentEstado
  );

  const cardFooter = showEstacionamientoPicker ? (
    <>
      <button
        type="button"
        disabled={!selectedEstObj || busy}
        onClick={async () => {
          if (!selectedEstObj) return;
          setBusy(true);
          try {
            const shouldCompleteOwn = Boolean(ownOpenTaskCard && completeOwnTaskOnFinish);
            await actualizarProcesoQr(card.proceso_id, {
              action: 'FINALIZAR',
              estacionamientoId: selectedEstObj.id,
              ...(shouldCompleteOwn ? { completarMiTarea: true } : {}),
            });
            await onMutationSuccess();
            toast.success(
              shouldCompleteOwn
                ? `Estacionado en ${selectedEstObj.nombre} · Tarea marcada como hecha`
                : `Estacionado en ${selectedEstObj.nombre}`
            );
            onClose();
          } catch (err) {
            toast.error(
              toFriendlyErrorMessage(err, 'No pudimos sacar la unidad a estacionamiento.')
            );
          } finally {
            setBusy(false);
          }
        }}
        className={PRIMARY_BTN}
      >
        {busy && (
          <Loader2
            className="w-5 h-5 animate-spin"
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
          />
        )}
        <span>Confirmar</span>
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => setShowEstacionamientoPicker(false)}
        className={SECONDARY_BTN}
      >
        Volver
      </button>
    </>
  ) : showChangeBoxPicker ? (
    <>
      <button
        type="button"
        disabled={
          !selectedCardTargetBox ||
          isNoOpCardMove ||
          !boxAllowsEstado(selectedCardTargetBox, selectedEstado) ||
          busy
        }
        onClick={async () => {
          if (!selectedCardTargetBox) return;
          setBusy(true);
          try {
            const isSameBoxToggle =
              isTrabajando && selectedCardTargetBox.box_id === card.box_id;
            await actualizarProcesoQr(card.proceso_id, {
              ...(isTrabajando ? {} : { action: 'INICIAR' }),
              ...(isSameBoxToggle ? {} : { boxId: selectedCardTargetBox.box_id }),
              estado: selectedEstado,
            });
            toast.success(
              `Unidad en ${selectedCardTargetBox.box_name} (${selectedEstado})`
            );
            await onMutationSuccess();
            onClose();
          } catch (err) {
            toast.error(
              toFriendlyErrorMessage(err, 'No pudimos completar el cambio. Intentá de nuevo.')
            );
          } finally {
            setBusy(false);
          }
        }}
        className={PRIMARY_BTN}
      >
        {busy && (
          <Loader2
            className="w-5 h-5 animate-spin"
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
          />
        )}
        <span>
          {selectedCardTargetBox
            ? `Confirmar · ${selectedCardTargetBox.box_name}`
            : 'Confirmar'}
        </span>
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => setShowChangeBoxPicker(false)}
        className={SECONDARY_BTN}
      >
        Volver
      </button>
    </>
  ) : undefined;

  const cardHeaderTitle = showEstacionamientoPicker
    ? `${card.box_name || 'Zona'} · Lo saco`
    : showChangeBoxPicker
    ? `${card.box_name ? `${card.box_name} · ` : ''}Mover en taller`
    : isTrabajando
    ? `${card.box_name} · ${currentEstado.toUpperCase()}`
    : 'Reservado en zona';

  return (
    <BottomSheetFrame
      ariaLabel="Acciones de unidad"
      closeDisabled={busy}
      onClose={onClose}
      footer={cardFooter}
      header={
        <span className="block text-sm font-semibold text-slate-900 dark:text-white truncate">
          {cardHeaderTitle}
        </span>
      }
    >
      <div className="flex flex-wrap items-end justify-center gap-2.5">
        {card.tractor_plate && (
          <UnitLicensePlate
            plate={card.tractor_plate}
            label="Tractor"
            size="md"
            numberValue={card.tractor_n}
          />
        )}
        {card.semi_plate && (
          <UnitLicensePlate
            plate={card.semi_plate}
            label="Semi"
            size="md"
            numberValue={card.semi_n}
          />
        )}
      </div>

      {entregarAPillText && (
        <div className="flex items-center justify-center">
          <span className="inline-flex items-center gap-1.5 max-w-full px-3 py-1 rounded-full border border-amber-600/65 dark:border-amber-400/70 bg-amber-100 dark:bg-amber-950/70 text-xs font-semibold text-[#78350F] dark:text-amber-200">
            <ArrowRight
              size={14}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="shrink-0"
            />
            <span className="truncate">{entregarAPillText}</span>
          </span>
        </div>
      )}

      {!isTrabajando &&
        card.salida_origen_zone &&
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

      {allCardTasksCompleted &&
        card.tractor_plate &&
        !showChangeBoxPicker &&
        !showEstacionamientoPicker && (
          <div className="rounded-2xl bg-slate-50 dark:bg-[#070A0F] border border-slate-200 dark:border-slate-700 p-3.5 flex flex-col items-center text-center">
            <UnitQrCode dominioTractor={card.tractor_plate} size={168} />
          </div>
        )}

      {showEstacionamientoPicker ? (
        <div className="space-y-3">
          {estacionamientos.length === 0 ? (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700/70 p-4 text-center text-sm text-amber-950 dark:text-amber-100">
              No hay playas de estacionamiento disponibles.
            </div>
          ) : (
            <div className="space-y-2">
              {estacionamientos.map((est) => {
                const isSelected = selectedEstacionamientoId === est.id;
                return (
                  <button
                    key={est.id}
                    type="button"
                    disabled={busy}
                    onClick={() => setSelectedEstacionamientoId(est.id)}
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
              })}
            </div>
          )}

          {ownOpenTaskCard && (
            <button
              type="button"
              role="checkbox"
              aria-checked={completeOwnTaskOnFinish}
              disabled={busy}
              onClick={() => setCompleteOwnTaskOnFinish((prev) => !prev)}
              className={`w-full min-h-[48px] text-left rounded-xl p-3 border flex items-center gap-3 transition-all active:scale-[0.99] ${FOCUS_RING} ${
                completeOwnTaskOnFinish
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-600/70 dark:border-emerald-400/75'
                  : 'bg-white dark:bg-slate-900 border-slate-500 dark:border-slate-500'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-[22px] h-[22px] rounded border-2 shrink-0 inline-flex items-center justify-center ${
                  completeOwnTaskOnFinish
                    ? 'bg-[#047857] border-[#047857] text-white'
                    : 'bg-white dark:bg-slate-900 border-slate-500 dark:border-slate-500 text-transparent'
                }`}
              >
                <Check size={15} strokeWidth={2} aria-hidden="true" focusable="false" />
              </span>
              <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {ownOpenTaskCard.encargado_nombre || 'Marcar mi tarea'}
              </span>
            </button>
          )}

          {otherPendingEncargadosCard.length > 0 && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/70 px-3 py-2 flex items-center gap-2 text-xs text-amber-950 dark:text-amber-100">
              <Bell
                className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0"
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
              />
              <span className="truncate">
                Pendiente: <strong>{otherPendingEncargadosCard.join(', ')}</strong>
              </span>
            </div>
          )}
        </div>
      ) : showChangeBoxPicker ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {(['adentro', 'afuera'] as const).map((est) => {
              const estadoDisabled = selectedCardTargetBox
                ? !boxAllowsEstado(selectedCardTargetBox, est)
                : false;
              return (
                <button
                  key={est}
                  type="button"
                  disabled={estadoDisabled}
                  onClick={() => setSelectedEstado(est)}
                  className={`h-12 rounded-xl border text-base font-semibold capitalize transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${FOCUS_RING} ${
                    selectedEstado === est && !estadoDisabled
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                      : 'border-slate-500 dark:border-slate-500 text-[#0F172A] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {est}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {physicalBoxes.map((box) => {
              const isSameCurrentBox = isTrabajando && box.box_id === card.box_id;
              const oppositeEstado: EstadoBox =
                currentEstado === 'adentro' ? 'afuera' : 'adentro';
              const boxUsable = isSameCurrentBox
                ? boxAllowsEstado(box, oppositeEstado)
                : boxAllowsEstado(box, 'adentro') || boxAllowsEstado(box, 'afuera');
              const active = selectedPickerBoxId === box.box_id;
              return (
                <button
                  key={box.box_id}
                  type="button"
                  disabled={!boxUsable}
                  onClick={() => {
                    setSelectedPickerBoxId(box.box_id);
                    if (isSameCurrentBox) {
                      setSelectedEstado(oppositeEstado);
                    } else {
                      setSelectedEstado((prev) => resolveEstadoForBox(box, prev));
                    }
                  }}
                  className={`min-h-[52px] rounded-xl border disabled:opacity-35 disabled:cursor-not-allowed font-numeric font-bold text-base transition-colors ${FOCUS_RING} ${
                    active
                      ? 'border-[#047857] bg-[#047857] text-white dark:border-emerald-400'
                      : 'border-slate-500 dark:border-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 text-[#0F172A] dark:text-white'
                  }`}
                >
                  {formatBoxShortCode(box.box_name)}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            disabled={estacionamientos.length === 0}
            onClick={() => {
              setSelectedEstacionamientoId(estacionamientos[0]?.id || '');
              setCompleteOwnTaskOnFinish(true);
              setShowEstacionamientoPicker(true);
            }}
            className={PRIMARY_BTN}
          >
            Lo saco
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedEstado(isTrabajando ? currentEstado : 'adentro');
              setSelectedPickerBoxId(isTrabajando ? card.box_id || '' : '');
              setShowChangeBoxPicker(true);
            }}
            className={SECONDARY_BTN}
          >
            Mover en taller
          </button>

          <button
            type="button"
            onClick={() => void handleToggleNotes()}
            className={SECONDARY_BTN}
          >
            <MessageSquare
              className="w-5 h-5"
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
            />
            <span>Notas ({notesCount})</span>
          </button>

          {renderNotesDrawer()}

          {card.asignaciones_zona && card.asignaciones_zona.length > 0 && (
            <ZoneAsignacionesChecklist
              asignaciones={card.asignaciones_zona}
              currentUserId={user.id}
              interactive
              isZoneActive
              busyProcesoId={busyAsignacionId}
              theme="auto"
              showHeader={false}
              onCompleteOwn={async (intervencionId) => {
                if (busyAsignacionId) return;
                setBusyAsignacionId(intervencionId);
                try {
                  await completarAsignacionProcesoQr(intervencionId);
                  toast.success('Tu tarea en la zona quedó marcada como hecha.');
                  await onMutationSuccess();
                } catch (err) {
                  toast.error(
                    toFriendlyErrorMessage(
                      err,
                      'No pudimos marcar tu tarea como hecha. Intentá de nuevo.'
                    )
                  );
                } finally {
                  setBusyAsignacionId(null);
                }
              }}
            />
          )}
        </div>
      )}
    </BottomSheetFrame>
  );
};
