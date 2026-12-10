import React, { useEffect, useRef, useState } from 'react';
import { History, Loader2, MapPin, Navigation, Pin, User, X } from 'lucide-react';
import { toast } from 'sonner';
import type { CircuitoTimelineStep, PlaneacionCard, ProcesoNota } from '../../types/planeacion';
import { agregarNotaProceso, fetchProcesoNotas } from '../../services/planeacionApi';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { ProcesoTimelineBar } from '../common/ProcesoTimelineBar';
import { CardTimestamp } from '../common/CardTimestamp';
import { CardEncargadoBadge } from '../common/CardEncargadoBadge';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import {
  CardInterventionBadge,
  type InterventionBadgeAccent,
} from '../common/CardInterventionBadge';
import {
  formatPendientesPillLabel,
  isCardEncargadoConfirmed,
  resolveCardGeneralStatus,
  resolveCardResponsable,
  resolveCardTimestampMeta,
  resolveFinalizadoBadgeAccent,
  resolveLocationMeta,
} from '../../utils/cardStatusMeta';

export interface UnitPlaneacionCardProps {
  card: PlaneacionCard;
  isZoneExpanded?: boolean;
  timelineSteps?: CircuitoTimelineStep[];
  onReorderTimeline?: (circuitoId: string, orderedPreasignadoIds: string[]) => void;
  onPinChange?: (cardId: string, isPinned: boolean) => void;
  onNoteAdded?: (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => void;
  onUndoCard?: (card: PlaneacionCard) => void;
  onUpdateCircuitoNumeros?: (
    circuitoId: string,
    patch: { tractorN?: string | null; semiN?: string | null }
  ) => Promise<void> | void;
  /** Slot extensible para inyectar métricas/badges adicionales sin romper el layout base */
  extraRightSlot?: React.ReactNode;
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
}

const SMOOTH_EASE = 'duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none';

type ZoneCardState = 'reposo' | 'hover' | 'pinned';
type CardVisualTone = 'standard' | 'reservado' | 'yellow' | 'freed';

interface CardToneTheme {
  surfaceReposo: string;
  surfaceHover: string;
  surfacePinned: string;
  locationHeaderText: string;
  noteLocationText: string;
  noteAuthorText: string;
  noteAuthorIcon: string;
  noteTimestampText: string;
  noteBodyText: string;
  loadingNotesText: string;
  emptyNotesText: string;
  notesDividerBorder: string;
  previewDividerBorder: string;
  pinIconText: string;
  undoButton: string;
  zoneBoxPrefixText: string;
  inputClasses: string;
}

const CARD_TONE_THEME: Record<CardVisualTone, CardToneTheme> = {
  standard: {
    surfaceReposo:
      'bg-white border border-zinc-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.06),0_1px_2px_rgba(0,0,0,0.04)] hover:shadow-md hover:border-zinc-300/90',
    surfaceHover: 'bg-white border border-zinc-300/90 shadow-md',
    surfacePinned: 'bg-[#F1F2F4] border border-zinc-300 shadow-sm',
    locationHeaderText: 'text-zinc-600',
    noteLocationText: 'text-[#B45309]',
    noteAuthorText: 'text-zinc-700',
    noteAuthorIcon: 'text-zinc-600',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-zinc-800',
    loadingNotesText: 'text-zinc-600',
    emptyNotesText: 'text-zinc-500',
    notesDividerBorder: 'border-zinc-300/80',
    previewDividerBorder: 'border-zinc-200/80',
    pinIconText: 'text-zinc-700',
    undoButton: 'text-zinc-500 hover:text-red-700 hover:bg-red-100',
    zoneBoxPrefixText: 'text-zinc-600',
    inputClasses:
      'border-zinc-300 hover:border-zinc-500 focus:border-zinc-950 text-zinc-800 placeholder:text-zinc-500',
  },
  reservado: {
    surfaceReposo:
      'bg-[#EFF6FF] border border-[#2563EB]/25 shadow-[0_1px_3px_rgba(37,99,235,0.08)] hover:border-[#2563EB]/40 hover:shadow-md',
    surfaceHover: 'bg-[#DBEAFE] border border-[#2563EB]/40 shadow-md',
    surfacePinned: 'bg-[#DBEAFE] border border-[#1D4ED8]/45 shadow-sm',
    locationHeaderText: 'text-[#1E40AF]',
    noteLocationText: 'text-[#1E40AF]',
    noteAuthorText: 'text-zinc-900',
    noteAuthorIcon: 'text-[#1E40AF]',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-zinc-950',
    loadingNotesText: 'text-[#1E40AF]',
    emptyNotesText: 'text-[#1E40AF]/80',
    notesDividerBorder: 'border-blue-600/30',
    previewDividerBorder: 'border-blue-600/25',
    pinIconText: 'text-[#1E40AF]',
    undoButton: 'text-[#1E40AF]/80 hover:text-red-800 hover:bg-red-600/15',
    zoneBoxPrefixText: 'text-[#1E40AF]',
    inputClasses:
      'border-[#2563EB]/60 hover:border-[#1E40AF] focus:border-zinc-950 text-zinc-950 placeholder:text-[#1E40AF]/75',
  },
  yellow: {
    surfaceReposo:
      'bg-[#FDE68A] border border-amber-500/25 shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] hover:bg-[#FCD34D] hover:border-amber-500/40 hover:shadow-md',
    surfaceHover: 'bg-[#FCD34D] border border-amber-500/40 shadow-md',
    surfacePinned: 'bg-[#FDE68A] border border-amber-600/45 shadow-sm',
    locationHeaderText: 'text-[#78350F]',
    noteLocationText: 'text-[#78350F]',
    noteAuthorText: 'text-zinc-900',
    noteAuthorIcon: 'text-amber-900',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-zinc-950',
    loadingNotesText: 'text-amber-950/80',
    emptyNotesText: 'text-amber-950/70',
    notesDividerBorder: 'border-amber-400/70',
    previewDividerBorder: 'border-amber-300/80',
    pinIconText: 'text-amber-900',
    undoButton: 'text-amber-950/70 hover:text-red-800 hover:bg-red-600/15',
    zoneBoxPrefixText: 'text-[#78350F]',
    inputClasses:
      'border-amber-500/80 hover:border-amber-700 focus:border-zinc-950 text-zinc-900 placeholder:text-zinc-700/70',
  },
  freed: {
    surfaceReposo:
      'animate-card-freed border border-[#047857]/25 shadow-[0_1px_3px_rgba(0,0,0,0.06),0_1px_2px_rgba(0,0,0,0.04)] hover:border-[#047857]/40 hover:shadow-md',
    surfaceHover: 'bg-[#DCFCE7] border border-[#047857]/40 shadow-md',
    surfacePinned: 'bg-[#D1FAE5] border border-[#047857]/45 shadow-sm',
    locationHeaderText: 'text-[#065F46]',
    noteLocationText: 'text-[#065F46]',
    noteAuthorText: 'text-zinc-900',
    noteAuthorIcon: 'text-[#065F46]',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-zinc-950',
    loadingNotesText: 'text-[#065F46]',
    emptyNotesText: 'text-[#065F46]/80',
    notesDividerBorder: 'border-emerald-600/35',
    previewDividerBorder: 'border-emerald-600/30',
    pinIconText: 'text-[#065F46]',
    undoButton: 'text-[#065F46]/80 hover:text-red-800 hover:bg-red-600/15',
    zoneBoxPrefixText: 'text-[#065F46]',
    inputClasses:
      'border-[#047857]/60 hover:border-[#065F46] focus:border-zinc-950 text-zinc-950 placeholder:text-[#065F46]/75',
  },
};

interface ZoneCardStateSpec {
  showPreviewNote: boolean;
  showPinnedComments: boolean;
  showNoteInput: boolean;
  showUndoButton: boolean;
  fetchFullNotesOnDemand: boolean;
}

const ZONE_CARD_STATE_SPEC: Record<ZoneCardState, ZoneCardStateSpec> = {
  reposo: {
    showPreviewNote: false,
    showPinnedComments: false,
    showNoteInput: false,
    showUndoButton: false,
    fetchFullNotesOnDemand: false,
  },
  hover: {
    showPreviewNote: true,
    showPinnedComments: false,
    showNoteInput: true,
    showUndoButton: true,
    fetchFullNotesOnDemand: false,
  },
  pinned: {
    showPreviewNote: false,
    showPinnedComments: true,
    showNoteInput: true,
    showUndoButton: true,
    fetchFullNotesOnDemand: true,
  },
};

function resolveZoneCardState(deps: {
  isPinned: boolean;
  isHovered: boolean;
  isInputFocused: boolean;
}): ZoneCardState {
  if (deps.isPinned) return 'pinned';
  if (deps.isHovered || deps.isInputFocused) return 'hover';
  return 'reposo';
}

/**
 * Card progresiva en 3 estados para /coordinacion (sección zonas):
 * - Estado 1 (Reposo): Patentes + Ubicación/Última + Timestamp + Zona/Box (sin preview de comentarios).
 * - Estado 2 (Hover / Focus en input): Transición suave de altura que revela el último comentario (si existe) y el input `+ Nota...`.
 * - Estado 3 (onClick · Fijada): Fill gris suave (#F1F2F4; amarillo #FDE68A mantenido en PREASIGNADO activo),
 *   indicador flat icon Pin top-right, cola completa de notas inline (C2 On-Demand si notes_count > 1) e input `+ Nota...`.
 */
export const UnitPlaneacionCard: React.FC<UnitPlaneacionCardProps> = ({
  card,
  isZoneExpanded = true,
  timelineSteps,
  onReorderTimeline,
  onPinChange,
  onNoteAdded,
  onUndoCard,
  onUpdateCircuitoNumeros,
  extraRightSlot,
  draggable = true,
  onDragStart,
}) => {
  const [noteText, setNoteText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [isBadgeEditing, setIsBadgeEditing] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [fetchedNotes, setFetchedNotes] = useState<ProcesoNota[] | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);

  const isHorizontallyExpanded = isZoneExpanded || isPinned || isInputFocused || isBadgeEditing;
  const cardState = resolveZoneCardState({
    isPinned,
    isHovered: isHovered && isHorizontallyExpanded,
    isInputFocused: isInputFocused || isBadgeEditing,
  });
  const stateSpec = ZONE_CARD_STATE_SPEC[cardState];
  const canEditBadges = Boolean(
    onUpdateCircuitoNumeros && card.circuito_id && !card.circuito_id.startsWith('temp_')
  );
  const showEmptyNumberBadge = canEditBadges && (cardState === 'hover' || cardState === 'pinned');

  const isDraggingRef = useRef(false);
  const isPinnedRef = useRef(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notesListRef = useRef<HTMLDivElement | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;

  useEffect(() => {
    if (!isZoneExpanded) {
      if (leaveTimerRef.current) {
        clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
      setIsHovered(false);
    }
  }, [isZoneExpanded]);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current) {
        clearTimeout(leaveTimerRef.current);
      }
      if (isPinnedRef.current) {
        onPinChangeRef.current?.(card.proceso_id, false);
      }
    };
  }, [card.proceso_id]);

  const targetId = card.hold_id || card.proceso_id;
  const isPreasignadoHold = Boolean(card.hold_id || card.etapa_ciclo === 'PLANIFICADO_HOLD');
  const isFinalizado = !isPreasignadoHold && Boolean(card.salida_at);
  const isTrabajando = !isPreasignadoHold && Boolean(card.inicio_at && !card.salida_at);
  const isReservado = !isPreasignadoHold && Boolean(card.llegada_at && !card.inicio_at && !card.salida_at);
  const isUnfinalizedPreasignado = isPreasignadoHold && Boolean(card.en_proceso_activo);
  const isFreedPreasignado =
    isPreasignadoHold && !isUnfinalizedPreasignado && Boolean(card.liberado_circuito);
  const cardTone: CardVisualTone = isReservado
    ? 'reservado'
    : isUnfinalizedPreasignado
    ? 'yellow'
    : isFreedPreasignado
    ? 'freed'
    : 'standard';
  const toneTheme = CARD_TONE_THEME[cardTone];

  const lastZone = isPreasignadoHold
    ? card.ubicacion_actual_zone || card.salida_origen_zone || ''
    : '';
  const lastBox = isPreasignadoHold
    ? card.ubicacion_actual_box ||
      card.salida_origen_box ||
      (card.box_name && card.box_name !== 'Sin Box' ? card.box_name : '')
    : card.box_name || '';

  const locationMeta = resolveLocationMeta({
    isHold: isPreasignadoHold,
    isFinalizado,
    isReservado,
    isTrabajando,
    enProcesoActivo: card.en_proceso_activo,
    originZone: lastZone,
    currentZone: card.zone_name,
  });

  const generalStatus = resolveCardGeneralStatus({
    isHold: isPreasignadoHold,
    isReservado,
    isTrabajando,
    isFinalizado,
    enProcesoActivo: card.en_proceso_activo,
    liberadoCircuito: isFreedPreasignado,
    entregaEnCamino: card.entrega_en_camino,
    entregadoDesdeZone: card.entregado_desde_zone_name,
    entregadoAt: card.entregado_at,
    siguienteDestinoZone: card.siguiente_destino?.zone_name ?? card.entregado_destino_zone_name,
    estadoBox: card.estado ?? null,
    originZone: lastZone,
  });

  const timestampMeta = resolveCardTimestampMeta({
    isHold: isPreasignadoHold,
    isReservado,
    isTrabajando,
    isFinalizado,
    salioConPendientes: Boolean(card.salio_con_pendientes),
    isInterrumpido: Boolean(card.ubicacion_interrumpida),
    enProcesoActivo: card.en_proceso_activo,
    liberadoCircuito: isFreedPreasignado,
    inicioAt: card.inicio_at,
    llegadaAt: card.llegada_at,
    salidaAt: card.salida_at,
    salidaPreviaAt: card.salida_previa_at,
    ubicacionActualAt: card.ubicacion_actual_at,
    ubicacionActualEstado: card.ubicacion_actual_estado,
    createdAt: card.created_at,
  });

  const isEntregaEnCamino = isPreasignadoHold && Boolean(card.entrega_en_camino);
  const isFinalizadoEntregado = isFinalizado && Boolean(card.entregado_at);

  const hasPriorOrOtherIntervention =
    isPreasignadoHold &&
    (isUnfinalizedPreasignado || Boolean(lastZone || card.salida_previa_at));
  const useInterventionBadge = hasPriorOrOtherIntervention || isFinalizado;
  const interventionAccent: InterventionBadgeAccent = isFinalizado
    ? resolveFinalizadoBadgeAccent({
        isEntregado: isFinalizadoEntregado,
        salioConPendientes: Boolean(card.salio_con_pendientes),
      })
    : isUnfinalizedPreasignado
    ? 'amber'
    : isEntregaEnCamino
    ? 'sky'
    : card.ubicacion_interrumpida
    ? 'danger'
    : isFreedPreasignado
    ? 'emerald'
    : 'neutral';
  const interventionResponsable = isFinalizado
    ? resolveCardResponsable({
        encargadoNombre: card.encargado_nombre,
        usuariosNombres: card.usuarios_nombres,
        ubicacionResponsable: card.ubicacion_responsable,
      })
    : card.ubicacion_responsable || null;
  const encargadoConfirmed = isCardEncargadoConfirmed({
    isHold: isPreasignadoHold,
    encargadoConfirmadoAt: card.encargado_confirmado_at,
  });

  const hasReservadoPriorIntervention =
    isReservado &&
    Boolean(
      card.salida_origen_zone &&
        card.salida_origen_zone.toLowerCase() !== (card.zone_name || '').toLowerCase() &&
        card.salida_previa_at
    );
  const reservadoPriorTimestampMeta = hasReservadoPriorIntervention
    ? resolveCardTimestampMeta({
        isHold: true,
        isReservado: false,
        isTrabajando: false,
        isFinalizado: false,
        enProcesoActivo: false,
        liberadoCircuito: true,
        salidaPreviaAt: card.salida_previa_at,
      })
    : null;

  const statusDotClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'bg-blue-700'
      : isEntregaEnCamino || isFinalizadoEntregado
      ? 'bg-sky-700'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA' ||
        generalStatus.status === 'TRABAJANDO_AFUERA'
      ? 'bg-amber-700'
      : generalStatus.status === 'PREASIGNADO_LIBRE' ||
        generalStatus.status === 'TRABAJANDO_ADENTRO'
      ? 'bg-emerald-700'
      : 'bg-zinc-500';

  const statusCompactTextClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'text-[#1E40AF]'
      : isEntregaEnCamino || isFinalizadoEntregado
      ? 'text-sky-800'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA'
      ? 'text-[#78350F]'
      : generalStatus.status === 'TRABAJANDO_AFUERA'
      ? 'text-amber-800'
      : generalStatus.status === 'PREASIGNADO_LIBRE' ||
        generalStatus.status === 'TRABAJANDO_ADENTRO'
      ? 'text-[#065F46]'
      : 'text-zinc-600';

  const statusPillClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'bg-blue-100/90 border-blue-700/40 text-[#1E3A8A]'
      : isEntregaEnCamino || isFinalizadoEntregado
      ? 'bg-sky-100/95 border-sky-700/45 text-sky-900'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA'
      ? 'bg-amber-200/80 border-amber-700/40 text-[#78350F]'
      : generalStatus.status === 'PREASIGNADO_LIBRE'
      ? 'bg-emerald-100/90 border-emerald-700/40 text-[#065F46]'
      : generalStatus.status === 'TRABAJANDO_ADENTRO'
      ? 'bg-emerald-50 border-emerald-700/35 text-[#065F46]'
      : generalStatus.status === 'TRABAJANDO_AFUERA'
      ? 'bg-amber-50 border-amber-700/40 text-[#92400E]'
      : 'bg-zinc-100 border-zinc-400/60 text-zinc-700';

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

  const renderLocationIcon = () => {
    if (locationMeta.mode === 'ACTIVA_OTRA_ZONA') {
      return (
        <Navigation
          size={12}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
          className={`shrink-0 ${locationHeaderColorClass}`}
        />
      );
    }
    if (locationMeta.mode === 'ACTUAL_LOCAL') {
      return (
        <MapPin
          size={12}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
          className={`shrink-0 ${locationHeaderColorClass}`}
        />
      );
    }
    return (
      <History
        size={12}
        strokeWidth={2}
        aria-hidden="true"
        focusable="false"
        className={`shrink-0 ${locationHeaderColorClass}`}
      />
    );
  };

  const totalNotesCount = Math.max(card.notes_count ?? 0, card.notes?.length ?? 0);
  const latestProcessNote =
    card.notes && card.notes.length > 0 ? card.notes[card.notes.length - 1] : null;
  const effectiveNotes = fetchedNotes ?? card.notes ?? [];
  const latestNoteSig = `${latestProcessNote?.id || ''}|${latestProcessNote?.edited_at || ''}|${latestProcessNote?.texto || ''}|${totalNotesCount}|${card.notes?.length ?? 0}`;

  // C2 On-Demand reactivo: al fijar (Estado 3) o mutar notas, cargar la cola completa si no vino entera en G1.
  useEffect(() => {
    if (!stateSpec.fetchFullNotesOnDemand) {
      setFetchedNotes(null);
      return;
    }
    const localCount = card.notes?.length ?? 0;
    if (totalNotesCount === 0 || localCount >= totalNotesCount) {
      setFetchedNotes(null);
      return;
    }

    let cancelled = false;
    setIsLoadingNotes(true);
    fetchProcesoNotas(targetId)
      .then((all) => {
        if (!cancelled) setFetchedNotes(all);
      })
      .catch(() => {
        // Fallback silencioso a las notas locales
      })
      .finally(() => {
        if (!cancelled) setIsLoadingNotes(false);
      });

    return () => {
      cancelled = true;
    };
  }, [stateSpec.fetchFullNotesOnDemand, targetId, latestNoteSig, totalNotesCount]);

  // Auto-scroll a la última nota cuando la card está fijada o se agrega una nota nueva
  const lastEffectiveNoteId =
    effectiveNotes.length > 0 ? effectiveNotes[effectiveNotes.length - 1]?.id : null;
  useEffect(() => {
    if (isPinned && notesListRef.current) {
      notesListRef.current.scrollTop = notesListRef.current.scrollHeight;
    }
  }, [isPinned, effectiveNotes.length, lastEffectiveNoteId]);

  const previewNote = latestProcessNote?.texto || card.ultima_tarea || null;

  const isCoordNote =
    !latestProcessNote?.usuario_id ||
    latestProcessNote?.location === 'Coordinación' ||
    latestProcessNote?.usuario === 'Coordinación' ||
    latestProcessNote?.usuario === 'coordinacion';

  const previewLocation = isCoordNote
    ? 'Coordinación'
    : (latestProcessNote?.location || card.salida_origen_box || card.box_name || 'Box');

  const previewAuthor = isCoordNote
    ? null
    : (latestProcessNote?.usuario || card.ultima_tarea_usuario || null);

  const previewTimestamp =
    latestProcessNote?.timestamp || card.ultima_tarea_at || null;

  const togglePin = () => {
    if (isDraggingRef.current) return;
    const next = !isPinned;
    isPinnedRef.current = next;
    setIsPinned(next);
    onPinChangeRef.current?.(card.proceso_id, next);
  };

  const handleMouseEnter = () => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setIsHovered(true);
  };

  const handleMouseLeave = () => {
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = setTimeout(() => {
      setIsHovered(false);
    }, 140);
  };

  const handleKeyDownNote = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      const trimmed = noteText.trim();
      if (!trimmed || isSubmitting) return;

      setIsSubmitting(true);
      try {
        const res = await agregarNotaProceso(targetId, {
          texto: trimmed,
          usuarioId: null,
          location: 'Coordinación',
        });
        setNoteText('');
        toast.success('Nota registrada');
        if (res?.result?.notes) {
          if (isPinned) setFetchedNotes(res.result.notes);
          onNoteAdded?.({
            procesoId: targetId,
            circuitoId: res.result.circuitoId || card.circuito_id,
            notes: res.result.notes,
          });
        } else {
          onNoteAdded?.();
          if (isPinned) {
            const updated = await fetchProcesoNotas(targetId).catch(() => null);
            if (updated) setFetchedNotes(updated);
          }
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Error registrando nota');
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  const handleDefaultDragStart = (e: React.DragEvent) => {
    e.stopPropagation();
    isDraggingRef.current = true;
    const payloadObj =
      card.etapa_ciclo === 'PLANIFICADO_HOLD' || card.hold_id || !card.llegada_at
        ? {
            type: 'CARD_HOLD',
            holdId: card.hold_id || card.proceso_id,
            circuitoId: card.circuito_id || null,
            unidadId: card.unidad_id,
            tractorId: card.tractor_id,
            semiId: card.semi_id,
            tractorPlate: card.tractor_plate || '',
            semiPlate: card.semi_plate || '',
            plate: card.tractor_plate || card.semi_plate || card.n_ute || 'Unidad',
            zoneId: card.zone_id,
            zoneName: card.zone_name || '',
            boxId: card.box_id || null,
            boxName: card.box_name || '',
          }
        : {
            type: 'CARD_PROCESO',
            procesoId: card.proceso_id,
            circuitoId: card.circuito_id || null,
            unidadId: card.unidad_id,
            tractorId: card.tractor_id,
            semiId: card.semi_id,
            tractorPlate: card.tractor_plate || '',
            semiPlate: card.semi_plate || '',
            plate: card.tractor_plate || card.semi_plate || card.n_ute || 'Unidad',
            boxId: card.box_id,
            boxName: card.box_name,
            zoneId: card.zone_id,
            zoneName: card.zone_name,
            salidaAt: card.salida_at,
            inicioAt: card.inicio_at,
            llegadaAt: card.llegada_at,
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
    setIsDragging(true);
    onDragStart?.(e);
  };

  const handleDragEndInternal = () => {
    (window as unknown as Record<string, unknown>).__COORD_DRAG_PAYLOAD = null;
    setIsDragging(false);
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 60);
  };

  const showNoteInput = isHorizontallyExpanded && stateSpec.showNoteInput;
  const showPreviewNote = isHorizontallyExpanded && stateSpec.showPreviewNote && Boolean(previewNote);
  const showPinnedComments = isHorizontallyExpanded && stateSpec.showPinnedComments;
  const showTimeline =
    isHorizontallyExpanded &&
    (cardState === 'hover' || cardState === 'pinned') &&
    Boolean(timelineSteps && timelineSteps.length > 0);
  const canUndo = Boolean(onUndoCard) && !card.salida_at && !targetId.startsWith('temp_');
  const showUndoButton = isHorizontallyExpanded && canUndo && stateSpec.showUndoButton;

  const renderCommentItem = (opts: {
    key: string;
    loc: string;
    author: string | null;
    timestamp: string | null | undefined;
    text: string;
    isPreview?: boolean;
  }) => (
    <div key={opts.key} className="space-y-0.5 w-full min-w-0">
      <div className="flex items-center justify-between gap-2 leading-tight w-full">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`text-[11px] font-bold tracking-wide shrink-0 ${toneTheme.noteLocationText}`}
          >
            {opts.loc}
          </span>
          {opts.author && (
            <span
              className={`inline-flex items-center gap-1 font-roboto text-[10.5px] font-semibold truncate ${toneTheme.noteAuthorText}`}
            >
              <User
                size={11}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className={`shrink-0 ${toneTheme.noteAuthorIcon}`}
              />
              <span className="truncate">{opts.author}</span>
            </span>
          )}
        </div>
        {opts.timestamp && (
          <CardTimestamp
            iso={opts.timestamp}
            theme="light"
            size="xs"
            className={toneTheme.noteTimestampText}
          />
        )}
      </div>
      <p
        className={`font-notes text-[11.5px] font-medium leading-snug text-left [overflow-wrap:anywhere] ${
          opts.isPreview ? 'line-clamp-2' : 'whitespace-pre-wrap'
        } ${toneTheme.noteBodyText}`}
      >
        {opts.text}
      </p>
    </div>
  );

  const renderAllComments = () => {
    if (isLoadingNotes && effectiveNotes.length <= 1) {
      return (
        <div
          className={`flex items-center gap-1.5 py-2 text-[11px] ${toneTheme.loadingNotesText}`}
        >
          <Loader2
            size={13}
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
      return (
        <p className={`text-[11px] italic py-1 ${toneTheme.emptyNotesText}`}>
          Sin notas registradas
        </p>
      );
    }

    return (
      <div
        ref={notesListRef}
        className={`max-h-[180px] overflow-y-auto no-scrollbar space-y-2 pt-1.5 border-t w-full ${toneTheme.notesDividerBorder}`}
      >
        {effectiveNotes.map((note, idx) => {
          const isCoord =
            !note.usuario_id ||
            note.location === 'Coordinación' ||
            note.usuario === 'Coordinación' ||
            note.usuario === 'coordinacion';
          const noteLoc = isCoord
            ? 'Coordinación'
            : (note.location || card.salida_origen_box || card.box_name || 'Box');
          const noteAuthor = isCoord ? null : (note.usuario || null);

          return renderCommentItem({
            key: note.id || `${note.timestamp}-${idx}`,
            loc: noteLoc,
            author: noteAuthor,
            timestamp: note.timestamp,
            text: note.texto,
          });
        })}
      </div>
    );
  };

  const surfaceClass =
    cardState === 'pinned'
      ? toneTheme.surfacePinned
      : cardState === 'hover'
      ? toneTheme.surfaceHover
      : toneTheme.surfaceReposo;

  return (
    <div
      data-drag-card="true"
      data-card-state={cardState}
      data-card-tone={cardTone}
      draggable={draggable}
      onDragStart={handleDefaultDragStart}
      onDragEnd={handleDragEndInternal}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onClick={togglePin}
      role="button"
      tabIndex={0}
      aria-expanded={isPinned}
      aria-pressed={isPinned}
      aria-label={`Unidad ${card.tractor_plate || 'sin tractor'} / ${card.semi_plate || 'sin semi'} en ${card.box_name || 'Sin Box'}${isFreedPreasignado ? ' · Unidad libre tras finalizar' : ''}. Clic para ${isPinned ? 'desfijar' : 'fijar y ver notas'}.`}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          togglePin();
        }
      }}
      className={`group rounded-[6px] overflow-hidden transition-[padding,background-color,border-color,box-shadow] ${SMOOTH_EASE} ${
        isDragging
          ? 'opacity-40 scale-[0.98]'
          : ''
      } ${surfaceClass} focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2 focus-visible:outline-none ${
        isHorizontallyExpanded ? 'p-2.5' : 'px-[7px] py-1.5'
      } cursor-pointer select-none flex flex-col`}
    >
      {/* Micro-indicador de estado general en reposo (columna angosta / zoom-out) con acordeón suave */}
      <div
        aria-hidden={isHorizontallyExpanded}
        className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} shrink-0 ${
          !isHorizontallyExpanded
            ? 'grid-rows-[1fr] opacity-100 mb-1'
            : 'grid-rows-[0fr] opacity-0 mb-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          <div className="flex items-center justify-center gap-1 w-full leading-none">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
            <span
              className={`text-[8.5px] font-mono font-extrabold uppercase tracking-wider truncate ${statusCompactTextClass}`}
            >
              {generalStatus.compactLabel}
            </span>
          </div>
        </div>
      </div>

      {/* Banda Superior 1:1: Patentes a la izquierda | Ubicación y datos relacionados a la derecha (despliegue horizontal suave) */}
      <div className="flex items-stretch justify-center w-full min-w-0">
        {/* Columna Izquierda: Par de Patentes (Tractor arriba, Semi abajo) */}
        <div className="flex flex-col justify-center gap-1.5 shrink-0">
          {(card.tractor_plate || card.modalidad_tracking !== 'SOLO_SEMI') && (
            <UnitLicensePlate
              plate={card.tractor_plate}
              label="Tractor"
              size="sm"
              numberValue={card.tractor_n}
              showEmptyBadge={showEmptyNumberBadge}
              editableNumber={canEditBadges}
              onEditStateChange={setIsBadgeEditing}
              onCommitNumber={
                canEditBadges && card.circuito_id
                  ? (nextVal) =>
                      onUpdateCircuitoNumeros?.(card.circuito_id!, { tractorN: nextVal })
                  : undefined
              }
            />
          )}
          {(card.semi_plate || card.modalidad_tracking !== 'SOLO_TRACTOR') && (
            <UnitLicensePlate
              plate={card.semi_plate}
              label="Semi"
              size="sm"
              numberValue={card.semi_n}
              showEmptyBadge={showEmptyNumberBadge}
              editableNumber={canEditBadges}
              onEditStateChange={setIsBadgeEditing}
              onCommitNumber={
                canEditBadges && card.circuito_id
                  ? (nextVal) =>
                      onUpdateCircuitoNumeros?.(card.circuito_id!, { semiN: nextVal })
                  : undefined
              }
            />
          )}
        </div>

        {/* Columna Derecha 1:1: Fila 1 (Ubicación + Badge + Pin/X) · Fila 2 (ZONA + BOX) · Fila 3 (Hora + Fecha) */}
        <div
          aria-hidden={!isHorizontallyExpanded}
          className={`flex flex-col justify-between min-w-0 py-0.5 gap-1 overflow-hidden transition-[max-width,opacity,padding] ${SMOOTH_EASE} ${
            isHorizontallyExpanded
              ? 'flex-1 opacity-100 pl-2.5'
              : 'max-w-0 opacity-0 pl-0 pointer-events-none'
          }`}
        >
          {/* Fila 1: Ubicación (izq) + Badge Estado + Controles Top-Right [Pin] [X] (der) */}
          <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
            {useInterventionBadge ? (
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-[1px] rounded border text-[9px] font-mono font-extrabold uppercase tracking-wider max-w-[168px] truncate ${statusPillClass}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                <span className="truncate">{generalStatus.expandedLabel}</span>
              </span>
            ) : (
              <div className="flex items-center gap-1 min-w-0">
                {renderLocationIcon()}
                <span
                  className={`text-[9.5px] font-mono font-extrabold uppercase tracking-wider truncate ${locationHeaderColorClass}`}
                >
                  {locationMeta.shortLabel}
                </span>
              </div>
            )}

            <div className="flex items-center gap-1 shrink-0">
              {!useInterventionBadge && (
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-[1px] rounded border text-[9px] font-mono font-extrabold uppercase tracking-wider max-w-[118px] truncate ${statusPillClass}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                  <span className="truncate">{generalStatus.expandedLabel}</span>
                </span>
              )}

              {isPinned && (
                <span
                  title="Card fijada · Clic para desfijar"
                  className={`inline-flex items-center justify-center w-4 h-4 shrink-0 ${toneTheme.pinIconText}`}
                >
                  <Pin
                    size={12}
                    strokeWidth={2}
                    fill="currentColor"
                    aria-hidden="true"
                    focusable="false"
                    className="rotate-45"
                  />
                </span>
              )}

              {showUndoButton && (
                <button
                  type="button"
                  tabIndex={showUndoButton ? 0 : -1}
                  draggable={false}
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUndoCard?.(card);
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                  title="Deshacer card"
                  aria-label={`Deshacer card de unidad ${card.tractor_plate || card.semi_plate || 'seleccionada'}`}
                  className={`w-5 h-5 rounded inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${toneTheme.undoButton}`}
                >
                  <X size={12} strokeWidth={2.25} aria-hidden="true" focusable="false" />
                </button>
              )}
            </div>
          </div>

          {/* Pill ámbar de tareas pendientes (CON PENDIENTES · N en FINALIZÓ / FALTANTES · N en PREASIGNADO regenerado) */}
          {((isFinalizado && card.salio_con_pendientes) ||
            (isPreasignadoHold && card.es_reingreso_pendientes)) && (
            <div className="flex items-center gap-1 min-w-0">
              <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded border border-amber-700/45 bg-amber-100/90 text-[#78350F] text-[9px] font-mono font-extrabold uppercase tracking-wider truncate">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-700 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {isFinalizado
                    ? formatPendientesPillLabel('salida', card.tareas_pendientes_count)
                    : formatPendientesPillLabel(
                        'faltantes',
                        card.tareas_pendientes_count || card.asignaciones_zona?.length
                      )}
                </span>
              </span>
            </div>
          )}

          {/* Badge de encargado asignado o checklist read-only de zona mergeada (sin checkboxes en Coordinación) */}
          {!isFinalizado && card.asignaciones_zona && card.asignaciones_zona.length > 1 ? (
            <ZoneAsignacionesChecklist
              asignaciones={card.asignaciones_zona}
              interactive={false}
              theme="light"
              compact
            />
          ) : (
            !isFinalizado &&
            card.encargado_nombre && (
              <div className="flex items-center gap-1.5 min-w-0">
                <CardEncargadoBadge
                  name={card.encargado_nombre}
                  confirmed={encargadoConfirmed}
                  theme="light"
                  size="xs"
                />
              </div>
            )
          )}

          {useInterventionBadge ? (
            <CardInterventionBadge
              theme="light"
              accent={interventionAccent}
              locationLabel={locationMeta.shortLabel}
              locationKind={isUnfinalizedPreasignado ? 'other_zone' : 'last_intervention'}
              zoneName={isFinalizado ? card.zone_name || 'Sin Zona' : lastZone || 'Sin Zona'}
              boxName={isFinalizado ? card.box_name || '' : lastBox || 'Sin Box'}
              timestampMeta={timestampMeta}
              userName={interventionResponsable}
            />
          ) : (
            <>
              {/* Fila 2: ZONA + BOX en dos bloques flex lado a lado (sin separador |) */}
              <div className="flex items-baseline gap-2.5 text-[11.5px] leading-tight w-full min-w-0">
                <span
                  className={`inline-flex items-baseline gap-1 min-w-0 ${toneTheme.zoneBoxPrefixText}`}
                >
                  <span className="text-[9.5px] font-mono font-bold uppercase shrink-0">ZONA</span>
                  <span className="font-extrabold truncate text-zinc-950">
                    {lastZone || (isPreasignadoHold ? 'Sin Zona' : card.zone_name || 'Sin Zona')}
                  </span>
                </span>
                <span
                  className={`inline-flex items-baseline gap-1 shrink-0 ${toneTheme.zoneBoxPrefixText}`}
                >
                  <span className="text-[9.5px] font-mono font-bold uppercase shrink-0">BOX</span>
                  <span className="font-extrabold font-mono truncate text-zinc-950">
                    {isReservado ? 'Sin Box' : lastBox || 'Sin Box'}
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

              {hasReservadoPriorIntervention && reservadoPriorTimestampMeta && (
                <CardInterventionBadge
                  theme="light"
                  accent="emerald"
                  locationLabel="ÚLT. INTERVENCIÓN"
                  locationKind="last_intervention"
                  zoneName={card.salida_origen_zone || 'Zona previa'}
                  boxName={card.salida_origen_box}
                  timestampMeta={reservadoPriorTimestampMeta}
                  userName={card.salida_origen_responsable}
                  className="mt-0.5"
                />
              )}
            </>
          )}

          {extraRightSlot}
        </div>
      </div>

      {/* Banda Inferior Full-Width (debajo de las patentes): Preview / Cola de Comentarios + Input */}
      <div
        aria-hidden={!showPreviewNote}
        className={`w-full grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
          showPreviewNote
            ? 'grid-rows-[1fr] opacity-100 mt-1.5'
            : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          {previewNote && (
            <div className={`w-full pt-1.5 border-t ${toneTheme.previewDividerBorder}`}>
              {renderCommentItem({
                key: `preview-${latestProcessNote?.id || 'latest'}`,
                loc: previewLocation,
                author: previewAuthor,
                timestamp: previewTimestamp,
                text: previewNote,
                isPreview: true,
              })}
            </div>
          )}
        </div>
      </div>

      {/* Estado 3 (onClick · Fijada): Cola completa de notas inline a ancho completo */}
      <div
        aria-hidden={!showPinnedComments}
        className={`w-full grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
          showPinnedComments
            ? 'grid-rows-[1fr] opacity-100 mt-1.5'
            : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="overflow-hidden min-h-0">{renderAllComments()}</div>
      </div>

      {/* Estado 2 (Hover) y Estado 3 (Fijada): Stroke inferior full-width para ingreso directo de notas */}
      <div
        aria-hidden={!showNoteInput}
        className={`w-full grid transition-[grid-template-rows,opacity,padding] ${SMOOTH_EASE} ${
          showNoteInput
            ? 'grid-rows-[1fr] opacity-100 pt-1.5'
            : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="overflow-hidden min-h-0">
          <input
            type="text"
            tabIndex={showNoteInput ? 0 : -1}
            draggable={false}
            onDragStart={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            value={noteText}
            disabled={isSubmitting}
            onChange={(e) => setNoteText(e.target.value)}
            onFocus={() => setIsInputFocused(true)}
            onBlur={() => setIsInputFocused(false)}
            onKeyDown={handleKeyDownNote}
            placeholder="+ Nota..."
            aria-label={`Ingresar nota para unidad ${card.tractor_plate || card.semi_plate || 'seleccionada'}`}
            className={`w-full bg-transparent border-0 border-b ${toneTheme.inputClasses} text-[11px] placeholder:italic placeholder:text-[10px] pb-0.5 outline-none transition-colors disabled:opacity-50`}
          />
        </div>
      </div>

      {/* Estado 2 (Hover) y Estado 3 (Fijada): Timeline horizontal de procesos (tied bottom) */}
      <div
        aria-hidden={!showTimeline}
        className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
          isHorizontallyExpanded ? 'w-[calc(100%+1.25rem)] -mx-2.5 -mb-2.5' : 'w-full mx-0 mb-0'
        } ${
          showTimeline
            ? 'grid-rows-[1fr] opacity-100 mt-2'
            : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="overflow-hidden min-h-0">
          {timelineSteps && timelineSteps.length > 0 && (
            <ProcesoTimelineBar
              steps={timelineSteps}
              theme="light"
              mode={cardState === 'pinned' ? 'expanded' : 'compact'}
              canReorder={Boolean(onReorderTimeline && card.circuito_id)}
              onReorder={(orderedIds) => {
                if (card.circuito_id) {
                  onReorderTimeline?.(card.circuito_id, orderedIds);
                }
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
};
