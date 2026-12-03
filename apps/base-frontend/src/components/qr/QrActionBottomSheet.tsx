import React, { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  MessageSquare,
  QrCode,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  activarHoldQr,
  actualizarProcesoQr,
  agregarNotaProcesoQr,
  fetchProcesoNotasQr,
  type EncargadoZonaSession,
} from '../../services/qrApi';
import type {
  EstadoBox,
  PlaneacionCard,
  PlaneacionHold,
  ProcesoNota,
  TallerBoxSlot,
} from '../../types/planeacion';
import { formatBoxShortCode } from '../../hooks/useQrZoneBoard';
import { UnitLicensePlate } from '../common/UnitLicensePlate';

export type QrBottomSheetState =
  | { kind: 'unit_card'; card: PlaneacionCard; estadoActual?: EstadoBox | null }
  | { kind: 'unit_hold'; hold: PlaneacionHold }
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
  | null;

function formatNoteTime(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const QrActionBottomSheet: React.FC<QrActionBottomSheetProps> = ({
  sheet,
  user,
  boxes,
  reservados,
  pendientes,
  onClose,
  onMutationSuccess,
  onGoToScanner,
}) => {
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmUnitAction>(null);
  const [showChangeBoxPicker, setShowChangeBoxPicker] = useState(false);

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
    setShowChangeBoxPicker(false);
    setNotesOpen(false);
    setNotes([]);
    setNoteText('');

    if (sheet?.kind === 'assign_box') {
      setSelectedBoxId(sheet.presetBoxId || '');
      setSelectedEstado(sheet.presetEstado || 'adentro');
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
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheet, busy, onClose]);

  if (!sheet) return null;

  const activeProcesoId =
    sheet.kind === 'unit_card'
      ? sheet.card.proceso_id
      : sheet.kind === 'unit_hold'
      ? sheet.hold.hold_id
      : null;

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

  // MODO 1: Asignación rápida a Box (desde Box vacío, "___" o "+")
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

    const canSubmitAssign = Boolean((targetCard || targetHold) && selectedBox);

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

          {/* 1. Elegir Unidad (si no viene preseleccionada) */}
          {!sheet.presetCard && !sheet.presetHold ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                1. Elegir unidad ({unitChoicesCount})
              </p>

              {unitChoicesCount === 0 ? (
                <div className="rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-200 dark:border-slate-700 p-4 text-center space-y-3">
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    No hay unidades Reservadas ni Pendientes en esta zona.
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
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200 shrink-0">
                          Reservado
                        </span>
                      </button>
                    );
                  })}

                  {pendientes.map((hold) => {
                    const key = `hold:${hold.hold_id}`;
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

          {/* 2. Elegir Box (si no viene preseleccionado) */}
          {!sheet.presetBoxId && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Elegir Box
              </p>
              <div className="grid grid-cols-3 gap-2">
                {boxes.map((box) => {
                  const occupied = box.adentro.length + box.afuera.length > 0;
                  const active = selectedBoxId === box.box_id;
                  return (
                    <button
                      key={box.box_id}
                      type="button"
                      onClick={() => setSelectedBoxId(box.box_id)}
                      className={`min-h-[52px] rounded-xl border px-2 py-2 flex flex-col items-center justify-center transition-colors ${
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
                          active
                            ? 'text-white/85'
                            : occupied
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {occupied ? 'Ocupado' : 'Libre'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Adentro / Afuera */}
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Posición en Box
            </p>
            <div className="grid grid-cols-2 gap-2">
              {(['adentro', 'afuera'] as const).map((est) => (
                <button
                  key={est}
                  type="button"
                  onClick={() => setSelectedEstado(est)}
                  className={`h-12 rounded-xl border text-base font-semibold capitalize transition-colors ${
                    selectedEstado === est
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                      : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent text-slate-800 dark:text-slate-200'
                  }`}
                >
                  {est}
                </button>
              ))}
            </div>
          </div>

          {/* 4. Confirmación explícita */}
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

          {confirmAction ? (
            <div className="rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 p-4 space-y-3">
              <p className="text-sm font-semibold text-slate-900 dark:text-white text-center">
                {confirmAction.type === 'pasar_reservado'
                  ? '¿Confirmás recibir esta unidad en Reservados?'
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
                {boxes.map((box) => (
                  <button
                    key={box.box_id}
                    type="button"
                    onClick={() =>
                      setConfirmAction({
                        type: 'change_box',
                        targetBox: box,
                        nextEstado: selectedEstado,
                      })
                    }
                    className="min-h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 font-numeric font-bold text-base text-slate-900 dark:text-white"
                  >
                    {formatBoxShortCode(box.box_name)}
                  </button>
                ))}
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
              <button
                type="button"
                onClick={() => setConfirmAction({ type: 'pasar_reservado' })}
                className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 text-white font-semibold text-base"
              >
                Pasar a Reservado
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedEstado('adentro');
                  setShowChangeBoxPicker(true);
                }}
                className="w-full h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold text-base"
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
  const currentEstado: EstadoBox =
    sheet.estadoActual || card.estado || 'adentro';
  const nextEstado: EstadoBox = currentEstado === 'adentro' ? 'afuera' : 'adentro';
  const notesCount = card.notes_count ?? card.notes?.length ?? 0;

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
        });
        toast.success(`Unidad en ${confirmAction.targetBox.box_name} (${confirmAction.nextEstado})`);
      } else if (confirmAction.type === 'volver_reservado') {
        await actualizarProcesoQr(card.proceso_id, { action: 'VOLVER_A_RESERVADO' });
        toast.success('Unidad devuelta a Reservado');
      } else if (confirmAction.type === 'finalizar') {
        await actualizarProcesoQr(card.proceso_id, { action: 'FINALIZAR' });
        toast.success('Salida de zona registrada (Terminado)');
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

            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void executeCardAction()}
                className={`w-full h-[52px] rounded-xl border border-transparent text-white font-semibold text-base flex items-center justify-center gap-2 ${
                  confirmAction.type === 'finalizar'
                    ? 'bg-[#DC2626] hover:bg-[#B91C1C]'
                    : 'bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600'
                }`}
              >
                {busy && <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />}
                <span>
                  {confirmAction.type === 'finalizar' ? 'Confirmar Salida de Zona' : 'Confirmar'}
                </span>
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
              {boxes.map((box) => (
                <button
                  key={box.box_id}
                  type="button"
                  disabled={isTrabajando && box.box_id === card.box_id}
                  onClick={() =>
                    setConfirmAction({
                      type: 'change_box',
                      targetBox: box,
                      nextEstado: selectedEstado,
                    })
                  }
                  className="min-h-[52px] rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 font-numeric font-bold text-base text-slate-900 dark:text-white"
                >
                  {formatBoxShortCode(box.box_name)}
                </button>
              ))}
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
                  onClick={() => setConfirmAction({ type: 'toggle_estado', nextEstado })}
                  className="w-full h-[52px] rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 text-white font-semibold text-base inline-flex items-center justify-center gap-2"
                >
                  <ArrowRightLeft className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
                  <span>Cambiar a {nextEstado === 'afuera' ? 'Afuera' : 'Adentro'}</span>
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

            <button
              type="button"
              onClick={() => setConfirmAction({ type: 'finalizar' })}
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
