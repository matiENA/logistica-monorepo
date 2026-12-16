import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  GripVertical,
  History,
  Loader2,
  MapPin,
  MessageSquare,
  Navigation,
  Pin,
  Plus,
  QrCode,
  Send,
  User,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { UnitLicensePlate } from '../common/UnitLicensePlate';
import { UnitQrCode } from '../common/UnitQrCode';
import { ProcesoTimelineBar } from '../common/ProcesoTimelineBar';
import { CardTimestamp } from '../common/CardTimestamp';
import { CardEncargadoBadge } from '../common/CardEncargadoBadge';
import { ZoneAsignacionesChecklist } from '../common/ZoneAsignacionesChecklist';
import {
  CardInterventionBadge,
  type InterventionBadgeAccent,
} from '../common/CardInterventionBadge';
import {
  agregarNotaProceso,
  fetchProcesoNotas,
  getSavedTallerUser,
} from '../../services/planeacionApi';
import { toFriendlyErrorMessage } from '../../utils/friendlyErrorCopy';
import type {
  CircuitoTimelineStep,
  EstadoBox,
  ProcesoNota,
  SiguienteDestinoStep,
  UbicacionActualEstado,
  ZoneAsignacionItem,
} from '../../types/planeacion';
import {
  isCardEncargadoConfirmed,
  resolveCardGeneralStatus,
  resolveCardResponsable,
  resolveCardTimestampMeta,
  resolveFinalizadoBadgeAccent,
  resolveLocationMeta,
} from '../../utils/cardStatusMeta';

export type TallerColumnId = 'HOLD' | 'LLEGADA' | 'INICIO' | 'SALIDA';

export const CARD_OPERARIO_DRAG_MIME = 'application/x-taller-card-operario';

export interface TallerCardItem {
  col: TallerColumnId;
  id: string;
  circuito_id?: string;
  unidad_id: string | null;
  tractor_id: string | null;
  semi_id: string | null;
  n_ute: string;
  tractor_plate: string;
  semi_plate: string;
  tractor_n?: string | null;
  semi_n?: string | null;
  box_id: string | null;
  box_name: string;
  estado?: EstadoBox | null;
  zone_id: string;
  zone_name: string;
  orden?: number | null;
  nota_planificacion?: string | null;
  created_at?: string | null;
  llegada_at?: string | null;
  inicio_at?: string | null;
  salida_at?: string | null;
  usuarios_ids?: string[];
  usuarios_nombres: string[];
  encargado_id?: string | null;
  encargado_nombre?: string | null;
  encargado_at?: string | null;
  encargado_confirmado_at?: string | null;
  notes?: ProcesoNota[];
  notes_count?: number;
  salida_previa_at?: string | null;
  salida_origen_box?: string | null;
  salida_origen_zone?: string | null;
  salida_origen_responsable?: string | null;
  ubicacion_actual_box?: string | null;
  ubicacion_actual_zone?: string | null;
  acercandose_zone_name?: string | null;
  ubicacion_actual_at?: string | null;
  ubicacion_actual_estado?: UbicacionActualEstado | null;
  ubicacion_responsable?: string | null;
  estacionamiento_id?: string | null;
  estacionamiento_nombre?: string | null;
  estacionado_at?: string | null;
  ubicacion_interrumpida?: boolean;
  ultima_tarea?: string | null;
  ultima_tarea_usuario?: string | null;
  ultima_tarea_at?: string | null;
  en_proceso_activo?: boolean;
  liberado_circuito?: boolean;
  entregado_at?: string | null;
  entregado_por_nombre?: string | null;
  entregado_destino_zone_id?: string | null;
  entregado_destino_zone_name?: string | null;
  siguiente_destino?: SiguienteDestinoStep | null;
  entrega_en_camino?: boolean;
  entregado_desde_zone_name?: string | null;
  asignaciones_zona?: ZoneAsignacionItem[];
}

interface TallerUnitCardProps {
  item: TallerCardItem;
  timelineSteps?: CircuitoTimelineStep[];
  isBusy: boolean;
  layout?: 'vertical' | 'horizontal';
  compact?: boolean;
  isContainerHovered?: boolean;
  canManageOperarios?: boolean;
  currentUserId?: string | null;
  isHighlighted?: boolean;
  isJustLanded?: boolean;
  busyAsignacionProcesoId?: string | null;
  onCompleteAsignacion?: (procesoId: string) => void;
  onRemoveOperario?: (procesoId: string, operarioId: string, operarioNombre: string) => void;
  onDeployChange?: (id: string, isDeployed: boolean) => void;
  onNoteAdded?: (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => void;
  onUndoCard?: (item: TallerCardItem) => void;
  onDragStart: (e: React.DragEvent<HTMLElement>, item: TallerCardItem) => void;
  onDragEnd: () => void;
}

const SMOOTH_EASE = 'duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none';

type TallerHoldVisualTone = 'standard' | 'yellow' | 'freed';

interface TallerHoldToneSpec {
  zoomOutSurface: string;
  hoverSurface: string;
  expandedSurface: string;
  focusRing: string;
  dragRing: string;
  mutedText: string;
  boxIconText: string;
  tzHoverText: string;
  tzExpandedText: string;
  boxValueText: string;
  noteMetaText: string;
  inputClasses: string;
}

const TALLER_HOLD_TONE_SPEC: Record<TallerHoldVisualTone, TallerHoldToneSpec> = {
  standard: {
    zoomOutSurface:
      'bg-[#111827] border-slate-600 border-l-[3px] border-l-amber-400 hover:border-slate-400 hover:border-l-amber-400',
    hoverSurface:
      'bg-[#111827] border-slate-500 border-l-[3px] border-l-amber-400 hover:border-slate-400 hover:border-l-amber-400',
    expandedSurface:
      'bg-[#1E293B] border-amber-400/75 border-l-[3px] border-l-amber-400',
    focusRing: 'focus-visible:ring-amber-400',
    dragRing: 'ring-2 ring-amber-400/50 shadow-lg',
    mutedText: 'text-slate-300',
    boxIconText: 'text-emerald-400',
    tzHoverText: 'text-[#F8FAFC]',
    tzExpandedText: 'text-[#F8FAFC]',
    boxValueText: 'text-emerald-400',
    noteMetaText: 'text-[#F8FAFC]',
    inputClasses:
      'border-slate-500 bg-[#0B0F17] text-slate-100 placeholder:text-slate-400 focus-visible:ring-emerald-400',
  },
  yellow: {
    zoomOutSurface: 'bg-[#2A1F08] border-amber-400/60 hover:border-amber-400/80',
    hoverSurface: 'bg-[#2A1F08] border-amber-400/60 hover:border-amber-400/80',
    expandedSurface: 'bg-[#3B2A0A] border-amber-400/85',
    focusRing: 'focus-visible:ring-amber-400',
    dragRing: 'ring-2 ring-amber-400/70 shadow-lg',
    mutedText: 'text-amber-200',
    boxIconText: 'text-amber-300',
    tzHoverText: 'text-[#F8FAFC]',
    tzExpandedText: 'text-[#F8FAFC]',
    boxValueText: 'text-amber-300',
    noteMetaText: 'text-[#F8FAFC]',
    inputClasses:
      'border-amber-400/70 bg-[#0B0F17] text-slate-100 placeholder:text-slate-400 focus-visible:ring-amber-400',
  },
  freed: {
    zoomOutSurface: 'animate-taller-card-freed border-emerald-400/60 hover:border-emerald-400/80',
    hoverSurface: 'bg-[#072E24] border-emerald-400/75 hover:border-emerald-400/90',
    expandedSurface: 'bg-[#072E24] border-emerald-400/75',
    focusRing: 'focus-visible:ring-emerald-400',
    dragRing: 'ring-2 ring-emerald-400/70 shadow-lg',
    mutedText: 'text-emerald-200',
    boxIconText: 'text-emerald-300',
    tzHoverText: 'text-[#F8FAFC]',
    tzExpandedText: 'text-[#F8FAFC]',
    boxValueText: 'text-emerald-300',
    noteMetaText: 'text-[#F8FAFC]',
    inputClasses:
      'border-emerald-400/70 bg-[#0B0F17] text-slate-100 placeholder:text-slate-400 focus-visible:ring-emerald-400',
  },
};

type ZoneMatrixCardState = 'reposo' | 'hover' | 'pinned';

interface ZoneMatrixCardStateSpec {
  showAssignedBadges: boolean;
  showPreviewNote: boolean;
  showAllNotes: boolean;
  showNoteInput: boolean;
  showUndoButton: boolean;
  fetchFullNotesOnDemand: boolean;
}

const ZONE_MATRIX_CARD_STATE_SPEC: Record<ZoneMatrixCardState, ZoneMatrixCardStateSpec> = {
  reposo: {
    showAssignedBadges: false,
    showPreviewNote: false,
    showAllNotes: false,
    showNoteInput: false,
    showUndoButton: false,
    fetchFullNotesOnDemand: false,
  },
  hover: {
    showAssignedBadges: false,
    showPreviewNote: false,
    showAllNotes: false,
    showNoteInput: false,
    showUndoButton: true,
    fetchFullNotesOnDemand: false,
  },
  pinned: {
    showAssignedBadges: true,
    showPreviewNote: false,
    showAllNotes: true,
    showNoteInput: true,
    showUndoButton: true,
    fetchFullNotesOnDemand: true,
  },
};

function resolveZoneMatrixCardState(deps: {
  isPinned: boolean;
  isHovered: boolean;
}): ZoneMatrixCardState {
  if (deps.isPinned) return 'pinned';
  if (deps.isHovered) return 'hover';
  return 'reposo';
}

function formatDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const isToday = d.toDateString() === new Date().toDateString();
  if (isToday) {
    return d.toLocaleTimeString('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return d.toLocaleString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatDiffMin(startIso: string | null | undefined, endIso: string | null | undefined): number | null {
  if (!startIso || !endIso) return null;
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.round((end - start) / 60000));
}

function formatDurationMin(mins: number | null): string {
  if (mins === null || mins === undefined) return '';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${m}m`;
}

const TallerUnitCardImpl: React.FC<TallerUnitCardProps> = ({
  item,
  timelineSteps,
  isBusy,
  layout = 'vertical',
  compact = false,
  isContainerHovered = false,
  canManageOperarios = false,
  currentUserId = null,
  isHighlighted = false,
  isJustLanded = false,
  busyAsignacionProcesoId = null,
  onCompleteAsignacion,
  onRemoveOperario,
  onDeployChange,
  onNoteAdded,
  onUndoCard,
  onDragStart,
  onDragEnd,
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isCardHovered, setIsCardHovered] = useState(false);
  const [holdAnchorRect, setHoldAnchorRect] = useState<{ left: number; bottom: number } | null>(null);
  const [fetchedNotes, setFetchedNotes] = useState<ProcesoNota[] | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [draggingBadge, setDraggingBadge] = useState<{
    operarioId: string;
    isOutside: boolean;
  } | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const badgeDragCleanupRef = useRef<(() => void) | null>(null);
  const isDraggingRef = useRef(false);
  const isExpandedRef = useRef(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchedNotesRef = useRef<ProcesoNota[] | null>(null);
  const notesListRef = useRef<HTMLDivElement | null>(null);
  const onDeployChangeRef = useRef(onDeployChange);
  onDeployChangeRef.current = onDeployChange;

  const updateFetchedNotes = (next: ProcesoNota[] | null) => {
    fetchedNotesRef.current = next;
    setFetchedNotes(next);
  };

  const isZoneMatrixCard = item.col === 'INICIO';
  const isCompactStage = item.col === 'HOLD' || item.col === 'LLEGADA' || item.col === 'SALIDA';
  const localCount = item.notes?.length ?? 0;
  const totalNotesCount = Math.max(item.notes_count ?? 0, localCount);
  const effectiveNotes =
    localCount >= totalNotesCount ? item.notes ?? [] : fetchedNotes ?? item.notes ?? [];
  const latestItemNote =
    item.notes && item.notes.length > 0 ? item.notes[item.notes.length - 1] : null;
  const latestNoteSig = `${latestItemNote?.id || ''}|${latestItemNote?.edited_at || ''}|${latestItemNote?.texto || ''}|${totalNotesCount}|${localCount}`;

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current) {
        clearTimeout(leaveTimerRef.current);
      }
      if (badgeDragCleanupRef.current) {
        badgeDragCleanupRef.current();
        badgeDragCleanupRef.current = null;
      }
      if (isExpandedRef.current) {
        onDeployChangeRef.current?.(item.id, false);
      }
    };
  }, [item.id]);

  // C2 On-Demand reactivo: al desplegar o cuando cambia cualquier nota del circuito (alta, edición, borrado),
  // re-sincronizar la cola completa desde el primer comentario hasta el último.
  useEffect(() => {
    if (!isExpanded) {
      updateFetchedNotes(null);
      return;
    }
    if (totalNotesCount === 0) {
      updateFetchedNotes(null);
      return;
    }
    if (localCount >= totalNotesCount) {
      // Si el payload local ya trae todas las notas del circuito (ej. 0, 1 o recién sincronizado en memoria),
      // preservar fetchedNotesRef para evitar parpadeo y re-fetch cuando G1 Lite recorta item.notes a 1 ítem.
      return;
    }

    const cached = fetchedNotesRef.current;
    const cachedLast = cached && cached.length > 0 ? cached[cached.length - 1] : null;
    if (
      cached &&
      cached.length === totalNotesCount &&
      cachedLast?.id === latestItemNote?.id &&
      cachedLast?.edited_at === latestItemNote?.edited_at &&
      cachedLast?.texto === latestItemNote?.texto
    ) {
      return;
    }

    let cancelled = false;
    setIsLoadingNotes(true);
    fetchProcesoNotas(item.id)
      .then((all) => {
        if (!cancelled) updateFetchedNotes(all);
      })
      .catch(() => {
        // Fallback silencioso a las notas disponibles localmente
      })
      .finally(() => {
        if (!cancelled) setIsLoadingNotes(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isExpanded, item.id, latestNoteSig, totalNotesCount, localCount]);

  // Auto-scroll al último comentario al expandir o recibir nuevas notas
  const lastEffectiveNoteId =
    effectiveNotes.length > 0 ? effectiveNotes[effectiveNotes.length - 1]?.id : null;
  useEffect(() => {
    if (isExpanded && notesListRef.current) {
      notesListRef.current.scrollTop = notesListRef.current.scrollHeight;
    }
  }, [isExpanded, effectiveNotes.length, lastEffectiveNoteId]);

  const setExpandedState = (next: boolean) => {
    isExpandedRef.current = next;
    setIsExpanded(next);
    onDeployChangeRef.current?.(item.id, next);
  };

  const toggleExpand = () => {
    if (isBusy || isDraggingRef.current) return;
    setExpandedState(!isExpanded);
  };

  const trackIndividualHover = isZoneMatrixCard || layout === 'horizontal';

  const handleCardMouseEnter = () => {
    if (!trackIndividualHover) return;
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setIsCardHovered(true);
  };

  const handleCardMouseLeave = () => {
    if (!trackIndividualHover) return;
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = setTimeout(() => {
      setIsCardHovered(false);
    }, 140);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleExpand();
    }
  };

  const handleDragStartInternal = (e: React.DragEvent<HTMLElement>) => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setIsCardHovered(false);
    isDraggingRef.current = true;
    setIsDragging(true);
    onDragStart(e, item);
  };

  const handleDragEndInternal = () => {
    setIsDragging(false);
    setIsSettling(true);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => setIsSettling(false), 280);
    onDragEnd();
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 60);
  };

  // Garantiza limpieza de isDragging aunque el portal origen del dragstart se desmonte antes de dragend
  // (diferido en drop/dragend fase bubble para no limpiar el estado antes de handleTargetDrop)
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
      if (!trimmed || isSubmitting) return;

      setIsSubmitting(true);
      try {
        const user = getSavedTallerUser();
        const res = await agregarNotaProceso(item.id, {
          texto: trimmed,
          usuarioId: user?.id,
          usuario: user?.nombre_usuario,
          location: item.box_name || user?.box_name || item.zone_name || 'Box',
        });
        setNoteText('');
        toast.success('Nota registrada');
        if (res?.result?.notes) {
          if (isExpanded) updateFetchedNotes(res.result.notes);
          onNoteAdded?.({
            procesoId: item.id,
            circuitoId: res.result.circuitoId || item.circuito_id,
            notes: res.result.notes,
          });
        } else {
          onNoteAdded?.();
          if (isExpanded) {
            const updated = await fetchProcesoNotas(item.id).catch(() => null);
            if (updated) updateFetchedNotes(updated);
          }
        }
      } catch (err) {
        toast.error(toFriendlyErrorMessage(err, 'No pudimos guardar la nota. Intentá de nuevo.'));
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  const isHoldYellow = item.col === 'HOLD' && Boolean(item.en_proceso_activo);
  const isHoldFreed =
    item.col === 'HOLD' && !isHoldYellow && Boolean(item.liberado_circuito);
  const holdTone: TallerHoldVisualTone = isHoldYellow
    ? 'yellow'
    : isHoldFreed
    ? 'freed'
    : 'standard';
  const holdToneSpec = TALLER_HOLD_TONE_SPEC[holdTone];

  const latestProcessNote =
    item.notes && item.notes.length > 0 ? item.notes[item.notes.length - 1] : null;
  const isCoordNote = latestProcessNote
    ? !latestProcessNote.usuario_id ||
      latestProcessNote.location === 'Coordinación' ||
      latestProcessNote.usuario === null
    : false;
  const previewNote =
    latestProcessNote?.texto ||
    (item.col === 'HOLD' ? item.nota_planificacion : null) ||
    item.ultima_tarea ||
    item.nota_planificacion ||
    null;
  const previewLocation = latestProcessNote
    ? latestProcessNote.location ||
      (isCoordNote ? 'Coordinación' : item.salida_origen_box || item.box_name || 'Box')
    : item.nota_planificacion
    ? 'Coordinación'
    : item.salida_origen_box || item.box_name || 'Box';
  const previewAuthor = isCoordNote
    ? null
    : latestProcessNote?.usuario ||
      item.ultima_tarea_usuario ||
      (!item.nota_planificacion ? item.usuarios_nombres?.[0] : null) ||
      (item.ultima_tarea ? 'Mecánico' : null);
  const previewTimestamp = latestProcessNote?.timestamp || item.ultima_tarea_at || null;
  const salidaDurationMin =
    item.col === 'SALIDA' ? formatDiffMin(item.llegada_at, item.salida_at) : null;

  const isReservadoCol = item.col === 'LLEGADA';
  const isHoldCol = item.col === 'HOLD';
  const isFinalizadoCol = item.col === 'SALIDA';
  const siguienteDestinoName =
    item.siguiente_destino?.zone_name || item.entregado_destino_zone_name || null;
  const isEntregado = isFinalizadoCol && Boolean(item.entregado_at);
  const isEntregaEnCamino = isHoldCol && Boolean(item.entrega_en_camino);

  const originOrCurrentZone = item.ubicacion_actual_zone || item.salida_origen_zone || null;
  const originOrCurrentBox = item.ubicacion_actual_box || item.salida_origen_box || null;

  const isHoldApproaching =
    isHoldCol && !isHoldYellow && item.ubicacion_actual_estado === 'RESERVADO';
  const isHoldEstacionado =
    isHoldCol &&
    !isHoldYellow &&
    !isHoldApproaching &&
    (item.ubicacion_actual_estado === 'ESTACIONADO' || Boolean(item.estacionamiento_nombre));

  const locationMeta = resolveLocationMeta({
    isHold: isHoldCol,
    isEstacionado: isHoldEstacionado,
    isApproaching: isHoldApproaching,
    isFinalizado: isFinalizadoCol,
    isReservado: isReservadoCol || isHoldApproaching,
    isTrabajando: isZoneMatrixCard,
    enProcesoActivo: item.en_proceso_activo,
    originZone: originOrCurrentZone,
    currentZone: item.zone_name,
  });

  const generalStatus = resolveCardGeneralStatus({
    isHold: isHoldCol,
    isReservado: isReservadoCol || isHoldApproaching,
    isTrabajando: isZoneMatrixCard,
    isFinalizado: isFinalizadoCol,
    enProcesoActivo: item.en_proceso_activo,
    liberadoCircuito: isHoldFreed,
    entregaEnCamino: isEntregaEnCamino,
    entregadoDesdeZone: item.entregado_desde_zone_name,
    entregadoAt: item.entregado_at,
    siguienteDestinoZone: siguienteDestinoName,
    estadoBox: item.estado ?? null,
    originZone: originOrCurrentZone,
  });

  const displayLocationZone = isReservadoCol
    ? item.zone_name || 'Sin Zona'
    : isFinalizadoCol
    ? item.zone_name || originOrCurrentZone || 'Sin Zona'
    : originOrCurrentZone || (isHoldCol ? 'Sin Zona' : item.zone_name || 'Sin Zona');

  const displayLocationBox = isReservadoCol
    ? 'Sin Box'
    : isFinalizadoCol
    ? item.box_name || originOrCurrentBox || 'Sin Box'
    : originOrCurrentBox || (isHoldCol ? 'Sin Box' : item.box_name || 'Sin Box');

  const locationHeaderClass =
    locationMeta.mode === 'ACTIVA_OTRA_ZONA'
      ? 'text-amber-200'
      : locationMeta.mode === 'ACTUAL_LOCAL'
      ? isReservadoCol
        ? 'text-blue-300'
        : 'text-emerald-300'
      : isHoldFreed
      ? 'text-emerald-300'
      : 'text-slate-300';

  const statusDotDarkClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'bg-blue-400'
      : isEntregaEnCamino || isEntregado
      ? 'bg-sky-400'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA' ||
        generalStatus.status === 'TRABAJANDO_AFUERA' ||
        (isFinalizadoCol && Boolean(siguienteDestinoName))
      ? 'bg-amber-400'
      : generalStatus.status === 'PREASIGNADO_LIBRE' ||
        generalStatus.status === 'TRABAJANDO_ADENTRO' ||
        isFinalizadoCol
      ? 'bg-emerald-400'
      : 'bg-zinc-400';

  const statusCompactDarkTextClass =
    generalStatus.status === 'RESERVADO_EN_ZONA'
      ? 'text-blue-300'
      : isEntregaEnCamino || isEntregado
      ? 'text-sky-200'
      : generalStatus.status === 'PREASIGNADO_OTRA_ZONA' ||
        (isFinalizadoCol && Boolean(siguienteDestinoName))
      ? 'text-amber-200'
      : generalStatus.status === 'PREASIGNADO_LIBRE'
      ? 'text-emerald-200'
      : isFinalizadoCol
      ? 'text-emerald-300'
      : 'text-zinc-400';

  const renderLocationIcon = (size = 14) => {
    if (locationMeta.mode === 'ACTIVA_OTRA_ZONA') {
      return (
        <Navigation
          size={size}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
          className="text-amber-300 shrink-0"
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
          className={isReservadoCol ? 'text-blue-300 shrink-0' : 'text-emerald-400 shrink-0'}
        />
      );
    }
    return (
      <History
        size={size}
        strokeWidth={2}
        aria-hidden="true"
        focusable="false"
        className={isHoldFreed ? 'text-emerald-300 shrink-0' : 'text-slate-300 shrink-0'}
      />
    );
  };

  const timestampMeta = resolveCardTimestampMeta({
    isHold: isHoldCol,
    isReservado: isReservadoCol,
    isTrabajando: isZoneMatrixCard,
    isFinalizado: isFinalizadoCol,
    isInterrumpido: Boolean(item.ubicacion_interrumpida),
    enProcesoActivo: item.en_proceso_activo,
    liberadoCircuito: isHoldFreed,
    inicioAt: item.inicio_at,
    llegadaAt: item.llegada_at,
    salidaAt: item.salida_at,
    salidaPreviaAt: item.salida_previa_at,
    ubicacionActualAt: item.ubicacion_actual_at,
    ubicacionActualEstado: item.ubicacion_actual_estado,
    createdAt: item.created_at,
  });

  const hasHoldInterventionBadge =
    isHoldCol &&
    (isHoldApproaching ||
      isHoldYellow ||
      isHoldEstacionado ||
      Boolean(originOrCurrentZone || item.salida_previa_at));
  const holdInterventionAccent: InterventionBadgeAccent = isHoldApproaching
    ? 'sky'
    : isHoldYellow
    ? 'amber'
    : isHoldEstacionado || isEntregaEnCamino
    ? 'sky'
    : item.ubicacion_interrumpida
    ? 'danger'
    : isHoldFreed
    ? 'emerald'
    : 'neutral';

  const hasReservadoPriorIntervention =
    isReservadoCol &&
    Boolean(
      originOrCurrentZone &&
        originOrCurrentZone.toLowerCase() !== (item.zone_name || '').toLowerCase()
    );
  const reservadoPriorTimestampMeta = hasReservadoPriorIntervention
    ? resolveCardTimestampMeta({
        isHold: true,
        isReservado: false,
        isTrabajando: false,
        isFinalizado: false,
        enProcesoActivo: false,
        liberadoCircuito: true,
        salidaPreviaAt: item.salida_previa_at,
      })
    : null;

  const encargadoConfirmed = isCardEncargadoConfirmed({
    isHold: isHoldCol,
    encargadoConfirmadoAt: item.encargado_confirmado_at,
  });
  const finalizadoResponsable = resolveCardResponsable({
    encargadoNombre: item.encargado_nombre,
    usuariosNombres: item.usuarios_nombres,
    ubicacionResponsable: item.ubicacion_responsable,
  });
  const finalizadoBadgeAccent = resolveFinalizadoBadgeAccent({
    isEntregado,
  });

  const showBoxBadge =
    !compact && item.col !== 'INICIO' && !isFinalizadoCol && Boolean(item.box_name);
  const hasMergedAsignaciones = Boolean(
    item.asignaciones_zona && item.asignaciones_zona.length > 0
  );
  const hasOwnOpenTask = Boolean(
    currentUserId &&
      item.asignaciones_zona?.some(
        (a) => a.encargado_id === currentUserId && a.estado !== 'TERMINADO' && !a.termino_at
      )
  );
  const showChecklistInAssignedBadges =
    hasMergedAsignaciones && (item.col === 'INICIO' || item.col === 'SALIDA');
  const hasEncargadoBadge = Boolean(
    item.encargado_nombre || item.encargado_id || item.encargado_at
  );
  const showEncargadoInAssignedBadges =
    hasEncargadoBadge && layout !== 'horizontal' && !isReservadoCol && !isFinalizadoCol;
  const showOperariosInAssignedBadges =
    item.usuarios_nombres.length > 0 &&
    (!isFinalizadoCol || Boolean(item.encargado_nombre?.trim()));
  const hasAssignedBadges =
    showBoxBadge ||
    showOperariosInAssignedBadges ||
    showEncargadoInAssignedBadges ||
    showChecklistInAssignedBadges;
  const canUndo = Boolean(onUndoCard) && item.col !== 'SALIDA' && !item.salida_at && !isBusy;

  const renderUndoButton = () => (
    <button
      type="button"
      draggable={false}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        onUndoCard?.(item);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      title="Deshacer movimiento"
      aria-label={`Deshacer movimiento de unidad ${item.tractor_plate || item.semi_plate || 'seleccionada'}`}
      className={`w-8 h-8 rounded-md inline-flex items-center justify-center shrink-0 ${
        holdTone === 'standard' ? 'text-slate-300' : 'text-slate-100'
      } hover:text-red-200 hover:bg-red-500/20 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#111827]`}
    >
      <X size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
    </button>
  );

  const renderPlates = (stacked = false, plateSize: 'xs' | 'sm' = 'sm') => (
    <div
      className={
        stacked
          ? 'flex flex-col gap-1.5 shrink-0'
          : 'flex flex-wrap items-end gap-1.5 min-w-0'
      }
    >
      {(item.tractor_plate || !item.semi_plate) && item.tractor_plate && (
        <UnitLicensePlate
          plate={item.tractor_plate}
          label="Tractor"
          size={plateSize}
          numberValue={item.tractor_n}
        />
      )}
      {item.semi_plate && (
        <UnitLicensePlate
          plate={item.semi_plate}
          label="Semi"
          size={plateSize}
          numberValue={item.semi_n}
        />
      )}
      {!item.tractor_plate && !item.semi_plate && (
        <span className="font-mono text-xs font-bold text-zinc-100">
          UTE {item.n_ute || 'S/N'}
        </span>
      )}
    </div>
  );

  const isPointOutsideCard = (rect: DOMRect | null, x: number, y: number): boolean => {
    if (!rect) return false;
    if (x === 0 && y === 0) return false;
    return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
  };

  const handleBadgeDragStart = (
    e: React.DragEvent<HTMLSpanElement>,
    operarioId: string,
    operarioNombre: string
  ) => {
    e.stopPropagation();
    if (!canManageOperarios || !onRemoveOperario || item.col !== 'INICIO' || isBusy) {
      e.preventDefault();
      return;
    }

    if (badgeDragCleanupRef.current) {
      badgeDragCleanupRef.current();
      badgeDragCleanupRef.current = null;
    }

    const initialRect = cardRef.current?.getBoundingClientRect() ?? null;
    let cancelled = false;
    let handled = false;
    let lastOutside = false;

    e.dataTransfer.setData(
      CARD_OPERARIO_DRAG_MIME,
      JSON.stringify({ procesoId: item.id, operarioId, operarioNombre })
    );
    e.dataTransfer.setData('text/plain', operarioNombre);
    e.dataTransfer.effectAllowed = 'move';
    setDraggingBadge({ operarioId, isOutside: false });

    const cleanup = () => {
      window.removeEventListener('dragover', onWindowDragOver, true);
      window.removeEventListener('drop', onWindowDrop, true);
      window.removeEventListener('keydown', onWindowKeyDown, true);
      badgeDragCleanupRef.current = null;
      setDraggingBadge(null);
    };

    const onWindowDragOver = (ev: DragEvent) => {
      const currentRect = cardRef.current?.getBoundingClientRect() ?? initialRect;
      const outside = isPointOutsideCard(currentRect, ev.clientX, ev.clientY);
      if (outside) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      }
      if (outside !== lastOutside) {
        lastOutside = outside;
        setDraggingBadge({ operarioId, isOutside: outside });
      }
    };

    const onWindowKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        cancelled = true;
        cleanup();
      }
    };

    const onWindowDrop = (ev: DragEvent) => {
      const currentRect = cardRef.current?.getBoundingClientRect() ?? initialRect;
      const outside =
        ev.clientX === 0 && ev.clientY === 0
          ? lastOutside
          : isPointOutsideCard(currentRect, ev.clientX, ev.clientY);
      ev.preventDefault();
      ev.stopPropagation();
      if (outside && !cancelled && !handled) {
        handled = true;
        cleanup();
        onRemoveOperario(item.id, operarioId, operarioNombre);
      } else {
        cleanup();
      }
    };

    window.addEventListener('dragover', onWindowDragOver, true);
    window.addEventListener('drop', onWindowDrop, true);
    window.addEventListener('keydown', onWindowKeyDown, true);

    badgeDragCleanupRef.current = () => {
      cleanup();
    };
  };

  const renderAssignedBadges = (className = '', isChecklistInteractive = true) => {
    if (!hasAssignedBadges) return null;

    const canDragBadges = Boolean(canManageOperarios && onRemoveOperario && item.col === 'INICIO' && !isBusy);

    return (
      <div
        className={`${className} flex items-center gap-1.5 flex-wrap w-full min-w-0`}
        onClick={(e) => e.stopPropagation()}
      >
        {showBoxBadge && (
          <span className="inline-flex items-center shrink-0 whitespace-nowrap text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded bg-slate-800 border border-slate-500 text-slate-100">
            {item.box_name}
          </span>
        )}
        {showOperariosInAssignedBadges &&
          item.usuarios_nombres.map((uname, idx) => {
            const operarioId = item.usuarios_ids?.[idx] || null;
            const isBadgeDraggable = canDragBadges && Boolean(operarioId);
            const isThisDragging = draggingBadge?.operarioId === operarioId;
            const isOutside = isThisDragging && draggingBadge?.isOutside;

            return (
              <span
                key={`${operarioId || uname}-${idx}`}
                data-drag-card="true"
                draggable={isBadgeDraggable}
                title={
                  isBadgeDraggable
                    ? 'Arrastrá fuera de la tarjeta para quitarlo de esta unidad'
                    : uname
                }
                onDragStart={
                  isBadgeDraggable && operarioId
                    ? (e) => handleBadgeDragStart(e, operarioId, uname)
                    : undefined
                }
                onDragEnd={(e) => {
                  e.stopPropagation();
                  if (badgeDragCleanupRef.current) {
                    badgeDragCleanupRef.current();
                    badgeDragCleanupRef.current = null;
                  }
                }}
                className={`inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap max-w-full text-xs font-medium px-2 py-0.5 rounded border transition-[background-color,border-color,color,transform,opacity] duration-200 ease-[cubic-bezier(0.22,1.28,0.36,1)] ${
                  isOutside
                    ? 'bg-red-500/20 border-red-400/75 text-red-200 opacity-75 scale-95'
                    : isThisDragging
                    ? 'bg-[#141A26] border-sky-400/70 text-slate-200 opacity-50 scale-95'
                    : isBadgeDraggable
                    ? 'bg-[#141A26] border-slate-500 hover:border-amber-400/75 hover:bg-[#1A2232] hover:-translate-y-px text-slate-100 cursor-grab active:cursor-grabbing active:scale-95'
                    : 'bg-[#141A26] border-slate-500 text-slate-100'
                }`}
              >
                <User
                  size={14}
                  strokeWidth={2}
                  aria-hidden="true"
                  focusable="false"
                  className={`${isOutside ? 'text-red-300' : 'text-[#10B981]'} shrink-0 pointer-events-none`}
                />
                <span className="truncate pointer-events-none">{uname}</span>
              </span>
            );
          })}
        {showChecklistInAssignedBadges ? (
          <div className="w-full min-w-0">
            <ZoneAsignacionesChecklist
              asignaciones={item.asignaciones_zona!}
              currentUserId={currentUserId}
              interactive={isChecklistInteractive && Boolean(onCompleteAsignacion)}
              isZoneActive={item.col === 'LLEGADA' || item.col === 'INICIO'}
              busyProcesoId={busyAsignacionProcesoId}
              theme="dark"
              compact
              showHeader={false}
              onCompleteOwn={onCompleteAsignacion}
            />
          </div>
        ) : (
          !hasMergedAsignaciones &&
          showEncargadoInAssignedBadges && (
            <CardEncargadoBadge
              name={item.encargado_nombre || 'Encargado'}
              confirmed={encargadoConfirmed}
              theme="dark"
              size="xs"
              className="shrink-0"
            />
          )
        )}
      </div>
    );
  };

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
          <span className="text-[11px] font-bold text-[#F59E0B] tracking-wide shrink-0">
            {opts.loc}
          </span>
          {opts.author && (
            <span className="inline-flex items-center gap-1 font-roboto text-[11.5px] font-semibold text-slate-200 truncate">
              <User
                size={14}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className={`${holdToneSpec.noteMetaText} shrink-0`}
              />
              <span className="truncate">{opts.author}</span>
            </span>
          )}
        </div>
        {opts.timestamp && (
          <CardTimestamp
            iso={opts.timestamp}
            theme="dark"
            size="xs"
            className={holdToneSpec.noteMetaText}
          />
        )}
      </div>
      <p
        className={`font-notes text-[12.5px] font-medium text-slate-100 text-left [overflow-wrap:anywhere] ${
          opts.isPreview ? 'leading-snug line-clamp-2' : 'leading-relaxed whitespace-pre-wrap'
        }`}
      >
        {opts.text}
      </p>
    </div>
  );

  const renderPreviewComment = (indentClass = '') => {
    if (!previewNote) return null;
    return (
      <div className={`${indentClass} w-full`}>
        {renderCommentItem({
          key: `preview-${latestProcessNote?.id || 'latest'}`,
          loc: previewLocation,
          author: previewAuthor,
          timestamp: previewTimestamp,
          text: previewNote,
          isPreview: true,
        })}
      </div>
    );
  };

  const renderAllComments = (maxHeightClass = 'max-h-[160px]') => {
    if (isLoadingNotes && effectiveNotes.length <= 1) {
      return (
        <div className="flex items-center gap-1.5 pt-1.5 pb-1 border-t border-slate-700 w-full text-xs text-slate-300">
          <Loader2
            size={14}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className="animate-spin text-amber-400 shrink-0"
          />
          <span>Cargando comentarios...</span>
        </div>
      );
    }

    if (effectiveNotes.length === 0) {
      return (
        <p className={`text-xs ${holdToneSpec.noteMetaText} italic pt-1.5 pb-1 border-t border-slate-700 w-full`}>
          Sin comentarios registrados
        </p>
      );
    }

    return (
      <div
        ref={notesListRef}
        className={`${maxHeightClass} overflow-y-auto space-y-2 no-scrollbar pt-1.5 border-t border-slate-700 w-full`}
      >
        {effectiveNotes.map((note, idx) => {
          const isCoord =
            !note.usuario_id || note.location === 'Coordinación' || note.usuario === null;
          const noteLoc =
            note.location ||
            (isCoord ? 'Coordinación' : item.salida_origen_box || item.box_name || 'Box');
          const noteAuthor = isCoord
            ? null
            : note.usuario || item.usuarios_nombres?.[0] || 'Mecánico';
          return renderCommentItem({
            key: note.id || String(idx),
            loc: noteLoc,
            author: noteAuthor,
            timestamp: note.timestamp,
            text: note.texto,
          });
        })}
      </div>
    );
  };

  // ============================================================================
  // LAYOUT HORIZONTAL (PENDIENTE / HOLD) — Contenedor persistente con transición fluida
  // ============================================================================
  if (layout === 'horizontal') {
    const isHorizontalHovered = isContainerHovered || isCardHovered;
    const isZoomedOut = !isHorizontalHovered && !isExpanded;
    const hasCompactStatusBadge = Boolean(generalStatus.compactLabel?.trim());
    const showHoverPane = isHorizontalHovered && !isExpanded;
    const holdSurfaceClass = isExpanded
      ? holdToneSpec.expandedSurface
      : isHorizontalHovered
      ? holdToneSpec.hoverSurface
      : holdToneSpec.zoomOutSurface;

    const openHoldOverlay = () => {
      if (cardRef.current) {
        const r = cardRef.current.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          setHoldAnchorRect({ left: r.left, bottom: r.bottom });
        }
      }
      handleCardMouseEnter();
    };

    const isHoldOverlayOpen =
      (isHorizontalHovered || isExpanded) && Boolean(holdAnchorRect) && !isDragging;
    const holdOverlayLeft = holdAnchorRect
      ? Math.min(
          Math.max(8, holdAnchorRect.left),
          Math.max(8, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 348)
        )
      : 8;
    const holdOverlayBottom = holdAnchorRect
      ? Math.max(8, (typeof window !== 'undefined' ? window.innerHeight : 800) - holdAnchorRect.bottom)
      : 8;

    return (
      <>
      <article
        ref={cardRef}
        data-drag-card="true"
        data-card-id={item.id}
        data-card-tone={holdTone}
        tabIndex={0}
        aria-label={`Pendiente ${item.tractor_plate || ''} ${item.semi_plate || ''}${
          isHoldYellow
            ? ' · Ocupada en otra zona'
            : isHoldFreed
            ? ' · Unidad libre tras finalizar'
            : ''
        }. ${isExpanded ? 'Tarjeta fijada' : 'Hacé clic para fijar y ver detalles'}`}
        draggable={!isBusy}
        onClick={() => {
          openHoldOverlay();
          toggleExpand();
        }}
        onKeyDown={handleKeyDown}
        onMouseEnter={openHoldOverlay}
        onMouseLeave={handleCardMouseLeave}
        onDragStart={(e) => {
          setIsCardHovered(false);
          handleDragStartInternal(e);
        }}
        onDragEnd={handleDragEndInternal}
        className={`shrink-0 border rounded-lg p-2.5 flex flex-col justify-between overflow-hidden transition-[border-color,background-color,box-shadow,transform,opacity] duration-150 select-none outline-none focus-visible:ring-2 ${holdToneSpec.focusRing} focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F] w-[158px] ${holdToneSpec.zoomOutSurface} ${
          isHoldOverlayOpen ? 'opacity-0 pointer-events-none' : ''
        } ${
          isDragging
            ? `opacity-45 scale-[0.97] ${holdToneSpec.dragRing}`
            : isSettling
            ? 'animate-card-settle'
            : 'hover:-translate-y-[1px] hover:shadow-md'
        } ${
          isJustLanded
            ? 'animate-card-land-bounce ring-2 ring-amber-400/60 shadow-lg'
            : ''
        } ${
          isHighlighted
            ? 'animate-focus-beacon ring-2 ring-[#10B981] border-[#10B981]'
            : ''
        } ${isBusy ? 'opacity-60 cursor-wait' : 'cursor-pointer'}`}
      >
        <div className="flex flex-col w-full min-h-0">
          {(hasCompactStatusBadge || totalNotesCount > 0) && (
            <div className="mb-1.5 shrink-0">
              <div className="flex items-center justify-between gap-1.5 w-full leading-none">
                {hasCompactStatusBadge ? (
                  <span className="inline-flex items-center gap-1 min-w-0">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotDarkClass}`} aria-hidden="true" />
                    <span
                      className={`text-[11px] font-mono font-bold uppercase tracking-wide truncate ${statusCompactDarkTextClass}`}
                    >
                      {generalStatus.compactLabel}
                    </span>
                  </span>
                ) : (
                  <span />
                )}
                {totalNotesCount > 0 && (
                  <span
                    title={`${totalNotesCount} ${totalNotesCount === 1 ? 'nota' : 'notas'}`}
                    className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-slate-300 shrink-0"
                  >
                    <MessageSquare
                      size={14}
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                      className="text-slate-300 shrink-0"
                    />
                    <span>{totalNotesCount}</span>
                  </span>
                )}
              </div>
            </div>
          )}
          <div className="flex min-w-0 w-full shrink-0 items-start justify-start">
            <div className="flex items-center gap-1.5 shrink-0">
              <GripVertical
                size={14}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className={`${holdTone === 'standard' ? 'text-slate-400' : 'text-slate-200'} shrink-0 cursor-grab active:cursor-grabbing`}
              />
              {renderPlates(true, 'sm')}
            </div>
          </div>
        </div>
      </article>

      {isHoldOverlayOpen && typeof document !== 'undefined' && createPortal(
      <article
        data-drag-card="true"
        data-card-id={item.id}
        data-card-tone={holdTone}
        draggable={!isBusy}
        style={{ position: 'fixed', left: `${holdOverlayLeft}px`, bottom: `${holdOverlayBottom}px`, zIndex: 40 }}
        onClick={toggleExpand}
        onKeyDown={handleKeyDown}
        onMouseEnter={openHoldOverlay}
        onMouseLeave={handleCardMouseLeave}
        onDragStart={(e) => {
          setIsCardHovered(false);
          handleDragStartInternal(e);
        }}
        onDragEnd={handleDragEndInternal}
        className={`border rounded-lg p-2.5 flex flex-col justify-between overflow-hidden shadow-2xl animate-overlay-pop-up select-none outline-none cursor-pointer ${
          isExpanded ? 'w-[336px]' : 'w-[320px]'
        } ${holdSurfaceClass}`}
      >
        <div className="flex flex-col w-full min-h-0">
          {/* Header: Grip + Patentes a la izquierda | Columna 3 filas a la derecha */}
          <div className="flex min-w-0 w-full shrink-0 items-start justify-start gap-2">
            <div className="flex items-center gap-1.5 shrink-0">
              <GripVertical
                size={14}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className={`${holdTone === 'standard' ? 'text-slate-400' : 'text-slate-200'} shrink-0 cursor-grab active:cursor-grabbing`}
              />
              {renderPlates(true, 'sm')}
            </div>

            <div className="flex flex-col justify-between min-w-0 gap-1 overflow-hidden flex-1 py-0.5 border-l border-slate-700 pl-2">
              {/* Fila 1: Ubicación (izq) + Badge Estado + Pin/X (der) */}
              <div className="flex items-center justify-between gap-1 w-full min-w-0">
                {hasHoldInterventionBadge ? (
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-500 bg-slate-800/80 text-[11px] font-mono font-bold uppercase tracking-wide max-w-[144px] truncate ${statusCompactDarkTextClass}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotDarkClass}`} aria-hidden="true" />
                    <span className="truncate">{generalStatus.expandedLabel}</span>
                  </span>
                ) : (
                  <span className={`text-[11px] font-mono font-bold uppercase tracking-wide ${locationHeaderClass} flex items-center gap-1 min-w-0`}>
                    {renderLocationIcon(14)}
                    <span className="truncate">{locationMeta.shortLabel}</span>
                  </span>
                )}
                <div className="flex items-center gap-1 shrink-0">
                  {!hasHoldInterventionBadge && (
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-500 bg-slate-800/80 text-[11px] font-mono font-bold uppercase tracking-wide max-w-[112px] truncate ${statusCompactDarkTextClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotDarkClass}`} aria-hidden="true" />
                      <span className="truncate">{generalStatus.expandedLabel}</span>
                    </span>
                  )}
                  {isExpanded && (
                    <span
                      title="Fijada · Hacé clic para soltar"
                      className="inline-flex items-center justify-center w-5 h-5 text-slate-200 shrink-0"
                    >
                      <Pin size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="animate-pin-pop rotate-45" />
                    </span>
                  )}
                  {canUndo && !isZoomedOut && renderUndoButton()}
                </div>
              </div>

              {/* Checklist unificado de intervenciones de la zona (>= 1 encargado) */}
              {hasMergedAsignaciones ? (
                <ZoneAsignacionesChecklist
                  asignaciones={item.asignaciones_zona!}
                  currentUserId={currentUserId}
                  interactive={!isZoomedOut && Boolean(onCompleteAsignacion)}
                  isZoneActive={false}
                  busyProcesoId={busyAsignacionProcesoId}
                  theme="dark"
                  compact
                  showHeader={false}
                  onCompleteOwn={onCompleteAsignacion}
                />
              ) : (
                hasEncargadoBadge && (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CardEncargadoBadge
                      name={item.encargado_nombre || 'Encargado'}
                      confirmed={encargadoConfirmed}
                      theme="dark"
                      size="xs"
                    />
                  </div>
                )
              )}

              {hasHoldInterventionBadge ? (
                <CardInterventionBadge
                  theme="dark"
                  accent={holdInterventionAccent}
                  locationLabel={locationMeta.shortLabel}
                  locationKind={
                    isHoldApproaching
                      ? 'approaching'
                      : isHoldYellow
                      ? 'other_zone'
                      : isHoldEstacionado
                      ? 'parked'
                      : 'last_intervention'
                  }
                  zoneName={
                    isHoldApproaching
                      ? item.acercandose_zone_name || originOrCurrentZone || item.zone_name || 'Sin Zona'
                      : displayLocationZone
                  }
                  boxName={isHoldApproaching || isHoldEstacionado ? '' : displayLocationBox}
                  timestampMeta={timestampMeta}
                  userName={item.ubicacion_responsable}
                />
              ) : (
                <>
                  {/* Fila 2: ZONA + BOX en dos bloques flex */}
                  <div className="flex items-baseline gap-2 text-xs leading-tight w-full min-w-0">
                    <span className="inline-flex items-baseline gap-1 min-w-0">
                      <span className={`text-[11px] font-mono font-bold ${holdToneSpec.mutedText} uppercase shrink-0`}>ZONA</span>
                      <span className="font-extrabold text-white truncate" title={displayLocationZone}>{displayLocationZone}</span>
                    </span>
                    <span className="inline-flex items-baseline gap-1 shrink-0">
                      <span className={`text-[11px] font-mono font-bold ${holdToneSpec.mutedText} uppercase shrink-0`}>BOX</span>
                      <span className={`font-extrabold ${holdToneSpec.boxValueText} font-mono truncate`} title={displayLocationBox}>{displayLocationBox}</span>
                    </span>
                  </div>

                  {/* Fila 3: Título de hora según estado + hora y fecha (WCAG 2.2 AA) */}
                  <div className="flex items-baseline min-w-0">
                    <CardTimestamp
                      iso={timestampMeta.iso}
                      theme="dark"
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

          {/* Panel Hover inferior: Último comentario a ancho completo */}
          <div
            aria-hidden={!showHoverPane}
            className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
              showHoverPane && previewNote
                ? 'grid-rows-[1fr] opacity-100 mt-1.5'
                : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
            }`}
          >
            <div className="overflow-hidden min-h-0">
              {renderPreviewComment('pt-1.5 border-t border-slate-700')}
            </div>
          </div>

          {/* Panel Deployed: En tránsito + Badges + Todos los comentarios a ancho completo */}
          <div
            aria-hidden={!isExpanded}
            className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} min-h-0 ${
              isExpanded
                ? 'grid-rows-[1fr] opacity-100 mt-1.5'
                : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
            }`}
          >
            <div className="overflow-hidden min-h-0 flex flex-col gap-1.5">
              {isEntregaEnCamino && (
                <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-sky-500/15 border border-sky-400/55 text-xs font-medium text-sky-200 shrink-0">
                  <Send size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                  <span className="truncate">
                    Entregado desde {item.entregado_desde_zone_name || 'zona previa'}
                    {item.entregado_at ? ` · ${formatDateTimeShort(item.entregado_at)}` : ''}
                    {item.entregado_por_nombre ? ` (${item.entregado_por_nombre})` : ''}
                  </span>
                </div>
              )}

              {renderAssignedBadges('shrink-0', isExpanded)}

              <div className="min-h-0 overflow-hidden" onClick={(e) => e.stopPropagation()}>
                {renderAllComments('max-h-[120px]')}
              </div>
            </div>
          </div>
        </div>

        {/* Footer Deployed (input + Nota... a ancho completo) */}
        <div
          aria-hidden={!isExpanded}
          className={`grid transition-[grid-template-rows,opacity,padding] ${SMOOTH_EASE} shrink-0 ${
            isExpanded
              ? 'grid-rows-[1fr] opacity-100 pt-2'
              : 'grid-rows-[0fr] opacity-0 pt-0 pointer-events-none'
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="overflow-hidden min-h-0">
            <div className="relative flex items-center">
              <Plus
                size={14}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className="pointer-events-none absolute left-2.5 text-slate-400 shrink-0"
              />
              <input
                type="text"
                tabIndex={isExpanded ? 0 : -1}
                draggable={false}
                onDragStart={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                value={noteText}
                disabled={isSubmitting}
                onChange={(e) => setNoteText(e.target.value)}
                onKeyDown={handleKeyDownNote}
                placeholder="Nota..."
                aria-label={`Ingresar nota para unidad ${item.tractor_plate || item.semi_plate || 'seleccionada'}`}
                className={`w-full h-8 pl-7 pr-2.5 rounded-md border ${holdToneSpec.inputClasses} text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-[#111827] transition-colors disabled:opacity-50`}
              />
            </div>
          </div>
        </div>

        {/* Estado Hover / Expandido: Timeline de procesos (tied bottom, solo lectura en Taller) */}
        {timelineSteps && timelineSteps.length > 0 && (
          <div
            className="w-[calc(100%+1.25rem)] -mx-2.5 -mb-2.5 mt-1.5 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <ProcesoTimelineBar
              steps={timelineSteps}
              theme="dark"
              mode={isExpanded ? 'expanded' : 'compact'}
              canReorder={false}
            />
          </div>
        )}
      </article>,
      document.body
      )}
      </>
    );
  }

  // ============================================================================
  // LAYOUT VERTICAL (RESERVADO, TERMINADO e INICIO / MAPA DE ZONA)
  // Contenedor persistente + acordeón CSS (0fr -> 1fr) para transiciones fluidas
  // ============================================================================
  const isZoomedOut = isCompactStage && !isContainerHovered && !isExpanded;
  const zoneCardState = resolveZoneMatrixCardState({
    isPinned: isExpanded,
    isHovered: isCardHovered,
  });
  const zoneStateSpec = ZONE_MATRIX_CARD_STATE_SPEC[zoneCardState];
  const isZoneReposo = isZoneMatrixCard && zoneCardState === 'reposo';
  const showCompactTopIndicator = isZoomedOut || isZoneReposo;
  const showSideExtraBlock = !compact && !isZoomedOut;
  const showBadgesBlock =
    hasAssignedBadges &&
    (isZoneMatrixCard
      ? zoneStateSpec.showAssignedBadges
      : isExpanded ||
        (isFinalizadoCol && showChecklistInAssignedBadges && !isZoomedOut));
  const showZoneHoverPreview =
    isZoneMatrixCard && zoneStateSpec.showPreviewNote && Boolean(previewNote);
  const showSideHoverSummary = !isZoneMatrixCard && !isZoomedOut && !isExpanded;
  const showVerticalUndo =
    canUndo &&
    (isZoneMatrixCard
      ? zoneStateSpec.showUndoButton
      : item.col === 'LLEGADA' && !isZoomedOut);

  const reposeResponsable =
    item.usuarios_nombres.length > 0
      ? item.usuarios_nombres.join(', ')
      : item.encargado_nombre?.trim() ||
        item.asignaciones_zona?.[0]?.encargado_nombre?.trim() ||
        null;

  const isZoneAfuera = item.estado === 'afuera';

  const zoneTaskSummary = (() => {
    if (!isZoneMatrixCard || !hasMergedAsignaciones || !item.asignaciones_zona) return null;
    const total = item.asignaciones_zona.length;
    const done = item.asignaciones_zona.filter(
      (a) => a.estado === 'TERMINADO' || Boolean(a.termino_at)
    ).length;
    const label = hasOwnOpenTask
      ? total > 1
        ? `TAREA PEND. · ${done}/${total}`
        : 'TAREA PEND.'
      : `TAREAS · ${done}/${total}`;
    return {
      label,
      dotClass: hasOwnOpenTask
        ? 'bg-amber-400'
        : done === total
        ? 'bg-emerald-400'
        : 'bg-slate-400',
      textClass: hasOwnOpenTask
        ? 'text-amber-200'
        : done === total
        ? 'text-emerald-300'
        : 'text-slate-300',
    };
  })();

  const verticalCardAriaLabel = [
    item.tractor_plate || item.semi_plate || `UTE ${item.n_ute || 'S/N'}`,
    item.tractor_plate && item.semi_plate ? item.semi_plate : null,
    isZoneMatrixCard
      ? `${item.box_name || 'Box'} ${isZoneAfuera ? 'Afuera' : 'Adentro'}`
      : isFinalizadoCol
      ? 'Terminado'
      : 'En zona',
    isExpanded ? 'Tarjeta fijada' : 'Hacé clic para fijar y ver detalles',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <article
      ref={cardRef}
      data-drag-card="true"
      data-card-id={item.id}
      data-card-state={isZoneMatrixCard ? zoneCardState : undefined}
      tabIndex={0}
      aria-label={verticalCardAriaLabel}
      draggable={!isBusy}
      onClick={toggleExpand}
      onKeyDown={handleKeyDown}
      onMouseEnter={isZoneMatrixCard ? handleCardMouseEnter : undefined}
      onMouseLeave={isZoneMatrixCard ? handleCardMouseLeave : undefined}
      onDragStart={handleDragStartInternal}
      onDragEnd={handleDragEndInternal}
      className={`border rounded-lg overflow-hidden transition-[border-color,background-color,box-shadow,transform,opacity] ${SMOOTH_EASE} select-none outline-none focus-visible:ring-2 focus-visible:ring-[#10B981] focus-visible:ring-offset-2 focus-visible:ring-offset-[#070A0F] ${
        isZoneMatrixCard ? 'w-full max-w-[320px] mx-auto p-2.5' : 'w-full px-2 py-2'
      } ${
        isExpanded
          ? 'bg-[#1E293B] border-slate-400'
          : 'bg-[#111827] border-slate-600 hover:border-slate-400'
      } ${
        isDragging
          ? 'opacity-45 scale-[0.97] ring-2 ring-emerald-500/50 shadow-lg'
          : isSettling
          ? 'animate-card-settle'
          : isExpanded
          ? ''
          : 'hover:shadow-md'
      } ${
        isJustLanded
          ? 'animate-card-land-bounce ring-2 ring-emerald-400/60 shadow-lg'
          : ''
      } ${
        isHighlighted
          ? 'animate-focus-beacon ring-2 ring-[#10B981] border-[#10B981]'
          : ''
      } ${isBusy ? 'opacity-60 cursor-wait' : 'cursor-pointer'}`}
    >
      {/* Micro-indicador compacto en Estado 1 (RESERVADO / TERMINADO / BOX con tareas) */}
      {(isZoneMatrixCard
        ? Boolean(zoneTaskSummary)
        : isFinalizadoCol || Boolean(generalStatus.compactLabel?.trim()) || totalNotesCount > 0) && (
        <div
          aria-hidden={!showCompactTopIndicator}
          className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
            showCompactTopIndicator
              ? 'grid-rows-[1fr] opacity-100 mb-1.5'
              : 'grid-rows-[0fr] opacity-0 mb-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden min-h-0">
            {isZoneMatrixCard && zoneTaskSummary ? (
              <div className="flex items-center justify-start gap-1.5 w-full leading-none">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${zoneTaskSummary.dotClass}`} aria-hidden="true" />
                <span
                  className={`text-[11px] font-mono font-bold uppercase tracking-wide truncate ${zoneTaskSummary.textClass}`}
                >
                  {zoneTaskSummary.label}
                </span>
              </div>
            ) : isFinalizadoCol ? (
              <div className="flex items-center justify-between gap-1.5 w-full leading-none">
                <span
                  title={
                    siguienteDestinoName
                      ? isEntregado
                        ? `Entregado a ${siguienteDestinoName}`
                        : `Siguiente destino: ${siguienteDestinoName}`
                      : 'Finalizado · Listo para egreso'
                  }
                  className={`inline-flex items-center gap-1 min-w-0 px-1.5 py-0.5 rounded border text-[11px] font-mono font-bold uppercase tracking-wide truncate ${
                    hasOwnOpenTask
                      ? 'bg-amber-500/20 border-amber-400/70 text-amber-200'
                      : isEntregado
                      ? 'bg-sky-500/15 border-sky-400/55 text-sky-200'
                      : siguienteDestinoName
                      ? 'bg-amber-500/15 border-amber-400/55 text-amber-200'
                      : 'bg-emerald-500/15 border-emerald-400/50 text-emerald-200'
                  }`}
                >
                  {isEntregado ? (
                    <Send size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                  ) : siguienteDestinoName ? (
                    <ArrowRight size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    {hasOwnOpenTask
                      ? 'TAREA PEND.'
                      : siguienteDestinoName
                      ? isEntregado
                        ? `ENV · ${siguienteDestinoName}`
                        : siguienteDestinoName
                      : 'FIN · EGRESO'}
                  </span>
                </span>
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  {totalNotesCount > 0 && (
                    <span
                      title={`${totalNotesCount} ${totalNotesCount === 1 ? 'nota' : 'notas'}`}
                      className="inline-flex items-center gap-0.5 text-[11px] font-mono font-semibold text-slate-300 shrink-0"
                    >
                      <MessageSquare
                        size={14}
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                        className="text-slate-300 shrink-0"
                      />
                      <span>{totalNotesCount}</span>
                    </span>
                  )}
                  {item.tractor_plate && (
                    <QrCode
                      size={14}
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                      className="text-slate-300 shrink-0"
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-1.5 w-full leading-none">
                <span className="inline-flex items-center gap-1 min-w-0">
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotDarkClass}`} aria-hidden="true" />
                  <span
                    className={`text-[11px] font-mono font-bold uppercase tracking-wide truncate ${statusCompactDarkTextClass}`}
                  >
                    {generalStatus.compactLabel}
                  </span>
                </span>
                {totalNotesCount > 0 && (
                  <span
                    title={`${totalNotesCount} ${totalNotesCount === 1 ? 'nota' : 'notas'}`}
                    className="inline-flex items-center gap-0.5 text-[11px] font-mono font-semibold text-slate-300 shrink-0"
                  >
                    <MessageSquare
                      size={14}
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                      className="text-slate-300 shrink-0"
                    />
                    <span>{totalNotesCount}</span>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Header Unificado Flexbox: Grip + Patentes a la izquierda | Columna derecha visible en Box Matrix y en Estado 2/3 */}
      <div
        className={`flex min-w-0 ${
          isZoomedOut
            ? 'items-center justify-center gap-0'
            : isZoneMatrixCard
            ? 'items-start justify-start gap-2'
            : 'items-stretch gap-2'
        }`}
      >
        <div
          className={`flex items-center shrink-0 ${
            isZoomedOut ? 'gap-0.5' : 'gap-1.5'
          }`}
        >
          <GripVertical
            size={14}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className="text-slate-400 shrink-0 cursor-grab active:cursor-grabbing"
          />
          {renderPlates(true, isZoomedOut ? 'xs' : 'sm')}
        </div>

        <div
          aria-hidden={isZoomedOut}
          className={`flex flex-col justify-between min-w-0 gap-1.5 transition-[max-width,opacity,padding,transform] ${SMOOTH_EASE} overflow-hidden ${
            !isZoomedOut
              ? 'flex-1 py-0.5 opacity-100 translate-x-0 border-l border-slate-700 pl-2'
              : 'w-0 max-w-0 h-0 max-h-0 py-0 opacity-0 translate-x-1.5 pl-0 border-l-0 pointer-events-none'
          }`}
        >
          {isZoneMatrixCard ? (
            <>
              {/* Fila 1 Box Matrix: Badge ADENTRO/AFUERA + (en reposo: notas | en hover/pinned: Pin + Undo X) */}
              <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-mono font-bold uppercase tracking-wide shrink-0 ${
                    isZoneAfuera
                      ? 'bg-amber-500/15 border-amber-400/55 text-amber-200'
                      : 'bg-emerald-500/15 border-emerald-400/55 text-emerald-200'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isZoneAfuera ? 'bg-amber-400' : 'bg-emerald-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span>{isZoneAfuera ? 'AFUERA' : 'ADENTRO'}</span>
                </span>

                <div className="flex items-center gap-1 shrink-0">
                  {isZoneReposo && totalNotesCount > 0 && (
                    <span
                      title={`${totalNotesCount} ${totalNotesCount === 1 ? 'nota' : 'notas'}`}
                      className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-slate-300 shrink-0"
                    >
                      <MessageSquare
                        size={14}
                        strokeWidth={2}
                        aria-hidden="true"
                        focusable="false"
                        className="text-slate-300 shrink-0"
                      />
                      <span>{totalNotesCount}</span>
                    </span>
                  )}
                  {isExpanded && (
                    <span
                      title="Fijada · Hacé clic para soltar"
                      className="inline-flex items-center justify-center w-5 h-5 text-slate-200 shrink-0"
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
                  {showVerticalUndo && renderUndoButton()}
                </div>
              </div>

              {/* Fila 2 Box Matrix: Timestamp DESDE (siempre legible en reposo, hover y fijada) */}
              <div className="flex items-center min-w-0">
                <CardTimestamp
                  iso={timestampMeta.iso}
                  theme="dark"
                  size="xs"
                  label={timestampMeta.label}
                  labelTone={timestampMeta.tone}
                  icon={timestampMeta.icon}
                  title={timestampMeta.tooltip}
                  className="flex-wrap gap-y-0.5"
                />
              </div>

              {/* Fila 3 Box Matrix (solo reposo): Indicador compacto 1 línea de operario/encargado */}
              {isZoneReposo && reposeResponsable && (
                <div
                  title={reposeResponsable}
                  className="inline-flex items-center gap-1.5 min-w-0 text-[11.5px] font-medium text-slate-300 leading-tight"
                >
                  <User
                    size={14}
                    strokeWidth={2}
                    aria-hidden="true"
                    focusable="false"
                    className="text-emerald-400 shrink-0"
                  />
                  <span className="truncate">{reposeResponsable}</span>
                </div>
              )}
            </>
          ) : isFinalizadoCol ? (
            <>
              {(compact || isExpanded) && (
                <div className="flex items-center justify-between gap-1 w-full min-w-0">
                  {compact ? (
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-500 bg-slate-800/80 text-[11px] font-mono font-bold uppercase tracking-wide max-w-[144px] truncate ${statusCompactDarkTextClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotDarkClass}`} aria-hidden="true" />
                      <span className="truncate">{generalStatus.expandedLabel}</span>
                    </span>
                  ) : (
                    <span />
                  )}
                  {isExpanded && (
                    <span
                      title="Fijada · Hacé clic para soltar"
                      className="inline-flex items-center justify-center w-5 h-5 text-slate-200 shrink-0"
                    >
                      <Pin size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="animate-pin-pop rotate-45" />
                    </span>
                  )}
                </div>
              )}

              <CardInterventionBadge
                theme="dark"
                accent={finalizadoBadgeAccent}
                locationLabel={locationMeta.shortLabel}
                locationKind="last_intervention"
                zoneName={displayLocationZone}
                boxName={displayLocationBox === 'Sin Box' ? '' : displayLocationBox}
                timestampMeta={timestampMeta}
                userName={finalizadoResponsable}
              />
            </>
          ) : (
            <>
              {/* Fila 1: Ubicación (izq) + Badge Estado + Pin/X (der) */}
              <div className="flex items-center justify-between gap-1 w-full min-w-0">
                <span className={`text-[11px] font-mono font-bold uppercase tracking-wide ${locationHeaderClass} flex items-center gap-1 min-w-0`}>
                  {renderLocationIcon(14)}
                  <span className="truncate">{locationMeta.shortLabel}</span>
                </span>

                <div className="flex items-center gap-1 shrink-0">
                  {!isZoneMatrixCard && (
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-500 bg-slate-800/80 text-[11px] font-mono font-bold uppercase tracking-wide max-w-[112px] truncate ${statusCompactDarkTextClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotDarkClass}`} aria-hidden="true" />
                      <span className="truncate">{generalStatus.expandedLabel}</span>
                    </span>
                  )}

                  {isExpanded && (
                    <span
                      title="Fijada · Hacé clic para soltar"
                      className="inline-flex items-center justify-center w-5 h-5 text-slate-200 shrink-0"
                    >
                      <Pin size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="animate-pin-pop rotate-45" />
                    </span>
                  )}

                  {showVerticalUndo && renderUndoButton()}
                </div>
              </div>

              {/* Encargado asignado o checklist mergeada en RESERVADO */}
              {isReservadoCol && hasMergedAsignaciones ? (
                <ZoneAsignacionesChecklist
                  asignaciones={item.asignaciones_zona!}
                  currentUserId={currentUserId}
                  interactive={!isZoomedOut}
                  isZoneActive
                  busyProcesoId={busyAsignacionProcesoId}
                  theme="dark"
                  compact
                  showHeader={false}
                  onCompleteOwn={onCompleteAsignacion}
                />
              ) : (
                isReservadoCol &&
                hasEncargadoBadge && (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CardEncargadoBadge
                      name={item.encargado_nombre || 'Encargado'}
                      confirmed={encargadoConfirmed}
                      theme="dark"
                      size="xs"
                    />
                  </div>
                )
              )}

              {/* Fila 2: ZONA + BOX en dos bloques flex */}
              <div className="flex items-baseline gap-2 text-xs leading-tight w-full min-w-0">
                <span className="inline-flex items-baseline gap-1 min-w-0">
                  <span className="text-[11px] font-mono font-bold text-slate-300 uppercase shrink-0">ZONA</span>
                  <span className="font-extrabold text-white truncate" title={displayLocationZone}>
                    {displayLocationZone}
                  </span>
                </span>
                <span className="inline-flex items-baseline gap-1 shrink-0">
                  <span className="text-[11px] font-mono font-bold text-slate-300 uppercase shrink-0">BOX</span>
                  <span
                    className={`font-extrabold font-mono truncate ${
                      isReservadoCol ? 'text-blue-300' : 'text-emerald-400'
                    }`}
                    title={displayLocationBox}
                  >
                    {displayLocationBox}
                  </span>
                </span>
              </div>

              {/* Fila 3: Título de hora según estado + hora y fecha (WCAG 2.2 AA) */}
              <div className="flex items-baseline min-w-0">
                <CardTimestamp
                  iso={timestampMeta.iso}
                  theme="dark"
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

      {/* Info contextual lateral adicional (Desde otra zona en RESERVADO / QR entrega en TERMINADO) */}
      {!compact && (isReservadoCol || isFinalizadoCol) && (
        <div
          aria-hidden={!showSideExtraBlock}
          className={`grid transition-[grid-template-rows,opacity] ${SMOOTH_EASE} ${
            showSideExtraBlock
              ? 'grid-rows-[1fr] opacity-100'
              : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden min-h-0">
            <div className="flex flex-col gap-0.5">
              {hasReservadoPriorIntervention && reservadoPriorTimestampMeta && (
                <CardInterventionBadge
                  theme="dark"
                  accent="emerald"
                  locationLabel="ÚLT. INTERVENCIÓN"
                  locationKind="last_intervention"
                  zoneName={originOrCurrentZone || 'Zona previa'}
                  boxName={originOrCurrentBox}
                  timestampMeta={reservadoPriorTimestampMeta}
                  userName={item.salida_origen_responsable}
                  className="mt-1.5"
                />
              )}
              {isFinalizadoCol && (
                <div className="mt-2 pt-2 border-t border-slate-700 flex flex-col gap-2">
                  {siguienteDestinoName ? (
                    <span
                      className={`inline-flex items-center gap-1.5 self-start max-w-full px-2 py-0.5 rounded border text-[11px] font-mono font-bold uppercase tracking-wide ${
                        isEntregado
                          ? 'bg-sky-500/15 border-sky-400/55 text-sky-200'
                          : 'bg-amber-500/15 border-amber-400/55 text-amber-200'
                      }`}
                    >
                      {isEntregado ? (
                        <Send size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                      ) : (
                        <ArrowRight size={14} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0" />
                      )}
                      <span className="leading-snug break-words">
                        {isEntregado
                          ? `ENTREGADO A ${siguienteDestinoName}`
                          : `SIGUIENTE: ${siguienteDestinoName}`}
                      </span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 self-start max-w-full px-2 py-0.5 rounded border border-emerald-400/50 bg-emerald-500/15 text-[11px] font-mono font-bold uppercase tracking-wide text-emerald-200">
                      <span className="leading-snug break-words">ÚLTIMA ETAPA · LISTO EGRESO</span>
                    </span>
                  )}

                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <p className="flex-1 min-w-0 text-xs text-slate-300 leading-snug">
                      {siguienteDestinoName
                        ? isEntregado
                          ? `Entregó ${item.entregado_por_nombre || 'Encargado'} · ${formatDateTimeShort(
                              item.entregado_at
                            )} · Esperando recibido`
                          : 'Escaneá el QR o confirmá la entrega desde el celular'
                        : 'Sin próxima zona asignada'}
                    </p>

                    {item.tractor_plate ? (
                      <UnitQrCode
                        dominioTractor={item.tractor_plate}
                        size={74}
                        expandable
                        subtitle={
                          siguienteDestinoName
                            ? `Siguiente destino: ${siguienteDestinoName}`
                            : 'Última etapa · Lista para egreso'
                        }
                      />
                    ) : (
                      <span className="text-[11px] font-mono text-slate-300 px-2 py-1 rounded border border-slate-600 shrink-0">
                        Solo semi
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Badges de asignación y checkboxes: en Box (/taller) se despliegan recién en Estado 2 (hover) y Estado 3 (fijada) */}
      {hasAssignedBadges && (
        <div
          aria-hidden={!showBadgesBlock}
          className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
            showBadgesBlock
              ? 'grid-rows-[1fr] opacity-100 mt-2'
              : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden min-h-0">
            {renderAssignedBadges('', showBadgesBlock)}
          </div>
        </div>
      )}

      {/* Estado 2 (Hover) en Zona/Minimapa: solo último comentario si existe; otros estados mantienen resumen + acción */}
      {isZoneMatrixCard ? (
        <div
          aria-hidden={!showZoneHoverPreview}
          className={`grid transition-[grid-template-rows,opacity] ${SMOOTH_EASE} ${
            showZoneHoverPreview
              ? 'grid-rows-[1fr] opacity-100'
              : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden min-h-0">
            {previewNote && (
              <div className="mt-2 pt-1.5 border-t border-slate-700 w-full">
                {renderPreviewComment()}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          aria-hidden={!showSideHoverSummary}
          className={`grid transition-[grid-template-rows,opacity] ${SMOOTH_EASE} ${
            showSideHoverSummary
              ? 'grid-rows-[1fr] opacity-100'
              : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden min-h-0">
            {renderPreviewComment('mt-2')}
          </div>
        </div>
      )}

      {/* Contenido Deployed: todos los timestamps (fuera de Zona/Minimapa) + todos los comentarios + input + Nota... a ancho completo */}
      <div
        aria-hidden={!isExpanded}
        className={`grid transition-[grid-template-rows,opacity] ${SMOOTH_EASE} ${
          isExpanded
            ? 'grid-rows-[1fr] opacity-100'
            : 'grid-rows-[0fr] opacity-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          <div
            className={isZoneMatrixCard ? 'mt-2' : 'mt-2.5 space-y-2.5'}
            onClick={(e) => e.stopPropagation()}
          >
            {!isZoneMatrixCard && (item.llegada_at || item.inicio_at || item.salida_at) && (
              <div className="font-numeric tabular-nums text-xs font-medium text-slate-300 flex flex-wrap gap-x-2.5 gap-y-0.5">
                {item.llegada_at && <span>Llegada: {formatDateTimeShort(item.llegada_at)}</span>}
                {item.inicio_at && <span>Desde: {formatDateTimeShort(item.inicio_at)}</span>}
                {item.salida_at && <span>Salida: {formatDateTimeShort(item.salida_at)}</span>}
                {salidaDurationMin !== null && (
                  <span className="text-emerald-300 font-semibold">
                    Duración: {formatDurationMin(salidaDurationMin)}
                  </span>
                )}
              </div>
            )}

            {renderAllComments('max-h-[180px]')}
          </div>

          <div className="w-full mt-2 pt-1" onClick={(e) => e.stopPropagation()}>
            <div className="relative flex items-center">
              <Plus
                size={14}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className="pointer-events-none absolute left-2.5 text-slate-400 shrink-0"
              />
              <input
                type="text"
                tabIndex={isExpanded ? 0 : -1}
                draggable={false}
                onDragStart={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                value={noteText}
                disabled={isSubmitting}
                onChange={(e) => setNoteText(e.target.value)}
                onKeyDown={handleKeyDownNote}
                placeholder="Nota..."
                aria-label={`Ingresar nota para unidad ${item.tractor_plate || item.semi_plate || 'seleccionada'}`}
                className="w-full h-8 pl-7 pr-2.5 rounded-md border border-slate-500 bg-[#0B0F17] text-xs text-slate-100 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-1 focus-visible:ring-offset-[#111827] transition-colors disabled:opacity-50"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Estado 2 (Hover) y Estado 3 (Fijada): Timeline de procesos (tied bottom, solo lectura en Taller) */}
      {(() => {
        const showVerticalTimeline =
          Boolean(timelineSteps && timelineSteps.length > 0) &&
          (isZoneMatrixCard
            ? zoneCardState === 'pinned'
            : !isZoomedOut);
        if (!showVerticalTimeline) return null;
        const timelineBleedClass = isZoneMatrixCard
          ? 'w-[calc(100%+1.25rem)] -mx-2.5 -mb-2.5'
          : 'w-[calc(100%+1rem)] -mx-2 -mb-2';
        return (
          <div
            className={`${timelineBleedClass} mt-1.5`}
            onClick={(e) => e.stopPropagation()}
          >
            {timelineSteps && timelineSteps.length > 0 && (
              <ProcesoTimelineBar
                steps={timelineSteps}
                theme="dark"
                mode={isExpanded ? 'expanded' : 'compact'}
                canReorder={false}
              />
            )}
          </div>
        );
      })()}
    </article>
  );
};

export const TallerUnitCard = React.memo(TallerUnitCardImpl);
