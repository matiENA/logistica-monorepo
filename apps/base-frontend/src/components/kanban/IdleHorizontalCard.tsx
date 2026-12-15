import React, { useEffect, useRef, useState } from 'react';
import { GripVertical, History, Loader2, MapPin, Navigation, Pin, User } from 'lucide-react';
import { toast } from 'sonner';
import type {
  CircuitoTimelineStep,
  IdleDockItem,
  IdleHierarchyTier,
  ProcesoNota,
} from '../../types/planeacion';
import { agregarNotaProceso, fetchProcesoNotas } from '../../services/planeacionApi';
import { toFriendlyErrorMessage } from '../../utils/friendlyErrorCopy';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { ProcesoTimelineBar } from '../common/ProcesoTimelineBar';
import { CardTimestamp } from '../common/CardTimestamp';
import {
  CardInterventionBadge,
  type InterventionBadgeAccent,
} from '../common/CardInterventionBadge';
import {
  IDLE_CARD_STATE_SPEC,
  IDLE_SMOOTH_EASE,
  resolveIdleCardState,
  type IdleDockState,
} from './idleDockStates';
import {
  resolveCardGeneralStatus,
  resolveCardResponsable,
  resolveCardTimestampMeta,
  resolveFinalizadoBadgeAccent,
  resolveLocationMeta,
} from '../../utils/cardStatusMeta';

interface IdleHorizontalCardProps {
  item: IdleDockItem;
  dockState: IdleDockState;
  timelineSteps?: CircuitoTimelineStep[];
  onReorderTimeline?: (circuitoId: string, orderedPreasignadoIds: string[]) => void;
  isHiddenForFlight?: boolean;
  isJustLanded?: boolean;
  registerCardRef?: (item: IdleDockItem, el: HTMLDivElement | null) => void;
  onPinChange?: (cardKey: string, isPinned: boolean) => void;
  onNoteAdded?: (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => void;
  onDragStateChange?: (isDragging: boolean) => void;
  onUpdateCircuitoNumeros?: (
    circuitoId: string,
    patch: { tractorN?: string | null; semiN?: string | null }
  ) => Promise<void> | void;
  onBadgeEditStateChange?: (cardKey: string, isEditing: boolean) => void;
}

const TIER_META: Record<
  IdleHierarchyTier,
  {
    label: string;
    badgeTextClass: string;
  }
> = {
  SIN_ASIGNACION: {
    label: 'SIN ASIGNACIÓN',
    badgeTextClass: 'text-emerald-800',
  },
  TERMINADO: {
    label: 'FINALIZÓ',
    badgeTextClass: 'text-zinc-800',
  },
  ESPERANDO_BOX: {
    label: 'EN ZONA · SIN BOX',
    badgeTextClass: 'text-blue-900',
  },
  PREASIGNADO: {
    label: 'PREASIGNADO',
    badgeTextClass: 'text-amber-800',
  },
};

export const IdleHorizontalCard: React.FC<IdleHorizontalCardProps> = ({
  item,
  dockState,
  timelineSteps,
  onReorderTimeline,
  isHiddenForFlight = false,
  isJustLanded = false,
  registerCardRef,
  onPinChange,
  onNoteAdded,
  onDragStateChange,
  onUpdateCircuitoNumeros,
  onBadgeEditStateChange,
}) => {
  const [isPinned, setIsPinned] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [fetchedNotes, setFetchedNotes] = useState<ProcesoNota[] | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);

  const isDraggingRef = useRef(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isPinnedRef = useRef(false);
  const notesListRef = useRef<HTMLDivElement | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;

  const tierMeta = TIER_META[item.tier];
  const isReservado = item.tier === 'ESPERANDO_BOX';
  const isUnfinalizedPreasignado =
    item.tier === 'PREASIGNADO' && Boolean(item.en_proceso_activo);
  const isFreedPreasignado =
    item.tier === 'PREASIGNADO' &&
    !isUnfinalizedPreasignado &&
    Boolean(item.liberado_circuito);
  const cardTone = isReservado
    ? 'reservado'
    : isUnfinalizedPreasignado
    ? 'yellow'
    : isFreedPreasignado
    ? 'freed'
    : 'standard';

  const isEstacionado =
    !isReservado &&
    !isUnfinalizedPreasignado &&
    (item.ubicacion_actual_estado === 'ESTACIONADO' || Boolean(item.estacionamiento_nombre));

  const isApproaching =
    isReservado || item.ubicacion_actual_estado === 'RESERVADO';

  const locationMeta = resolveLocationMeta({
    isSinAsignacion: item.tier === 'SIN_ASIGNACION',
    isEstacionado,
    isApproaching,
    isHold: item.tier === 'PREASIGNADO',
    isFinalizado: item.tier === 'TERMINADO',
    isReservado,
    isTrabajando: false,
    enProcesoActivo: item.en_proceso_activo,
    originZone: item.ubicacion_actual_zone || item.salida_origen_zone,
    currentZone: item.zone_name,
  });

  const generalStatus = resolveCardGeneralStatus({
    isSinAsignacion: item.tier === 'SIN_ASIGNACION',
    isEstacionado,
    isInterrumpido: Boolean(item.ultimo_proceso_interrumpido),
    isHold: item.tier === 'PREASIGNADO',
    isReservado,
    isTrabajando: false,
    isFinalizado: item.tier === 'TERMINADO',
    enProcesoActivo: item.en_proceso_activo,
    liberadoCircuito: isFreedPreasignado,
    originZone: item.ubicacion_actual_zone || item.salida_origen_zone,
  });

  const timestampMeta = resolveCardTimestampMeta({
    isSinAsignacion: item.tier === 'SIN_ASIGNACION',
    isInterrumpido: Boolean(item.ultimo_proceso_interrumpido),
    isHold: item.tier === 'PREASIGNADO',
    isReservado,
    isTrabajando: false,
    isFinalizado: item.tier === 'TERMINADO',
    enProcesoActivo: item.en_proceso_activo,
    liberadoCircuito: isFreedPreasignado,
    llegadaAt: item.tier === 'ESPERANDO_BOX' ? item.timestamp : null,
    salidaAt: item.tier === 'TERMINADO' ? item.timestamp : null,
    salidaPreviaAt: item.salida_previa_at,
    ubicacionActualAt: item.ubicacion_actual_at,
    ubicacionActualEstado: item.ubicacion_actual_estado,
    createdAt: item.created_at,
    fallbackTimestamp: item.timestamp,
  });

  const locationHeaderColorClass =
    locationMeta.mode === 'ACTIVA_OTRA_ZONA'
      ? 'text-[#78350F]'
      : locationMeta.mode === 'ACTUAL_LOCAL'
      ? isReservado
        ? 'text-[#1E40AF]'
        : 'text-[#166534]'
      : isFreedPreasignado
      ? 'text-[#166534]'
      : 'text-[#475569]';

  const isFinalizadoTier = item.tier === 'TERMINADO';
  const hasPriorOrOtherIntervention =
    isEstacionado ||
    (item.tier === 'PREASIGNADO' &&
      (Boolean(item.en_proceso_activo) ||
        Boolean(item.ubicacion_actual_zone || item.salida_origen_zone || item.salida_previa_at))) ||
    (item.tier === 'SIN_ASIGNACION' && Boolean(item.ubicacion_actual_zone));
  const useInterventionBadge = hasPriorOrOtherIntervention || isFinalizadoTier || isApproaching;

  const interventionAccent: InterventionBadgeAccent = isFinalizadoTier
    ? resolveFinalizadoBadgeAccent({})
    : isApproaching
    ? 'sky'
    : isUnfinalizedPreasignado
    ? 'amber'
    : isEstacionado
    ? 'sky'
    : item.ultimo_proceso_interrumpido
    ? 'danger'
    : isFreedPreasignado
    ? 'emerald'
    : 'neutral';

  const interventionUserName = resolveCardResponsable({
    encargadoNombre: item.encargado_nombre,
    usuariosNombres: item.usuarios_nombres,
    ubicacionResponsable: item.ubicacion_responsable,
    preferUbicacion: !isFinalizadoTier,
  });

  const statusDotClass =
    generalStatus.status === 'INTERRUMPIDO'
      ? 'bg-[#DC2626]'
      : generalStatus.status === 'ESTACIONADO'
      ? 'bg-sky-700'
      : generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'bg-blue-700'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA'
      ? 'bg-amber-700'
      : generalStatus.status === 'PREASIGNADO_LIBRE' || generalStatus.status === 'SIN_ASIGNACION'
      ? 'bg-emerald-700'
      : 'bg-zinc-700';

  const statusTextClass =
    generalStatus.status === 'INTERRUMPIDO'
      ? 'text-[#B91C1C]'
      : generalStatus.status === 'ESTACIONADO'
      ? 'text-[#075985]'
      : generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'text-blue-900'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA'
      ? 'text-[#78350F]'
      : generalStatus.status === 'PREASIGNADO_LIBRE'
      ? 'text-[#065F46]'
      : generalStatus.status === 'SIN_ASIGNACION'
      ? 'text-emerald-800'
      : 'text-zinc-700';

  const renderLocationIcon = (size = 10) => {
    if (locationMeta.mode === 'ACTIVA_OTRA_ZONA') {
      return (
        <Navigation
          size={size}
          strokeWidth={2}
          aria-hidden="true"
          className="text-[#78350F] shrink-0"
        />
      );
    }
    if (locationMeta.mode === 'ACTUAL_LOCAL') {
      return (
        <MapPin
          size={size}
          strokeWidth={2}
          aria-hidden="true"
          className={isReservado ? 'text-blue-700 shrink-0' : 'text-emerald-700 shrink-0'}
        />
      );
    }
    return (
      <History
        size={size}
        strokeWidth={2}
        aria-hidden="true"
        className={isFreedPreasignado ? 'text-[#065F46] shrink-0' : 'text-zinc-600 shrink-0'}
      />
    );
  };

  const cardState = resolveIdleCardState({ dockState, isCardPinned: isPinned });
  const stateSpec = IDLE_CARD_STATE_SPEC[cardState];
  const { slots, dataDependencies } = stateSpec;

  useEffect(() => {
    return () => {
      if (isPinnedRef.current) {
        onPinChangeRef.current?.(item.key, false);
      }
      if (isDraggingRef.current) {
        isDraggingRef.current = false;
        onDragStateChangeRef.current?.(false);
      }
    };
  }, [item.key]);

  const totalNotesCount = Math.max(item.notes_count ?? 0, item.notes?.length ?? 0);
  const effectiveNotes = fetchedNotes ?? item.notes ?? [];
  const latestNote =
    item.notes && item.notes.length > 0 ? item.notes[item.notes.length - 1] : null;
  const latestNoteSig = `${latestNote?.id || ''}|${latestNote?.edited_at || ''}|${latestNote?.texto || ''}|${totalNotesCount}|${item.notes?.length ?? 0}`;

  // C2 On-Demand al fijar la card (regido por stateSpec.dataDependencies.fetchFullNotesOnDemand)
  useEffect(() => {
    if (!dataDependencies.fetchFullNotesOnDemand) {
      setFetchedNotes(null);
      return;
    }
    const localCount = item.notes?.length ?? 0;
    if (totalNotesCount === 0 || localCount >= totalNotesCount || item.is_temp) {
      setFetchedNotes(null);
      return;
    }

    let cancelled = false;
    setIsLoadingNotes(true);
    fetchProcesoNotas(item.targetId)
      .then((all) => {
        if (!cancelled) setFetchedNotes(all);
      })
      .catch(() => {
        // Fallback silencioso
      })
      .finally(() => {
        if (!cancelled) setIsLoadingNotes(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    dataDependencies.fetchFullNotesOnDemand,
    item.targetId,
    item.is_temp,
    latestNoteSig,
    totalNotesCount,
  ]);

  const lastEffectiveNoteId =
    effectiveNotes.length > 0 ? effectiveNotes[effectiveNotes.length - 1]?.id : null;
  useEffect(() => {
    if (isPinned && notesListRef.current) {
      notesListRef.current.scrollTop = notesListRef.current.scrollHeight;
    }
  }, [isPinned, effectiveNotes.length, lastEffectiveNoteId]);

  const togglePin = () => {
    if (isDraggingRef.current || isHiddenForFlight) return;
    const next = !isPinned;
    isPinnedRef.current = next;
    setIsPinned(next);
    onPinChangeRef.current?.(item.key, next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      togglePin();
    }
  };

  const handleDragStartInternal = (e: React.DragEvent<HTMLDivElement>) => {
    e.stopPropagation();
    isDraggingRef.current = true;
    setIsDragging(true);
    onDragStateChange?.(true);

    const plateLabel = item.tractor_plate || item.semi_plate || item.n_ute || 'Unidad';
    const payloadObj =
      item.tier === 'SIN_ASIGNACION' || (item.tier === 'TERMINADO' && !item.proceso_id)
        ? {
            type: 'CARD_CIRCUITO',
            circuitoId: item.circuito_id || item.targetId,
            unidadId: item.unidad_id,
            tractorId: item.tractor_id,
            semiId: item.semi_id,
            tractorPlate: item.tractor_plate || '',
            semiPlate: item.semi_plate || '',
            plate: plateLabel,
            fromIdleDock: true,
          }
        : item.tier === 'PREASIGNADO'
        ? {
            type: 'CARD_HOLD',
            holdId: item.hold_id || item.targetId,
            circuitoId: item.circuito_id,
            holdsCount: item.holds_count ?? 1,
            unidadId: item.unidad_id,
            tractorId: item.tractor_id,
            semiId: item.semi_id,
            tractorPlate: item.tractor_plate || '',
            semiPlate: item.semi_plate || '',
            plate: plateLabel,
            zoneId: item.zone_id,
            zoneName: item.zone_name || '',
            boxId: item.box_id || null,
            boxName: item.box_name || '',
            fromIdleDock: true,
          }
        : {
            type: 'CARD_PROCESO',
            procesoId: item.proceso_id || item.targetId,
            circuitoId: item.circuito_id,
            unidadId: item.unidad_id,
            tractorId: item.tractor_id,
            semiId: item.semi_id,
            tractorPlate: item.tractor_plate || '',
            semiPlate: item.semi_plate || '',
            plate: plateLabel,
            boxId: item.box_id || '',
            boxName: item.box_name || '',
            zoneId: item.zone_id || '',
            zoneName: item.zone_name || '',
            salidaAt: item.tier === 'TERMINADO' ? item.timestamp : null,
            inicioAt: null,
            llegadaAt: item.timestamp,
            fromIdleDock: true,
          };

    (window as unknown as Record<string, unknown>).__COORD_DRAG_PAYLOAD = payloadObj;
    const jsonStr = JSON.stringify(payloadObj);
    try {
      e.dataTransfer.setData('application/json', jsonStr);
      e.dataTransfer.setData('text/plain', jsonStr);
      e.dataTransfer.effectAllowed = 'move';
    } catch {
      // ignore dataTransfer restrictions
    }
  };

  const handleDragEndInternal = () => {
    (window as unknown as Record<string, unknown>).__COORD_DRAG_PAYLOAD = null;
    setIsDragging(false);
    setIsSettling(true);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => setIsSettling(false), 280);
    onDragStateChange?.(false);
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 60);
  };

  useEffect(() => {
    return () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    };
  }, []);

  const handleKeyDownNote = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      const trimmed = noteText.trim();
      if (!trimmed || isSubmitting || item.is_temp) return;

      setIsSubmitting(true);
      try {
        const res = await agregarNotaProceso(item.targetId, {
          texto: trimmed,
          usuarioId: null,
          location: 'Coordinación',
        });
        setNoteText('');
        toast.success('Nota registrada');
        if (res?.result?.notes) {
          if (isPinned) setFetchedNotes(res.result.notes);
          onNoteAdded?.({
            procesoId: item.targetId,
            circuitoId: res.result.circuitoId || item.circuito_id,
            notes: res.result.notes,
          });
        } else {
          onNoteAdded?.();
          if (isPinned) {
            const updated = await fetchProcesoNotas(item.targetId).catch(() => null);
            if (updated) setFetchedNotes(updated);
          }
        }
      } catch (err) {
        toast.error(toFriendlyErrorMessage(err, 'No pudimos guardar la nota. Intentá de nuevo.'));
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  const previewNote = latestNote?.texto || item.ultima_tarea || null;
  const isCoordNote =
    !latestNote?.usuario_id ||
    latestNote?.location === 'Coordinación' ||
    latestNote?.usuario === 'Coordinación' ||
    latestNote?.usuario === 'coordinacion';
  const previewLocation = isCoordNote
    ? 'Coordinación'
    : latestNote?.location || item.salida_origen_box || item.box_name || 'Box';
  const previewAuthor = isCoordNote
    ? null
    : latestNote?.usuario || item.ultima_tarea_usuario || null;
  const previewTimestamp = latestNote?.timestamp || item.ultima_tarea_at || null;

  const displayZone =
    item.tier === 'SIN_ASIGNACION'
      ? item.ubicacion_actual_zone || 'Sin asignar'
      : item.tier === 'PREASIGNADO' && (item.ubicacion_actual_zone || item.salida_origen_zone)
      ? item.ubicacion_actual_zone || item.salida_origen_zone || 'Sin Zona'
      : item.tier === 'PREASIGNADO' && item.preasignado_zones && item.preasignado_zones.length > 1
      ? `${item.preasignado_zones[0]} (+${item.preasignado_zones.length - 1})`
      : item.zone_name || 'Sin Zona';

  const displayBox =
    item.tier === 'SIN_ASIGNACION'
      ? item.ubicacion_actual_zone
        ? item.ubicacion_actual_box || 'Sin Box'
        : 'En circuito'
      : isReservado
      ? 'Sin Box'
      : item.tier === 'PREASIGNADO'
      ? item.ubicacion_actual_box || item.salida_origen_box || item.box_name || 'Sin Box'
      : item.box_name || 'Sin Box';

  const resolvedCircuitoId =
    item.circuito_id || (item.tier === 'SIN_ASIGNACION' ? item.targetId : undefined);
  const canEditBadges = Boolean(
    onUpdateCircuitoNumeros &&
      resolvedCircuitoId &&
      !item.is_temp &&
      !resolvedCircuitoId.startsWith('temp_')
  );
  const showEmptyNumberBadge =
    canEditBadges && (cardState === 'hover' || cardState === 'pinned');

  const renderPlates = () => (
    <div className="flex flex-col items-center justify-center gap-1 shrink-0">
      {(item.tractor_plate || !item.semi_plate) && item.tractor_plate && (
        <UnitLicensePlate
          plate={item.tractor_plate}
          label="Tractor"
          size={stateSpec.plateSize}
          numberValue={item.tractor_n}
          showEmptyBadge={showEmptyNumberBadge}
          editableNumber={canEditBadges}
          onEditStateChange={(editing) => onBadgeEditStateChange?.(item.key, editing)}
          onCommitNumber={
            canEditBadges && resolvedCircuitoId
              ? (nextVal) =>
                  onUpdateCircuitoNumeros?.(resolvedCircuitoId, { tractorN: nextVal })
              : undefined
          }
        />
      )}
      {item.semi_plate && (
        <UnitLicensePlate
          plate={item.semi_plate}
          label="Semi"
          size={stateSpec.plateSize}
          numberValue={item.semi_n}
          showEmptyBadge={showEmptyNumberBadge}
          editableNumber={canEditBadges}
          onEditStateChange={(editing) => onBadgeEditStateChange?.(item.key, editing)}
          onCommitNumber={
            canEditBadges && resolvedCircuitoId
              ? (nextVal) =>
                  onUpdateCircuitoNumeros?.(resolvedCircuitoId, { semiN: nextVal })
              : undefined
          }
        />
      )}
      {!item.tractor_plate && !item.semi_plate && (
        <span className="font-mono text-xs font-bold text-zinc-900">
          UTE {item.n_ute || 'S/N'}
        </span>
      )}
    </div>
  );

  const renderAllComments = () => {
    if (isLoadingNotes && effectiveNotes.length <= 1) {
      return (
        <div className="flex items-center gap-1.5 py-2 text-[11px] text-zinc-600">
          <Loader2 size={13} strokeWidth={2} className="animate-spin shrink-0" />
          <span>Cargando notas...</span>
        </div>
      );
    }
    if (effectiveNotes.length === 0) {
      return (
        <p className="text-[11px] italic py-1 text-zinc-500">Sin notas registradas</p>
      );
    }
    return (
      <div
        ref={notesListRef}
        className={`max-h-[104px] overflow-y-auto space-y-2 pr-0.5 pt-1 border-t no-scrollbar ${
          isFreedPreasignado ? 'border-emerald-600/35' : 'border-zinc-300/80'
        }`}
      >
        {effectiveNotes.map((note, idx) => {
          const isCoord =
            !note.usuario_id ||
            note.location === 'Coordinación' ||
            note.usuario === 'Coordinación' ||
            note.usuario === 'coordinacion';
          const noteLoc = isCoord
            ? 'Coordinación'
            : note.location || item.salida_origen_box || item.box_name || 'Box';
          const noteAuthor = isCoord ? null : note.usuario || null;
          return (
            <div key={note.id || `${note.timestamp}-${idx}`} className="space-y-0.5">
              <div className="flex items-center justify-between gap-2 leading-tight">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`text-[11px] font-bold tracking-wide shrink-0 ${
                      isFreedPreasignado ? 'text-[#065F46]' : 'text-[#B45309]'
                    }`}
                  >
                    {noteLoc}
                  </span>
                  {noteAuthor && (
                    <span className="inline-flex items-center gap-1 font-roboto text-[10.5px] font-semibold text-zinc-700 truncate">
                      <User
                        size={11}
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                        className="text-zinc-600 shrink-0"
                      />
                      <span className="truncate">{noteAuthor}</span>
                    </span>
                  )}
                </div>
                {note.timestamp && (
                  <CardTimestamp iso={note.timestamp} theme="light" size="xs" />
                )}
              </div>
              <p className="font-notes text-[11.5px] font-medium leading-snug text-zinc-800 whitespace-pre-wrap">
                {note.texto}
              </p>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div
      ref={(el) => registerCardRef?.(item, el)}
      data-drag-card="true"
      data-card-state={cardState}
      data-card-tone={cardTone}
      role="button"
      tabIndex={0}
      aria-expanded={isPinned}
      aria-pressed={isPinned}
      aria-label={`Unidad ${tierMeta.label}: ${item.tractor_plate || ''} ${item.semi_plate || ''}${isFreedPreasignado ? ' · Unidad libre' : ''}. Arrastrar a una zona o clic para ${isPinned ? 'soltar' : 'fijar y ver notas'}.`}
      draggable={!isHiddenForFlight}
      onClick={togglePin}
      onKeyDown={handleKeyDown}
      onDragStart={handleDragStartInternal}
      onDragEnd={handleDragEndInternal}
      className={`shrink-0 rounded-lg border flex flex-col justify-between overflow-hidden transition-[width,height,padding,border-color,background-color,box-shadow,opacity,transform] ${IDLE_SMOOTH_EASE} select-none outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2 focus-visible:ring-offset-[#EDEDED] ${stateSpec.sizeClass} ${
        isReservado
          ? stateSpec.surfaceReservadoClass
          : isUnfinalizedPreasignado
          ? stateSpec.surfacePreasignadoClass
          : isFreedPreasignado
          ? stateSpec.surfaceFreedClass
          : stateSpec.surfaceStandardClass
      } ${
        isJustLanded ? 'animate-card-land-bounce ring-2 ring-emerald-600/55 shadow-md' : ''
      } ${isHiddenForFlight ? 'opacity-0 pointer-events-none' : ''} ${
        isDragging
          ? 'opacity-45 scale-[0.97]'
          : isSettling
          ? 'animate-card-settle cursor-pointer'
          : 'cursor-pointer'
      }`}
    >
      <div className="flex flex-col w-full min-h-0 flex-1">
        {/* Micro-indicador de estado general en reposo (zoom-out) con acordeón suave */}
        {Boolean(generalStatus.compactLabel?.trim()) && (
          <div
            aria-hidden={cardState !== 'zoom-out'}
            className={`grid transition-[grid-template-rows,opacity,margin] ${IDLE_SMOOTH_EASE} shrink-0 ${
              cardState === 'zoom-out'
                ? 'grid-rows-[1fr] opacity-100 mb-1.5'
                : 'grid-rows-[0fr] opacity-0 mb-0 pointer-events-none'
            }`}
          >
            <div className="overflow-hidden min-h-0">
              <div className="flex items-center justify-center gap-1 w-full leading-none">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                <span className={`text-[8.5px] font-mono font-extrabold uppercase tracking-wider truncate ${statusTextClass}`}>
                  {generalStatus.compactLabel}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Header: Patentes (Zoom-Out) | Hover/Pinned: Grip + Patentes + Columna 3 filas */}
        <div
          className={`flex min-w-0 w-full shrink-0 transition-[gap] ${IDLE_SMOOTH_EASE} ${stateSpec.headerLayoutClass}`}
        >
          <div
            className={`flex items-center shrink-0 transition-[gap] ${IDLE_SMOOTH_EASE} ${stateSpec.platesGroupGapClass}`}
          >
            <span
              aria-hidden="true"
              className={`inline-flex items-center overflow-hidden transition-[width,opacity] ${IDLE_SMOOTH_EASE} shrink-0 ${
                slots.showGrip ? 'w-3.5 opacity-100' : 'w-0 opacity-0'
              }`}
            >
              <GripVertical
                size={14}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className="text-zinc-500 shrink-0 cursor-grab active:cursor-grabbing"
              />
            </span>
            {renderPlates()}
          </div>

          {/* Columna Derecha Unificada (Hover & Pinned): Fila 1 (Ubicación + Badge + Pin) · Fila 2 (ZONA + BOX) · Fila 3 (Hora + Fecha) */}
          <div
            aria-hidden={!slots.showMetadata}
            className={`flex flex-col justify-between min-w-0 gap-1 transition-[max-width,opacity,padding,transform] ${IDLE_SMOOTH_EASE} overflow-hidden ${
              slots.showMetadata
                ? 'flex-1 py-0.5 opacity-100 translate-x-0 border-l border-zinc-200/80 pl-2.5'
                : 'w-0 max-w-0 h-0 max-h-0 py-0 opacity-0 translate-x-1.5 pl-0 border-l-0 pointer-events-none'
            }`}
          >
            {/* Fila 1: Ubicación + Badge Estado + Pin */}
            <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
              {useInterventionBadge ? (
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-[1px] rounded border border-zinc-300/70 bg-white/70 text-[8.5px] font-mono font-extrabold uppercase tracking-wider max-w-[138px] truncate ${
                    generalStatus.status === 'INTERRUMPIDO'
                      ? 'text-[#B91C1C] border-[#DC2626]/40 bg-[#FEE2E2]/80'
                      : isFreedPreasignado
                      ? 'text-[#166534]'
                      : isReservado
                      ? 'text-[#1E40AF]'
                      : tierMeta.badgeTextClass
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                  <span className="truncate">{generalStatus.expandedLabel}</span>
                </span>
              ) : (
                <div className={`flex items-center gap-1 text-[9.5px] font-mono font-extrabold uppercase tracking-wider leading-none min-w-0 ${locationHeaderColorClass}`}>
                  {renderLocationIcon(10)}
                  <span className="truncate">{locationMeta.shortLabel}</span>
                </div>
              )}

              <div className="flex items-center gap-1 shrink-0">
                {!useInterventionBadge && (
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-[1px] rounded border border-zinc-300/70 bg-white/70 text-[8.5px] font-mono font-extrabold uppercase tracking-wider max-w-[116px] truncate ${
                      generalStatus.status === 'INTERRUMPIDO'
                        ? 'text-[#B91C1C] border-[#DC2626]/40 bg-[#FEE2E2]/80'
                        : isFreedPreasignado
                        ? 'text-[#166534]'
                        : isReservado
                        ? 'text-[#1E40AF]'
                        : tierMeta.badgeTextClass
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                    <span className="truncate">{generalStatus.expandedLabel}</span>
                  </span>
                )}

                {slots.showPinnedHeaderMeta && (
                  <span
                    title="Fijada · Hacé clic para soltar"
                    className="inline-flex items-center justify-center w-4 h-4 text-zinc-700 shrink-0"
                  >
                    <Pin size={12} strokeWidth={2} fill="currentColor" aria-hidden="true" focusable="false" className="animate-pin-pop rotate-45" />
                  </span>
                )}
              </div>
            </div>

            {useInterventionBadge ? (
              <CardInterventionBadge
                theme="light"
                accent={interventionAccent}
                locationLabel={locationMeta.shortLabel}
                locationKind={
                  isApproaching
                    ? 'approaching'
                    : isUnfinalizedPreasignado
                    ? 'other_zone'
                    : isEstacionado
                    ? 'parked'
                    : 'last_intervention'
                }
                zoneName={isApproaching ? item.acercandose_zone_name || displayZone : displayZone}
                boxName={isApproaching || isEstacionado ? '' : displayBox}
                timestampMeta={timestampMeta}
                userName={interventionUserName}
                title={
                  isApproaching
                    ? interventionUserName
                      ? `Acercándose a ${item.acercandose_zone_name || displayZone} · ${interventionUserName}`
                      : `Acercándose a ${item.acercandose_zone_name || displayZone}`
                    : isEstacionado
                    ? interventionUserName
                      ? `Estacionado en ${displayZone} · Resp.: ${interventionUserName}`
                      : `Estacionado en ${displayZone}`
                    : interventionUserName
                    ? `${displayZone} · ${displayBox} · Resp.: ${interventionUserName}`
                    : `${displayZone} · ${displayBox}`
                }
              />
            ) : (
              <>
                {/* Fila 2: ZONA + BOX en dos bloques flex */}
                <div
                  className="flex items-baseline gap-2.5 text-[11.5px] leading-tight w-full min-w-0"
                  title={
                    item.ubicacion_responsable
                      ? `${displayZone} · ${displayBox} · Resp.: ${item.ubicacion_responsable}`
                      : `${displayZone} · ${displayBox}`
                  }
                >
                  <span className="inline-flex items-baseline gap-1 min-w-0">
                    <span className="text-[9.5px] font-mono font-bold uppercase text-zinc-600 shrink-0">ZONA</span>
                    <span className="font-extrabold text-zinc-950 truncate" title={displayZone}>
                      {displayZone}
                    </span>
                  </span>
                  <span className="inline-flex items-baseline gap-1 shrink-0">
                    <span className="text-[9.5px] font-mono font-bold uppercase text-zinc-600 shrink-0">BOX</span>
                    <span className="font-bold font-mono text-zinc-800 truncate" title={displayBox}>
                      {displayBox}
                    </span>
                  </span>
                </div>

                {/* Fila 3: Título de hora según estado + hora y fecha (WCAG 2.2 AA) */}
                <div className="flex items-baseline min-w-0">
                  <CardTimestamp
                    iso={timestampMeta.iso}
                    theme="light"
                    size="sm"
                    label={timestampMeta.label}
                    labelTone={timestampMeta.tone}
                    icon={timestampMeta.icon}
                    title={timestampMeta.tooltip}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        {/* Panel Hover inferior: Preview de última nota (ancho completo, sin sangría) */}
        <div
          aria-hidden={!slots.showHoverNotePreview}
          className={`grid transition-[grid-template-rows,opacity,margin] ${IDLE_SMOOTH_EASE} ${
            slots.showHoverNotePreview && previewNote
              ? 'grid-rows-[1fr] opacity-100 mt-1'
              : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden min-h-0">
            {previewNote && (
              <div className="mt-1 pt-1.5 border-t border-zinc-200/80 space-y-0.5">
                <div className="flex items-center justify-between gap-2 leading-tight">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`text-[10.5px] font-bold tracking-wide shrink-0 ${
                        isFreedPreasignado ? 'text-[#065F46]' : 'text-[#B45309]'
                      }`}
                    >
                      {previewLocation}
                    </span>
                    {previewAuthor && (
                      <span className="inline-flex items-center gap-1 font-roboto text-[10px] font-semibold text-zinc-700 truncate">
                        <User
                          size={10}
                          strokeWidth={2}
                          aria-hidden="true"
                          focusable="false"
                          className="text-zinc-600 shrink-0"
                        />
                        <span className="truncate">{previewAuthor}</span>
                      </span>
                    )}
                  </div>
                  {previewTimestamp && (
                    <CardTimestamp iso={previewTimestamp} theme="light" size="xs" />
                  )}
                </div>
                <p className="font-notes text-[11.5px] font-medium leading-snug text-zinc-800 line-clamp-2">
                  {previewNote}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Panel Pinned: Cola completa de notas a ancho completo */}
        <div
          aria-hidden={!slots.showPinnedComments}
          className={`grid transition-[grid-template-rows,opacity,margin] ${IDLE_SMOOTH_EASE} min-h-0 ${
            slots.showPinnedComments
              ? 'grid-rows-[1fr] opacity-100 mt-1'
              : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden min-h-0 flex flex-col">
            <div className="pt-1" onClick={(e) => e.stopPropagation()}>
              {renderAllComments()}
            </div>
          </div>
        </div>
      </div>

      {/* Footer Pinned: Input + Nota... */}
      <div
        aria-hidden={!slots.showPinnedNoteInput}
        className={`grid transition-[grid-template-rows,opacity,padding] ${IDLE_SMOOTH_EASE} shrink-0 ${
          slots.showPinnedNoteInput
            ? 'grid-rows-[1fr] opacity-100 pt-1'
            : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="overflow-hidden min-h-0">
          <input
            type="text"
            tabIndex={dataDependencies.allowNoteInputFocus ? 0 : -1}
            draggable={false}
            onDragStart={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            value={noteText}
            disabled={isSubmitting || item.is_temp}
            onChange={(e) => setNoteText(e.target.value)}
            onKeyDown={handleKeyDownNote}
            placeholder="+ Nota..."
            aria-label={`Ingresar nota para unidad ${item.tractor_plate || item.semi_plate || 'seleccionada'}`}
            className={`w-full bg-transparent border-0 border-b ${
              isFreedPreasignado
                ? 'border-[#047857]/60 hover:border-[#065F46] focus:border-zinc-950 text-zinc-950 placeholder:text-[#065F46]/75'
                : 'border-zinc-300 hover:border-zinc-500 focus:border-zinc-950 text-zinc-900 placeholder:text-zinc-500'
            } text-[11px] placeholder:italic placeholder:text-[10px] pb-0.5 outline-none transition-colors disabled:opacity-50`}
          />
        </div>
      </div>

      {/* Estado 2 (Hover) y Estado 3 (Fijada): Timeline horizontal de procesos (tied bottom) */}
      {timelineSteps && timelineSteps.length > 0 && (
        <div
          aria-hidden={cardState === 'zoom-out'}
          className={`grid transition-[grid-template-rows,opacity,margin] ${IDLE_SMOOTH_EASE} shrink-0 ${
            cardState !== 'zoom-out'
              ? 'w-[calc(100%+1.25rem)] -mx-2.5 -mb-2 grid-rows-[1fr] opacity-100 mt-1'
              : 'w-full mx-0 mb-0 grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="overflow-hidden min-h-0">
            <ProcesoTimelineBar
              steps={timelineSteps}
              theme="light"
              mode={cardState === 'pinned' ? 'expanded' : 'compact'}
              canReorder={Boolean(onReorderTimeline && (item.circuito_id || item.targetId))}
              onReorder={(orderedIds) => {
                const circId = item.circuito_id || (item.tier === 'SIN_ASIGNACION' ? item.targetId : undefined);
                if (circId) {
                  onReorderTimeline?.(circId, orderedIds);
                }
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
