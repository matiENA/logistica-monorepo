import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  GripVertical,
  History,
  Loader2,
  MapPin,
  Navigation,
  Pin,
  Plus,
  User,
} from 'lucide-react';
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
import { useHorizontalDockOverlayAnchor } from '../../hooks/useHorizontalDockOverlayAnchor';

interface IdleHorizontalCardProps {
  item: IdleDockItem;
  dockState: IdleDockState;
  isPinnedProp?: boolean;
  timelineSteps?: CircuitoTimelineStep[];
  onReorderTimeline?: (circuitoId: string, orderedPreasignadoIds: string[]) => void;
  isHiddenForFlight?: boolean;
  isJustLanded?: boolean;
  registerCardRef?: (item: IdleDockItem, el: HTMLElement | null) => void;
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
    badgeTextClass: 'text-slate-800',
  },
  ESPERANDO_BOX: {
    label: 'EN ZONA · SIN BOX',
    badgeTextClass: 'text-[#1E40AF]',
  },
  PREASIGNADO: {
    label: 'PREASIGNADO',
    badgeTextClass: 'text-[#78350F]',
  },
};

type IdleVisualTone = 'standard' | 'reservado' | 'yellow' | 'freed';

interface IdleToneTheme {
  noteLocationText: string;
  noteAuthorText: string;
  noteAuthorIcon: string;
  noteTimestampText: string;
  noteBodyText: string;
  loadingNotesText: string;
  emptyNotesText: string;
  notesDividerBorder: string;
  previewDividerBorder: string;
  metaDividerBorder: string;
  noteFrame: string;
  noteCountBadge: string;
  pinIconText: string;
  gripIconText: string;
  zoneBoxPrefixText: string;
}

const IDLE_TONE_THEME: Record<IdleVisualTone, IdleToneTheme> = {
  standard: {
    noteLocationText: 'text-[#B45309]',
    noteAuthorText: 'text-slate-700',
    noteAuthorIcon: 'text-slate-600',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-slate-600',
    emptyNotesText: 'text-slate-600',
    notesDividerBorder: 'border-slate-300',
    previewDividerBorder: 'border-slate-300',
    metaDividerBorder: 'border-slate-300/90',
    noteFrame: 'bg-slate-50/90 border border-slate-300/90 rounded-lg p-2',
    noteCountBadge: 'text-slate-600',
    pinIconText: 'text-slate-700',
    gripIconText: 'text-slate-500',
    zoneBoxPrefixText: 'text-slate-600',
  },
  reservado: {
    noteLocationText: 'text-[#1E40AF]',
    noteAuthorText: 'text-[#0F172A]',
    noteAuthorIcon: 'text-[#1E40AF]',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-[#1E40AF]',
    emptyNotesText: 'text-[#1E40AF]',
    notesDividerBorder: 'border-blue-600/35',
    previewDividerBorder: 'border-blue-600/30',
    metaDividerBorder: 'border-blue-600/30',
    noteFrame: 'bg-white/75 border border-blue-600/30 rounded-lg p-2',
    noteCountBadge: 'text-[#1E40AF]',
    pinIconText: 'text-[#1E40AF]',
    gripIconText: 'text-[#1E40AF]/80',
    zoneBoxPrefixText: 'text-[#1E40AF]',
  },
  yellow: {
    noteLocationText: 'text-[#78350F]',
    noteAuthorText: 'text-[#0F172A]',
    noteAuthorIcon: 'text-amber-900',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-amber-950',
    emptyNotesText: 'text-amber-900',
    notesDividerBorder: 'border-amber-600/40',
    previewDividerBorder: 'border-amber-600/35',
    metaDividerBorder: 'border-amber-600/35',
    noteFrame: 'bg-white/75 border border-amber-600/35 rounded-lg p-2',
    noteCountBadge: 'text-[#78350F]',
    pinIconText: 'text-amber-900',
    gripIconText: 'text-amber-900/80',
    zoneBoxPrefixText: 'text-[#78350F]',
  },
  freed: {
    noteLocationText: 'text-[#065F46]',
    noteAuthorText: 'text-[#0F172A]',
    noteAuthorIcon: 'text-[#065F46]',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-[#065F46]',
    emptyNotesText: 'text-[#065F46]',
    notesDividerBorder: 'border-emerald-700/35',
    previewDividerBorder: 'border-emerald-700/30',
    metaDividerBorder: 'border-emerald-700/30',
    noteFrame: 'bg-white/75 border border-emerald-700/30 rounded-lg p-2',
    noteCountBadge: 'text-[#065F46]',
    pinIconText: 'text-[#065F46]',
    gripIconText: 'text-[#065F46]/80',
    zoneBoxPrefixText: 'text-[#065F46]',
  },
};

const IdleHorizontalCardImpl: React.FC<IdleHorizontalCardProps> = ({
  item,
  dockState: _dockState,
  isPinnedProp,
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
  const [localPinned, setLocalPinned] = useState(false);
  const isPinned = isPinnedProp !== undefined ? isPinnedProp : localPinned;
  const [isSelfHovered, setIsSelfHovered] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [fetchedNotes, setFetchedNotes] = useState<ProcesoNota[] | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);

  const slotRef = useRef<HTMLElement | null>(null);
  const hoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDraggingRef = useRef(false);
  const dragFromPortalRef = useRef(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isPinnedRef = useRef(false);
  const notesListRef = useRef<HTMLDivElement | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;

  const cardState = isPinned ? 'pinned' : isSelfHovered ? 'hover' : 'zoom-out';
  const wantsOverlay = (isSelfHovered || isPinned) && !isDragging && !isHiddenForFlight;
  const keepPortalAnchorActive = wantsOverlay || (isDragging && dragFromPortalRef.current);
  const {
    anchor: overlayAnchor,
    syncNow: syncOverlayAnchor,
    scrollSlotIntoViewNearest,
  } = useHorizontalDockOverlayAnchor(slotRef, keepPortalAnchorActive, `${cardState}|${isDragging}`);

  const openFloatingOverlay = () => {
    if (hoverLeaveTimerRef.current) {
      clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
    setIsSelfHovered(true);
    syncOverlayAnchor();
  };

  const scheduleCloseFloatingOverlay = () => {
    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
    hoverLeaveTimerRef.current = setTimeout(() => {
      setIsSelfHovered(false);
    }, 110);
  };

  const tierMeta = TIER_META[item.tier];
  const isReservado = item.tier === 'ESPERANDO_BOX';
  const isUnfinalizedPreasignado =
    item.tier === 'PREASIGNADO' && Boolean(item.en_proceso_activo);
  const isFreedPreasignado =
    item.tier === 'PREASIGNADO' &&
    !isUnfinalizedPreasignado &&
    Boolean(item.liberado_circuito);
  const cardTone: IdleVisualTone = isReservado
    ? 'reservado'
    : isUnfinalizedPreasignado
    ? 'yellow'
    : isFreedPreasignado
    ? 'freed'
    : 'standard';
  const toneTheme = IDLE_TONE_THEME[cardTone];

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

  const interventionAccent: InterventionBadgeAccent = isApproaching
    ? 'sky'
    : isUnfinalizedPreasignado
    ? 'amber'
    : isEstacionado
    ? 'sky'
    : isFinalizadoTier
    ? resolveFinalizadoBadgeAccent({})
    : item.ultimo_proceso_interrumpido
    ? 'danger'
    : isFreedPreasignado
    ? 'emerald'
    : 'neutral';

  const interventionUserName = isEstacionado
    ? item.estacionado_por_nombre || item.ubicacion_responsable || null
    : resolveCardResponsable({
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
      : 'bg-slate-600';

  const statusTextClass =
    generalStatus.status === 'INTERRUMPIDO'
      ? 'text-[#B91C1C]'
      : generalStatus.status === 'ESTACIONADO'
      ? 'text-[#075985]'
      : generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'text-[#1E40AF]'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA'
      ? 'text-[#78350F]'
      : generalStatus.status === 'PREASIGNADO_LIBRE'
      ? 'text-[#065F46]'
      : generalStatus.status === 'SIN_ASIGNACION'
      ? 'text-emerald-800'
      : 'text-slate-700';

  const renderLocationIcon = (size = 14) => {
    if (locationMeta.mode === 'ACTIVA_OTRA_ZONA') {
      return (
        <Navigation
          size={size}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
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
          focusable="false"
          className={isReservado ? 'text-[#1E40AF] shrink-0' : 'text-emerald-700 shrink-0'}
        />
      );
    }
    return (
      <History
        size={size}
        strokeWidth={2}
        aria-hidden="true"
        focusable="false"
        className={isFreedPreasignado ? 'text-[#065F46] shrink-0' : 'text-slate-600 shrink-0'}
      />
    );
  };

  const stateSpec = IDLE_CARD_STATE_SPEC[cardState];
  const compactSpec = IDLE_CARD_STATE_SPEC['zoom-out'];
  const { slots, dataDependencies } = stateSpec;

  useEffect(() => {
    return () => {
      if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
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
    if (isPinnedProp === undefined) {
      setLocalPinned(next);
    }
    onPinChangeRef.current?.(item.key, next);
    if (next) {
      scrollSlotIntoViewNearest();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      togglePin();
    }
  };

  const handleDragStartInternal = (e: React.DragEvent<HTMLElement>) => {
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
    dragFromPortalRef.current = false;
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

  // Garantiza limpieza de isDragging aunque el portal origen del dragstart se desmonte antes de dragend
  // (diferido en drop/dragend fase bubble para no limpiar __COORD_DRAG_PAYLOAD antes de handleDropOnZone)
  useEffect(() => {
    if (!isDragging) return;
    const finish = () => handleDragEndInternal();
    const finishDeferred = () => {
      window.setTimeout(finish, 0);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') finish();
    };
    window.addEventListener('dragend', finishDeferred, false);
    window.addEventListener('drop', finishDeferred, false);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('mousemove', finish, true);
    window.addEventListener('blur', finish);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('dragend', finishDeferred, false);
      window.removeEventListener('drop', finishDeferred, false);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('mousemove', finish, true);
      window.removeEventListener('blur', finish);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [isDragging]);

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

  const displayZone = isEstacionado
    ? item.estacionamiento_nombre || item.ubicacion_actual_zone || item.zone_name || 'Estacionamiento'
    : item.tier === 'SIN_ASIGNACION'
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

  const renderPlates = (allowEmptyBadge = false) => (
    <div className="flex flex-col items-center justify-center gap-1 shrink-0">
      {(item.tractor_plate || !item.semi_plate) && item.tractor_plate && (
        <UnitLicensePlate
          plate={item.tractor_plate}
          label="Tractor"
          size={stateSpec.plateSize}
          numberValue={item.tractor_n}
          showEmptyBadge={allowEmptyBadge && showEmptyNumberBadge}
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
          showEmptyBadge={allowEmptyBadge && showEmptyNumberBadge}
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
        <span className="font-mono text-xs font-bold text-[#0F172A]">
          UTE {item.n_ute || 'S/N'}
        </span>
      )}
    </div>
  );

  const renderAllComments = () => {
    if (isLoadingNotes && effectiveNotes.length <= 1) {
      return (
        <div className={`flex items-center gap-1.5 py-2 text-xs ${toneTheme.loadingNotesText}`}>
          <Loader2
            size={14}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className="animate-spin shrink-0"
          />
          <span>Cargando notas...</span>
        </div>
      );
    }
    if (effectiveNotes.length === 0) {
      return null;
    }
    return (
      <div
        ref={notesListRef}
        className={`max-h-[124px] overflow-y-auto space-y-2 pr-0.5 pt-2 border-t no-scrollbar ${toneTheme.notesDividerBorder}`}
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
            <div
              key={note.id || `${note.timestamp}-${idx}`}
              className={`space-y-1 font-sans ${toneTheme.noteFrame}`}
            >
              <div className="flex items-center justify-between gap-2 leading-tight">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`text-xs font-bold tracking-wide shrink-0 ${toneTheme.noteLocationText}`}
                  >
                    {noteLoc}
                  </span>
                  {noteAuthor && (
                    <span
                      className={`inline-flex items-center gap-1 font-sans text-xs font-semibold truncate ${toneTheme.noteAuthorText}`}
                    >
                      <User
                        size={14}
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                        className={`shrink-0 ${toneTheme.noteAuthorIcon}`}
                      />
                      <span className="truncate">{noteAuthor}</span>
                    </span>
                  )}
                </div>
                {note.timestamp && (
                  <CardTimestamp
                    iso={note.timestamp}
                    theme="light"
                    size="xs"
                    className={toneTheme.noteTimestampText}
                  />
                )}
              </div>
              <p
                className={`font-sans text-[12.5px] font-medium leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] ${toneTheme.noteBodyText}`}
              >
                {note.texto}
              </p>
            </div>
          );
        })}
      </div>
    );
  };

  const compactSurface = isReservado
    ? compactSpec.surfaceReservadoClass
    : isUnfinalizedPreasignado
    ? compactSpec.surfacePreasignadoClass
    : isFreedPreasignado
    ? compactSpec.surfaceFreedClass
    : compactSpec.surfaceStandardClass;

  const expandedSurface = isReservado
    ? stateSpec.surfaceReservadoClass
    : isUnfinalizedPreasignado
    ? stateSpec.surfacePreasignadoClass
    : isFreedPreasignado
    ? stateSpec.surfaceFreedClass
    : stateSpec.surfaceStandardClass;

  const isOverlayOpen = wantsOverlay && Boolean(overlayAnchor);
  const keepPortalMounted = keepPortalAnchorActive && Boolean(overlayAnchor);
  const slotWidthClass = wantsOverlay
    ? isPinned
      ? 'w-[348px]'
      : 'w-[320px]'
    : 'w-[126px]';

  return (
    <>
    <article
      ref={(el) => {
        slotRef.current = el;
        registerCardRef?.(item, el);
      }}
      data-drag-card="true"
      data-card-state="zoom-out"
      data-card-tone={cardTone}
      tabIndex={0}
      aria-label={`Unidad ${tierMeta.label}: ${item.tractor_plate || ''} ${item.semi_plate || ''}${isFreedPreasignado ? ' · Unidad libre' : ''}${totalNotesCount > 0 ? ` · ${totalNotesCount} nota${totalNotesCount === 1 ? '' : 's'}` : ''}. Arrastrar a una zona o clic para ${isPinned ? 'soltar' : 'fijar y ver notas'}.`}
      draggable={!isHiddenForFlight}
      onMouseEnter={openFloatingOverlay}
      onMouseLeave={scheduleCloseFloatingOverlay}
      onClick={() => {
        openFloatingOverlay();
        togglePin();
      }}
      onKeyDown={handleKeyDown}
      onDragStart={(e) => {
        setIsSelfHovered(false);
        handleDragStartInternal(e);
      }}
      onDragEnd={handleDragEndInternal}
      className={`shrink-0 rounded-lg border flex flex-col justify-between overflow-hidden transition-[border-color,background-color,box-shadow,opacity,transform] duration-150 select-none outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F1F5F9] ${slotWidthClass} h-auto px-[7px] py-1.5 ${compactSurface} ${
        isJustLanded ? 'animate-card-land-bounce ring-2 ring-emerald-600/55 shadow-md' : ''
      } ${isHiddenForFlight || isOverlayOpen ? 'opacity-0 pointer-events-none' : ''} ${
        isDragging
          ? 'opacity-45 scale-[0.97]'
          : isSettling
          ? 'animate-card-settle cursor-pointer'
          : 'cursor-pointer hover:-translate-y-[1px]'
      }`}
    >
      <div className="flex flex-col w-full min-h-0 flex-1">
        {Boolean(generalStatus.compactLabel?.trim()) && (
          <div className="mb-1.5 shrink-0">
            <div className="flex items-center justify-center gap-1.5 w-full leading-none">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
              <span className={`text-[10.5px] font-mono font-extrabold uppercase tracking-wider truncate ${statusTextClass}`}>
                {generalStatus.compactLabel}
              </span>
            </div>
          </div>
        )}
        <div className={`flex min-w-0 w-full shrink-0 ${compactSpec.headerLayoutClass}`}>
          <div className={`flex items-center shrink-0 ${compactSpec.platesGroupGapClass}`}>
            {renderPlates(false)}
          </div>
        </div>
      </div>
    </article>

    {keepPortalMounted && overlayAnchor && typeof document !== 'undefined' && createPortal(
      <article
        data-drag-card="true"
        data-card-state={cardState}
        data-card-tone={cardTone}
        draggable
        style={{
          position: 'fixed',
          left: `${overlayAnchor.left}px`,
          bottom: `${overlayAnchor.bottom}px`,
          zIndex: isPinned ? 41 : 42,
          clipPath: overlayAnchor.clipPath,
        }}
        onMouseEnter={openFloatingOverlay}
        onMouseLeave={scheduleCloseFloatingOverlay}
        onClick={togglePin}
        onKeyDown={handleKeyDown}
        onDragStart={(e) => {
          dragFromPortalRef.current = true;
          setIsSelfHovered(false);
          handleDragStartInternal(e);
        }}
        onDragEnd={handleDragEndInternal}
        className={`rounded-lg border flex flex-col justify-between overflow-hidden shadow-2xl animate-overlay-pop-up select-none outline-none cursor-pointer ${
          isDragging || !overlayAnchor.isHorizontallyVisible ? 'opacity-0 pointer-events-none' : ''
        } ${stateSpec.sizeClass} ${expandedSurface}`}
      >
        <div className="flex flex-col w-full min-h-0 flex-1">
          <div className={`flex min-w-0 w-full shrink-0 ${stateSpec.headerLayoutClass}`}>
            <div className={`flex items-center shrink-0 ${stateSpec.platesGroupGapClass}`}>
              {slots.showGrip && (
                <span aria-hidden="true" className="inline-flex items-center w-3.5 shrink-0">
                  <GripVertical
                    size={14}
                    strokeWidth={2}
                    aria-hidden="true"
                    focusable="false"
                    className={`shrink-0 cursor-grab active:cursor-grabbing ${toneTheme.gripIconText}`}
                  />
                </span>
              )}
              {renderPlates(true)}
            </div>

            <div
              className={`flex flex-col justify-between min-w-0 gap-1 overflow-hidden flex-1 py-0.5 border-l ${toneTheme.metaDividerBorder} pl-2.5`}
            >
            {/* Fila 1: Ubicación + Badge Estado + Pin */}
            <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
              {useInterventionBadge ? (
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-slate-400/80 bg-white/80 text-[11px] font-mono font-extrabold uppercase tracking-wider max-w-[156px] truncate ${
                    generalStatus.status === 'INTERRUMPIDO'
                      ? 'text-[#B91C1C] border-[#DC2626]/50 bg-[#FEE2E2]/85'
                      : generalStatus.status === 'ESTACIONADO'
                      ? 'text-[#075985] border-sky-700/50 bg-sky-100/90'
                      : isFreedPreasignado
                      ? 'text-[#065F46] border-emerald-700/45'
                      : isReservado
                      ? 'text-[#1E40AF] border-blue-700/45'
                      : tierMeta.badgeTextClass
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                  <span className="truncate">{generalStatus.expandedLabel}</span>
                </span>
              ) : (
                <div className={`flex items-center gap-1.5 text-[11px] font-mono font-extrabold uppercase tracking-wider leading-none min-w-0 ${locationHeaderColorClass}`}>
                  {renderLocationIcon(14)}
                  <span className="truncate">{locationMeta.shortLabel}</span>
                </div>
              )}

              <div className="flex items-center gap-1.5 shrink-0">
                {!useInterventionBadge && (
                  <span
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-slate-400/80 bg-white/80 text-[11px] font-mono font-extrabold uppercase tracking-wider max-w-[126px] truncate ${
                      generalStatus.status === 'INTERRUMPIDO'
                        ? 'text-[#B91C1C] border-[#DC2626]/50 bg-[#FEE2E2]/85'
                        : generalStatus.status === 'ESTACIONADO'
                        ? 'text-[#075985] border-sky-700/50 bg-sky-100/90'
                        : isFreedPreasignado
                        ? 'text-[#065F46] border-emerald-700/45'
                        : isReservado
                        ? 'text-[#1E40AF] border-blue-700/45'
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
                    className={`inline-flex items-center justify-center w-6 h-6 shrink-0 ${toneTheme.pinIconText}`}
                  >
                    <Pin size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="animate-pin-pop rotate-45" />
                  </span>
                )}
              </div>
            </div>

            {useInterventionBadge ? (
              <CardInterventionBadge
                theme="light"
                accent={interventionAccent}
                hideHeader={isEstacionado && generalStatus.status === 'ESTACIONADO'}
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
                  className="flex items-baseline gap-2.5 leading-tight w-full min-w-0"
                  title={
                    item.ubicacion_responsable
                      ? `${displayZone} · ${displayBox} · Resp.: ${item.ubicacion_responsable}`
                      : `${displayZone} · ${displayBox}`
                  }
                >
                  <span
                    className={`inline-flex items-baseline gap-1 min-w-0 flex-1 ${toneTheme.zoneBoxPrefixText}`}
                  >
                    <span className="text-[10.5px] font-mono font-bold uppercase shrink-0">ZONA</span>
                    <span className="text-[12.5px] font-bold text-[#0F172A] truncate" title={displayZone}>
                      {displayZone}
                    </span>
                  </span>
                  <span
                    className={`inline-flex items-baseline gap-1 min-w-0 shrink-0 max-w-[45%] ${toneTheme.zoneBoxPrefixText}`}
                  >
                    <span className="text-[10.5px] font-mono font-bold uppercase shrink-0">BOX</span>
                    <span className="text-[12.5px] font-bold font-mono text-[#0F172A] truncate" title={displayBox}>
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

        {/* Panel Hover inferior: Preview de última nota */}
        {slots.showHoverNotePreview && previewNote && (
          <div className={`mt-1.5 pt-1.5 border-t ${toneTheme.previewDividerBorder}`}>
            <div className={`space-y-1 font-sans ${toneTheme.noteFrame}`}>
              <div className="flex items-center justify-between gap-2 leading-tight">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`text-xs font-bold tracking-wide shrink-0 ${toneTheme.noteLocationText}`}
                  >
                    {previewLocation}
                  </span>
                  {previewAuthor && (
                    <span
                      className={`inline-flex items-center gap-1 font-sans text-xs font-semibold truncate ${toneTheme.noteAuthorText}`}
                    >
                      <User
                        size={14}
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                        className={`shrink-0 ${toneTheme.noteAuthorIcon}`}
                      />
                      <span className="truncate">{previewAuthor}</span>
                    </span>
                  )}
                </div>
                {previewTimestamp && (
                  <CardTimestamp
                    iso={previewTimestamp}
                    theme="light"
                    size="xs"
                    className={toneTheme.noteTimestampText}
                  />
                )}
              </div>
              <p
                className={`font-sans text-[12.5px] font-medium leading-relaxed line-clamp-2 [overflow-wrap:anywhere] ${toneTheme.noteBodyText}`}
              >
                {previewNote}
              </p>
            </div>
          </div>
        )}

        {/* Panel Pinned: Cola completa de notas */}
        {slots.showPinnedComments && (
          <div className="mt-1.5 pt-1" onClick={(e) => e.stopPropagation()}>
            {renderAllComments()}
          </div>
        )}
      </div>

      {/* Footer Pinned: Input compacto Agregar nota */}
      {slots.showPinnedNoteInput && (
        <div className="pt-2 shrink-0" onClick={(e) => e.stopPropagation()}>
          <div className="relative flex items-center">
            <Plus
              size={14}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            />
            <input
              type="text"
              draggable={false}
              onDragStart={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              value={noteText}
              disabled={isSubmitting || item.is_temp}
              onChange={(e) => setNoteText(e.target.value)}
              onKeyDown={handleKeyDownNote}
              placeholder="Agregar nota..."
              aria-label={`Ingresar nota para unidad ${item.tractor_plate || item.semi_plate || 'seleccionada'}`}
              className="w-full h-8 pl-7 pr-2.5 rounded-md border border-slate-500 bg-white text-xs text-[#0F172A] placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-1 transition-colors disabled:opacity-50"
            />
          </div>
        </div>
      )}

      {/* Timeline horizontal de procesos (tied bottom) */}
      {timelineSteps && timelineSteps.length > 0 && (
        <div
          className="w-[calc(100%+1.25rem)] -mx-2.5 -mb-2.5 mt-1.5 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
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
      )}
    </article>,
    document.body
    )}
    </>
  );
};

export const IdleHorizontalCard = React.memo(IdleHorizontalCardImpl);
