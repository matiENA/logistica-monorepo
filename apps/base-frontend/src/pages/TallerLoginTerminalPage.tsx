import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  MapPin,
  ShieldCheck,
  User,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  CARD_OPERARIO_DRAG_MIME,
  TallerUnitCard,
  type TallerCardItem,
  type TallerColumnId,
} from '../components/taller/TallerUnitCard';
import {
  TallerConfirmMoveModal,
  type TallerConfirmMoveKind,
} from '../components/taller/TallerConfirmMoveModal';
import {
  ZoneBoxMatrixContainer,
  type ZoneDropTarget,
} from '../components/common/ZoneBoxMatrixContainer';
import { DragScrollContainer } from '../components/common/DragScrollContainer';
import { MisTareasDropdown } from '../components/common/MisTareasDropdown';
import { CardFlightPortal } from '../components/common/CardFlightPortal';
import { useDragAutoScroll, useIsCardDragging } from '../hooks/useDragAutoScroll';
import {
  useMyZoneInterventions,
  type MyTaskStage,
} from '../hooks/useMyZoneInterventions';
import { partitionPendientesByUserUuid } from '../utils/pendientesPartition';
import {
  buildPointOriginRect,
  measureElementFlightRect,
  type FlightRect,
} from '../utils/flightGeometry';
import { toFriendlyErrorMessage } from '../utils/friendlyErrorCopy';
import {
  PlaneacionApiError,
  TALLER_AUTH_STORAGE_KEY,
  activarHoldProceso,
  actualizarProceso,
  clearBoardCache,
  clearTallerUser,
  completarAsignacionProceso,
  fetchTallerBoard,
  getSavedTallerUser,
  loginUsuarioTaller,
  logoutUsuarioTaller,
  quitarOperarioDeProceso,
  reasignarBoxOperario,
  saveTallerUser,
  subscribePlaneacionSocket,
  verificarAccesoTaller,
} from '../services/planeacionApi';
import {
  registerAndroidPushTokenIfAvailable,
  subscribeAndroidFcmTokenEvents,
} from '../services/androidPushBridge';
import type {
  BoardResponse,
  EstadoBox,
  PlaneacionCard,
  PlaneacionHold,
  ProcesoNota,
  TallerBoxOperario,
  UsuarioTallerSession,
} from '../types/planeacion';

interface DragPayload {
  id: string;
  sourceCol: TallerColumnId;
  sourceBoxId?: string | null;
  sourceEstado?: EstadoBox | null;
}

interface DropTarget {
  col: TallerColumnId;
  boxId?: string | null;
  estado?: EstadoBox;
}

interface PendingMoveConfirm {
  item: TallerCardItem;
  target: DropTarget;
  originRect?: FlightRect | null;
  kind: TallerConfirmMoveKind;
  title: string;
  unitLabel: string;
  tractorPlate: string | null;
  semiPlate: string | null;
  tractorN: string | null;
  semiN: string | null;
  sourceBoxName: string | null;
  targetBoxName: string | null;
  sourceUsers: string[];
  targetUsers: string[];
  sourceEncargado: string | null;
  targetEncargado: string | null;
  estadoAplicar: string;
  rowEffectNote: string | null;
  ownOpenTask?: {
    intervencionId: string;
    encargadoNombre: string;
  } | null;
  completeOwnTaskChecked?: boolean;
  otherPendingEncargados?: string[];
}

function formatUnitLabel(item: TallerCardItem): string {
  const plates = [item.tractor_plate, item.semi_plate].filter(Boolean);
  if (plates.length > 0) return plates.join(' / ');
  return `UTE ${item.n_ute || 'S/N'}`;
}

const HOLD_CONFIG = {
  id: 'HOLD' as const,
  title: 'PENDIENTE',
  borderIdle: 'border-slate-700 bg-[#0A0E15]/80',
  borderOver: 'border-amber-400 bg-amber-500/10',
  countClass: 'text-amber-300',
  dropHint: 'Soltar para devolver a pendiente',
};

const SMOOTH_EASE = 'duration-[380ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none';

const GRID_TEMPLATE_MAP: Record<string, string> = {
  '8-1': 'lg:grid-cols-[minmax(0,8fr)_minmax(0,1fr)]',
  '7-2': 'lg:grid-cols-[minmax(0,7fr)_minmax(0,2fr)]',
};

const OPERATIONAL_COLUMNS: Array<{
  id: TallerColumnId;
  title: string;
  borderIdle: string;
  borderOver: string;
  countClass: string;
  dropHint: string;
}> = [
  {
    id: 'INICIO',
    title: 'TRABAJANDO',
    borderIdle: 'border-slate-700 bg-[#0A0E15]/80',
    borderOver: 'border-emerald-400 bg-emerald-500/10',
    countClass: 'text-emerald-300',
    dropHint: 'Soltar en un box (Adentro / Afuera)',
  },
  {
    id: 'SALIDA',
    title: 'TERMINADO',
    borderIdle: 'border-slate-700 bg-[#0A0E15]/80',
    borderOver: 'border-emerald-400 bg-emerald-500/10',
    countClass: 'text-slate-200',
    dropHint: 'Soltar para registrar terminado',
  },
];

function playNotificationTone() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // Silencioso si la política del navegador restringe audio previo a interacción
  }
}

function canDropTarget(source: DragPayload, target: DropTarget, isEncargado = false): boolean {
  if (target.col === 'LLEGADA') return false;
  if (!isEncargado) {
    if (source.sourceCol === 'HOLD' && target.col === 'SALIDA') return false;
    if (source.sourceCol === 'SALIDA' && target.col === 'HOLD') return false;
    if (source.sourceCol === 'INICIO' && target.col === 'HOLD') return false;
  }
  if (source.sourceCol === 'INICIO' && target.col === 'INICIO') {
    if (!target.estado) return false;
    const srcEstado: EstadoBox = source.sourceEstado === 'afuera' ? 'afuera' : 'adentro';
    const srcBox = source.sourceBoxId || null;
    const dstBox = target.boxId ?? srcBox;
    return srcBox !== dstBox || srcEstado !== target.estado;
  }
  if (source.sourceCol === target.col) return false;
  return true;
}

export const TallerLoginTerminalPage: React.FC = () => {
  const [user, setUser] = useState<UsuarioTallerSession | null>(() => getSavedTallerUser());
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<DropTarget | null>(null);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [busyAsignacionProcesoId, setBusyAsignacionProcesoId] = useState<string | null>(null);
  const [busyOperarioIds, setBusyOperarioIds] = useState<Record<string, boolean>>({});
  const [isHoldHovered, setIsHoldHovered] = useState(false);
  const [hoveredCol, setHoveredCol] = useState<'SALIDA' | null>(null);
  const [deployedCardIds, setDeployedCardIds] = useState<{
    HOLD: Record<string, boolean>;
    SALIDA: Record<string, boolean>;
  }>({ HOLD: {}, SALIDA: {} });
  const [pendingMove, setPendingMove] = useState<PendingMoveConfirm | null>(null);
  const lastPendingMoveRef = useRef<PendingMoveConfirm | null>(null);
  if (pendingMove) {
    lastPendingMoveRef.current = pendingMove;
  }
  const [isConfirmingMove, setIsConfirmingMove] = useState(false);
  const [tallerFlight, setTallerFlight] = useState<{
    key: string;
    cardId: string;
    tractorPlate: string;
    semiPlate: string;
    tractorN?: string | null;
    semiN?: string | null;
    fallbackLabel: string;
    originRect: FlightRect;
    targetCol: TallerColumnId;
    targetBoxId?: string | null;
    accent: 'emerald' | 'amber' | 'blue';
  } | null>(null);
  const [justLandedCardId, setJustLandedCardId] = useState<string | null>(null);
  const dragOriginRectRef = useRef<FlightRect | null>(null);
  const justLandedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightedCardId, setHighlightedCardId] = useState<string | null>(null);
  const skipVerifyOnLogoutRef = useRef(false);
  const colLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCompleteAsignacionRef = useRef<(procesoId: string) => Promise<void>>(async () => {});
  const handleLocateTaskRef = useRef<
    (target: { id: string; stage: MyTaskStage; boxId?: string | null }) => void
  >(() => {});

  const isGlobalCardDragging = useIsCardDragging();
  const { setRef: setGridScrollRef } = useDragAutoScroll<HTMLDivElement>({
    vertical: true,
    edgePx: 96,
    maxSpeedPxPerSec: 540,
  });
  const { setRef: setHoldScrollRef, nodeRef: holdScrollRef } = useDragAutoScroll<HTMLDivElement>({
    horizontal: true,
    edgeRatio: 1.5 / 9,
    minEdgePx: 120,
    edgePx: 240,
    maxSpeedPxPerSec: 620,
    leftAllowancePx: 28,
    rightAllowancePx: 28,
  });

  useEffect(() => {
    if (!isGlobalCardDragging) {
      setDragging(null);
      setDragOverTarget(null);
    }
  }, [isGlobalCardDragging]);

  const handleHoldWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = holdScrollRef.current;
      if (!el || el.scrollWidth <= el.clientWidth + 2) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
      }
    },
    [holdScrollRef]
  );

  useEffect(() => {
    return () => {
      if (colLeaveTimerRef.current) clearTimeout(colLeaveTimerRef.current);
      if (holdLeaveTimerRef.current) clearTimeout(holdLeaveTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const handleLocateMyTask = useCallback(
    (target: { id: string; stage: MyTaskStage; boxId?: string | null }) => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      setHighlightedCardId(target.id);

      if (target.stage === 'SALIDA') {
        setHoveredCol('SALIDA');
      } else if (target.stage === 'HOLD' || target.stage === 'LLEGADA') {
        setIsHoldHovered(true);
      }

      const escapeAttr = (val: string) =>
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(val)
          : val.replace(/"/g, '\\"');

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const cardEl = document.querySelector<HTMLElement>(
            `[data-card-id="${escapeAttr(target.id)}"]`
          );
          if (cardEl) {
            cardEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'center' });
          } else if (target.boxId) {
            const boxEl = document.querySelector<HTMLElement>(
              `[data-box-id="${escapeAttr(target.boxId)}"]`
            );
            boxEl?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
          }
        });
      });

      highlightTimerRef.current = setTimeout(() => {
        setHighlightedCardId((prev) => (prev === target.id ? null : prev));
      }, 3200);
    },
    []
  );
  handleLocateTaskRef.current = handleLocateMyTask;

  const handleSideMouseEnter = useCallback((sideCol: 'SALIDA') => {
    if (colLeaveTimerRef.current) {
      clearTimeout(colLeaveTimerRef.current);
      colLeaveTimerRef.current = null;
    }
    setHoveredCol(sideCol);
  }, []);

  const handleSideMouseLeave = useCallback((sideCol: 'SALIDA') => {
    if (colLeaveTimerRef.current) clearTimeout(colLeaveTimerRef.current);
    colLeaveTimerRef.current = setTimeout(() => {
      setHoveredCol((prev) => (prev === sideCol ? null : prev));
    }, 150);
  }, []);

  const handleHoldMouseEnter = useCallback(() => {
    if (holdLeaveTimerRef.current) {
      clearTimeout(holdLeaveTimerRef.current);
      holdLeaveTimerRef.current = null;
    }
    setIsHoldHovered(true);
  }, []);

  const handleHoldMouseLeave = useCallback(() => {
    if (holdLeaveTimerRef.current) clearTimeout(holdLeaveTimerRef.current);
    holdLeaveTimerRef.current = setTimeout(() => {
      setIsHoldHovered(false);
    }, 150);
  }, []);

  const handleCardDeployChange = useCallback(
    (col: 'HOLD' | 'SALIDA', id: string, isDeployed: boolean) => {
      setDeployedCardIds((prev) => {
        const current = Boolean(prev[col][id]);
        if (current === isDeployed) return prev;
        const nextCol = { ...prev[col] };
        if (isDeployed) nextCol[id] = true;
        else delete nextCol[id];
        return { ...prev, [col]: nextCol };
      });
    },
    []
  );

  const isEncargado = user?.rol === 'encargado_zona';

  const { items: myZoneTasks } = useMyZoneInterventions({
    holds: board?.holds,
    activos: board?.activos,
    currentUserId: isEncargado ? user?.id : null,
    currentZoneId: user?.zone_id,
  });

  const activeZoneLabel = useMemo(() => {
    const fromMap =
      board?.taller_zone_map?.etapa_labels?.trabajando || board?.taller_zone_map?.zone_name;
    return (fromMap || user?.zone_name || 'ZONA').toUpperCase();
  }, [board?.taller_zone_map, user?.zone_name]);

  const sectorBoxes = useMemo(() => {
    const mapBoxes = board?.taller_zone_map?.boxes;
    if (mapBoxes && mapBoxes.length > 0 && board?.taller_zone_map) {
      return mapBoxes
        .map((b) => ({
          id: b.box_id,
          box_name: b.box_name,
          zone_id: board.taller_zone_map!.zone_id,
          zone_name: board.taller_zone_map!.zone_name,
          permite_adentro: b.permite_adentro ?? true,
          permite_afuera: b.permite_afuera ?? true,
          max_por_estado: b.max_por_estado ?? 2,
          operarios: (b.operarios || []) as TallerBoxOperario[],
        }))
        .sort((a, b) =>
          a.box_name.localeCompare(b.box_name, 'es', { numeric: true, sensitivity: 'base' })
        );
    }
    const all = board?.catalog?.boxes || [];
    const catalogUsers = board?.catalog?.usuarios || [];
    const filtered = user?.zone_id ? all.filter((b) => b.zone_id === user.zone_id) : all;
    return [...filtered]
      .map((b) => ({
        ...b,
        permite_adentro: b.permite_adentro ?? true,
        permite_afuera: b.permite_afuera ?? true,
        max_por_estado: 2,
        operarios: catalogUsers
          .filter((u) => u.rol === 'operario' && (u.box_ids?.includes(b.id) || u.box_id === b.id))
          .map((u) => ({ id: u.id, nombre_usuario: u.nombre_usuario }))
          .sort((a, bOp) =>
            a.nombre_usuario.localeCompare(bOp.nombre_usuario, 'es', { sensitivity: 'base' })
          ),
      }))
      .sort((a, b) =>
        a.box_name.localeCompare(b.box_name, 'es', { numeric: true, sensitivity: 'base' })
      );
  }, [board?.taller_zone_map, board?.catalog?.boxes, board?.catalog?.usuarios, user?.zone_id]);

  const unassignedOperarios = useMemo<TallerBoxOperario[]>(() => {
    if (board?.taller_zone_map?.sin_box?.operarios) {
      return board.taller_zone_map.sin_box.operarios;
    }
    const catalogUsers = board?.catalog?.usuarios || [];
    if (!user?.zone_id) return [];
    return catalogUsers
      .filter((u) => u.rol === 'operario' && u.zone_id === user.zone_id && !u.box_id)
      .map((u) => ({ id: u.id, nombre_usuario: u.nombre_usuario }))
      .sort((a, b) =>
        a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' })
      );
  }, [board?.taller_zone_map?.sin_box?.operarios, board?.catalog?.usuarios, user?.zone_id]);

  const refreshBoard = useCallback(async () => {
    try {
      const zoneParam = user?.zone_id ? user.zone_id : undefined;
      const snap = await fetchTallerBoard(zoneParam);
      setBoard(snap);
    } catch (err) {
      if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
        clearTallerUser();
        clearBoardCache();
        setUser(null);
        setAuthError(err.message);
        return;
      }
      console.error('Error sincronizando tablero de taller:', err);
    }
  }, [user?.zone_id]);

  const handleNoteSynced = useCallback(
    (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => {
      if (sync?.notes) {
        const nextNotes = sync.notes;
        const lastNote = nextNotes.length > 0 ? nextNotes[nextNotes.length - 1] : null;
        const matchesCircuito = (itemId: string, itemCircuitoId?: string) =>
          Boolean(sync.circuitoId && itemCircuitoId && itemCircuitoId === sync.circuitoId) ||
          itemId === sync.procesoId;

        setBoard((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activos: (prev.activos || []).map((a) =>
              matchesCircuito(a.proceso_id, a.circuito_id)
                ? {
                    ...a,
                    notes: nextNotes,
                    notes_count: nextNotes.length,
                    ultima_tarea: lastNote?.texto || null,
                    ultima_tarea_usuario: lastNote?.usuario || null,
                    ultima_tarea_at: lastNote?.timestamp || null,
                  }
                : a
            ),
            holds: (prev.holds || []).map((h) =>
              matchesCircuito(h.hold_id, h.circuito_id)
                ? {
                    ...h,
                    notes: nextNotes,
                    notes_count: nextNotes.length,
                    nota_planificacion: lastNote?.texto || null,
                    ultima_tarea: lastNote?.texto || null,
                    ultima_tarea_usuario: lastNote?.usuario || null,
                    ultima_tarea_at: lastNote?.timestamp || null,
                  }
                : h
            ),
          };
        });
      }
      void refreshBoard();
    },
    [refreshBoard]
  );

  // Verificación persistente de sesión en dispositivo (Cookie HttpOnly + Token + LocalStorage)
  useEffect(() => {
    if (!user?.id && skipVerifyOnLogoutRef.current) {
      skipVerifyOnLogoutRef.current = false;
      return;
    }

    let active = true;

    verificarAccesoTaller(user?.id).then((res) => {
      if (!active || skipVerifyOnLogoutRef.current) return;
      if (res.authorized && res.user) {
        setUser(res.user);
      } else if (res.transientError) {
        // Error transitorio (cold start / red): conservar sesión persistida en el dispositivo
        return;
      } else if (user?.id) {
        setUser(null);
        setAuthError(res.error || 'Sesión expirada o usuario no habilitado.');
      }
    });

    return () => {
      active = false;
    };
  }, [user?.id]);

  // Sincronización de sesión entre pestañas del mismo dispositivo
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== TALLER_AUTH_STORAGE_KEY) return;
      const synced = getSavedTallerUser();
      if (!synced) {
        clearBoardCache();
        setUser(null);
        setPassword('');
      } else {
        setUser(synced);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Suscripción Socket.IO, registro FCM Android (si aplica) y carga inicial por rol-zona
  useEffect(() => {
    if (!user?.id) return;
    const currentUserId = user.id;
    const currentUserRol = user.rol;
    if (currentUserRol === 'encargado_zona') {
      void registerAndroidPushTokenIfAvailable(user);
    }
    const unsubAndroidToken =
      currentUserRol === 'encargado_zona'
        ? subscribeAndroidFcmTokenEvents((token) => {
            void registerAndroidPushTokenIfAvailable(user, token);
          })
        : () => {};
    refreshBoard();
    const unsub = subscribePlaneacionSocket((event) => {
      refreshBoard();
      if (
        currentUserRol === 'encargado_zona' &&
        Array.isArray(event?.assignedEncargadoIds) &&
        event.assignedEncargadoIds.includes(currentUserId)
      ) {
        playNotificationTone();
        toast.info(event.notification?.title || 'Nueva asignación', {
          description: event.notification?.body || 'Tenés una unidad asignada en Pendiente.',
          duration: 7000,
        });
      }
      if (
        currentUserRol === 'encargado_zona' &&
        Array.isArray(event?.coEncargadoMovedIds) &&
        event.coEncargadoMovedIds.includes(currentUserId) &&
        event.movedNotification?.stage === 'INICIO'
      ) {
        const moved = event.movedNotification;
        playNotificationTone();
        toast.info(moved?.title || 'Unidad ubicada en box', {
          description: moved?.body || 'Tenés una tarea pendiente en esta zona.',
          duration: 9000,
          ...(moved?.procesoId
            ? {
                action: {
                  label: 'Ver',
                  onClick: () => {
                    handleLocateTaskRef.current({
                      id: moved.procesoId!,
                      stage: 'INICIO',
                      boxId: moved.boxId || null,
                    });
                  },
                },
              }
            : {}),
        });
      }
      if (
        currentUserRol === 'encargado_zona' &&
        event?.action === 'FINALIZAR' &&
        Array.isArray(event.notifyEncargadoIds) &&
        event.notifyEncargadoIds.includes(currentUserId)
      ) {
        const pendingIvId = event.pendingTasksByEncargado?.[currentUserId];
        if (pendingIvId) {
          playNotificationTone();
          toast.info(event.terminadoNotification?.title || 'Unidad en Terminados', {
            description:
              event.terminadoNotification?.body ||
              'Tenés una tarea pendiente en esta zona. Podés marcarla como hecha.',
            duration: 12000,
            action: {
              label: 'Marcar tarea hecha',
              onClick: () => {
                void handleCompleteAsignacionRef.current(pendingIvId);
              },
            },
          });
        }
      }
      if (
        event?.action === 'OPERARIO_BOX_UPDATED' &&
        currentUserRol === 'operario' &&
        event.operarioId === currentUserId
      ) {
        verificarAccesoTaller(currentUserId).then((res) => {
          if (res.authorized && res.user) {
            setUser(res.user);
            saveTallerUser(res.user);
          }
        });
      }
    });

    return () => {
      unsub();
      unsubAndroidToken();
    };
  }, [user, refreshBoard]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setAuthError('Ingresá tu usuario y contraseña.');
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    try {
      const res = await loginUsuarioTaller({
        nombre_usuario: cleanUser,
        password,
      });
      if (res.authenticated && res.user) {
        setUser(res.user);
      } else {
        setAuthError(res.error || 'Credenciales inválidas.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error al iniciar sesión.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    skipVerifyOnLogoutRef.current = true;
    await logoutUsuarioTaller();
    setUser(null);
    setBoard(null);
    setPassword('');
    setAuthError(null);
  };

  // Normalizar cards por columna: vista relacional por zone_id (boxes contenidos)
  const columnsData = useMemo(() => {
    const holdsRaw = board?.holds || [];
    const activosRaw = board?.activos || [];

    const filteredHolds = holdsRaw.filter((h) => {
      if (!user) return false;
      if (user.zone_id && h.zone_id !== user.zone_id) return false;
      return true;
    });

    const filteredActivos = activosRaw.filter((c) => {
      if (!user) return false;
      if (user.zone_id && c.zone_id !== user.zone_id && !c.salida_at) return false;
      return true;
    });

    const seenHoldIds = new Set<string>();
    const colHold: TallerCardItem[] = [];
    for (const h of filteredHolds) {
      if (seenHoldIds.has(h.hold_id)) continue;
      seenHoldIds.add(h.hold_id);
      colHold.push({
        col: 'HOLD',
        id: h.hold_id,
        circuito_id: h.circuito_id,
        unidad_id: h.unidad_id,
        tractor_id: h.tractor_id,
        semi_id: h.semi_id,
        n_ute: h.n_ute,
        tractor_plate: h.tractor_plate,
        semi_plate: h.semi_plate,
        tractor_n: h.tractor_n ?? null,
        semi_n: h.semi_n ?? null,
        box_id: h.box_id,
        box_name: h.box_name,
        estado: h.estado ?? null,
        zone_id: h.zone_id,
        zone_name: h.zone_name,
        orden: h.orden,
        nota_planificacion: h.nota_planificacion,
        created_at: h.created_at,
        notes: h.notes,
        notes_count: h.notes_count ?? h.notes?.length ?? (h.nota_planificacion ? 1 : 0),
        usuarios_ids: h.usuarios_ids || [],
        usuarios_nombres: h.usuarios_nombres,
        encargado_id: h.encargado_id ?? null,
        encargado_nombre: h.encargado_nombre ?? null,
        encargado_at: h.encargado_at ?? null,
        encargado_confirmado_at: h.encargado_confirmado_at ?? null,
        salida_previa_at: h.salida_previa_at,
        salida_origen_box: h.salida_origen_box,
        salida_origen_zone: h.salida_origen_zone,
        ubicacion_actual_box: h.ubicacion_actual_box,
        ubicacion_actual_zone: h.ubicacion_actual_zone,
        acercandose_zone_name: h.acercandose_zone_name ?? null,
        ubicacion_actual_at: h.ubicacion_actual_at ?? null,
        ubicacion_actual_estado: h.ubicacion_actual_estado ?? null,
        ubicacion_responsable: h.ubicacion_responsable ?? null,
        estacionamiento_id: h.estacionamiento_id ?? null,
        estacionamiento_nombre: h.estacionamiento_nombre ?? null,
        estacionado_at: h.estacionado_at ?? null,
        ubicacion_interrumpida: Boolean(h.ubicacion_interrumpida),
        ultima_tarea: h.ultima_tarea,
        ultima_tarea_usuario: h.ultima_tarea_usuario,
        ultima_tarea_at: h.ultima_tarea_at,
        en_proceso_activo: Boolean(h.en_proceso_activo),
        liberado_circuito: Boolean(h.liberado_circuito),
        entrega_en_camino: Boolean(h.entrega_en_camino),
        entregado_at: h.entregado_at ?? null,
        entregado_por_nombre: h.entregado_por_nombre ?? null,
        entregado_desde_zone_name: h.entregado_desde_zone_name ?? null,
        asignaciones_zona: h.asignaciones_zona,
      });
    }

    const colLlegada: TallerCardItem[] = [];
    const colInicio: TallerCardItem[] = [];
    const colSalida: TallerCardItem[] = [];
    const seenActivoIds = new Set<string>();

    // 4 · TERMINADO proviene 100% de board.activos (Hot RAM C1) respetando:
    // queda allí únicamente si la unidad no tiene PREASIGNADO ni estadía activa, máx 1 card.
    for (const c of filteredActivos) {
      if (seenActivoIds.has(c.proceso_id)) continue;
      seenActivoIds.add(c.proceso_id);

      const targetCol: TallerColumnId = c.salida_at
        ? 'SALIDA'
        : c.inicio_at
        ? 'INICIO'
        : 'LLEGADA';

      const mapped: TallerCardItem = {
        col: targetCol,
        id: c.proceso_id,
        circuito_id: c.circuito_id,
        unidad_id: c.unidad_id,
        tractor_id: c.tractor_id,
        semi_id: c.semi_id,
        n_ute: c.n_ute,
        tractor_plate: c.tractor_plate,
        semi_plate: c.semi_plate,
        tractor_n: c.tractor_n ?? null,
        semi_n: c.semi_n ?? null,
        box_id: c.box_id,
        box_name: c.box_name,
        estado: c.estado ?? null,
        zone_id: c.zone_id,
        zone_name: c.zone_name,
        llegada_at: c.llegada_at,
        inicio_at: c.inicio_at,
        salida_at: c.salida_at,
        usuarios_ids: c.usuarios_ids || [],
        usuarios_nombres: c.usuarios_nombres,
        encargado_id: c.encargado_id ?? null,
        encargado_nombre: c.encargado_nombre ?? null,
        encargado_at: c.encargado_at ?? null,
        encargado_confirmado_at: c.encargado_confirmado_at ?? null,
        notes: c.notes,
        notes_count: c.notes_count ?? c.notes.length,
        salida_previa_at: c.salida_previa_at ?? null,
        salida_origen_box: c.salida_origen_box ?? null,
        salida_origen_zone: c.salida_origen_zone ?? null,
        salida_origen_responsable: c.salida_origen_responsable ?? null,
        ubicacion_actual_box: c.ubicacion_actual_box ?? null,
        ubicacion_actual_zone: c.ubicacion_actual_zone ?? null,
        ubicacion_responsable: c.ubicacion_responsable ?? null,
        entregado_at: c.entregado_at ?? null,
        entregado_por_nombre: c.entregado_por_nombre ?? null,
        entregado_destino_zone_id: c.entregado_destino_zone_id ?? null,
        entregado_destino_zone_name: c.entregado_destino_zone_name ?? null,
        siguiente_destino: c.siguiente_destino ?? null,
        asignaciones_zona: c.asignaciones_zona,
      };
      if (targetCol === 'SALIDA') {
        colSalida.push(mapped);
      } else if (targetCol === 'INICIO') {
        colInicio.push(mapped);
      } else {
        colLlegada.push(mapped);
      }
    }

    colSalida.sort((a, b) => {
      const tA = a.salida_at ? new Date(a.salida_at).getTime() : 0;
      const tB = b.salida_at ? new Date(b.salida_at).getTime() : 0;
      return tB - tA;
    });

    return {
      HOLD: colHold,
      LLEGADA: colLlegada,
      INICIO: colInicio,
      SALIDA: colSalida,
    };
  }, [board, user]);

  // Mapeo relacional de los boxes contenidos en la zona (cada box dividido en ADENTRO / AFUERA)
  const zoneBoxSlots = useMemo(() => {
    const assignedBoxIds = new Set(sectorBoxes.map((b) => b.id));
    const slots: Array<{
      boxId: string | null;
      boxName: string;
      permiteAdentro: boolean;
      permiteAfuera: boolean;
      maxPorEstado?: number;
      operarios: TallerBoxOperario[];
      adentro: TallerCardItem[];
      afuera: TallerCardItem[];
    }> = sectorBoxes.map((b) => {
      const boxItems = columnsData.INICIO.filter((item) => item.box_id === b.id);
      return {
        boxId: b.id,
        boxName: b.box_name,
        permiteAdentro: b.permite_adentro !== false,
        permiteAfuera: b.permite_afuera !== false,
        maxPorEstado: b.max_por_estado ?? 2,
        operarios: b.operarios,
        adentro: boxItems.filter((item) => item.estado !== 'afuera'),
        afuera: boxItems.filter((item) => item.estado === 'afuera'),
      };
    });

    const unmappedItems = columnsData.INICIO.filter(
      (item) => !item.box_id || !assignedBoxIds.has(item.box_id)
    );
    if (slots.length === 0 || unmappedItems.length > 0) {
      slots.push({
        boxId: null,
        boxName: slots.length === 0 ? activeZoneLabel : 'SIN BOX',
        permiteAdentro: true,
        permiteAfuera: true,
        operarios: [],
        adentro: unmappedItems.filter((item) => item.estado !== 'afuera'),
        afuera: unmappedItems.filter((item) => item.estado === 'afuera'),
      });
    }

    return slots;
  }, [sectorBoxes, columnsData.INICIO, activeZoneLabel]);

  const setItemBusy = (id: string, value: boolean) => {
    setBusyIds((prev) => {
      if (value) return { ...prev, [id]: true };
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  };

  const handleCompleteAsignacion = useCallback(
    async (procesoId: string) => {
      if (!user || busyAsignacionProcesoId) return;
      setBusyAsignacionProcesoId(procesoId);
      try {
        const res = await completarAsignacionProceso(procesoId);
        if (res.delegatedTo?.encargado_nombre) {
          toast.success(`Tarea finalizada · Box delegado a ${res.delegatedTo.encargado_nombre}`);
        } else {
          toast.success('Tu tarea en la zona fue marcada como terminada.');
        }
        await refreshBoard();
      } catch (err) {
        toast.error(toFriendlyErrorMessage(err, 'No pudimos marcar tu tarea como hecha.'));
      } finally {
        setBusyAsignacionProcesoId(null);
      }
    },
    [user, busyAsignacionProcesoId, refreshBoard]
  );
  handleCompleteAsignacionRef.current = handleCompleteAsignacion;

  // Lógica unificada de transición Drag & Drop (Optimistic UI 0 ms + Atómica)
  const executeTransition = async (
    item: TallerCardItem,
    targetCol: TallerColumnId,
    targetOptions?: { boxId?: string | null; estado?: EstadoBox; completarMiTarea?: boolean }
  ) => {
    const sourcePayload: DragPayload = {
      id: item.id,
      sourceCol: item.col,
      sourceBoxId: item.box_id,
      sourceEstado: item.estado ?? null,
    };
    const dropTarget: DropTarget = {
      col: targetCol,
      boxId: targetOptions?.boxId,
      estado: targetOptions?.estado,
    };
    if (!user || !canDropTarget(sourcePayload, dropTarget, isEncargado) || busyIds[item.id]) return;

    const prevBoard = board;
    const nowIso = new Date().toISOString();
    if (item.col === 'HOLD' && item.en_proceso_activo && (targetCol === 'LLEGADA' || targetCol === 'INICIO')) {
      toast.error(
        `Todavía está trabajando en ${item.ubicacion_actual_zone || 'otra zona'}. Vas a poder recibirla apenas terminen allá.`
      );
      return;
    }

    const itemZoneBoxId = item.zone_id === user.zone_id ? item.box_id : null;
    const itemZoneBoxName = item.zone_id === user.zone_id ? item.box_name : null;
    const operarioAutoBoxId =
      !isEncargado && user.box_id && item.col !== 'INICIO' ? user.box_id : null;
    const explicitBoxId =
      targetCol === 'INICIO' && operarioAutoBoxId
        ? operarioAutoBoxId
        : targetOptions?.boxId ?? null;
    const targetBoxId =
      explicitBoxId ||
      (isEncargado
        ? itemZoneBoxId || user.box_id || sectorBoxes[0]?.id || null
        : user.box_id || itemZoneBoxId || sectorBoxes[0]?.id || null);
    const targetBoxObj = targetBoxId
      ? sectorBoxes.find((b) => b.id === targetBoxId) || null
      : null;
    const targetBoxOperarios = targetBoxObj?.operarios || [];
    const targetBoxName =
      targetBoxObj?.box_name ||
      itemZoneBoxName ||
      user.box_name ||
      'Box';
    const targetEstado: EstadoBox | undefined =
      targetCol === 'INICIO' ? targetOptions?.estado ?? 'adentro' : undefined;

    if (item.col === 'HOLD' && targetCol === 'INICIO' && !targetBoxId) {
      toast.error('Asigná un box antes de ingresar la unidad desde Pendiente.');
      return;
    }

    if (targetCol === 'INICIO' && targetBoxObj && targetEstado) {
      if (targetEstado === 'adentro' && targetBoxObj.permite_adentro === false) {
        toast.error(`El box ${targetBoxName} solo permite trabajar afuera.`);
        return;
      }
      if (targetEstado === 'afuera' && targetBoxObj.permite_afuera === false) {
        toast.error(`El box ${targetBoxName} solo permite trabajar adentro.`);
        return;
      }
    }

    setItemBusy(item.id, true);
    try {
      // 1. HOLD -> LLEGADA / INICIO (HOLD -> LLEGADA imprime solo zona; HOLD -> INICIO usa boxId + estado)
      if (item.col === 'HOLD' && (targetCol === 'LLEGADA' || targetCol === 'INICIO')) {
        const iniciarInmediato = targetCol === 'INICIO';
        const tempId = item.id;
        const optimisticCard: PlaneacionCard = {
          proceso_id: tempId,
          circuito_id: item.circuito_id,
          unidad_id: item.unidad_id,
          n_ute: item.n_ute,
          tractor_id: item.tractor_id,
          tractor_plate: item.tractor_plate,
          semi_id: item.semi_id,
          semi_plate: item.semi_plate,
          tractor_n: item.tractor_n ?? null,
          semi_n: item.semi_n ?? null,
          modalidad_tracking: 'EQUIPO_ACOPLADO',
          box_id: iniciarInmediato ? targetBoxId || '' : '',
          box_name: iniciarInmediato ? targetBoxName : '',
          estado: iniciarInmediato ? targetEstado ?? 'adentro' : null,
          zone_id: user.zone_id || item.zone_id || '',
          zone_name: user.zone_name || item.zone_name || 'Zona',
          estado_proceso: iniciarInmediato ? 'EN_PROCESO' : 'EN_ESPERA',
          llegada_at: nowIso,
          inicio_at: iniciarInmediato ? nowIso : null,
          salida_at: null,
          usuarios_ids: iniciarInmediato
            ? isEncargado
              ? targetBoxOperarios.map((o) => o.id)
              : item.usuarios_ids && item.usuarios_ids.length > 0
              ? item.usuarios_ids
              : !isEncargado
              ? [user.id]
              : []
            : [],
          usuarios_nombres: iniciarInmediato
            ? isEncargado
              ? targetBoxOperarios.map((o) => o.nombre_usuario)
              : item.usuarios_nombres && item.usuarios_nombres.length > 0
              ? item.usuarios_nombres
              : !isEncargado
              ? [user.nombre_usuario]
              : []
            : [],
          encargado_id: item.encargado_id ?? (iniciarInmediato && isEncargado ? user.id : null),
          encargado_nombre:
            item.encargado_nombre ?? (iniciarInmediato && isEncargado ? user.nombre_usuario : null),
          encargado_at:
            item.encargado_at ?? (iniciarInmediato && isEncargado ? nowIso : null),
          encargado_confirmado_at:
            item.encargado_confirmado_at ??
            (item.encargado_id || isEncargado ? nowIso : null),
          notes: item.notes && item.notes.length > 0 ? item.notes : [],
          notes_count: item.notes_count ?? item.notes?.length ?? 0,
          salida_previa_at: item.salida_previa_at,
          salida_origen_box: item.salida_origen_box,
        };

        setBoard((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            holds: (prev.holds || []).filter((h) => h.hold_id !== item.id),
            activos: [
              optimisticCard,
              ...(prev.activos || []).filter(
                (a) =>
                  !(
                    Boolean(a.salida_at) &&
                    ((item.circuito_id && a.circuito_id === item.circuito_id) ||
                      (item.tractor_id && a.tractor_id === item.tractor_id) ||
                      (item.semi_id && a.semi_id === item.semi_id))
                  )
              ),
            ],
          };
        });

        try {
          const res = await activarHoldProceso(
            item.id,
            iniciarInmediato ? targetBoxId : null,
            iniciarInmediato,
            iniciarInmediato ? targetEstado ?? 'adentro' : null
          );
          const realId = res?.proceso?.id ? String(res.proceso.id) : null;
          if (realId) {
            setBoard((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                activos: (prev.activos || []).map((a) =>
                  a.proceso_id === tempId
                    ? {
                        ...a,
                        proceso_id: realId,
                        llegada_at: res.proceso.llegada_at || a.llegada_at,
                        inicio_at: res.proceso.inicio_at ?? a.inicio_at,
                        estado: res.proceso.estado ?? a.estado,
                      }
                    : a
                ),
              };
            });
          }
        } catch (err) {
          console.error('Error activando hold:', err);
          toast.error(toFriendlyErrorMessage(err, 'No pudimos ingresar la unidad.'));
          setBoard(prevBoard);
        }
        return;
      }

      // 2. LLEGADA -> INICIO (boxId + estado adentro/afuera)
      if (item.col === 'LLEGADA' && targetCol === 'INICIO') {
        const currentProceso = board?.activos.find((a) => a.proceso_id === item.id);
        const nextUsers = isEncargado
          ? targetBoxOperarios.map((o) => o.id)
          : currentProceso
          ? Array.from(new Set([...currentProceso.usuarios_ids, user.id]))
          : [user.id];
        const nextUserNames = isEncargado
          ? targetBoxOperarios.map((o) => o.nombre_usuario)
          : currentProceso
          ? Array.from(new Set([...currentProceso.usuarios_nombres, user.nombre_usuario]))
          : [user.nombre_usuario];
        const shouldPatchBox = Boolean(explicitBoxId && explicitBoxId !== item.box_id);

        setBoard((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activos: (prev.activos || []).map((a) =>
              a.proceso_id === item.id
                ? {
                    ...a,
                    ...(shouldPatchBox
                      ? { box_id: targetBoxId || a.box_id, box_name: targetBoxName }
                      : {}),
                    inicio_at: nowIso,
                    estado_proceso: 'EN_PROCESO',
                    estado: targetEstado ?? 'adentro',
                    usuarios_ids: nextUsers,
                    usuarios_nombres: nextUserNames,
                    ...(isEncargado
                      ? {
                          encargado_id: user.id,
                          encargado_nombre: user.nombre_usuario,
                          encargado_at: nowIso,
                        }
                      : {}),
                  }
                : a
            ),
          };
        });

        try {
          await actualizarProceso(item.id, {
            action: 'INICIAR',
            ...(shouldPatchBox && targetBoxId ? { boxId: targetBoxId } : {}),
            estado: targetEstado ?? 'adentro',
            ...(isEncargado ? { usuariosIds: nextUsers } : {}),
          });
        } catch (err) {
          console.error('Error iniciando tarea:', err);
          toast.error(toFriendlyErrorMessage(err, 'No pudimos iniciar el trabajo.'));
          setBoard(prevBoard);
        }
        return;
      }

      // 2b. INICIO -> INICIO (cambio de estado adentro <-> afuera y/o transferencia de box)
      if (item.col === 'INICIO' && targetCol === 'INICIO') {
        const nextEstado: EstadoBox = targetEstado ?? 'adentro';
        const nextBoxId = explicitBoxId || item.box_id;
        const boxChanged = Boolean(nextBoxId && nextBoxId !== item.box_id);
        const nextBoxOperarios =
          (nextBoxId && sectorBoxes.find((b) => b.id === nextBoxId)?.operarios) || [];
        const operarioBoxTransfer = !isEncargado && boxChanged;
        const autoUsersOnBoxTransfer = isEncargado && boxChanged;
        const nextOperarioTransferUsers =
          nextBoxId === user.box_id &&
          !nextBoxOperarios.some((o) => o.id === user.id)
            ? [...nextBoxOperarios, { id: user.id, nombre_usuario: user.nombre_usuario }]
            : nextBoxOperarios;

        setBoard((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activos: (prev.activos || []).map((a) =>
              a.proceso_id === item.id
                ? {
                    ...a,
                    ...(boxChanged && nextBoxId
                      ? { box_id: nextBoxId, box_name: targetBoxName }
                      : {}),
                    ...(autoUsersOnBoxTransfer
                      ? {
                          usuarios_ids: nextBoxOperarios.map((o) => o.id),
                          usuarios_nombres: nextBoxOperarios.map((o) => o.nombre_usuario),
                        }
                      : {}),
                    ...(operarioBoxTransfer
                      ? {
                          usuarios_ids: nextOperarioTransferUsers.map((o) => o.id),
                          usuarios_nombres: nextOperarioTransferUsers.map((o) => o.nombre_usuario),
                          encargado_id: null,
                          encargado_nombre: null,
                          encargado_at: null,
                          inicio_at: nowIso,
                        }
                      : {}),
                    ...(isEncargado
                      ? {
                          encargado_id: user.id,
                          encargado_nombre: user.nombre_usuario,
                          encargado_at: nowIso,
                          inicio_at: nowIso,
                        }
                      : {}),
                    estado: nextEstado,
                  }
                : a
            ),
          };
        });

        try {
          const res = await actualizarProceso(item.id, {
            ...(boxChanged && nextBoxId ? { boxId: nextBoxId } : {}),
            ...(autoUsersOnBoxTransfer
              ? { usuariosIds: nextBoxOperarios.map((o) => o.id) }
              : {}),
            estado: nextEstado,
          });
          const updatedProc = res?.proceso as
            | {
                proceso_id?: string;
                id?: string;
                inicio_at?: string | null;
                llegada_at?: string | null;
                estado?: EstadoBox | null;
                encargado_id?: string | null;
                encargado_nombre?: string | null;
                encargado_at?: string | null;
              }
            | undefined;
          const nextProcesoId = updatedProc?.proceso_id || updatedProc?.id || null;
          if (updatedProc) {
            setBoard((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                activos: (prev.activos || []).map((a) =>
                  a.proceso_id === item.id
                    ? {
                        ...a,
                        ...(nextProcesoId ? { proceso_id: String(nextProcesoId) } : {}),
                        ...(updatedProc.llegada_at ? { llegada_at: updatedProc.llegada_at } : {}),
                        ...(updatedProc.inicio_at !== undefined
                          ? { inicio_at: updatedProc.inicio_at }
                          : {}),
                        ...(updatedProc.estado !== undefined
                          ? { estado: updatedProc.estado }
                          : {}),
                        ...(updatedProc.encargado_id !== undefined
                          ? { encargado_id: updatedProc.encargado_id }
                          : {}),
                        ...(updatedProc.encargado_nombre !== undefined
                          ? { encargado_nombre: updatedProc.encargado_nombre }
                          : {}),
                        ...(updatedProc.encargado_at !== undefined
                          ? { encargado_at: updatedProc.encargado_at }
                          : {}),
                      }
                    : a
                ),
              };
            });
          }
        } catch (err) {
          console.error('Error actualizando posición en box:', err);
          toast.error(
            toFriendlyErrorMessage(err, 'No pudimos actualizar la ubicación en el box.')
          );
          setBoard(prevBoard);
        }
        return;
      }

      // 3. INICIO -> LLEGADA (cierra proceso actual y abre nuevo proceso en RESERVADO para la misma zona)
      if (item.col === 'INICIO' && targetCol === 'LLEGADA') {
        setBoard((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activos: (prev.activos || []).map((a) =>
              a.proceso_id === item.id
                ? {
                    ...a,
                    box_id: '',
                    box_name: '',
                    llegada_at: nowIso,
                    inicio_at: null,
                    salida_at: null,
                    estado: null,
                    estado_proceso: 'EN_ESPERA',
                    usuarios_ids: [],
                    usuarios_nombres: [],
                    encargado_id: null,
                    encargado_nombre: null,
                    encargado_at: null,
                  }
                : a
            ),
          };
        });

        try {
          const res = await actualizarProceso(item.id, { action: 'VOLVER_A_RESERVADO' });
          const nextProcesoId = res?.proceso?.proceso_id || res?.proceso?.id || null;
          if (nextProcesoId) {
            setBoard((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                activos: (prev.activos || []).map((a) =>
                  a.proceso_id === item.id
                    ? {
                        ...a,
                        proceso_id: String(nextProcesoId),
                        llegada_at: res.proceso?.llegada_at || a.llegada_at,
                      }
                    : a
                ),
              };
            });
          }
        } catch (err) {
          console.error('Error volviendo a reservado:', err);
          toast.error(toFriendlyErrorMessage(err, 'No pudimos devolver la unidad a En Zona.'));
          setBoard(prevBoard);
        }
        return;
      }

      // 4. LLEGADA / INICIO / SALIDA -> HOLD (j2: vista_pendiente_taller sin alterar tz; cierra box si venía de INICIO)
      if ((item.col === 'LLEGADA' || item.col === 'INICIO' || item.col === 'SALIDA') && targetCol === 'HOLD') {
        const tempHoldId = item.id;
        const restoredHold: PlaneacionHold = {
          hold_id: tempHoldId,
          circuito_id: item.circuito_id,
          unidad_id: item.unidad_id,
          n_ute: item.n_ute,
          tractor_id: item.tractor_id,
          tractor_plate: item.tractor_plate,
          semi_id: item.semi_id,
          semi_plate: item.semi_plate,
          tractor_n: item.tractor_n ?? null,
          semi_n: item.semi_n ?? null,
          modalidad_tracking: 'EQUIPO_ACOPLADO',
          zone_id: user.zone_id || item.zone_id || '',
          zone_name: user.zone_name || item.zone_name || 'Zona',
          box_id: null,
          box_name: '',
          estado: null,
          orden: 1.0,
          usuarios_ids: [],
          usuarios_nombres: [],
          nota_planificacion: null,
          notes: item.notes || [],
          proceso_origen_id: item.id,
          created_at: item.llegada_at || item.created_at || nowIso,
          updated_at: nowIso,
          salida_previa_at: item.salida_previa_at ?? null,
          salida_origen_zone: item.salida_origen_zone ?? null,
          salida_origen_box: item.salida_origen_box ?? null,
          ubicacion_actual_zone: item.salida_origen_zone ?? null,
          ubicacion_actual_box: item.salida_origen_box ?? null,
          ubicacion_actual_at: item.llegada_at ?? item.salida_previa_at ?? null,
          ubicacion_actual_estado: 'RESERVADO',
          en_proceso_activo: false,
          liberado_circuito: Boolean(item.salida_previa_at),
          vista_pendiente_taller: true,
          asignaciones_zona: item.asignaciones_zona,
        };

        setBoard((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activos: (prev.activos || []).filter((a) => a.proceso_id !== item.id),
            holds: [restoredHold, ...(prev.holds || [])],
          };
        });

        try {
          await actualizarProceso(item.id, { action: 'MOVER_A_PENDIENTE_TALLER' });
          await refreshBoard();
        } catch (err) {
          console.error('Error moviendo a Pendiente:', err);
          toast.error(toFriendlyErrorMessage(err, 'No pudimos mover la unidad a Pendiente.'));
          setBoard(prevBoard);
        }
        return;
      }

      // 5. HOLD / LLEGADA / INICIO -> SALIDA (fin de intervención física en zona; consolida completarMiTarea en 1 sola TX)
      if ((item.col === 'HOLD' || item.col === 'LLEGADA' || item.col === 'INICIO') && targetCol === 'SALIDA') {
        const completarMiTarea = Boolean(targetOptions?.completarMiTarea);
        setBoard((prev) => {
          if (!prev) return prev;
          const nextStepFromTimeline = item.circuito_id
            ? (prev.circuitos_timelines?.[item.circuito_id] || []).find(
                (s) => s.status === 'PREASIGNADO' && s.zone_id !== item.zone_id
              ) || null
            : null;
          const nextDestino = nextStepFromTimeline
            ? {
                proceso_id: nextStepFromTimeline.proceso_id,
                zone_id: nextStepFromTimeline.zone_id,
                zone_name: nextStepFromTimeline.zone_name,
                orden: nextStepFromTimeline.orden,
              }
            : null;
          return {
            ...prev,
            holds: (prev.holds || []).filter((h) => h.hold_id !== item.id),
            activos: (prev.activos || []).map((a) =>
              a.proceso_id === item.id
                ? {
                    ...a,
                    salida_at: nowIso,
                    estado_proceso: 'FINALIZADO',
                    siguiente_destino: nextDestino ?? a.siguiente_destino ?? null,
                    pendiente_handoff: Boolean(nextDestino),
                    ...(completarMiTarea && a.asignaciones_zona
                      ? {
                          asignaciones_zona: a.asignaciones_zona.map((iv) =>
                            iv.encargado_id === user.id
                              ? { ...iv, estado: 'TERMINADO' as const, termino_at: nowIso }
                              : iv
                          ),
                        }
                      : {}),
                  }
                : a
            ),
          };
        });

        try {
          await actualizarProceso(item.id, {
            action: 'FINALIZAR',
            ...(completarMiTarea ? { completarMiTarea: true } : {}),
          });
          await refreshBoard();
        } catch (err) {
          console.error('Error finalizando salida:', err);
          toast.error(toFriendlyErrorMessage(err, 'No pudimos pasar la unidad a Terminado.'));
          setBoard(prevBoard);
        }
        return;
      }

      // 6. SALIDA -> INICIO / LLEGADA (1 sola llamada atómica REABRIR sobre el proceso de board.activos)
      if (item.col === 'SALIDA' && (targetCol === 'INICIO' || targetCol === 'LLEGADA')) {
        const sourceCard = board?.activos.find((a) => a.proceso_id === item.id);
        const autoUsersOnReopenInBox = isEncargado && targetCol === 'INICIO';

        if (sourceCard) {
          const optimisticReopened: PlaneacionCard = {
            ...sourceCard,
            salida_at: null,
            entregado_at: null,
            entregado_por_nombre: null,
            entregado_destino_zone_id: null,
            entregado_destino_zone_name: null,
            pendiente_handoff: false,
            zone_id: user.zone_id || sourceCard.zone_id,
            zone_name: user.zone_name || sourceCard.zone_name,
            inicio_at: targetCol === 'INICIO' ? sourceCard.inicio_at || nowIso : null,
            estado_proceso: targetCol === 'INICIO' ? 'EN_PROCESO' : 'EN_ESPERA',
            estado: targetCol === 'INICIO' ? targetEstado ?? 'adentro' : null,
            box_id: targetCol === 'INICIO' ? targetBoxId || '' : '',
            box_name: targetCol === 'INICIO' ? targetBoxName : '',
            ...(autoUsersOnReopenInBox
              ? {
                  usuarios_ids: targetBoxOperarios.map((o) => o.id),
                  usuarios_nombres: targetBoxOperarios.map((o) => o.nombre_usuario),
                  encargado_id: null,
                  encargado_nombre: null,
                  encargado_at: null,
                }
              : {}),
          };

          setBoard((prev) => {
            if (!prev) return prev;
            const exists = (prev.activos || []).some((a) => a.proceso_id === item.id);
            return {
              ...prev,
              activos: exists
                ? (prev.activos || []).map((a) =>
                    a.proceso_id === item.id ? optimisticReopened : a
                  )
                : [optimisticReopened, ...(prev.activos || [])],
            };
          });
        }

        try {
          await actualizarProceso(item.id, {
            action: 'REABRIR',
            targetEstado: targetCol,
            boxId: targetBoxId || undefined,
            ...(targetCol === 'INICIO' ? { estado: targetEstado ?? 'adentro' } : {}),
            ...(autoUsersOnReopenInBox
              ? { usuariosIds: targetBoxOperarios.map((o) => o.id) }
              : {}),
          });
          await refreshBoard();
        } catch (err) {
          console.error('Error reabriendo proceso:', err);
          toast.error(toFriendlyErrorMessage(err, 'No pudimos reabrir la unidad.'));
          setBoard(prevBoard);
        }
      }
    } finally {
      setItemBusy(item.id, false);
    }
  };

  const handleDragStart = (e: React.DragEvent<HTMLElement>, item: TallerCardItem) => {
    dragOriginRectRef.current = measureElementFlightRect(e.currentTarget);
    const payload: DragPayload = {
      id: item.id,
      sourceCol: item.col,
      sourceBoxId: item.box_id,
      sourceEstado: item.estado ?? null,
    };
    e.dataTransfer.setData('application/json', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
    setDragging(payload);
  };

  const handleDragEnd = () => {
    setDragging(null);
    setDragOverTarget(null);
  };

  const triggerTallerMoveFlight = useCallback(
    (item: TallerCardItem, target: DropTarget, originRect: FlightRect | null) => {
      if (!originRect) return;
      const accent: 'emerald' | 'amber' | 'blue' =
        target.col === 'LLEGADA'
          ? 'blue'
          : target.col === 'HOLD'
          ? 'amber'
          : 'emerald';
      setTallerFlight({
        key: `tf_${item.id}_${Date.now()}`,
        cardId: item.id,
        tractorPlate: item.tractor_plate || '',
        semiPlate: item.semi_plate || '',
        tractorN: item.tractor_n ?? null,
        semiN: item.semi_n ?? null,
        fallbackLabel: formatUnitLabel(item),
        originRect,
        targetCol: target.col,
        targetBoxId: target.boxId ?? null,
        accent,
      });
    },
    []
  );

  const handleTallerFlightComplete = useCallback(() => {
    setTallerFlight((current) => {
      if (current) {
        setJustLandedCardId(current.cardId);
        if (justLandedTimerRef.current) clearTimeout(justLandedTimerRef.current);
        justLandedTimerRef.current = setTimeout(() => setJustLandedCardId(null), 560);
      }
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (justLandedTimerRef.current) clearTimeout(justLandedTimerRef.current);
    };
  }, []);

  const handleTargetDragOver = (e: React.DragEvent<HTMLElement>, target: DropTarget) => {
    if (Array.from(e.dataTransfer.types || []).includes(CARD_OPERARIO_DRAG_MIME)) return;
    if (!dragging || !canDropTarget(dragging, target, isEncargado)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (
      dragOverTarget?.col !== target.col ||
      dragOverTarget?.boxId !== target.boxId ||
      dragOverTarget?.estado !== target.estado
    ) {
      setDragOverTarget(target);
    }
  };

  const buildPendingMoveConfirm = (
    item: TallerCardItem,
    target: DropTarget
  ): PendingMoveConfirm | null => {
    if (!user) return null;

    const tractorPlate = item.tractor_plate?.trim() || null;
    const semiPlate = item.semi_plate?.trim() || null;
    const tractorN = item.tractor_n ?? null;
    const semiN = item.semi_n ?? null;
    const sourceUsers = item.usuarios_nombres || [];
    const sourceEncargado = item.encargado_nombre || null;

    if (target.col === 'SALIDA') {
      const openAsignaciones = (item.asignaciones_zona || []).filter(
        (a) => Boolean(a.encargado_id) && a.estado !== 'TERMINADO' && !a.termino_at
      );
      const ownOpen = isEncargado
        ? openAsignaciones.find((a) => a.encargado_id === user.id) || null
        : null;
      const otherPendingEncargados = openAsignaciones
        .filter((a) => a.encargado_id !== user.id)
        .map((a) => a.encargado_nombre?.trim() || 'Encargado');

      return {
        item,
        target,
        kind: 'TERMINADO',
        title: 'Confirmar terminado',
        unitLabel: formatUnitLabel(item),
        tractorPlate,
        semiPlate,
        tractorN,
        semiN,
        sourceBoxName: item.box_name || null,
        targetBoxName: null,
        sourceUsers,
        targetUsers: sourceUsers,
        sourceEncargado,
        targetEncargado: sourceEncargado,
        estadoAplicar: 'TERMINADO',
        rowEffectNote: ownOpen
          ? null
          : 'Finaliza el trabajo de la unidad en esta zona.',
        ownOpenTask: ownOpen
          ? {
              intervencionId: ownOpen.intervencion_id || ownOpen.proceso_id,
              encargadoNombre: ownOpen.encargado_nombre?.trim() || user.nombre_usuario,
            }
          : null,
        completeOwnTaskChecked: Boolean(ownOpen),
        otherPendingEncargados,
      };
    }

    if (item.col === 'HOLD' && item.en_proceso_activo && (target.col === 'LLEGADA' || target.col === 'INICIO')) {
      toast.error(
        `Todavía está trabajando en ${item.ubicacion_actual_zone || 'otra zona'}. Vas a poder recibirla apenas terminen allá.`
      );
      return null;
    }

    if (item.col === 'HOLD' && target.col === 'LLEGADA') {
      return {
        item,
        target,
        kind: 'CAMBIO_ZONA',
        title: 'Confirmar ingreso a En Zona',
        unitLabel: formatUnitLabel(item),
        tractorPlate,
        semiPlate,
        tractorN,
        semiN,
        sourceBoxName: null,
        targetBoxName: 'En Espera (Sin Box)',
        sourceUsers,
        targetUsers: [],
        sourceEncargado,
        targetEncargado: sourceEncargado || (isEncargado ? user.nombre_usuario : null),
        estadoAplicar: 'EN ZONA (RESERVADO)',
        rowEffectNote:
          'Saca la unidad de Pendiente hacia En Zona y confirma el encargado asignado.',
      };
    }

    if (item.col === 'INICIO' && target.col === 'LLEGADA') {
      return {
        item,
        target,
        kind: 'VOLVER_RESERVADO',
        title: 'Confirmar salida a En Zona',
        unitLabel: formatUnitLabel(item),
        tractorPlate,
        semiPlate,
        tractorN,
        semiN,
        sourceBoxName: item.box_name || null,
        targetBoxName: null,
        sourceUsers,
        targetUsers: [],
        sourceEncargado,
        targetEncargado: sourceEncargado,
        estadoAplicar: 'EN ZONA · MISMA ZONA',
        rowEffectNote:
          'La unidad sale del box y queda esperando nuevo box en tu zona.',
      };
    }

    if (target.col === 'INICIO') {
      const nextEstado: EstadoBox = target.estado ?? 'adentro';
      const nextEstadoLabel = nextEstado === 'afuera' ? 'AFUERA' : 'ADENTRO';
      const itemZoneBoxId = item.zone_id === user.zone_id ? item.box_id : null;
      const itemZoneBoxName = item.zone_id === user.zone_id ? item.box_name : null;
      const operarioAutoBoxId =
        !isEncargado && user.box_id && item.col !== 'INICIO' ? user.box_id : null;
      const explicitBoxId = operarioAutoBoxId || target.boxId || null;
      const resolvedBoxId =
        explicitBoxId ||
        (isEncargado
          ? itemZoneBoxId || user.box_id || sectorBoxes[0]?.id || null
          : user.box_id || itemZoneBoxId || sectorBoxes[0]?.id || null);

      if (item.col === 'HOLD' && !resolvedBoxId) {
        toast.error('Asigná un box antes de ingresar la unidad desde Pendiente.');
        return null;
      }

      const targetBoxObj = resolvedBoxId
        ? sectorBoxes.find((b) => b.id === resolvedBoxId) || null
        : null;
      const targetBoxOperarios = targetBoxObj?.operarios || [];
      const resolvedTargetBoxName =
        targetBoxObj?.box_name || itemZoneBoxName || user.box_name || 'Box';

      if (item.col === 'INICIO') {
        const boxChanged = Boolean(resolvedBoxId && resolvedBoxId !== item.box_id);
        let targetUsers = sourceUsers;
        let targetEncargado = sourceEncargado;
        let rowEffectNote: string;

        if (isEncargado) {
          targetUsers = boxChanged
            ? targetBoxOperarios.map((o) => o.nombre_usuario)
            : sourceUsers;
          targetEncargado = user.nombre_usuario;
          rowEffectNote = boxChanged
            ? 'Pasa la unidad al nuevo box, actualiza la hora de inicio y suma a los operarios de ese box.'
            : 'Actualiza la ubicación en el box y la hora de inicio.';
        } else if (boxChanged) {
          const nextOperarioTransferUsers =
            resolvedBoxId === user.box_id &&
            !targetBoxOperarios.some((o) => o.id === user.id)
              ? [...targetBoxOperarios, { id: user.id, nombre_usuario: user.nombre_usuario }]
              : targetBoxOperarios;
          targetUsers = nextOperarioTransferUsers.map((o) => o.nombre_usuario);
          targetEncargado = null;
          rowEffectNote =
            'Mueve la unidad al nuevo box con los operarios asignados ahí.';
        } else {
          rowEffectNote = 'Actualiza la posición dentro del mismo box.';
        }

        return {
          item,
          target: { ...target, boxId: resolvedBoxId },
          kind: 'CAMBIO_ZONA',
          title: boxChanged ? 'Confirmar movimiento al box' : 'Confirmar cambio en zona',
          unitLabel: formatUnitLabel(item),
          tractorPlate,
          semiPlate,
          tractorN,
          semiN,
          sourceBoxName: item.box_name || null,
          targetBoxName: resolvedTargetBoxName,
          sourceUsers,
          targetUsers,
          sourceEncargado,
          targetEncargado,
          estadoAplicar: boxChanged
            ? `MOVIMIENTO AL BOX · ${nextEstadoLabel}`
            : nextEstadoLabel,
          rowEffectNote,
        };
      }

      let targetUsers = sourceUsers;
      let targetEncargado = sourceEncargado;
      let rowEffectNote: string;

      if (isEncargado) {
        targetUsers = targetBoxOperarios.map((o) => o.nombre_usuario);
        targetEncargado = user.nombre_usuario;
        rowEffectNote =
          item.col === 'SALIDA'
            ? 'Vuelve a ingresar la unidad al box elegido con sus operarios.'
            : targetBoxOperarios.length > 0
            ? 'Ingresa la unidad al box seleccionado y suma a los operarios del box.'
            : 'Ingresa la unidad al box seleccionado.';
      } else if (item.col === 'SALIDA') {
        rowEffectNote = 'Vuelve a ingresar la unidad al box elegido.';
      } else {
        targetUsers = Array.from(new Set([...sourceUsers, user.nombre_usuario]));
        rowEffectNote = 'Ingresa la unidad al box seleccionado.';
      }

      return {
        item,
        target: { ...target, boxId: resolvedBoxId },
        kind: 'MOVIMIENTO_BOX',
        title: 'Confirmar movimiento al box',
        unitLabel: formatUnitLabel(item),
        tractorPlate,
        semiPlate,
        tractorN,
        semiN,
        sourceBoxName: item.box_name || null,
        targetBoxName: resolvedTargetBoxName,
        sourceUsers,
        targetUsers,
        sourceEncargado,
        targetEncargado,
        estadoAplicar: `MOVIMIENTO AL BOX · ${nextEstadoLabel}`,
        rowEffectNote,
      };
    }

    return null;
  };

  const handleCancelPendingMove = useCallback(() => {
    if (isConfirmingMove) return;
    setPendingMove(null);
  }, [isConfirmingMove]);

  const handleConfirmPendingMove = async () => {
    if (!pendingMove || isConfirmingMove) return;
    const moveSnapshot = pendingMove;
    setIsConfirmingMove(true);
    try {
      await executeTransition(moveSnapshot.item, moveSnapshot.target.col, {
        boxId: moveSnapshot.target.boxId,
        estado: moveSnapshot.target.estado,
        completarMiTarea: Boolean(moveSnapshot.ownOpenTask && moveSnapshot.completeOwnTaskChecked),
      });
      triggerTallerMoveFlight(
        moveSnapshot.item,
        moveSnapshot.target,
        moveSnapshot.originRect ?? null
      );
    } finally {
      setIsConfirmingMove(false);
      setPendingMove(null);
    }
  };

  const handleTargetDrop = async (e: React.DragEvent<HTMLElement>, target: DropTarget) => {
    if (Array.from(e.dataTransfer.types || []).includes(CARD_OPERARIO_DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverTarget(null);

    let payload = dragging;
    if (!payload) {
      try {
        payload = JSON.parse(e.dataTransfer.getData('application/json')) as DragPayload;
      } catch {
        payload = null;
      }
    }
    setDragging(null);

    if (!payload || !canDropTarget(payload, target, isEncargado)) return;

    const sourceList = columnsData[payload.sourceCol];
    const item = sourceList.find((x) => x.id === payload.id);
    if (!item) return;

    const originRect =
      dragOriginRectRef.current || buildPointOriginRect(e.clientX, e.clientY, 146, 76);
    dragOriginRectRef.current = null;

    // Drops internos en zona son directos (0 pop-up, Optimistic 0 ms); pop-up reservado exclusivamente para TERMINADO
    if (target.col === 'SALIDA') {
      const confirmData = buildPendingMoveConfirm(item, target);
      if (confirmData) {
        setPendingMove({ ...confirmData, originRect });
      }
      return;
    }

    triggerTallerMoveFlight(item, target, originRect);
    await executeTransition(item, target.col, {
      boxId: target.boxId,
      estado: target.estado,
    });
  };

  const handleUndoCard = async (item: TallerCardItem) => {
    if (!user || !isEncargado || busyIds[item.id] || item.col === 'SALIDA' || item.salida_at) {
      return;
    }

    const prevBoard = board;
    setItemBusy(item.id, true);

    setBoard((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        holds:
          item.col === 'HOLD'
            ? (prev.holds || []).filter((h) => h.hold_id !== item.id)
            : prev.holds,
        activos:
          item.col !== 'HOLD'
            ? (prev.activos || []).filter((a) => a.proceso_id !== item.id)
            : prev.activos,
      };
    });

    try {
      await actualizarProceso(item.id, { action: 'DESHACER' });
    } catch (err) {
      console.error('Error deshaciendo card:', err);
      toast.error(toFriendlyErrorMessage(err, 'No pudimos deshacer el movimiento.'));
      setBoard(prevBoard);
      if (err instanceof PlaneacionApiError && err.status === 401) {
        clearTallerUser();
        clearBoardCache();
        setUser(null);
        setAuthError(err.message);
      }
    } finally {
      setItemBusy(item.id, false);
    }
  };

  const handleMoveOperarioToBox = useCallback(
    async (operarioId: string, targetBoxId: string | null) => {
      if (!user || !isEncargado || busyOperarioIds[operarioId]) return;

      let opEntry: TallerBoxOperario | null = null;
      let currentBoxId: string | null = null;

      for (const box of sectorBoxes) {
        const found = box.operarios.find((o) => o.id === operarioId);
        if (found) {
          opEntry = found;
          currentBoxId = box.id;
          break;
        }
      }
      if (!opEntry) {
        const foundUnassigned = unassignedOperarios.find((o) => o.id === operarioId);
        if (foundUnassigned) {
          opEntry = foundUnassigned;
          currentBoxId = null;
        }
      }

      if (!opEntry || currentBoxId === targetBoxId) return;

      const targetBoxName = targetBoxId
        ? sectorBoxes.find((b) => b.id === targetBoxId)?.box_name || 'Box'
        : null;
      const prevBoard = board;

      setBusyOperarioIds((prev) => ({ ...prev, [operarioId]: true }));

      setBoard((prev) => {
        if (!prev) return prev;
        const sortOps = (list: TallerBoxOperario[]) =>
          [...list].sort((a, b) =>
            a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' })
          );

        const nextZoneMap = prev.taller_zone_map
          ? {
              ...prev.taller_zone_map,
              boxes: prev.taller_zone_map.boxes.map((b) => {
                const filtered = (b.operarios || []).filter((o) => o.id !== operarioId);
                if (targetBoxId && b.box_id === targetBoxId) {
                  return {
                    ...b,
                    operarios: sortOps([...filtered, opEntry!]),
                  };
                }
                return { ...b, operarios: filtered };
              }),
              sin_box: {
                adentro: prev.taller_zone_map.sin_box?.adentro || [],
                afuera: prev.taller_zone_map.sin_box?.afuera || [],
                operarios:
                  targetBoxId === null
                    ? sortOps([
                        ...(prev.taller_zone_map.sin_box?.operarios || []).filter(
                          (o) => o.id !== operarioId
                        ),
                        opEntry!,
                      ])
                    : (prev.taller_zone_map.sin_box?.operarios || []).filter(
                        (o) => o.id !== operarioId
                      ),
              },
            }
          : prev.taller_zone_map;

        const nextCatalog = prev.catalog
          ? {
              ...prev.catalog,
              usuarios: prev.catalog.usuarios.map((u) =>
                u.id === operarioId
                  ? { ...u, box_id: targetBoxId, box_name: targetBoxName }
                  : u
              ),
            }
          : prev.catalog;

        const nextActivos = targetBoxId
          ? prev.activos.map((c) => {
              if (
                c.box_id === targetBoxId &&
                Boolean(c.inicio_at) &&
                !c.salida_at &&
                !(c.usuarios_ids || []).includes(operarioId)
              ) {
                return {
                  ...c,
                  usuarios_ids: [...(c.usuarios_ids || []), operarioId],
                  usuarios_nombres: [...(c.usuarios_nombres || []), opEntry!.nombre_usuario],
                };
              }
              return c;
            })
          : prev.activos;

        return {
          ...prev,
          activos: nextActivos,
          taller_zone_map: nextZoneMap,
          catalog: nextCatalog,
        };
      });

      try {
        const res = await reasignarBoxOperario(operarioId, targetBoxId);
        const resolvedBoxName = res.operario.box_name || targetBoxName;
        const assignedCount = res.assignedProcesosIds?.length ?? 0;
        toast.success(
          targetBoxId
            ? assignedCount > 0
              ? `${opEntry.nombre_usuario} asignado a ${resolvedBoxName} (+${assignedCount} ${
                  assignedCount === 1 ? 'unidad en proceso' : 'unidades en proceso'
                })`
              : `${opEntry.nombre_usuario} asignado a ${resolvedBoxName}`
            : `${opEntry.nombre_usuario} quedó sin box`
        );
        void refreshBoard();
      } catch (err) {
        console.error('Error reasignando operario de box:', err);
        setBoard(prevBoard);
        toast.error(
          toFriendlyErrorMessage(err, 'No pudimos cambiar el box del operario.')
        );
        if (err instanceof PlaneacionApiError && err.status === 401) {
          clearTallerUser();
          clearBoardCache();
          setUser(null);
          setAuthError(err.message);
        }
      } finally {
        setBusyOperarioIds((prev) => {
          const copy = { ...prev };
          delete copy[operarioId];
          return copy;
        });
      }
    },
    [user, isEncargado, busyOperarioIds, sectorBoxes, unassignedOperarios, board, refreshBoard]
  );

  const handleRemoveOperarioFromProceso = useCallback(
    async (procesoId: string, operarioId: string, operarioNombre: string) => {
      if (!user || !isEncargado || busyIds[procesoId]) return;

      const prevBoard = board;
      setItemBusy(procesoId, true);

      setBoard((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          activos: prev.activos.map((c) => {
            if (c.proceso_id !== procesoId) return c;
            const currentIds = c.usuarios_ids || [];
            const currentNames = c.usuarios_nombres || [];
            const nextIds: string[] = [];
            const nextNames: string[] = [];
            currentIds.forEach((uid, idx) => {
              if (uid !== operarioId) {
                nextIds.push(uid);
                if (currentNames[idx] !== undefined) {
                  nextNames.push(currentNames[idx]);
                }
              }
            });
            return {
              ...c,
              usuarios_ids: nextIds,
              usuarios_nombres: nextNames,
            };
          }),
        };
      });

      try {
        await quitarOperarioDeProceso(procesoId, operarioId);
        toast.success(`Quitaste a ${operarioNombre} de esta unidad`);
        void refreshBoard();
      } catch (err) {
        console.error('Error quitando operario del proceso:', err);
        setBoard(prevBoard);
        toast.error(
          toFriendlyErrorMessage(err, 'No pudimos quitar al operario de esta unidad.')
        );
        if (err instanceof PlaneacionApiError && err.status === 401) {
          clearTallerUser();
          clearBoardCache();
          setUser(null);
          setAuthError(err.message);
        }
      } finally {
        setItemBusy(procesoId, false);
      }
    },
    [user, isEncargado, busyIds, board, setItemBusy, refreshBoard]
  );

  // ============================================================================
  // 1. UI LOGIN (Delimitado a base.usuarios_taller)
  // ============================================================================
  if (!user) {
    return (
      <div className="min-h-screen w-full bg-[#070A0F] text-[#F3F4F6] flex items-center justify-center p-4 select-none">
        <div className="w-full max-w-[380px] bg-[#0E131E] border border-slate-700 rounded-xl p-7 shadow-2xl">
          <div className="text-center mb-6">
            <div className="w-12 h-12 bg-[#10B981]/10 border border-[#10B981]/40 rounded-xl inline-flex items-center justify-center mb-3 text-[#10B981]">
              <KeyRound size={24} strokeWidth={2} aria-hidden="true" focusable="false" />
            </div>
            <h1 className="text-lg font-black tracking-wider text-white uppercase font-numeric">
              TALLER · ACCESO
            </h1>
          </div>

          {authError && (
            <div className="mb-4 p-3 bg-red-950/40 border border-red-500/40 rounded-xl flex items-center gap-2 text-xs text-red-200">
              <AlertCircle size={18} strokeWidth={2} aria-hidden="true" focusable="false" className="shrink-0 text-red-400" />
              <span className="leading-tight">{authError}</span>
            </div>
          )}

          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="taller-username"
                className="block text-[11px] font-bold uppercase tracking-wider text-slate-300 mb-1.5 font-numeric"
              >
                USUARIO
              </label>
              <input
                id="taller-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="USUARIO"
                autoFocus
                autoComplete="username"
                className="w-full h-12 px-4 bg-[#141A26] border border-slate-500 rounded-lg text-white text-base sm:text-sm font-numeric font-semibold tracking-wide focus-visible:outline-none focus:border-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0E131E] transition-colors placeholder:text-slate-400"
              />
            </div>

            <div>
              <label
                htmlFor="taller-password"
                className="block text-[11px] font-bold uppercase tracking-wider text-slate-300 mb-1.5 font-numeric"
              >
                CONTRASEÑA
              </label>
              <div className="relative">
                <input
                  id="taller-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  className="w-full h-12 px-4 pr-12 sm:pr-11 bg-[#141A26] border border-slate-500 rounded-lg text-white text-base sm:text-sm font-numeric font-semibold tracking-widest focus-visible:outline-none focus:border-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0E131E] transition-colors placeholder:text-slate-400"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="w-11 h-11 sm:w-8 sm:h-8 inline-flex items-center justify-center rounded-md absolute right-1 sm:right-2 top-1/2 -translate-y-1/2 text-slate-300 hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#141A26]"
                  aria-label="Mostrar u ocultar contraseña"
                >
                  {showPassword ? (
                    <EyeOff size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                  ) : (
                    <Eye size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={authLoading || !username.trim() || !password}
              className="w-full h-12 px-6 bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-50 text-white font-semibold text-base sm:text-sm tracking-wider uppercase rounded-lg border border-transparent transition-all flex items-center justify-center gap-2.5 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0E131E]"
            >
              {authLoading ? (
                <>
                  <Loader2
                    size={18}
                    strokeWidth={2}
                    aria-hidden="true"
                    focusable="false"
                    className="animate-spin shrink-0"
                  />
                  <span>VERIFICANDO...</span>
                </>
              ) : (
                <>
                  <span>INGRESAR</span>
                  <ArrowRight size={20} strokeWidth={2} aria-hidden="true" focusable="false" />
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const zonaLabelNav =
    board?.taller_zone_map?.zone_name?.trim() ||
    user.zone_name?.trim() ||
    activeZoneLabel ||
    'Sin asignar';

  // Auto-ubicación por UUID del usuario (/db-render-arch + /ui-design-system):
  // Para operario con box_id, los ingresos desde fuera del contenedor zona se dirigen
  // automáticamente a su propio box; dentro del contenedor zona puede mover al box destino.
  const resolveZoneDropTarget = (slotBoxId: string | null, estado: EstadoBox): DropTarget => ({
    col: 'INICIO',
    boxId:
      !isEncargado && user.box_id && dragging?.sourceCol !== 'INICIO'
        ? user.box_id
        : slotBoxId,
    estado,
  });

  // ============================================================================
  // 2. DESKTOP: NAVBAR (Usuario, Zona, Salir) + GRID x9 (1-7-1) + DOCK PENDIENTE
  // ============================================================================
  return (
    <div className="h-screen w-full bg-[#070A0F] text-[#F3F4F6] flex flex-col overflow-hidden select-none">
      {/* Navbar minimalista: Usuario, Rol Badge, Zona y Salir */}
      <nav className="h-12 bg-[#0B0F17] border-b border-slate-800 px-5 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <div className="flex items-center gap-2 text-xs shrink-0">
            <User size={16} strokeWidth={2} aria-hidden="true" focusable="false" className="text-[#10B981]" />
            <span className="text-slate-400 font-bold uppercase text-[11px]">USUARIO:</span>
            <span className="font-bold text-white">{user.nombre_usuario}</span>
            {isEncargado && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/45 text-emerald-300 font-bold text-[11px] tracking-wider uppercase">
                <ShieldCheck size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>ENCARGADO</span>
              </span>
            )}
          </div>

          <div className="h-4 w-[1px] bg-slate-700 shrink-0" />

          <div className="flex items-center gap-2 text-xs shrink-0">
            <MapPin size={16} strokeWidth={2} aria-hidden="true" focusable="false" className="text-[#10B981]" />
            <span className="text-slate-400 font-bold uppercase text-[11px]">ZONA:</span>
            <span className="font-bold text-emerald-300">{zonaLabelNav}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isEncargado && (
            <MisTareasDropdown
              items={myZoneTasks}
              theme="dark"
              onSelectItem={handleLocateMyTask}
            />
          )}

          <button
            type="button"
            onClick={handleLogout}
            className="h-8 px-3 rounded-md bg-transparent hover:bg-red-950/50 border border-slate-500 hover:border-red-400/75 text-slate-100 hover:text-red-200 text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B0F17] shrink-0"
          >
            <LogOut size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
            <span>Salir</span>
          </button>
        </div>
      </nav>

      {/* Body: Grid x9 de 2 columnas (8fr 1fr <-> 7fr 2fr: Boxes + Terminado) + Dock Horizontal PENDIENTE Abajo */}
      <main className="flex-1 min-h-0 p-3 flex flex-col gap-3 overflow-hidden">
        {(() => {
          const isTerminadoExpanded =
            hoveredCol === 'SALIDA' ||
            (dragOverTarget?.col === 'SALIDA' &&
              dragging !== null &&
              canDropTarget(dragging, { col: 'SALIDA' }, isEncargado)) ||
            dragging?.sourceCol === 'SALIDA' ||
            Object.keys(deployedCardIds.SALIDA).length > 0;
          return (
            <div
              ref={setGridScrollRef}
              className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[minmax(0,3fr)_minmax(0,1fr)] lg:grid-cols-[minmax(0,8fr)_minmax(0,1fr)] gap-3 overflow-y-auto md:overflow-hidden no-scrollbar"
            >
              {OPERATIONAL_COLUMNS.map((col) => {
                const items = columnsData[col.id];
                const isZoneMatrix = col.id === 'INICIO';
                const columnTitle = isZoneMatrix ? activeZoneLabel : col.title;

                if (isZoneMatrix) {
                  return (
                    <ZoneBoxMatrixContainer
                      key={col.id}
                      zoneLabel={columnTitle}
                      zoneSubtitle={`Trabajando en boxes de ${zonaLabelNav}`}
                      totalCount={items.length}
                      slots={zoneBoxSlots}
                      circuitosTimelines={board?.circuitos_timelines}
                      colSpanClass={`min-w-0 transition-opacity duration-150 ${isTerminadoExpanded ? 'md:opacity-55' : ''}`}
                      borderIdle={col.borderIdle}
                      borderOver={col.borderOver}
                      countClass={col.countClass}
                      defaultDropBoxId={
                        !isEncargado && user.box_id
                          ? user.box_id
                          : zoneBoxSlots[0]?.boxId ?? null
                      }
                      busyIds={busyIds}
                      currentUserId={user?.id}
                      highlightedCardId={highlightedCardId}
                      justLandedCardId={justLandedCardId}
                      busyAsignacionProcesoId={busyAsignacionProcesoId}
                      onCompleteAsignacion={handleCompleteAsignacion}
                      isDragging={dragging !== null}
                      dragOverTarget={dragOverTarget}
                      canDropOnTarget={(target: ZoneDropTarget) => {
                        if (dragging === null || !canDropTarget(dragging, target, isEncargado)) return false;
                        if (target.col === 'INICIO' && target.boxId && target.estado) {
                          const targetBox = sectorBoxes.find((b) => b.id === target.boxId);
                          if (targetBox) {
                            if (target.estado === 'adentro' && targetBox.permite_adentro === false) {
                              return false;
                            }
                            if (target.estado === 'afuera' && targetBox.permite_afuera === false) {
                              return false;
                            }
                          }
                        }
                        return true;
                      }}
                      resolveDropTarget={resolveZoneDropTarget}
                      onTargetDragOver={handleTargetDragOver}
                      onTargetDrop={handleTargetDrop}
                      onClearDragOver={() => setDragOverTarget(null)}
                      onNoteAdded={handleNoteSynced}
                      onUndoCard={isEncargado ? handleUndoCard : undefined}
                      onDragStart={handleDragStart}
                      onDragEnd={handleDragEnd}
                      canManageOperarios={isEncargado}
                      busyOperarioIds={busyOperarioIds}
                      unassignedOperarios={unassignedOperarios}
                      onMoveOperarioToBox={handleMoveOperarioToBox}
                      onRemoveOperarioFromProceso={
                        isEncargado ? handleRemoveOperarioFromProceso : undefined
                      }
                    />
                  );
                }

                const sideCol = 'SALIDA' as const;
                const colTarget: DropTarget = { col: col.id };
                const isOver =
                  dragOverTarget?.col === col.id &&
                  dragging !== null &&
                  canDropTarget(dragging, colTarget, isEncargado);
                const isColExpanded = isTerminadoExpanded;
                const sideSubtitle = `Finalizadas en ${zonaLabelNav}`;

                return (
                  <div
                    key={col.id}
                    className="relative h-full min-h-[220px] md:min-h-0 min-w-0"
                  >
                  <section
                    data-taller-col={col.id}
                    onMouseEnter={() => handleSideMouseEnter(sideCol)}
                    onMouseLeave={() => handleSideMouseLeave(sideCol)}
                    onDragOver={(e) => handleTargetDragOver(e, colTarget)}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        if (dragOverTarget?.col === col.id) setDragOverTarget(null);
                      }
                    }}
                    onDrop={(e) => handleTargetDrop(e, colTarget)}
                    className={`h-full min-h-[220px] md:min-h-0 min-w-0 overflow-hidden rounded-2xl p-2.5 flex flex-col transition-[border-color,background-color] duration-150 ${
                      isColExpanded
                        ? 'md:absolute md:inset-y-0 md:right-0 md:z-30 md:w-[340px] bg-[#0F1623] border-slate-500 shadow-[-16px_0_36px_-6px_rgba(0,0,0,0.72)] animate-overlay-pop-left'
                        : ''
                    } ${
                      isOver ? `ui-stroke-dashed ${col.borderOver}` : `border ${col.borderIdle}`
                    }`}
                  >
                    {/* Header de Contenedor con subtítulo explícito de zona */}
                    <div
                      title={sideSubtitle}
                      className="flex flex-col pb-2 mb-2.5 border-b border-slate-800 shrink-0"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <h2
                          className={`font-helvetica font-bold tracking-wide text-white uppercase truncate transition-[font-size] ${SMOOTH_EASE} ${
                            isColExpanded ? 'text-sm' : 'text-xs lg:text-[13px]'
                          }`}
                        >
                          {columnTitle}
                        </h2>

                        <span
                          key={`side-count-${col.id}-${items.length}`}
                          className={`animate-counter-bump font-numeric tabular-nums text-xs font-semibold shrink-0 ${col.countClass}`}
                        >
                          {items.length}
                        </span>
                      </div>
                      <div
                        aria-hidden={!isColExpanded}
                        className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
                          isColExpanded
                            ? 'grid-rows-[1fr] opacity-100 mt-0.5'
                            : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                        }`}
                      >
                        <span className="overflow-hidden min-h-0 text-[11px] text-slate-400 leading-tight truncate">
                          {sideSubtitle}
                        </span>
                      </div>
                    </div>

                    {/* Drop Hint suave (acordeón sin salto brusco de cards) */}
                    <div
                      aria-hidden={!isOver}
                      className={`grid transition-[grid-template-rows,opacity,margin] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none shrink-0 ${
                        isOver
                          ? 'grid-rows-[1fr] opacity-100 mb-2.5'
                          : 'grid-rows-[0fr] opacity-0 mb-0 pointer-events-none'
                      }`}
                    >
                      <div className="overflow-hidden min-h-0">
                        <div className="px-2.5 py-1.5 rounded-xl ui-stroke-dashed-subtle border-white/30 bg-white/5 text-[11px] font-semibold text-center text-white">
                          {col.dropHint}
                        </div>
                      </div>
                    </div>

                    {/* Lista de Cards */}
                    <DragScrollContainer
                      vertical
                      edgePx={110}
                      maxSpeedPxPerSec={560}
                      topAllowancePx={44}
                      bottomAllowancePx={18}
                      className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5 no-scrollbar"
                    >
                      {items.length === 0 ? (
                        <div className="h-full min-h-[120px] flex flex-col items-center justify-center text-center px-1 text-slate-400 text-xs">
                          <span>Sin unidades</span>
                          <div
                            aria-hidden={!isColExpanded}
                            className={`grid transition-[grid-template-rows,opacity,margin] ${SMOOTH_EASE} ${
                              isColExpanded
                                ? 'grid-rows-[1fr] opacity-100 mt-1'
                                : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                            }`}
                          >
                            <span className="overflow-hidden min-h-0 text-[11px] text-slate-400">
                              Arrastrá una unidad acá
                            </span>
                          </div>
                        </div>
                      ) : (
                        items.map((item) => (
                          <TallerUnitCard
                            key={item.id}
                            item={item}
                            timelineSteps={
                              item.circuito_id
                                ? board?.circuitos_timelines?.[item.circuito_id]
                                : undefined
                            }
                            isBusy={Boolean(busyIds[item.id])}
                            currentUserId={user?.id}
                            isHighlighted={Boolean(highlightedCardId && highlightedCardId === item.id)}
                            isJustLanded={Boolean(justLandedCardId && justLandedCardId === item.id)}
                            busyAsignacionProcesoId={busyAsignacionProcesoId}
                            onCompleteAsignacion={handleCompleteAsignacion}
                            isContainerHovered={isColExpanded}
                            onDeployChange={(id, isDeployed) =>
                              handleCardDeployChange(sideCol, id, isDeployed)
                            }
                            onNoteAdded={handleNoteSynced}
                            onDragStart={handleDragStart}
                            onDragEnd={handleDragEnd}
                          />
                        ))
                      )}
                    </DragScrollContainer>
                  </section>
                  </div>
                );
              })}
            </div>
          );
        })()}

        {/* Dock Inferior Horizontal: 1 · HOLD (zoomed out: solo patentes, hover: +ubicacion/tz/ultima nota, deployed: todo) */}
        {(() => {
          const holdItems = columnsData.HOLD;
          const holdTarget: DropTarget = { col: 'HOLD' };
          const isOverHold =
            dragOverTarget?.col === 'HOLD' &&
            dragging !== null &&
            canDropTarget(dragging, holdTarget, isEncargado);
          const hasDeployedHold = Object.keys(deployedCardIds.HOLD).length > 0;
          const isHoldExpanded =
            isHoldHovered ||
            isOverHold ||
            dragging?.sourceCol === 'HOLD' ||
            hasDeployedHold;

          return (
            <section
              data-taller-col="HOLD"
              onMouseEnter={handleHoldMouseEnter}
              onMouseLeave={handleHoldMouseLeave}
              onDragOver={(e) => handleTargetDragOver(e, holdTarget)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  if (dragOverTarget?.col === 'HOLD') setDragOverTarget(null);
                }
              }}
              onDrop={(e) => handleTargetDrop(e, holdTarget)}
              className={`w-full shrink-0 rounded-2xl transition-[border-color,background-color] duration-150 flex flex-col overflow-hidden ${
                holdItems.length === 0 ? 'h-[140px]' : 'h-[194px]'
              } ${
                isOverHold
                  ? `ui-stroke-dashed ${HOLD_CONFIG.borderOver}`
                  : `border ${HOLD_CONFIG.borderIdle}`
              }`}
            >
              {/* Header semántico accesible + subtítulo explícito de zona */}
              <button
                type="button"
                aria-expanded={isHoldExpanded}
                onClick={() => setIsHoldHovered((prev) => !prev)}
                className="w-full min-h-[40px] py-1.5 px-4 flex items-center justify-between gap-3 border-b border-slate-800 bg-[#0A0E15]/95 hover:bg-slate-900/70 shrink-0 cursor-pointer select-none text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400"
              >
                <div className="flex items-baseline gap-2.5 min-w-0">
                  <h2 className="font-helvetica font-bold text-sm tracking-wide text-white uppercase shrink-0">
                    {HOLD_CONFIG.title}
                  </h2>
                  <span className="text-[11px] text-slate-400 truncate">
                    Unidades con tareas pendientes para {zonaLabelNav}
                  </span>
                </div>

                <span
                  key={`hold-count-${holdItems.length}`}
                  className={`animate-counter-bump font-numeric tabular-nums text-xs font-bold px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/40 shrink-0 ${HOLD_CONFIG.countClass}`}
                >
                  {holdItems.length}
                </span>
              </button>

              {/* Drop hint suave al arrastrar sobre HOLD */}
              <div
                aria-hidden={!isOverHold}
                className={`grid transition-[grid-template-rows,opacity,margin] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none shrink-0 ${
                  isOverHold
                    ? 'grid-rows-[1fr] opacity-100 mx-3 mt-2'
                    : 'grid-rows-[0fr] opacity-0 mx-3 mt-0 pointer-events-none'
                }`}
              >
                <div className="overflow-hidden min-h-0">
                  <div className="px-3 py-1.5 rounded-lg ui-stroke-dashed-subtle border-amber-400/50 bg-amber-500/10 text-[11px] font-semibold text-center text-amber-200">
                    {HOLD_CONFIG.dropHint}
                  </div>
                </div>
              </div>

              {/* Lista Horizontal de Cards Independientes (hover individual sin empujar tarjetas vecinas) */}
              <div
                ref={setHoldScrollRef}
                onWheel={handleHoldWheel}
                className={`px-3 py-2 flex flex-row gap-2.5 overflow-x-auto overflow-y-hidden no-scrollbar ${
                  holdItems.length === 0 ? 'min-h-[92px] items-center justify-center' : 'items-start'
                }`}
              >
                {holdItems.length === 0 ? (
                  <div className="w-full h-full flex items-center justify-center text-slate-400 text-xs">
                    <span>Sin unidades preasignadas</span>
                  </div>
                ) : isEncargado ? (
                  (() => {
                    const { mine: myHoldItems, zone: zoneHoldItems } =
                      partitionPendientesByUserUuid(holdItems, user?.id);
                    const zoneHoldSectionLabel =
                      board?.taller_zone_map?.zone_name?.trim() ||
                      user.zone_name?.trim() ||
                      holdItems.find((h) => h.zone_name?.trim())?.zone_name?.trim() ||
                      activeZoneLabel ||
                      'Zona';
                    const renderTallerHoldCard = (item: TallerCardItem) => (
                      <TallerUnitCard
                        key={item.id}
                        item={item}
                        timelineSteps={
                          item.circuito_id
                            ? board?.circuitos_timelines?.[item.circuito_id]
                            : undefined
                        }
                        layout="horizontal"
                        isContainerHovered={false}
                        isBusy={Boolean(busyIds[item.id])}
                        currentUserId={user?.id}
                        isHighlighted={Boolean(highlightedCardId && highlightedCardId === item.id)}
                        isJustLanded={Boolean(justLandedCardId && justLandedCardId === item.id)}
                        busyAsignacionProcesoId={busyAsignacionProcesoId}
                        onCompleteAsignacion={handleCompleteAsignacion}
                        onDeployChange={(id, isDeployed) =>
                          handleCardDeployChange('HOLD', id, isDeployed)
                        }
                        onNoteAdded={handleNoteSynced}
                        onUndoCard={isEncargado ? handleUndoCard : undefined}
                        onDragStart={handleDragStart}
                        onDragEnd={handleDragEnd}
                      />
                    );
                    return (
                      <>
                        <div className="flex flex-col gap-1.5 shrink-0">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300 px-1">
                            Mis asignaciones ({myHoldItems.length})
                          </span>
                          <div className="flex flex-row gap-2.5 items-start">
                            {myHoldItems.length === 0 ? (
                              <div className="min-h-[92px] px-3 rounded-lg border border-dashed border-emerald-500/40 bg-emerald-500/5 flex items-center text-xs text-slate-300 whitespace-nowrap">
                                Sin asignaciones propias
                              </div>
                            ) : (
                              myHoldItems.map(renderTallerHoldCard)
                            )}
                          </div>
                        </div>

                        <div
                          className="self-stretch w-px bg-slate-700 mx-1 shrink-0"
                          aria-hidden="true"
                        />

                        <div className="flex flex-col gap-1.5 shrink-0">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300 px-1">
                            {zoneHoldSectionLabel} ({zoneHoldItems.length})
                          </span>
                          <div className="flex flex-row gap-2.5 items-start">
                            {zoneHoldItems.length === 0 ? (
                              <div className="min-h-[92px] px-3 rounded-lg border border-dashed border-amber-500/40 bg-amber-500/5 flex items-center text-xs text-slate-300 whitespace-nowrap">
                                Sin otras unidades en {zoneHoldSectionLabel}
                              </div>
                            ) : (
                              zoneHoldItems.map(renderTallerHoldCard)
                            )}
                          </div>
                        </div>
                      </>
                    );
                  })()
                ) : (
                  holdItems.map((item) => (
                    <TallerUnitCard
                      key={item.id}
                      item={item}
                      timelineSteps={
                        item.circuito_id
                          ? board?.circuitos_timelines?.[item.circuito_id]
                          : undefined
                      }
                      layout="horizontal"
                      isContainerHovered={false}
                      isBusy={Boolean(busyIds[item.id])}
                      currentUserId={user?.id}
                      isJustLanded={Boolean(justLandedCardId && justLandedCardId === item.id)}
                      busyAsignacionProcesoId={busyAsignacionProcesoId}
                      onCompleteAsignacion={handleCompleteAsignacion}
                      onDeployChange={(id, isDeployed) =>
                        handleCardDeployChange('HOLD', id, isDeployed)
                      }
                      onNoteAdded={handleNoteSynced}
                      onUndoCard={isEncargado ? handleUndoCard : undefined}
                      onDragStart={handleDragStart}
                      onDragEnd={handleDragEnd}
                    />
                  ))
                )}
              </div>
            </section>
          );
        })()}
      </main>

      {(() => {
        const displayMove = pendingMove || lastPendingMoveRef.current;
        return (
          <TallerConfirmMoveModal
            open={pendingMove !== null}
            kind={displayMove?.kind ?? 'MOVIMIENTO_BOX'}
            title={displayMove?.title ?? ''}
            unitLabel={displayMove?.unitLabel ?? ''}
            tractorPlate={displayMove?.tractorPlate}
            semiPlate={displayMove?.semiPlate}
            tractorN={displayMove?.tractorN}
            semiN={displayMove?.semiN}
            sourceBoxName={displayMove?.sourceBoxName}
            targetBoxName={displayMove?.targetBoxName}
            sourceUsers={displayMove?.sourceUsers}
            targetUsers={displayMove?.targetUsers}
            sourceEncargado={displayMove?.sourceEncargado}
            targetEncargado={displayMove?.targetEncargado}
            estadoAplicar={displayMove?.estadoAplicar ?? ''}
            rowEffectNote={displayMove?.rowEffectNote}
            ownOpenTask={displayMove?.ownOpenTask}
            completeOwnTaskChecked={displayMove?.completeOwnTaskChecked}
            onToggleCompleteOwnTask={(next) =>
              setPendingMove((prev) => (prev ? { ...prev, completeOwnTaskChecked: next } : prev))
            }
            otherPendingEncargados={displayMove?.otherPendingEncargados}
            isSubmitting={isConfirmingMove}
            onCancel={handleCancelPendingMove}
            onConfirm={handleConfirmPendingMove}
          />
        );
      })()}

      {tallerFlight && (
        <CardFlightPortal
          key={tallerFlight.key}
          tractorPlate={tallerFlight.tractorPlate}
          semiPlate={tallerFlight.semiPlate}
          tractorN={tallerFlight.tractorN}
          semiN={tallerFlight.semiN}
          fallbackLabel={tallerFlight.fallbackLabel}
          originRect={tallerFlight.originRect}
          theme="dark"
          mode="direct-fly"
          cardWidth={146}
          cardHeight={76}
          accent={tallerFlight.accent}
          getTargetRect={() => {
            const cardEl = document.querySelector(`[data-card-id="${tallerFlight.cardId}"]`);
            const cardRect = measureElementFlightRect(cardEl);
            if (cardRect) return cardRect;
            if (tallerFlight.targetCol === 'INICIO' && tallerFlight.targetBoxId) {
              const boxEl = document.querySelector(`[data-box-id="${tallerFlight.targetBoxId}"]`);
              const boxRect = measureElementFlightRect(boxEl);
              if (boxRect) return boxRect;
            }
            return measureElementFlightRect(
              document.querySelector(`[data-taller-col="${tallerFlight.targetCol}"]`)
            );
          }}
          onComplete={handleTallerFlightComplete}
        />
      )}
    </div>
  );
};
