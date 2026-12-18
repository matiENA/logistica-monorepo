import React, { useEffect, useRef, useState } from 'react';
import {
  History,
  Loader2,
  MapPin,
  Navigation,
  Pin,
  Plus,
  User,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { CircuitoTimelineStep, PlaneacionCard, ProcesoNota } from '../../types/planeacion';
import { agregarNotaProceso, fetchProcesoNotas } from '../../services/planeacionApi';
import { toFriendlyErrorMessage } from '../../utils/friendlyErrorCopy';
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
  isJustLanded?: boolean;
  timelineSteps?: CircuitoTimelineStep[];
  onReorderTimeline?: (circuitoId: string, orderedPreasignadoIds: string[]) => void;
  onPinChange?: (cardId: string, isPinned: boolean) => void;
  onNoteAdded?: (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => void;
  onUndoCard?: (card: PlaneacionCard) => void;
  onUpdateCircuitoNumeros?: (
    circuitoId: string,
    patch: { tractorN?: string | null; semiN?: string | null }
  ) => Promise<void> | void;
  /** Tamaño de chapa patente cuando la columna está colapsada (default 'sm') */
  collapsedPlateSize?: 'xs' | 'sm';
  /** Bloquea la card en Estado 1 (Vista General): 0 expansión/pin, solo botón X en hover CSS */
  compactOnly?: boolean;
  /** En vista de matriz de boxes omite badges redundantes de box y ADENTRO/AFUERA */
  hideBoxContextBadges?: boolean;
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
  noteFrame: string;
  noteCountBadge: string;
  pinIconText: string;
  undoButton: string;
  zoneBoxPrefixText: string;
}

const CARD_TONE_THEME: Record<CardVisualTone, CardToneTheme> = {
  standard: {
    surfaceReposo:
      'bg-white border border-slate-400/90 shadow-card hover:border-slate-500 hover:shadow-md',
    surfaceHover: 'bg-white border border-slate-500 shadow-md',
    surfacePinned: 'bg-slate-100 border border-slate-500 shadow-sm',
    locationHeaderText: 'text-slate-600',
    noteLocationText: 'text-[#B45309]',
    noteAuthorText: 'text-slate-700',
    noteAuthorIcon: 'text-slate-600',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-slate-600',
    emptyNotesText: 'text-slate-600',
    notesDividerBorder: 'border-slate-300',
    noteFrame: 'bg-slate-50/90 border border-slate-300/90 rounded-lg p-2',
    noteCountBadge: 'text-slate-600',
    pinIconText: 'text-slate-700',
    undoButton: 'text-slate-600 hover:text-red-700 hover:bg-red-100',
    zoneBoxPrefixText: 'text-slate-600',
  },
  reservado: {
    surfaceReposo:
      'bg-[#EFF6FF] border border-[#2563EB]/65 shadow-card hover:bg-[#DBEAFE] hover:border-[#1D4ED8]/80 hover:shadow-md',
    surfaceHover: 'bg-[#DBEAFE] border border-[#1D4ED8]/80 shadow-md',
    surfacePinned: 'bg-[#DBEAFE] border border-[#1D4ED8]/80 shadow-sm',
    locationHeaderText: 'text-[#1E40AF]',
    noteLocationText: 'text-[#1E40AF]',
    noteAuthorText: 'text-[#0F172A]',
    noteAuthorIcon: 'text-[#1E40AF]',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-[#1E40AF]',
    emptyNotesText: 'text-[#1E40AF]',
    notesDividerBorder: 'border-blue-600/35',
    noteFrame: 'bg-white/75 border border-blue-600/30 rounded-lg p-2',
    noteCountBadge: 'text-[#1E40AF]',
    pinIconText: 'text-[#1E40AF]',
    undoButton: 'text-[#1E40AF] hover:text-red-800 hover:bg-red-600/15',
    zoneBoxPrefixText: 'text-[#1E40AF]',
  },
  yellow: {
    surfaceReposo:
      'bg-amber-50 border border-amber-600/75 shadow-card hover:bg-amber-100/80 hover:border-amber-700/80 hover:shadow-md',
    surfaceHover:
      'bg-amber-100/80 border border-amber-700/80 shadow-md',
    surfacePinned:
      'bg-amber-100/90 border border-amber-700/80 shadow-sm',
    locationHeaderText: 'text-[#78350F]',
    noteLocationText: 'text-[#78350F]',
    noteAuthorText: 'text-[#0F172A]',
    noteAuthorIcon: 'text-amber-900',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-amber-950',
    emptyNotesText: 'text-amber-900',
    notesDividerBorder: 'border-amber-600/40',
    noteFrame: 'bg-white/75 border border-amber-600/35 rounded-lg p-2',
    noteCountBadge: 'text-[#78350F]',
    pinIconText: 'text-amber-900',
    undoButton: 'text-amber-900 hover:text-red-800 hover:bg-red-600/15',
    zoneBoxPrefixText: 'text-[#78350F]',
  },
  freed: {
    surfaceReposo:
      'animate-card-freed border border-[#047857]/75 shadow-card hover:border-[#047857] hover:shadow-md',
    surfaceHover: 'bg-emerald-50 border border-[#047857]/85 shadow-md',
    surfacePinned: 'bg-emerald-100/90 border border-[#047857] shadow-sm',
    locationHeaderText: 'text-[#065F46]',
    noteLocationText: 'text-[#065F46]',
    noteAuthorText: 'text-[#0F172A]',
    noteAuthorIcon: 'text-[#065F46]',
    noteTimestampText: 'text-[#0F172A]',
    noteBodyText: 'text-[#0F172A]',
    loadingNotesText: 'text-[#065F46]',
    emptyNotesText: 'text-[#065F46]',
    notesDividerBorder: 'border-emerald-700/35',
    noteFrame: 'bg-white/75 border border-emerald-700/30 rounded-lg p-2',
    noteCountBadge: 'text-[#065F46]',
    pinIconText: 'text-[#065F46]',
    undoButton: 'text-[#065F46] hover:text-red-800 hover:bg-red-600/15',
    zoneBoxPrefixText: 'text-[#065F46]',
  },
};

interface ZoneCardStateSpec {
  showPinnedComments: boolean;
  showNoteInput: boolean;
  showUndoButton: boolean;
  fetchFullNotesOnDemand: boolean;
}

const ZONE_CARD_STATE_SPEC: Record<ZoneCardState, ZoneCardStateSpec> = {
  reposo: {
    showPinnedComments: false,
    showNoteInput: false,
    showUndoButton: false,
    fetchFullNotesOnDemand: false,
  },
  hover: {
    showPinnedComments: false,
    showNoteInput: false,
    showUndoButton: true,
    fetchFullNotesOnDemand: false,
  },
  pinned: {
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
 * Card progresiva en 3 estados para /coordinacion:
 * - Estado 1 (Reposo / compactOnly): Patentes + micro-indicador de estado (en Vista General suma botón X en hover CSS).
 * - Estado 2 (Hover en instancia de zona): Despliegue lateral 1:1 (Timestamp + Encargado/Ubicación), pestaña OT 00000 y botón X sin salto vertical.
 * - Estado 3 (onClick · Fijada en instancia de zona): Fill suave, icono Pin top-right, cola completa de notas C2 On-Demand, input `+ Nota...` y timeline.
 */
const UnitPlaneacionCardImpl: React.FC<UnitPlaneacionCardProps> = ({
  card,
  isZoneExpanded = true,
  isJustLanded = false,
  timelineSteps,
  onReorderTimeline,
  onPinChange,
  onNoteAdded,
  onUndoCard,
  onUpdateCircuitoNumeros,
  extraRightSlot,
  collapsedPlateSize = 'sm',
  compactOnly = false,
  hideBoxContextBadges = false,
  draggable = true,
  onDragStart,
}) => {
  const [noteText, setNoteText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [isBadgeEditing, setIsBadgeEditing] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [fetchedNotes, setFetchedNotes] = useState<ProcesoNota[] | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);

  const isHorizontallyExpanded =
    !compactOnly && (isZoneExpanded || isPinned || isInputFocused || isBadgeEditing);
  const effectivePlateSize = isHorizontallyExpanded ? 'sm' : collapsedPlateSize;
  const cardState: ZoneCardState = compactOnly
    ? 'reposo'
    : resolveZoneCardState({
        isPinned,
        isHovered: isHovered && isHorizontallyExpanded,
        isInputFocused: isInputFocused || isBadgeEditing,
      });
  const stateSpec = ZONE_CARD_STATE_SPEC[cardState];
  const canEditBadges =
    !compactOnly &&
    Boolean(onUpdateCircuitoNumeros && card.circuito_id && !card.circuito_id.startsWith('temp_'));
  const showEmptyNumberBadge = canEditBadges && (cardState === 'hover' || cardState === 'pinned');

  const isDraggingRef = useRef(false);
  const isPinnedRef = useRef(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  const isEstacionado =
    (isPreasignadoHold || isFinalizado) &&
    !isUnfinalizedPreasignado &&
    (card.ubicacion_actual_estado === 'ESTACIONADO' || Boolean(card.estacionamiento_nombre));

  const isApproaching =
    isReservado || (isPreasignadoHold && card.ubicacion_actual_estado === 'RESERVADO');

  const locationMeta = resolveLocationMeta({
    isHold: isPreasignadoHold,
    isEstacionado,
    isApproaching,
    isFinalizado,
    isReservado,
    isTrabajando,
    enProcesoActivo: card.en_proceso_activo,
    originZone: lastZone,
    currentZone: card.zone_name,
  });

  const generalStatus = resolveCardGeneralStatus({
    isEstacionado,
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

  const isDifferentLastZone = Boolean(
    lastZone &&
      lastZone.trim().toLowerCase() !== (card.zone_name || '').trim().toLowerCase()
  );
  // Badge ancho con ligero gutter reservado exclusivamente como identificatorio de otra zona o estacionamiento externo
  const hasPriorOrOtherIntervention =
    (isPreasignadoHold && (isUnfinalizedPreasignado || isEstacionado || isDifferentLastZone)) ||
    (isFinalizado && isEstacionado);
  const useInterventionBadge = hasPriorOrOtherIntervention;
  const interventionAccent: InterventionBadgeAccent = isApproaching
    ? 'sky'
    : isUnfinalizedPreasignado
    ? 'amber'
    : isEstacionado || isEntregaEnCamino
    ? 'sky'
    : isFinalizado
    ? resolveFinalizadoBadgeAccent({
        isEntregado: isFinalizadoEntregado,
      })
    : card.ubicacion_interrumpida
    ? 'danger'
    : isFreedPreasignado
    ? 'emerald'
    : 'neutral';
  const interventionResponsable = isEstacionado
    ? card.estacionado_por_nombre || card.ubicacion_responsable || null
    : isFinalizado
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

  const statusDotClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'bg-blue-700'
      : generalStatus.status === 'ESTACIONADO' || isEntregaEnCamino || isFinalizadoEntregado
      ? 'bg-sky-700'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA' ||
        generalStatus.status === 'TRABAJANDO_AFUERA'
      ? 'bg-amber-700'
      : generalStatus.status === 'PREASIGNADO_LIBRE' ||
        generalStatus.status === 'TRABAJANDO_ADENTRO'
      ? 'bg-emerald-700'
      : 'bg-slate-600';

  const statusCompactTextClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'text-[#1E40AF]'
      : generalStatus.status === 'ESTACIONADO' || isEntregaEnCamino || isFinalizadoEntregado
      ? 'text-sky-800'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA'
      ? 'text-[#78350F]'
      : generalStatus.status === 'TRABAJANDO_AFUERA'
      ? 'text-amber-800'
      : generalStatus.status === 'PREASIGNADO_LIBRE' ||
        generalStatus.status === 'TRABAJANDO_ADENTRO'
      ? 'text-[#065F46]'
      : 'text-slate-700';

  const statusPillClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'bg-blue-100/90 border-blue-700/50 text-[#1E3A8A]'
      : generalStatus.status === 'ESTACIONADO' || isEntregaEnCamino || isFinalizadoEntregado
      ? 'bg-sky-100/95 border-sky-700/50 text-sky-900'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA'
      ? 'bg-amber-200/80 border-amber-700/50 text-[#78350F]'
      : generalStatus.status === 'PREASIGNADO_LIBRE'
      ? 'bg-emerald-100/90 border-emerald-700/50 text-[#065F46]'
      : generalStatus.status === 'TRABAJANDO_ADENTRO'
      ? 'bg-emerald-50 border-emerald-700/45 text-[#065F46]'
      : generalStatus.status === 'TRABAJANDO_AFUERA'
      ? 'bg-amber-50 border-amber-700/50 text-[#92400E]'
      : 'bg-slate-100 border-slate-400 text-slate-800';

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
          size={14}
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
          size={14}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
          className={`shrink-0 ${locationHeaderColorClass}`}
        />
      );
    }
    return (
      <History
        size={14}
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

  const togglePin = () => {
    if (compactOnly || isDraggingRef.current) return;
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
        toast.error(toFriendlyErrorMessage(err, 'No pudimos guardar la nota. Intentá de nuevo.'));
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
    setIsSettling(true);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => setIsSettling(false), 280);
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 60);
  };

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

  const showExpandedDetails = isHorizontallyExpanded && (isPinned || isInputFocused);
  const showNoteInput = showExpandedDetails;
  const showPinnedComments = showExpandedDetails && stateSpec.showPinnedComments;
  const showTimeline =
    showExpandedDetails &&
    Boolean(timelineSteps && timelineSteps.length > 0);
  const canUndo = Boolean(onUndoCard) && !card.salida_at && !targetId.startsWith('temp_');
  const showUndoButton = isHorizontallyExpanded && canUndo && stateSpec.showUndoButton;

  const renderCommentItem = (opts: {
    key: string;
    loc: string;
    author: string | null;
    timestamp: string | null | undefined;
    text: string;
  }) => (
    <div key={opts.key} className={`space-y-1 w-full min-w-0 font-sans ${toneTheme.noteFrame}`}>
      <div className="flex items-center justify-between gap-2 leading-tight w-full">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`text-xs font-bold tracking-wide shrink-0 ${toneTheme.noteLocationText}`}
          >
            {opts.loc}
          </span>
          {opts.author && (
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
        className={`font-sans text-[12.5px] font-medium leading-relaxed text-left whitespace-pre-wrap [overflow-wrap:anywhere] ${toneTheme.noteBodyText}`}
      >
        {opts.text}
      </p>
    </div>
  );

  const renderAllComments = () => {
    if (isLoadingNotes && effectiveNotes.length <= 1) {
      return (
        <div
          className={`flex items-center gap-1.5 py-2 text-xs ${toneTheme.loadingNotesText}`}
        >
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
        className={`max-h-[196px] overflow-y-auto no-scrollbar space-y-2 pt-2 border-t w-full ${toneTheme.notesDividerBorder}`}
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
    <article
      data-drag-card="true"
      data-card-id={card.proceso_id}
      data-zone-id={card.zone_id}
      data-circuito-id={card.circuito_id || ''}
      data-card-state={cardState}
      data-card-tone={cardTone}
      draggable={draggable}
      onDragStart={handleDefaultDragStart}
      onDragEnd={handleDragEndInternal}
      onMouseEnter={compactOnly ? undefined : handleMouseEnter}
      onMouseLeave={compactOnly ? undefined : handleMouseLeave}
      onClick={compactOnly ? undefined : togglePin}
      tabIndex={compactOnly ? undefined : 0}
      aria-label={`Unidad ${card.tractor_plate || 'sin tractor'} / ${card.semi_plate || 'sin semi'} en ${card.box_name || 'Sin Box'}${isFreedPreasignado ? ' · Unidad libre tras finalizar' : ''}${totalNotesCount > 0 ? ` · ${totalNotesCount} nota${totalNotesCount === 1 ? '' : 's'}` : ''}${compactOnly ? '' : `. Clic para ${isPinned ? 'desfijar' : 'fijar y ver notas'}.`}`}
      onKeyDown={
        compactOnly
          ? undefined
          : (e) => {
              if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                togglePin();
              }
            }
      }
      className={`group relative rounded-lg overflow-hidden transition-[background-color,border-color,box-shadow,transform,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none hover:-translate-y-[1px] ${
        isJustLanded ? 'animate-card-land-bounce ring-2 ring-emerald-600/55 shadow-md' : ''
      } ${
        isDragging
          ? 'opacity-45 scale-[0.97]'
          : isSettling
          ? 'animate-card-settle'
          : ''
      } ${surfaceClass} focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 focus-visible:outline-none ${
        isHorizontallyExpanded ? 'p-2.5' : 'px-[7px] py-1.5'
      } ${compactOnly ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} select-none flex flex-col`}
    >
      {/* Botón X en hover CSS puro exclusivo de Vista General (Estado 1 fijo, 0 re-renders, 0 CLS) */}
      {compactOnly && canUndo && (
        <button
          type="button"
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
          title="Quitar de esta zona"
          aria-label={`Quitar unidad ${card.tractor_plate || card.semi_plate || 'seleccionada'} de esta zona`}
          className="absolute top-1 right-1 z-10 w-6 h-6 rounded-md border border-slate-400 bg-white/95 text-slate-700 hover:text-red-700 hover:border-red-500 hover:bg-red-50 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 inline-flex items-center justify-center shadow-xs transition-[opacity,color,background-color,border-color] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
        >
          <X size={14} strokeWidth={2.2} aria-hidden="true" focusable="false" />
        </button>
      )}
      {/* Micro-indicador de estado general en reposo (solo montado cuando la columna está compacta) */}
      {!isHorizontallyExpanded && !hideBoxContextBadges && Boolean(generalStatus.compactLabel?.trim()) && (
        <div className="mb-1.5 shrink-0">
          <div className="flex items-center justify-center gap-1.5 w-full leading-none">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
            <span
              className={`text-[10.5px] font-mono font-extrabold uppercase tracking-wider truncate ${statusCompactTextClass}`}
            >
              {generalStatus.compactLabel}
            </span>
          </div>
        </div>
      )}

      {/* Banda Superior 1:1: Patentes a la izquierda | Ubicación y datos relacionados a la derecha (despliegue horizontal suave) */}
      <div className={`flex justify-center w-full min-w-0 ${isHorizontallyExpanded ? 'items-stretch' : 'items-center'}`}>
        {/* Columna Izquierda: Par de Patentes (Tractor arriba, Semi abajo) */}
        <div className="flex flex-col justify-center gap-1.5 shrink-0">
          {(card.tractor_plate || card.modalidad_tracking !== 'SOLO_SEMI') && (
            <UnitLicensePlate
              plate={card.tractor_plate}
              label="Tractor"
              size={effectivePlateSize}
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
              size={effectivePlateSize}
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

        {/* Columna Derecha 1:1 (solo montada cuando la columna está expandida -> 0 DOM oculto; min-w evita reflow de líneas durante el desplazamiento) */}
        {isHorizontallyExpanded && (
        <div className="flex flex-col justify-between min-w-[176px] gap-1.5 overflow-hidden flex-1 py-0.5 pl-2.5">
          {isTrabajando || hideBoxContextBadges ? (
            <>
              {/* Grupo superior cohesivo: en matriz de boxes omite BOX y pill ADENTRO/AFUERA */}
              <div className="flex flex-col gap-1 w-full min-w-0">
                <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
                  {hideBoxContextBadges ? (
                    <CardTimestamp
                      iso={timestampMeta.iso}
                      theme="light"
                      size="sm"
                      label={timestampMeta.label}
                      labelTone={timestampMeta.tone}
                      icon={timestampMeta.icon}
                      title={timestampMeta.tooltip}
                    />
                  ) : (
                    <span
                      className={`inline-flex items-baseline gap-1 min-w-0 ${toneTheme.zoneBoxPrefixText}`}
                    >
                      <span className="text-[10.5px] font-mono font-bold uppercase shrink-0">BOX</span>
                      <span
                        className="text-[12.5px] font-bold font-mono truncate text-[#0F172A]"
                        title={lastBox || 'Sin Box'}
                      >
                        {lastBox || 'Sin Box'}
                      </span>
                    </span>
                  )}

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!hideBoxContextBadges && (
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-mono font-extrabold uppercase tracking-wider max-w-[126px] truncate ${statusPillClass}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
                        <span className="truncate">{generalStatus.expandedLabel}</span>
                      </span>
                    )}

                    {isPinned && (
                      <span
                        title="Fijada · Hacé clic para soltar"
                        className={`inline-flex items-center justify-center w-6 h-6 shrink-0 ${toneTheme.pinIconText}`}
                      >
                        <Pin
                          size={14}
                          strokeWidth={2}
                          aria-hidden="true"
                          focusable="false"
                          className="animate-pin-pop rotate-45"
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
                        title="Quitar de esta zona"
                        aria-label={`Quitar unidad ${card.tractor_plate || card.semi_plate || 'seleccionada'} de esta zona`}
                        className={`w-7 h-7 rounded-md inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-1 ${toneTheme.undoButton}`}
                      >
                        <X size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                      </button>
                    )}
                  </div>
                </div>

                {!hideBoxContextBadges && (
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
                )}
              </div>

              {/* Bloque inferior separado: Asignaciones de la zona / Encargado */}
              {card.asignaciones_zona && card.asignaciones_zona.length > 0 ? (
                <ZoneAsignacionesChecklist
                  asignaciones={card.asignaciones_zona}
                  interactive={false}
                  theme="light"
                  compact
                />
              ) : (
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
            </>
          ) : (
            <>
          {/* Fila 1: Badge Estado (izq) + Controles Top-Right [Pin] [X] (der) — sin labels redundantes 'UBIC. ACTUAL' ni 'S.' */}
          <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-mono font-extrabold uppercase tracking-wider max-w-[176px] truncate ${statusPillClass}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
              <span className="truncate">{generalStatus.expandedLabel}</span>
            </span>

            <div className="flex items-center gap-1.5 shrink-0">
              {isPinned && (
                <span
                  title="Fijada · Hacé clic para soltar"
                  className={`inline-flex items-center justify-center w-6 h-6 shrink-0 ${toneTheme.pinIconText}`}
                >
                  <Pin
                    size={14}
                    strokeWidth={2}
                    aria-hidden="true"
                    focusable="false"
                    className="animate-pin-pop rotate-45"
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
                  title="Quitar de esta zona"
                  aria-label={`Quitar unidad ${card.tractor_plate || card.semi_plate || 'seleccionada'} de esta zona`}
                  className={`w-7 h-7 rounded-md inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-1 ${toneTheme.undoButton}`}
                >
                  <X size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                </button>
              )}
            </div>
          </div>

          {/* Checklist read-only unificado de intervenciones de la zona (>= 1 encargado en cualquier zona) */}
          {!isFinalizado && card.asignaciones_zona && card.asignaciones_zona.length > 0 ? (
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
              hideHeader={isEstacionado && generalStatus.status === 'ESTACIONADO'}
              locationLabel={locationMeta.shortLabel}
              locationKind={
                isUnfinalizedPreasignado
                  ? 'other_zone'
                  : isEstacionado
                  ? 'parked'
                  : 'last_intervention'
              }
              zoneName={
                isEstacionado
                  ? card.estacionamiento_nombre || lastZone || ''
                  : lastZone || card.estacionamiento_nombre || ''
              }
              boxName={isEstacionado ? '' : lastBox}
              timestampMeta={timestampMeta}
              userName={interventionResponsable}
            />
          ) : (
            <>
              {/* Sin placeholders "ZONA Sin Zona" / "BOX Sin Box" ni repetir la propia zona */}
              {Boolean(lastBox && lastBox.toLowerCase() !== 'sin box') && (
                <div className="flex items-baseline gap-1 leading-tight min-w-0">
                  <span className={`text-[10.5px] font-mono font-bold uppercase shrink-0 ${toneTheme.zoneBoxPrefixText}`}>
                    BOX
                  </span>
                  <span className="text-[12.5px] font-bold font-mono truncate text-[#0F172A]">
                    {lastBox}
                  </span>
                </div>
              )}

              {isFinalizado && interventionResponsable && (
                <div className="flex items-center gap-1.5 min-w-0">
                  <CardEncargadoBadge
                    name={interventionResponsable}
                    confirmed
                    theme="light"
                    size="xs"
                  />
                </div>
              )}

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
            </>
          )}

          {extraRightSlot}
        </div>
        )}
      </div>

      {/* Estado Fijada (onClick -> 0 CLS): Cola completa de notas inline */}
      {showPinnedComments && (
        <div className="w-full mt-1.5 animate-overlay-pop" onClick={(e) => e.stopPropagation()}>
          {renderAllComments()}
        </div>
      )}

      {showNoteInput && (
        <div className="w-full pt-2" onClick={(e) => e.stopPropagation()}>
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
              disabled={isSubmitting}
              onChange={(e) => setNoteText(e.target.value)}
              onFocus={() => setIsInputFocused(true)}
              onBlur={() => setIsInputFocused(false)}
              onKeyDown={handleKeyDownNote}
              placeholder="Agregar nota..."
              aria-label={`Ingresar nota para unidad ${card.tractor_plate || card.semi_plate || 'seleccionada'}`}
              className="w-full h-8 pl-7 pr-2.5 rounded-md border border-slate-500 bg-white text-xs text-[#0F172A] placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-1 transition-colors disabled:opacity-50"
            />
          </div>
        </div>
      )}

      {showTimeline && timelineSteps && timelineSteps.length > 0 && (
        <div
          className="w-[calc(100%+1.25rem)] -mx-2.5 -mb-2.5 mt-2"
          onClick={(e) => e.stopPropagation()}
        >
          <ProcesoTimelineBar
            steps={timelineSteps}
            theme="light"
            mode="expanded"
            canReorder={Boolean(onReorderTimeline && card.circuito_id)}
            onReorder={(orderedIds) => {
              if (card.circuito_id) {
                onReorderTimeline?.(card.circuito_id, orderedIds);
              }
            }}
          />
        </div>
      )}
    </article>
  );
};

export const UnitPlaneacionCard = React.memo(UnitPlaneacionCardImpl);
