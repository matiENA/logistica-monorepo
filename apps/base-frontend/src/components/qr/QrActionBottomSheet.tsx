import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  Check,
  CheckCircle2,
  Loader2,
  MessageSquare,
  QrCode,
  RotateCcw,
  Send,
  UserMinus,
  UserPlus,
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
  reasignarBoxOperarioQr,
  type EncargadoZonaSession,
} from '../../services/qrApi';
import type {
  EstadoBox,
  PlaneacionCard,
  PlaneacionHold,
  ProcesoNota,
  TallerBoxSlot,
} from '../../types/planeacion';
import {
  formatBoxShortCode,
  type ZoneOperarioOption,
} from '../../hooks/useQrZoneBoard';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { UnitQrCode } from '../common/UnitQrCode';
import { CardTimestamp, splitHourAndDate } from '../common/CardTimestamp';
import { CardEncargadoBadge } from '../common/CardEncargadoBadge';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import { CardInterventionBadge } from '../common/CardInterventionBadge';
import {
  isCardEncargadoConfirmed,
  resolveCardResponsable,
  resolveCardTimestampMeta,
  resolveFinalizadoBadgeAccent,
  resolveLocationMeta,
} from '../../utils/cardStatusMeta';

export type QrBottomSheetState =
  | { kind: 'unit_card'; card: PlaneacionCard; estadoActual?: EstadoBox | null }
  | { kind: 'unit_hold'; hold: PlaneacionHold }
  | { kind: 'unit_terminado'; card: PlaneacionCard }
  | { kind: 'confirm_swipe_finish'; card: PlaneacionCard; boxName: string }
  | { kind: 'manage_operarios'; box: TallerBoxSlot }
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
  allZoneOperarios: ZoneOperarioOption[];
  zonasDestino: Array<{ id: string; zone_name: string }>;
  onClose: () => void;
  onMutationSuccess: () => Promise<void>;
  onGoToScanner: () => void;
}

type ConfirmUnitAction =
  | { type: 'toggle_estado'; nextEstado: EstadoBox }
  | { type: 'change_box'; targetBox: TallerBoxSlot; nextEstado: EstadoBox }
  | { type: 'volver_reservado' }
  | { type: 'pasar_reservado' }
  | { type: 'finalizar' }
  | { type: 'reabrir_reservado' }
  | { type: 'reabrir_box'; targetBox: TallerBoxSlot; nextEstado: EstadoBox }
  | { type: 'confirmar_entrega'; destinoZoneId: string; destinoZoneName: string }
  | null;

function formatNoteTime(iso: string | null | undefined): string {
  const parts = splitHourAndDate(iso);
  return parts ? `${parts.date} ${parts.hour}` : '';
}

export const QrActionBottomSheet: React.FC<QrActionBottomSheetProps> = ({
  sheet,
  user,
  boxes,
  reservados,
  pendientes,
  allZoneOperarios,
  zonasDestino,
  onClose,
  onMutationSuccess,
  onGoToScanner,
}) => {
  const [busy, setBusy] = useState(false);
  const [busyOperarioId, setBusyOperarioId] = useState<string | null>(null);
  const [busyAsignacionId, setBusyAsignacionId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmUnitAction>(null);
  const [completeOwnTaskOnFinish, setCompleteOwnTaskOnFinish] = useState(true);
  const [showChangeBoxPicker, setShowChangeBoxPicker] = useState(false);
  const [showDeliveryZonePicker, setShowDeliveryZonePicker] = useState(false);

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
    setBusyOperarioId(null);
    setConfirmAction(null);
    setCompleteOwnTaskOnFinish(true);
    setShowChangeBoxPicker(false);
    setShowDeliveryZonePicker(false);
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
    if (!sheet) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !busyOperarioId) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheet, busy, busyOperarioId, onClose]);

  if (!sheet) return null;

  const activeProcesoId =
    sheet.kind === 'unit_card' || sheet.kind === 'unit_terminado'
      ? sheet.card.proceso_id
      : sheet.kind === 'unit_hold'
      ? sheet.hold.hold_id
      : null;

  const physicalBoxes = boxes.filter((b) => b.box_id !== '__SIN_BOX__');

  const boxAllowsEstado = (box: TallerBoxSlot | null | undefined, est: EstadoBox): boolean => {
    if (!box) return true;
    return est === 'adentro' ? box.permite_adentro !== false : box.permite_afuera !== false;
  };

  const resolveEstadoForBox = (box: TallerBoxSlot | null | undefined, preferred: EstadoBox): EstadoBox => {
    if (!box) return preferred;
    if (boxAllowsEstado(box, preferred)) return preferred;
    const fallback: EstadoBox = preferred === 'adentro' ? 'afuera' : 'adentro';
    return boxAllowsEstado(box, fallback) ? fallback : preferred;
  };

  const getBoxOperarioIds = (box: TallerBoxSlot): string[] =>
    (box.operarios || []).map((o) => o.id);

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
      toast.error(err instanceof Error ? err.message : 'No se pudieron cargar las notas.');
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
      toast.error(err instanceof Error ? err.message : 'Error guardando nota.');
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
            Notas del circuito
          </p>
          {notesLoading && (
            <Loader2 className="w-4 h-4 animate-spin text-slate-500" strokeWidth={2} />
          )}
        </div>

        <div className="max-h-40 overflow-y-auto space-y-2">
          {!notesLoading && notes.length === 0 && (
            <p className="text-xs text-slate-500 dark:text-slate-400">Sin notas registradas.</p>
          )}
          {notes.map((n, idx) => (
            <div
              key={n.id || `${idx}-${n.timestamp}`}
              className="rounded-lg bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs space-y-0.5"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">
                  {n.location || 'Zona'}
                  {n.usuario ? ` · ${n.usuario}` : ''}
                </span>
                <span className="font-numeric shrink-0">{formatNoteTime(n.timestamp)}</span>
              </div>
              <p className="text-slate-900 dark:text-slate-100 whitespace-pre-wrap">{n.texto}</p>
            </div>
          ))}
        </div>

        <form onSubmit={handleSendNote} className="flex items-center gap-2">
          <input
            type="text"
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            disabled={noteSending}
            placeholder="Escribir nota..."
            className="flex-1 min-w-0 h-12 rounded-xl bg-white dark:bg-[#11161F] border border-slate-300 dark:border-slate-600 px-3 text-base text-slate-900 dark:text-white placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
          />
          <button
            type="submit"
            disabled={noteSending || !noteText.trim()}
            aria-label="Enviar nota"
            className="w-12 h-12 shrink-0 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-700 disabled:opacity-40 text-white flex items-center justify-center"
          >
            {noteSending ? (
              <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />
            ) : (
              <Send className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
            )}
          </button>
        </form>
      </div>
    );
  };

  // MODO 0: Gestión de Operarios disponibles por Box (flujo compartido con /taller)
  if (sheet.kind === 'manage_operarios') {
    const liveBox = boxes.find((b) => b.box_id === sheet.box.box_id) || sheet.box;
    const assignedHere = allZoneOperarios.filter((op) => op.currentBoxId === liveBox.box_id);
    const availableUnassigned = allZoneOperarios.filter((op) => op.currentBoxId === null);
    const inOtherBoxes = allZoneOperarios.filter(
      (op) => op.currentBoxId !== null && op.currentBoxId !== liveBox.box_id
    );

    const handleMoveOperario = async (op: ZoneOperarioOption, targetBoxId: string | null) => {
      setBusyOperarioId(op.id);
      try {
        await reasignarBoxOperarioQr(op.id, targetBoxId);
        await onMutationSuccess();
        toast.success(
          targetBoxId
            ? `${op.nombre_usuario} asignado a ${liveBox.box_name}`
            : `${op.nombre_usuario} movido a disponibles (Sin box)`
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Error reasignando operario.');
      } finally {
        setBusyOperarioId(null);
      }
    };

    return (
      <div
        className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-end justify-center p-0 sm:p-4"
        onClick={() => !busyOperarioId && onClose()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Operarios de ${liveBox.box_name}`}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md max-h-[88vh] overflow-y-auto bg-white dark:bg-[#11161F] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Operarios · {liveBox.box_name}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sincronizado en vivo con el tablero de Taller
              </p>
            </div>
            <button
              type="button"
              disabled={Boolean(busyOperarioId)}
              onClick={onClose}
              aria-label="Cerrar"
              className="w-11 h-11 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center"
            >
              <X className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
            </button>
          </div>

          {/* 1. Asignados en este box */}
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              En {liveBox.box_name} ({assignedHere.length})
            </p>
            {assignedHere.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sin operarios asignados actualmente.
              </p>
            ) : (
              <div className="space-y-2">
                {assignedHere.map((op) => {
                  const isOpBusy = busyOperarioId === op.id;
                  return (
                    <div
                      key={op.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#070A0F] px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {op.nombre_usuario}
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(busyOperarioId)}
                        onClick={() => void handleMoveOperario(op, null)}
                        className="h-10 px-3 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#11161F] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 shrink-0"
                      >
                        {isOpBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                        ) : (
                          <UserMinus className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                        )}
                        <span>Quitar</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Operarios disponibles (Sin box) */}
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-400">
              Disponibles sin box ({availableUnassigned.length})
            </p>
            {availableUnassigned.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No hay operarios libres sin box.
              </p>
            ) : (
              <div className="space-y-2">
                {availableUnassigned.map((op) => {
                  const isOpBusy = busyOperarioId === op.id;
                  return (
                    <button
                      key={op.id}
                      type="button"
                      disabled={Boolean(busyOperarioId)}
                      onClick={() => void handleMoveOperario(op, liveBox.box_id)}
                      className="w-full min-h-[48px] rounded-xl border border-emerald-300 dark:border-emerald-700/70 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/50 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left"
                    >
                      <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {op.nombre_usuario}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300 shrink-0">
                        {isOpBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                        ) : (
                          <UserPlus className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                        )}
                        <span>Asignar</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. En otros boxes (reasignación directa) */}
          {inOtherBoxes.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                En otros boxes ({inOtherBoxes.length})
              </p>
              <div className="space-y-2">
                {inOtherBoxes.map((op) => {
                  const isOpBusy = busyOperarioId === op.id;
                  return (
                    <button
                      key={op.id}
                      type="button"
                      disabled={Boolean(busyOperarioId)}
                      onClick={() => void handleMoveOperario(op, liveBox.box_id)}
                      className="w-full min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {op.nombre_usuario}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          Actual: {op.currentBoxName}
                        </p>
                      </div>
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                        {isOpBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                        ) : (
                          'Traer aquí'
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={Boolean(busyOperarioId)}
            onClick={onClose}
            className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-900 dark:text-slate-100 font-medium text-base"
          >
            Listo
          </button>
        </div>
      </div>
    );
  }

  // MODO 0b: Confirmación rápida tras deslizar unidad fuera del Box -> Terminados
  if (sheet.kind === 'confirm_swipe_finish') {
    const { card, boxName } = sheet;
    const openAsignaciones = (card.asignaciones_zona || []).filter(
      (a) => Boolean(a.encargado_id) && a.estado !== 'TERMINADO' && !a.termino_at
    );
    const ownOpenTask = openAsignaciones.find((a) => a.encargado_id === user.id) || null;
    const otherPendingEncargados = openAsignaciones
      .filter((a) => a.encargado_id !== user.id)
      .map((a) => a.encargado_nombre?.trim() || 'Encargado');

    const handleConfirmSwipeFinish = async () => {
      setBusy(true);
      try {
        const shouldCompleteOwn = Boolean(ownOpenTask && completeOwnTaskOnFinish);
        await actualizarProcesoQr(card.proceso_id, {
          action: 'FINALIZAR',
          ...(shouldCompleteOwn ? { completarMiTarea: true } : {}),
        });
        await onMutationSuccess();
        toast.success(
          shouldCompleteOwn
            ? 'Unidad en Terminados y tu tarea marcada como hecha'
            : 'Unidad pasada a Terminados'
        );
        onClose();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Error pasando a Terminados.');
      } finally {
        setBusy(false);
      }
    };

    return (
      <div
        className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-end justify-center p-0 sm:p-4"
        onClick={() => !busy && onClose()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar paso a Terminados"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md bg-white dark:bg-[#11161F] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
        >
          <div className="text-center space-y-1">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Sacar de {boxName} y pasar a Terminados
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Se registrará la salida del proceso en tu zona.
            </p>
          </div>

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

          {ownOpenTask && (
            <button
              type="button"
              role="checkbox"
              aria-checked={completeOwnTaskOnFinish}
              disabled={busy}
              onClick={() => setCompleteOwnTaskOnFinish((prev) => !prev)}
              className={`w-full min-h-[48px] text-left rounded-xl p-3.5 border flex items-start gap-3 transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
                completeOwnTaskOnFinish
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-600/70 dark:border-emerald-400/75'
                  : 'bg-slate-50 dark:bg-slate-900/60 border-slate-300 dark:border-slate-600'
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 w-[22px] h-[22px] rounded border-2 shrink-0 inline-flex items-center justify-center ${
                  completeOwnTaskOnFinish
                    ? 'bg-[#047857] border-[#047857] text-white'
                    : 'bg-white dark:bg-slate-900 border-slate-400 dark:border-slate-500 text-transparent'
                }`}
              >
                <Check size={15} strokeWidth={2.5} />
              </span>
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                  Marcar mi tarea asignada como hecha
                </span>
                <span className="block text-xs text-slate-600 dark:text-slate-300">
                  {completeOwnTaskOnFinish
                    ? 'Cierra tu tarea junto con Terminados en 1 solo paso.'
                    : 'Tu tarea quedará pendiente en el circuito.'}
                </span>
              </span>
            </button>
          )}

          {otherPendingEncargados.length > 0 && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/70 px-3.5 py-2.5 flex items-start gap-2.5 text-xs">
              <Bell className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" strokeWidth={2} aria-hidden="true" />
              <div className="min-w-0 text-amber-950 dark:text-amber-100">
                <p className="font-semibold">Se notificará a: {otherPendingEncargados.join(', ')}</p>
                <p className="text-amber-900/90 dark:text-amber-200/90">
                  Podrán marcar su tarea como hecha desde la alerta o en Terminados.
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmSwipeFinish()}
              className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700 disabled:opacity-50 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2"
            >
              {busy ? (
                <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />
              ) : (
                <CheckCircle2 className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
              )}
              <span>
                {ownOpenTask && completeOwnTaskOnFinish
                  ? 'Confirmar y marcar tarea'
                  : 'Confirmar paso a Terminados'}
              </span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="w-full h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-900 dark:text-slate-100 font-medium text-base"
            >
              Cancelar
            </button>
          </div>
        </div>
      </div>
    );
  }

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
        } else if (confirmAction.type === 'reabrir_reservado') {
          await actualizarProcesoQr(card.proceso_id, {
            action: 'REABRIR',
            targetEstado: 'LLEGADA',
          });
          toast.success('Unidad reabierta en En Zona');
        } else if (confirmAction.type === 'reabrir_box') {
          await actualizarProcesoQr(card.proceso_id, {
            action: 'REABRIR',
            targetEstado: 'INICIO',
            boxId: confirmAction.targetBox.box_id,
            estado: confirmAction.nextEstado,
            usuariosIds: getBoxOperarioIds(confirmAction.targetBox),
          });
          toast.success(
            `Unidad reabierta en ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})`
          );
        }
        await onMutationSuccess();
        onClose();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Error ejecutando la acción.');
      } finally {
        setBusy(false);
      }
    };

    return (
      <div
        className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-end justify-center p-0 sm:p-4"
        onClick={() => !busy && onClose()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Acciones de unidad terminada"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-white dark:bg-[#11161F] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              <span className="text-xs font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-300">
                Terminado · {card.box_name || 'Zona'}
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
                    <Send className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <ArrowRight className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                  )}
                  <span>{nextDestName}</span>
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Cerrar"
              className="w-11 h-11 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0"
            >
              <X className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
            </button>
          </div>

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

          {(() => {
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
              salidaAt: card.salida_at,
            });
            const responsable = resolveCardResponsable({
              encargadoNombre: card.encargado_nombre,
              usuariosNombres: card.usuarios_nombres,
              ubicacionResponsable: card.ubicacion_responsable,
            });
            return (
              <CardInterventionBadge
                theme="auto"
                accent={resolveFinalizadoBadgeAccent({ isEntregado })}
                density="comfortable"
                locationLabel={locMeta.shortLabel}
                locationKind="last_intervention"
                zoneName={card.zone_name || 'Sin Zona'}
                boxName={card.box_name}
                timestampMeta={tzMeta}
                userName={responsable}
              />
            );
          })()}

          {isFromMyZone && card.asignaciones_zona && card.asignaciones_zona.length > 0 && (
            <ZoneAsignacionesChecklist
              asignaciones={card.asignaciones_zona}
              currentUserId={user.id}
              interactive
              isZoneActive={false}
              busyProcesoId={busyAsignacionId}
              theme="auto"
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
                    err instanceof Error ? err.message : 'No se pudo completar tu tarea.'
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
                      QR de traspaso (Mobile × Mobile)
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
                  Unidad solo semi · Confirmá entrega manualmente hacia la zona destino.
                </p>
              )}
            </div>
          )}

          {isEntregado && (
            <div className="rounded-xl bg-sky-50 dark:bg-sky-950/50 border border-sky-300 dark:border-sky-700/70 p-3 text-center space-y-0.5">
              <p className="text-xs font-semibold text-sky-950 dark:text-sky-100">
                Entregada a {nextDestName || 'siguiente zona'} · {formatNoteTime(card.entregado_at)}
              </p>
              <p className="text-[11px] text-sky-800 dark:text-sky-300">
                Responsable de entrega: {card.entregado_por_nombre || 'Encargado'} · Esperando confirmación de recibido
              </p>
            </div>
          )}

          {confirmAction ? (
            <div className="rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 p-4 space-y-3">
              <p className="text-sm font-semibold text-slate-900 dark:text-white text-center">
                {confirmAction.type === 'confirmar_entrega'
                  ? `¿Confirmás la entrega de esta unidad hacia ${confirmAction.destinoZoneName}?`
                  : confirmAction.type === 'reabrir_reservado'
                  ? '¿Confirmás reabrir esta unidad en En Zona?'
                  : confirmAction.type === 'reabrir_box'
                  ? `¿Confirmás reabrir en ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})?`
                  : ''}
              </p>
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void executeTerminadoAction()}
                  className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
                >
                  {busy && <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />}
                  <span>Confirmar</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAction(null)}
                  className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-900 dark:text-slate-100 font-medium text-base"
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : showDeliveryZonePicker ? (
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Elegir zona destino para entregar
              </p>
              <div className="max-h-56 overflow-y-auto space-y-2 pr-0.5">
                {zonasDestino.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No hay otras zonas disponibles.
                  </p>
                ) : (
                  zonasDestino.map((z) => (
                    <button
                      key={z.id}
                      type="button"
                      onClick={() =>
                        setConfirmAction({
                          type: 'confirmar_entrega',
                          destinoZoneId: z.id,
                          destinoZoneName: z.zone_name,
                        })
                      }
                      className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 text-left text-base font-semibold text-slate-900 dark:text-white flex items-center justify-between gap-2"
                    >
                      <span className="truncate">{z.zone_name}</span>
                      <ArrowRight className="w-4 h-4 shrink-0 text-slate-500" strokeWidth={2} aria-hidden="true" />
                    </button>
                  ))
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowDeliveryZonePicker(false)}
                className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 font-medium text-base"
              >
                Volver
              </button>
            </div>
          ) : showChangeBoxPicker ? (
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Elegir Box para reabrir
              </p>
              <div className="grid grid-cols-2 gap-2">
                {(['adentro', 'afuera'] as const).map((est) => (
                  <button
                    key={est}
                    type="button"
                    onClick={() => setSelectedEstado(est)}
                    className={`h-11 rounded-xl border text-sm font-semibold capitalize ${
                      selectedEstado === est
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {est}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {physicalBoxes.map((box) => {
                  const allowed = boxAllowsEstado(box, selectedEstado);
                  return (
                    <button
                      key={box.box_id}
                      type="button"
                      disabled={!allowed}
                      onClick={() =>
                        setConfirmAction({
                          type: 'reabrir_box',
                          targetBox: box,
                          nextEstado: selectedEstado,
                        })
                      }
                      className="min-h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed font-numeric font-bold text-base text-slate-900 dark:text-white"
                    >
                      {formatBoxShortCode(box.box_name)}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setShowChangeBoxPicker(false)}
                className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 font-medium text-base"
              >
                Volver
              </button>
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
                  className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700 active:scale-[0.98] border border-transparent text-white font-semibold text-base inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 transition-transform"
                >
                  <Send className="w-5 h-5 shrink-0" strokeWidth={2} aria-hidden="true" />
                  <span>Confirmar entrega a {siguienteDestino.zone_name}</span>
                </button>
              )}

              {isFromMyZone && (
                <button
                  type="button"
                  onClick={() => setShowDeliveryZonePicker(true)}
                  className={`w-full h-[52px] rounded-xl border font-semibold text-base inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
                    !isEntregado && !siguienteDestino
                      ? 'bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700 border-transparent text-white'
                      : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100'
                  }`}
                >
                  <Send className="w-4 h-4 shrink-0" strokeWidth={2} aria-hidden="true" />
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
                className={`w-full h-12 rounded-xl border font-medium text-base ${
                  !isFromMyZone
                    ? 'bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700 border-transparent text-white font-semibold'
                    : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100'
                }`}
              >
                {isFromMyZone ? 'Reabrir en Box' : 'Ingresar en Box'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction({ type: 'reabrir_reservado' })}
                className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium text-base inline-flex items-center justify-center gap-2"
              >
                <RotateCcw className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                <span>{isFromMyZone ? 'Reabrir en En Zona' : 'Ingresar en En Zona'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleToggleNotes()}
                className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200 font-medium text-base inline-flex items-center justify-center gap-2"
              >
                <MessageSquare className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                <span>Notas ({notesCount})</span>
              </button>
              {renderNotesDrawer()}
            </div>
          )}
        </div>
      </div>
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
            usuariosIds: getBoxOperarioIds(selectedBox),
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
        toast.error(err instanceof Error ? err.message : 'No se pudo asignar al box.');
      } finally {
        setBusy(false);
      }
    };

    const unitChoicesCount = reservados.length + pendientes.length;

    return (
      <div
        className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-end justify-center p-0 sm:p-4"
        onClick={() => !busy && onClose()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Asignar unidad a Box"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md max-h-[88vh] overflow-y-auto bg-white dark:bg-[#11161F] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {selectedBox ? `Asignar a ${selectedBox.box_name}` : 'Asignar unidad a Box'}
            </h2>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Cerrar"
              className="w-11 h-11 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center"
            >
              <X className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
            </button>
          </div>

          {!sheet.presetCard && !sheet.presetHold ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                1. Elegir unidad ({unitChoicesCount})
              </p>

              {unitChoicesCount === 0 ? (
                <div className="rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-200 dark:border-slate-700 p-4 text-center space-y-3">
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    No hay unidades En Zona ni Pendientes en esta zona.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onGoToScanner();
                    }}
                    className="w-full h-12 rounded-xl bg-slate-900 dark:bg-emerald-600 text-white text-base font-semibold inline-flex items-center justify-center gap-2"
                  >
                    <QrCode className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
                    <span>Escanear QR</span>
                  </button>
                </div>
              ) : (
                <div className="max-h-48 overflow-y-auto space-y-2 pr-0.5">
                  {reservados.map((card) => {
                    const key = `card:${card.proceso_id}`;
                    const active = selectedUnitKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedUnitKey(key)}
                        className={`w-full rounded-xl border p-2.5 flex items-center justify-between gap-2 text-left transition-colors ${
                          active
                            ? 'border-slate-900 bg-slate-100 dark:border-emerald-400 dark:bg-emerald-950/30'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="flex flex-col gap-1 min-w-0">
                          <div className="flex flex-wrap items-end gap-1.5">
                            {card.tractor_plate && (
                              <UnitLicensePlate
                                plate={card.tractor_plate}
                                label="Tractor"
                                size="xs"
                                numberValue={card.tractor_n}
                              />
                            )}
                            {card.semi_plate && (
                              <UnitLicensePlate
                                plate={card.semi_plate}
                                label="Semi"
                                size="xs"
                                numberValue={card.semi_n}
                              />
                            )}
                          </div>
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
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200 shrink-0">
                          En zona
                        </span>
                      </button>
                    );
                  })}

                  {pendientes.map((hold) => {
                    const key = `hold:${hold.hold_id}`;
                    const active = selectedUnitKey === key;
                    const lockedOtherZone = Boolean(hold.en_proceso_activo);
                    const holdTz = resolveCardTimestampMeta({
                      isHold: true,
                      isReservado: false,
                      isTrabajando: false,
                      isFinalizado: false,
                      isInterrumpido: Boolean(hold.ubicacion_interrumpida),
                      enProcesoActivo: lockedOtherZone,
                      liberadoCircuito: !hold.en_proceso_activo && Boolean(hold.liberado_circuito),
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
                        className={`w-full rounded-xl border p-2.5 flex items-center justify-between gap-2 text-left transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                          active
                            ? 'border-slate-900 bg-slate-100 dark:border-emerald-400 dark:bg-emerald-950/30'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="flex flex-col gap-1 min-w-0">
                          <div className="flex flex-wrap items-end gap-1.5">
                            {hold.tractor_plate && (
                              <UnitLicensePlate
                                plate={hold.tractor_plate}
                                label="Tractor"
                                size="xs"
                                numberValue={hold.tractor_n}
                              />
                            )}
                            {hold.semi_plate && (
                              <UnitLicensePlate
                                plate={hold.semi_plate}
                                label="Semi"
                                size="xs"
                                numberValue={hold.semi_n}
                              />
                            )}
                          </div>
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
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 shrink-0">
                          Pendiente
                        </span>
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
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Elegir Box
              </p>
              <div className="grid grid-cols-3 gap-2">
                {physicalBoxes.map((box) => {
                  const count = box.adentro.length + box.afuera.length;
                  const active = selectedBoxId === box.box_id;
                  const boxDisabled = box.permite_adentro === false && box.permite_afuera === false;
                  return (
                    <button
                      key={box.box_id}
                      type="button"
                      disabled={boxDisabled}
                      onClick={() => {
                        setSelectedBoxId(box.box_id);
                        setSelectedEstado((prev) => resolveEstadoForBox(box, prev));
                      }}
                      className={`min-h-[52px] rounded-xl border px-2 py-2 flex flex-col items-center justify-center transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                        active
                          ? 'border-slate-900 bg-slate-900 text-white dark:border-emerald-400 dark:bg-emerald-600'
                          : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-[#070A0F] text-slate-900 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span className="font-numeric font-bold text-base leading-none">
                        {formatBoxShortCode(box.box_name)}
                      </span>
                      <span
                        className={`text-[10px] mt-1 ${
                          boxDisabled
                            ? 'text-slate-400'
                            : active
                            ? 'text-white/85'
                            : count > 0
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {boxDisabled ? 'No disp.' : count > 0 ? `${count} unid.` : 'Libre'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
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
                    className={`h-12 rounded-xl border text-base font-semibold capitalize transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                      selectedEstado === est && !estadoDisabled
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {est}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2.5 pt-1">
            <button
              type="button"
              disabled={!canSubmitAssign || busy}
              onClick={() => void handleConfirmAssign()}
              className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700 disabled:opacity-40 border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2"
            >
              {busy ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />
                  <span>Ingresando...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
                  <span>
                    {selectedBox
                      ? `Confirmar ingreso a ${selectedBox.box_name}`
                      : 'Confirmar ingreso a Box'}
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-900 dark:text-slate-100 font-medium text-base"
            >
              Cancelar
            </button>
          </div>
        </div>
      </div>
    );
  }

  // MODO 2: Acciones sobre unidad Pendiente (Hold)
  if (sheet.kind === 'unit_hold') {
    const { hold } = sheet;
    const executeHoldAction = async () => {
      if (!confirmAction) return;
      setBusy(true);
      try {
        if (confirmAction.type === 'pasar_reservado') {
          await activarHoldQr(hold.hold_id, {
            boxId: null,
            iniciarInmediato: false,
            estado: null,
          });
          toast.success('Unidad pasada a Reservado');
        } else if (confirmAction.type === 'change_box') {
          await activarHoldQr(hold.hold_id, {
            boxId: confirmAction.targetBox.box_id,
            iniciarInmediato: true,
            estado: confirmAction.nextEstado,
          });
          toast.success(`Unidad ingresada a ${confirmAction.targetBox.box_name}`);
        }
        await onMutationSuccess();
        onClose();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Error ejecutando acción.');
      } finally {
        setBusy(false);
      }
    };

    return (
      <div
        className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-end justify-center p-0 sm:p-4"
        onClick={() => !busy && onClose()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Acciones de unidad pendiente"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md max-h-[88vh] overflow-y-auto bg-white dark:bg-[#11161F] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              Pendiente · Preasignado
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Cerrar"
              className="w-11 h-11 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center"
            >
              <X className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
            </button>
          </div>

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
            const hasPriorOrOtherBox = isEnOtraZona || Boolean(originZone || hold.salida_previa_at);
            if (hasPriorOrOtherBox) {
              const accent = isEnOtraZona
                ? 'amber'
                : hold.entrega_en_camino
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
                    locMeta.mode === 'ACTIVA_OTRA_ZONA' ? 'other_zone' : 'last_intervention'
                  }
                  zoneName={originZone || hold.zone_name || 'Sin Zona'}
                  boxName={originBox}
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
                <p className="text-[11px] text-sky-800 dark:text-sky-300">
                  Entregó: {hold.entregado_por_nombre}
                </p>
              )}
            </div>
          )}

          {confirmAction ? (
            <div className="rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 p-4 space-y-3">
              <p className="text-sm font-semibold text-slate-900 dark:text-white text-center">
                {confirmAction.type === 'pasar_reservado'
                  ? 'Confirmar llegada a zona'
                  : confirmAction.type === 'change_box'
                  ? `¿Confirmás ingresar directo a ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})?`
                  : ''}
              </p>
              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void executeHoldAction()}
                  className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 text-white font-semibold text-base flex items-center justify-center gap-2"
                >
                  {busy ? <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} /> : null}
                  <span>Confirmar</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAction(null)}
                  className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-900 dark:text-slate-100 font-medium text-base"
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : showChangeBoxPicker ? (
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Elegir Box y posición
              </p>
              <div className="grid grid-cols-2 gap-2">
                {(['adentro', 'afuera'] as const).map((est) => (
                  <button
                    key={est}
                    type="button"
                    onClick={() => setSelectedEstado(est)}
                    className={`h-11 rounded-xl border text-sm font-semibold capitalize ${
                      selectedEstado === est
                        ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {est}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {physicalBoxes.map((box) => {
                  const allowed = boxAllowsEstado(box, selectedEstado);
                  return (
                    <button
                      key={box.box_id}
                      type="button"
                      disabled={!allowed}
                      onClick={() =>
                        setConfirmAction({
                          type: 'change_box',
                          targetBox: box,
                          nextEstado: selectedEstado,
                        })
                      }
                      className="min-h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed font-numeric font-bold text-base text-slate-900 dark:text-white"
                    >
                      {formatBoxShortCode(box.box_name)}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setShowChangeBoxPicker(false)}
                className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 font-medium text-base"
              >
                Volver
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {Boolean(hold.en_proceso_activo) && (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 px-3 py-2.5 text-xs font-medium text-amber-950 dark:text-amber-100">
                  Bloqueada en {hold.ubicacion_actual_zone || 'otra zona'}: la unidad debe pasar a TERMINADO antes de poder recibirla.
                </div>
              )}
              <button
                type="button"
                disabled={Boolean(hold.en_proceso_activo)}
                onClick={() => setConfirmAction({ type: 'pasar_reservado' })}
                className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold text-base"
              >
                Confirmar recepción
              </button>
              <button
                type="button"
                disabled={Boolean(hold.en_proceso_activo)}
                onClick={() => {
                  setSelectedEstado('adentro');
                  setShowChangeBoxPicker(true);
                }}
                className="w-full h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed text-slate-900 dark:text-slate-100 font-semibold text-base"
              >
                Ingresar directo a Box
              </button>
              <button
                type="button"
                onClick={() => void handleToggleNotes()}
                className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200 font-medium text-base inline-flex items-center justify-center gap-2"
              >
                <MessageSquare className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                <span>Notas ({hold.notes_count ?? hold.notes?.length ?? 0})</span>
              </button>
              {renderNotesDrawer()}
            </div>
          )}
        </div>
      </div>
    );
  }

  // MODO 3: Acciones sobre unidad activa (Trabajando en Box o Reservado)
  const { card } = sheet;
  const isTrabajando = Boolean(card.inicio_at);
  const currentEstado: EstadoBox = sheet.estadoActual || card.estado || 'adentro';
  const nextEstado: EstadoBox = currentEstado === 'adentro' ? 'afuera' : 'adentro';
  const currentBoxSlot = card.box_id ? boxes.find((b) => b.box_id === card.box_id) || null : null;
  const canToggleEstado = boxAllowsEstado(currentBoxSlot, nextEstado);
  const notesCount = card.notes_count ?? card.notes?.length ?? 0;
  const openAsignacionesCard = (card.asignaciones_zona || []).filter(
    (a) => Boolean(a.encargado_id) && a.estado !== 'TERMINADO' && !a.termino_at
  );
  const ownOpenTaskCard = openAsignacionesCard.find((a) => a.encargado_id === user.id) || null;
  const otherPendingEncargadosCard = openAsignacionesCard
    .filter((a) => a.encargado_id !== user.id)
    .map((a) => a.encargado_nombre?.trim() || 'Encargado');

  const executeCardAction = async () => {
    if (!confirmAction) return;
    setBusy(true);
    try {
      if (confirmAction.type === 'toggle_estado') {
        await actualizarProcesoQr(card.proceso_id, { estado: confirmAction.nextEstado });
        toast.success(`Posición cambiada a ${confirmAction.nextEstado}`);
      } else if (confirmAction.type === 'change_box') {
        await actualizarProcesoQr(card.proceso_id, {
          action: isTrabajando ? undefined : 'INICIAR',
          boxId: confirmAction.targetBox.box_id,
          estado: confirmAction.nextEstado,
          usuariosIds: getBoxOperarioIds(confirmAction.targetBox),
        });
        toast.success(`Unidad en ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})`);
      } else if (confirmAction.type === 'volver_reservado') {
        await actualizarProcesoQr(card.proceso_id, { action: 'VOLVER_A_RESERVADO' });
        toast.success('Unidad devuelta a Reservado');
      } else if (confirmAction.type === 'finalizar') {
        const shouldCompleteOwn = Boolean(ownOpenTaskCard && completeOwnTaskOnFinish);
        await actualizarProcesoQr(card.proceso_id, {
          action: 'FINALIZAR',
          ...(shouldCompleteOwn ? { completarMiTarea: true } : {}),
        });
        toast.success(
          shouldCompleteOwn
            ? 'Salida registrada y tu tarea marcada como hecha'
            : 'Salida de zona registrada (Terminado)'
        );
      }
      await onMutationSuccess();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error ejecutando la acción.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-end justify-center p-0 sm:p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Acciones de unidad"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[88vh] overflow-y-auto bg-white dark:bg-[#11161F] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              {isTrabajando ? `${card.box_name} · ${currentEstado.toUpperCase()}` : 'Reservado en zona'}
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Cerrar"
            className="w-11 h-11 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center"
          >
            <X className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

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

        {(() => {
          const cardTz = resolveCardTimestampMeta({
            isHold: false,
            isReservado: !isTrabajando,
            isTrabajando,
            isFinalizado: false,
            llegadaAt: card.llegada_at,
            inicioAt: card.inicio_at,
          });
          const hasPriorIntervention =
            !isTrabajando &&
            Boolean(
              card.salida_origen_zone &&
                card.salida_origen_zone.toLowerCase() !== (card.zone_name || '').toLowerCase() &&
                card.salida_previa_at
            );
          return (
            <div className="space-y-2">
              {card.encargado_nombre && (
                <div className="flex items-center justify-center">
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
              )}
              {cardTz.iso && (
                <div className="flex items-center justify-center">
                  <CardTimestamp
                    iso={cardTz.iso}
                    theme="auto"
                    size="sm"
                    label={cardTz.label}
                    labelTone={cardTz.tone}
                    icon={cardTz.icon}
                    title={cardTz.tooltip}
                  />
                </div>
              )}
              {hasPriorIntervention && card.salida_origen_zone && card.salida_previa_at && (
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
            </div>
          );
        })()}

        {confirmAction ? (
          <div
            className={`rounded-xl border p-4 space-y-3 ${
              confirmAction.type === 'finalizar'
                ? 'bg-red-50 dark:bg-red-950/50 border-red-300 dark:border-red-700'
                : 'bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-700'
            }`}
          >
            <p
              className={`text-sm font-semibold text-center ${
                confirmAction.type === 'finalizar'
                  ? 'text-red-950 dark:text-red-100'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {confirmAction.type === 'toggle_estado' &&
                `¿Confirmás cambiar la posición a ${confirmAction.nextEstado.toUpperCase()} en ${card.box_name}?`}
              {confirmAction.type === 'change_box' &&
                `¿Confirmás mover a ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})?`}
              {confirmAction.type === 'volver_reservado' &&
                '¿Confirmás sacar la unidad del box y devolverla a Reservados?'}
              {confirmAction.type === 'finalizar' &&
                `¿Confirmás Finalizar / Salida de Zona para ${card.tractor_plate || card.semi_plate}?`}
            </p>

            {confirmAction.type === 'finalizar' && ownOpenTaskCard && (
              <button
                type="button"
                role="checkbox"
                aria-checked={completeOwnTaskOnFinish}
                disabled={busy}
                onClick={() => setCompleteOwnTaskOnFinish((prev) => !prev)}
                className={`w-full min-h-[48px] text-left rounded-xl p-3 border flex items-start gap-3 transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
                  completeOwnTaskOnFinish
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-600/70 dark:border-emerald-400/75'
                    : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`mt-0.5 w-[22px] h-[22px] rounded border-2 shrink-0 inline-flex items-center justify-center ${
                    completeOwnTaskOnFinish
                      ? 'bg-[#047857] border-[#047857] text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-400 dark:border-slate-500 text-transparent'
                  }`}
                >
                  <Check size={15} strokeWidth={2.5} />
                </span>
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                    Marcar mi tarea asignada como hecha
                  </span>
                  <span className="block text-xs text-slate-600 dark:text-slate-300">
                    {completeOwnTaskOnFinish
                      ? 'Cierra tu tarea junto con Terminado en 1 solo paso.'
                      : 'Tu tarea quedará pendiente en el circuito.'}
                  </span>
                </span>
              </button>
            )}

            {confirmAction.type === 'finalizar' && otherPendingEncargadosCard.length > 0 && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/70 px-3 py-2 flex items-start gap-2 text-xs text-amber-950 dark:text-amber-100">
                <Bell className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" strokeWidth={2} aria-hidden="true" />
                <span className="min-w-0">
                  Se notificará a <strong>{otherPendingEncargadosCard.join(', ')}</strong> para que puedan marcar su tarea como hecha.
                </span>
              </div>
            )}

            <div className="flex flex-col gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void executeCardAction()}
                className={`w-full h-[52px] rounded-xl border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 ${
                  confirmAction.type === 'finalizar'
                    ? 'bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700'
                    : 'bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600'
                }`}
              >
                {busy && <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />}
                <span>
                  {confirmAction.type === 'finalizar'
                    ? ownOpenTaskCard && completeOwnTaskOnFinish
                      ? 'Confirmar y marcar tarea'
                      : 'Confirmar Salida de Zona'
                    : 'Confirmar'}
                </span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmAction(null)}
                className="w-full h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-900 dark:text-slate-100 font-medium text-base"
              >
                Cancelar
              </button>
            </div>
          </div>
        ) : showChangeBoxPicker ? (
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Seleccionar Box destino
            </p>
            <div className="grid grid-cols-2 gap-2">
              {(['adentro', 'afuera'] as const).map((est) => (
                <button
                  key={est}
                  type="button"
                  onClick={() => setSelectedEstado(est)}
                  className={`h-11 rounded-xl border text-sm font-semibold capitalize ${
                    selectedEstado === est
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                      : 'border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-200'
                  }`}
                >
                  {est}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {boxes.map((box) => {
                const isSameCurrent = isTrabajando && box.box_id === card.box_id;
                const allowed = boxAllowsEstado(box, selectedEstado);
                return (
                  <button
                    key={box.box_id}
                    type="button"
                    disabled={isSameCurrent || !allowed}
                    onClick={() =>
                      setConfirmAction({
                        type: 'change_box',
                        targetBox: box,
                        nextEstado: selectedEstado,
                      })
                    }
                    className="min-h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed font-numeric font-bold text-base text-slate-900 dark:text-white"
                  >
                    {formatBoxShortCode(box.box_name)}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setShowChangeBoxPicker(false)}
              className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 font-medium text-base"
            >
              Volver
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {isTrabajando ? (
              <>
                <button
                  type="button"
                  disabled={!canToggleEstado}
                  onClick={() => setConfirmAction({ type: 'toggle_estado', nextEstado })}
                  className="w-full h-[52px] rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-base inline-flex items-center justify-center gap-2"
                >
                  <ArrowRightLeft className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
                  <span>
                    {canToggleEstado
                      ? `Cambiar a ${nextEstado === 'afuera' ? 'Afuera' : 'Adentro'}`
                      : `${nextEstado === 'afuera' ? 'Afuera' : 'Adentro'} no disponible`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedEstado(currentEstado);
                    setShowChangeBoxPicker(true);
                  }}
                  className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium text-base"
                >
                  Cambiar de Box
                </button>

                <button
                  type="button"
                  onClick={() => setConfirmAction({ type: 'volver_reservado' })}
                  className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium text-base inline-flex items-center justify-center gap-2"
                >
                  <RotateCcw className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                  <span>Volver a Reservado</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSelectedEstado('adentro');
                  setShowChangeBoxPicker(true);
                }}
                className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 text-white font-semibold text-base"
              >
                Ingresar a Box
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleToggleNotes()}
              className="w-full h-12 rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200 font-medium text-base inline-flex items-center justify-center gap-2"
            >
              <MessageSquare className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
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
                onCompleteOwn={async (intervencionId) => {
                  if (busyAsignacionId) return;
                  setBusyAsignacionId(intervencionId);
                  try {
                    await completarAsignacionProcesoQr(intervencionId);
                    toast.success('Tu intervención en la zona fue marcada como terminada.');
                    await onMutationSuccess();
                    onClose();
                  } catch (err) {
                    toast.error(
                      err instanceof Error ? err.message : 'No se pudo completar tu intervención.'
                    );
                  } finally {
                    setBusyAsignacionId(null);
                  }
                }}
              />
            )}

            <button
              type="button"
              onClick={() => {
                setCompleteOwnTaskOnFinish(true);
                setConfirmAction({ type: 'finalizar' });
              }}
              className="w-full h-[52px] rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] border border-transparent text-white font-semibold text-base mt-1"
            >
              Finalizar / Salida de Zona
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
