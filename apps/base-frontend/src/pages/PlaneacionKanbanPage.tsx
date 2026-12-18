import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronRight,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { usePlaneacionKanban, type CatalogUnitItem } from '../hooks/usePlaneacionKanban';
import { useDragAutoScroll, useIsCardDragging } from '../hooks/useDragAutoScroll';
import { AutoScrollColumn } from '../components/common/AutoScrollColumn';
import { UnitLicensePlate } from '../components/common/UnitLicensePlate';
import { UnitPlaneacionCard } from '../components/kanban/UnitPlaneacionCard';
import { NewIngresoModal, type OriginRect } from '../components/kanban/NewIngresoModal';
import {
  IdleUnitsHorizontalDock,
  buildUnitFlightSignature,
  type IdleDockHandle,
} from '../components/kanban/IdleUnitsHorizontalDock';
import { FlyingCardTransition } from '../components/kanban/FlyingCardTransition';
import { CardFlightPortal } from '../components/common/CardFlightPortal';
import { AnimatedModalShell } from '../components/common/AnimatedModalShell';
import {
  buildPointOriginRect,
  measureElementFlightRect,
  type FlightRect,
} from '../utils/flightGeometry';
import { CoordinacionLoginWall } from '../components/kanban/CoordinacionLoginWall';
import { CoordinacionConfirmTerminarModal } from '../components/kanban/CoordinacionConfirmTerminarModal';
import { CoordinacionConfirmUndoModal } from '../components/kanban/CoordinacionConfirmUndoModal';
import { CoordinacionZoneMatrixView } from '../components/kanban/CoordinacionZoneMatrixView';
import { CoordinacionZoneDropOverlay } from '../components/kanban/CoordinacionZoneDropOverlay';
import { TENANT_UI_CONFIG } from '../config/tenantConfig';
import { toFriendlyErrorMessage } from '../utils/friendlyErrorCopy';
import {
  COORDINACION_AUTH_STORAGE_KEY,
  PlaneacionApiError,
  actualizarNumerosCircuito,
  actualizarProceso,
  altaCircuito,
  bajaCircuito,
  clearBoardCache,
  clearCoordinacionUser,
  crearHold,
  getSavedCoordinacionUser,
  logoutUsuarioCoordinacion,
  reordenarProcesosCircuito,
  salidaCircuitoTerminado,
  verificarAccesoCoordinacion,
} from '../services/planeacionApi';
import type {
  BoardResponse,
  CircuitoAbierto,
  PlaneacionCard,
  ProcesoNota,
  UsuarioCoordinacionSession,
} from '../types/planeacion';

type ZoneStageSectionKey = 'TRABAJANDO' | 'EN_ESPERA' | 'FINALIZO';

const DEFAULT_SECTION_OPEN: Record<ZoneStageSectionKey, boolean> = {
  TRABAJANDO: true,
  EN_ESPERA: false,
  FINALIZO: false,
};

interface FlyingCardState {
  key: string;
  unit: CatalogUnitItem;
  originRect: OriginRect;
}

interface BoardDropFlightState {
  key: string;
  tractorPlate: string;
  semiPlate: string;
  fallbackLabel: string;
  originRect: FlightRect;
  targetKind: 'zone' | 'terminados';
  targetZoneId?: string;
  targetCircuitoId?: string | null;
  accent: 'emerald' | 'amber' | 'rose';
}

interface PendingTerminarState {
  payload: Record<string, any>;
  resolvedCircuitoId: string | null;
  originRect: FlightRect | null;
  unitLabel: string;
  tractorPlate: string;
  semiPlate: string;
  tractorN: string | null;
  semiN: string | null;
  sourceStageLabel: string;
  activeProcesosCount: number;
  holdsCount: number;
  finalizadosCount: number;
  affectedZones: string[];
}

export const PlaneacionKanbanPage: React.FC = () => {
  const queryClient = useQueryClient();
  const [coordUser, setCoordUser] = useState<UsuarioCoordinacionSession | null>(() =>
    getSavedCoordinacionUser()
  );
  const [authStatus, setAuthStatus] = useState<'checking' | 'authenticated' | 'unauthenticated'>(
    'checking'
  );

  const {
    searchQuery,
    setSearchQuery,
    columns,
    idleItems,
    idleCounts,
    availableCatalogUnits,
    circuitosAbiertos,
    circuitosTerminados,
    circuitosTimelines,
    activos,
    holds,
    catalog,
    activosCount,
    isLoading,
    error: boardError,
    refresh,
    optimisticMoveFinalizadoToHold,
    optimisticCloneActiveToHold,
    optimisticCloneHoldToZone,
    optimisticAddCircuitoIdle,
    reconcileTempCircuito,
    optimisticPromoteCircuitoToHold,
    optimisticRemoveCircuito,
    optimisticRemoveTerminado,
    optimisticRemoveCard,
    optimisticUndoCard,
    optimisticSyncCircuitoNotes,
    optimisticReorderCircuitoTimeline,
    optimisticUpdateCircuitoNumeros,
    rollbackBoard,
  } = usePlaneacionKanban(
    authStatus === 'authenticated' || (authStatus === 'checking' && Boolean(coordUser))
  );

  const [hoveredColId, setHoveredColId] = useState<string | null>(null);
  const [focusedColId, setFocusedColId] = useState<string | null>(null);
  const [activeZoneViewId, setActiveZoneViewId] = useState<string | null>(null);
  const [activeZoneDragPayload, setActiveZoneDragPayload] = useState<Record<string, any> | null>(
    null
  );
  const openZoneDropTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dragOverZoneId, setDragOverZoneId] = useState<string | null>(null);
  const [dragOverPreasignadoZoneId, setDragOverPreasignadoZoneId] = useState<string | null>(null);
  const [isDragOverEgreso, setIsDragOverEgreso] = useState(false);
  const [isNewIngresoOpen, setIsNewIngresoOpen] = useState(false);
  const [pendingTerminar, setPendingTerminar] = useState<PendingTerminarState | null>(null);
  const [retiringTerminadoId, setRetiringTerminadoId] = useState<string | null>(null);

  const handleSalidaTerminado = useCallback(
    async (circ: { circuito_id: string; tractor_plate?: string; semi_plate?: string; n_ute?: string }) => {
      if (!circ?.circuito_id || retiringTerminadoId === circ.circuito_id) return;
      const label =
        [circ.tractor_plate, circ.semi_plate].filter(Boolean).join(' / ') ||
        (circ.n_ute ? `UTE ${circ.n_ute}` : 'Unidad');
      setRetiringTerminadoId(circ.circuito_id);
      const prevBoard = optimisticRemoveTerminado(circ.circuito_id);
      try {
        await salidaCircuitoTerminado(circ.circuito_id);
        toast.success(`Salida registrada para ${label}`);
      } catch (err) {
        rollbackBoard(prevBoard);
        toast.error(toFriendlyErrorMessage(err, 'No pudimos retirar la unidad de Terminados.'));
      } finally {
        setRetiringTerminadoId((curr) => (curr === circ.circuito_id ? null : curr));
      }
    },
    [optimisticRemoveTerminado, retiringTerminadoId, rollbackBoard]
  );
  const [isTerminating, setIsTerminating] = useState(false);
  const [pendingZoneDrop, setPendingZoneDrop] = useState<{
    zoneId: string;
    zoneName: string;
    isPreasignadoSection: boolean;
    data: Record<string, any>;
    originRect: FlightRect;
    encargados: Array<{ id: string; nombre_usuario: string; boxLabels: string[] }>;
    assignedEncargadoIds: Set<string>;
    selectedEncargadoIds: string[];
  } | null>(null);
  const lastZoneDropRef = useRef<NonNullable<typeof pendingZoneDrop> | null>(null);
  if (pendingZoneDrop) {
    lastZoneDropRef.current = pendingZoneDrop;
  }

  // Estandarización por datos (0 reglas hardcodeadas por nombre de zona):
  // toda zona con >1 encargado_zona abre el selector múltiple sobre la única card de esa zona.
  const multiEncargadosByZoneId = useMemo(() => {
    const map = new Map<
      string,
      Array<{ id: string; nombre_usuario: string; boxLabels: string[] }>
    >();
    const zones = catalog?.zones || [];
    const boxes = catalog?.boxes || [];
    const usuarios = catalog?.usuarios || [];
    const boxNameById = new Map(boxes.map((b) => [b.id, b.box_name]));

    for (const z of zones) {
      const encargados = usuarios
        .filter((u) => u.rol === 'encargado_zona' && u.zone_id === z.id)
        .map((u) => {
          const ids =
            u.box_ids && u.box_ids.length > 0 ? u.box_ids : u.box_id ? [u.box_id] : [];
          const boxLabels = ids
            .map((bid) => boxNameById.get(bid))
            .filter((name): name is string => Boolean(name))
            .sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
          return {
            id: u.id,
            nombre_usuario: u.nombre_usuario,
            boxLabels,
          };
        })
        .sort((a, b) => a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' }));

      if (encargados.length > 1) {
        map.set(z.id, encargados);
      }
    }
    return map;
  }, [catalog?.zones, catalog?.boxes, catalog?.usuarios]);
  const [pinnedCardIds, setPinnedCardIds] = useState<Record<string, boolean>>({});
  const [sectionOpenOverrides, setSectionOpenOverrides] = useState<Record<string, boolean>>({});

  const toggleZoneSection = useCallback((colId: string, section: ZoneStageSectionKey) => {
    const key = `${colId}:${section}`;
    setSectionOpenOverrides((prev) => {
      const current = prev[key] !== undefined ? prev[key] : DEFAULT_SECTION_OPEN[section];
      return { ...prev, [key]: !current };
    });
  }, []);

  const isZoneSectionOpen = useCallback(
    (colId: string, section: ZoneStageSectionKey, sectionCards: PlaneacionCard[]) => {
      if (sectionCards.some((c) => Boolean(pinnedCardIds[c.proceso_id]))) return true;
      if (searchQuery.trim().length > 0 && sectionCards.length > 0) return true;
      const key = `${colId}:${section}`;
      return sectionOpenOverrides[key] !== undefined
        ? sectionOpenOverrides[key]
        : DEFAULT_SECTION_OPEN[section];
    },
    [pinnedCardIds, searchQuery, sectionOpenOverrides]
  );

  const [flyingCard, setFlyingCard] = useState<FlyingCardState | null>(null);
  const [boardDropFlight, setBoardDropFlight] = useState<BoardDropFlightState | null>(null);
  const [justLandedUnitKey, setJustLandedUnitKey] = useState<string | null>(null);
  const [justLandedZoneKey, setJustLandedZoneKey] = useState<string | null>(null);
  const [justLandedTerminadoId, setJustLandedTerminadoId] = useState<string | null>(null);

  const idleDockRef = useRef<IdleDockHandle | null>(null);
  const pendingAltaByTempIdRef = useRef<Map<string, Promise<CircuitoAbierto | null>>>(new Map());
  const landedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoneLandedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const terminadoLandedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const colEnterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const colLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDroppedColRef = useRef<string | null>(null);

  const isCardDragging = useIsCardDragging();
  const { setRef: setBoardScrollRef, nodeRef: boardScrollRef } = useDragAutoScroll<HTMLDivElement>({
    horizontal: true,
    edgeRatio: 1.5 / 9,
    minEdgePx: 120,
    edgePx: 260,
    maxSpeedPxPerSec: 620,
    leftAllowancePx: 28,
    rightAllowancePx: 28,
  });

  const handleBoardWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const el = boardScrollRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 2) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;

    if (!e.shiftKey && e.target instanceof HTMLElement) {
      const verticalScroller = e.target.closest('.overflow-y-auto') as HTMLElement | null;
      if (verticalScroller && el.contains(verticalScroller)) {
        if (verticalScroller.scrollHeight - verticalScroller.clientHeight > 2) {
          return;
        }
      }
    }

    el.scrollLeft += e.deltaY;
  }, [boardScrollRef]);

  useEffect(() => {
    if (isCardDragging) {
      lastDroppedColRef.current = null;
      if (colEnterTimerRef.current) {
        clearTimeout(colEnterTimerRef.current);
        colEnterTimerRef.current = null;
      }
      if (colLeaveTimerRef.current) {
        clearTimeout(colLeaveTimerRef.current);
        colLeaveTimerRef.current = null;
      }
      setHoveredColId(null);
      setFocusedColId(null);
      return;
    }
    setDragOverZoneId(null);
    setDragOverPreasignadoZoneId(null);
    setIsDragOverEgreso(false);
    setHoveredColId(null);
  }, [isCardDragging]);

  const forceAuthLogout = useCallback(
    (message?: string, notifyServer = false) => {
      if (notifyServer) {
        void logoutUsuarioCoordinacion();
      } else {
        clearCoordinacionUser();
        clearBoardCache();
      }
      queryClient.removeQueries({ queryKey: ['planeacion'] });
      setCoordUser(null);
      setAuthStatus('unauthenticated');
      if (message) {
        toast.error(message);
      }
    },
    [queryClient]
  );

  // Verificación persistente de sesión en dispositivo (Cookie HttpOnly + Token + LocalStorage)
  useEffect(() => {
    if (authStatus !== 'checking') return;
    const saved = coordUser || getSavedCoordinacionUser();

    let active = true;
    verificarAccesoCoordinacion(saved?.id)
      .then((res) => {
        if (!active) return;
        if (res.authorized && res.user) {
          setCoordUser(res.user);
          setAuthStatus('authenticated');
        } else if (res.transientError && saved?.id) {
          // Error transitorio (cold start / red): conservar sesión persistida del dispositivo
          setCoordUser(saved);
          setAuthStatus('authenticated');
        } else {
          clearCoordinacionUser();
          clearBoardCache();
          queryClient.removeQueries({ queryKey: ['planeacion'] });
          setCoordUser(null);
          setAuthStatus('unauthenticated');
        }
      })
      .catch(() => {
        if (!active) return;
        if (saved?.id) {
          setCoordUser(saved);
          setAuthStatus('authenticated');
        } else {
          setCoordUser(null);
          setAuthStatus('unauthenticated');
        }
      });

    return () => {
      active = false;
    };
  }, [authStatus, coordUser, queryClient]);

  // Sincronización de sesión entre pestañas del mismo dispositivo
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== COORDINACION_AUTH_STORAGE_KEY) return;
      const synced = getSavedCoordinacionUser();
      if (!synced) {
        clearBoardCache();
        queryClient.removeQueries({ queryKey: ['planeacion'] });
        setCoordUser(null);
        setAuthStatus('unauthenticated');
      } else {
        setCoordUser(synced);
        setAuthStatus('authenticated');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [queryClient]);

  useEffect(() => {
    if (
      boardError instanceof PlaneacionApiError &&
      (boardError.status === 401 || boardError.status === 403)
    ) {
      forceAuthLogout(
        authStatus === 'authenticated'
          ? boardError.message || 'Sesión inválida o sin acceso de Coordinación.'
          : undefined
      );
    }
  }, [authStatus, boardError, forceAuthLogout]);

  useEffect(() => {
    return () => {
      if (landedTimerRef.current) clearTimeout(landedTimerRef.current);
      if (zoneLandedTimerRef.current) clearTimeout(zoneLandedTimerRef.current);
      if (terminadoLandedTimerRef.current) clearTimeout(terminadoLandedTimerRef.current);
      if (colEnterTimerRef.current) clearTimeout(colEnterTimerRef.current);
      if (colLeaveTimerRef.current) clearTimeout(colLeaveTimerRef.current);
    };
  }, []);

  const clearZoneDragOverlay = useCallback(() => {
    if (openZoneDropTimerRef.current) {
      clearTimeout(openZoneDropTimerRef.current);
      openZoneDropTimerRef.current = null;
    }
    setActiveZoneDragPayload(null);
  }, []);

  useEffect(() => {
    if (activeZoneViewId === null) {
      clearZoneDragOverlay();
      return;
    }
    const handleWindowDragEnd = () => {
      window.setTimeout(() => {
        clearZoneDragOverlay();
      }, 0);
    };
    window.addEventListener('dragend', handleWindowDragEnd, false);
    return () => {
      window.removeEventListener('dragend', handleWindowDragEnd, false);
      if (openZoneDropTimerRef.current) {
        clearTimeout(openZoneDropTimerRef.current);
        openZoneDropTimerRef.current = null;
      }
    };
  }, [activeZoneViewId, clearZoneDragOverlay]);

  const orderedZonesForView = useMemo(
    () => columns.map((c) => ({ id: c.id, zone_name: c.title })),
    [columns]
  );

  const openZoneMatrixView = useCallback((zoneId: string) => {
    if (colEnterTimerRef.current) {
      clearTimeout(colEnterTimerRef.current);
      colEnterTimerRef.current = null;
    }
    if (colLeaveTimerRef.current) {
      clearTimeout(colLeaveTimerRef.current);
      colLeaveTimerRef.current = null;
    }
    setHoveredColId(null);
    setFocusedColId(null);
    setPinnedCardIds({});
    setActiveZoneViewId(zoneId);
  }, []);

  const handleColMouseEnter = useCallback((colId: string) => {
    if (isCardDragging) return;
    if (colLeaveTimerRef.current) {
      clearTimeout(colLeaveTimerRef.current);
      colLeaveTimerRef.current = null;
    }
    if (colEnterTimerRef.current) {
      clearTimeout(colEnterTimerRef.current);
      colEnterTimerRef.current = null;
    }
    colEnterTimerRef.current = setTimeout(() => {
      setHoveredColId(colId);
    }, 85);
  }, [isCardDragging]);

  const handleColMouseLeave = useCallback((colId: string) => {
    if (colEnterTimerRef.current) {
      clearTimeout(colEnterTimerRef.current);
      colEnterTimerRef.current = null;
    }
    if (colLeaveTimerRef.current) clearTimeout(colLeaveTimerRef.current);
    colLeaveTimerRef.current = setTimeout(() => {
      setHoveredColId((prev) => (prev === colId ? null : prev));
    }, 140);
  }, []);

  const handleCoordLogout = () => {
    forceAuthLogout(undefined, true);
  };

  const handleLoginAuthenticated = (user: UsuarioCoordinacionSession) => {
    clearBoardCache();
    setCoordUser(user);
    setAuthStatus('authenticated');
  };

  const handlePinChange = useCallback((cardId: string, isPinned: boolean) => {
    setPinnedCardIds((prev) => {
      const current = Boolean(prev[cardId]);
      if (current === isPinned) return prev;
      const next = { ...prev };
      if (isPinned) next[cardId] = true;
      else delete next[cardId];
      return next;
    });
  }, []);

  const handleNoteSynced = useCallback(
    (sync?: { procesoId: string; circuitoId?: string; notes: ProcesoNota[] }) => {
      if (sync?.notes) {
        optimisticSyncCircuitoNotes(sync.procesoId, sync.circuitoId, sync.notes);
      }
      refresh();
    },
    [optimisticSyncCircuitoNotes, refresh]
  );

  const [pendingUndoCard, setPendingUndoCard] = useState<PlaneacionCard | null>(null);

  const handleUndoCard = useCallback((card: PlaneacionCard) => {
    if (card.salida_at) return;
    const targetId = card.hold_id || card.proceso_id;
    if (!targetId || targetId.startsWith('temp_')) return;
    setPendingUndoCard(card);
  }, []);

  const handleConfirmUndoCard = useCallback(async () => {
    const card = pendingUndoCard;
    if (!card) return;
    setPendingUndoCard(null);
    if (card.salida_at) return;
    const isHold = Boolean(card.hold_id || card.etapa_ciclo === 'PLANIFICADO_HOLD');
    const targetId = card.hold_id || card.proceso_id;
    if (!targetId || targetId.startsWith('temp_')) return;

    const previousSnapshot = optimisticUndoCard(targetId, isHold);
    try {
      await actualizarProceso(targetId, { action: 'DESHACER' });
    } catch (err) {
      rollbackBoard(previousSnapshot);
      if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
        forceAuthLogout(err.message);
        return;
      }
      toast.error(toFriendlyErrorMessage(err, 'No pudimos quitar la unidad de la zona.'));
    }
  }, [pendingUndoCard, optimisticUndoCard, rollbackBoard, forceAuthLogout]);

  const executeAltaCircuito = useCallback(
    async (
      unit: CatalogUnitItem,
      tempId: string,
      previousSnapshot: BoardResponse | undefined
    ): Promise<CircuitoAbierto | null> => {
      try {
        const res = await altaCircuito({
          unidadId: unit.unidad_id,
          tractorId: unit.tractor_id,
          semiId: unit.semi_id,
        });
        reconcileTempCircuito(tempId, res.circuito);
        return res.circuito;
      } catch (err) {
        rollbackBoard(previousSnapshot);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return null;
        }
        toast.error(
          toFriendlyErrorMessage(err, 'No pudimos ingresar la unidad al tablero.')
        );
        refresh();
        return null;
      }
    },
    [reconcileTempCircuito, forceAuthLogout, rollbackBoard, refresh]
  );

  const handleSelectPlateUnit = useCallback(
    (unit: CatalogUnitItem, originRect: OriginRect) => {
      setIsNewIngresoOpen(false);
      idleDockRef.current?.focusTier('SIN_ASIGNACION');
      idleDockRef.current?.scrollToStart();

      const { tempId, previousSnapshot } = optimisticAddCircuitoIdle(unit);
      setFlyingCard({
        key: `${tempId}_${Date.now()}`,
        unit,
        originRect,
      });

      const altaPromise = executeAltaCircuito(unit, tempId, previousSnapshot).finally(() => {
        pendingAltaByTempIdRef.current.delete(tempId);
      });
      pendingAltaByTempIdRef.current.set(tempId, altaPromise);
    },
    [optimisticAddCircuitoIdle, executeAltaCircuito]
  );

  const handleFlightComplete = useCallback(() => {
    setFlyingCard((current) => {
      if (current) {
        const sig = buildUnitFlightSignature(current.unit);
        setJustLandedUnitKey(sig);
        if (landedTimerRef.current) clearTimeout(landedTimerRef.current);
        landedTimerRef.current = setTimeout(() => {
          setJustLandedUnitKey(null);
        }, 650);
      }
      return null;
    });
  }, []);

  const handleReorderCircuitoTimeline = useCallback(
    async (circuitoId: string, orderedPreasignadoIds: string[]) => {
      const prevBoard = optimisticReorderCircuitoTimeline(circuitoId, orderedPreasignadoIds);
      try {
        await reordenarProcesosCircuito(circuitoId, orderedPreasignadoIds);
      } catch (err) {
        rollbackBoard(prevBoard);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          clearCoordinacionUser();
          clearBoardCache();
          setCoordUser(null);
          setAuthStatus('unauthenticated');
          return;
        }
        toast.error(toFriendlyErrorMessage(err, 'No pudimos cambiar el orden de las zonas.'));
      }
    },
    [optimisticReorderCircuitoTimeline, rollbackBoard]
  );

  const handleUpdateCircuitoNumeros = useCallback(
    async (
      circuitoId: string,
      patch: { tractorN?: string | null; semiN?: string | null }
    ) => {
      const prevBoard = optimisticUpdateCircuitoNumeros(circuitoId, patch);
      try {
        await actualizarNumerosCircuito(circuitoId, patch);
      } catch (err) {
        rollbackBoard(prevBoard);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return;
        }
        toast.error(
          toFriendlyErrorMessage(err, 'No pudimos guardar el número de OT.')
        );
      }
    },
    [optimisticUpdateCircuitoNumeros, rollbackBoard, forceAuthLogout]
  );

  const handleBoardDropFlightComplete = useCallback(() => {
    setBoardDropFlight((current) => {
      if (current) {
        if (current.targetKind === 'zone' && current.targetZoneId) {
          const landKey = `${current.targetZoneId}:${current.targetCircuitoId || current.tractorPlate || current.semiPlate}`;
          setJustLandedZoneKey(landKey);
          if (zoneLandedTimerRef.current) clearTimeout(zoneLandedTimerRef.current);
          zoneLandedTimerRef.current = setTimeout(() => setJustLandedZoneKey(null), 580);
        } else if (current.targetKind === 'terminados' && current.targetCircuitoId) {
          setJustLandedTerminadoId(current.targetCircuitoId);
          if (terminadoLandedTimerRef.current) clearTimeout(terminadoLandedTimerRef.current);
          terminadoLandedTimerRef.current = setTimeout(() => setJustLandedTerminadoId(null), 620);
        }
      }
      return null;
    });
  }, []);

  const renderUnitCard = (card: PlaneacionCard, isZoneExpanded: boolean) => {
    const landMatch =
      justLandedZoneKey !== null &&
      (justLandedZoneKey === `${card.zone_id}:${card.circuito_id || ''}` ||
        justLandedZoneKey === `${card.zone_id}:${card.tractor_plate || card.semi_plate || ''}`);
    return (
      <UnitPlaneacionCard
        key={card.proceso_id}
        card={card}
        isZoneExpanded={isZoneExpanded}
        isJustLanded={landMatch}
        timelineSteps={card.circuito_id ? circuitosTimelines[card.circuito_id] : undefined}
        onReorderTimeline={handleReorderCircuitoTimeline}
        onPinChange={handlePinChange}
        onNoteAdded={handleNoteSynced}
        onUndoCard={handleUndoCard}
        onUpdateCircuitoNumeros={handleUpdateCircuitoNumeros}
      />
    );
  };

  const extractDragPayload = (e: React.DragEvent) => {
    try {
      const raw =
        e.dataTransfer?.getData('application/json') ||
        e.dataTransfer?.getData('text/plain') ||
        '';
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore parse errors
    }
    return ((window as unknown as Record<string, unknown>).__COORD_DRAG_PAYLOAD as Record<string, unknown>) || null;
  };

  const handleZoneMatrixCardDragStart = useCallback((e: React.DragEvent) => {
    const payload = extractDragPayload(e) as Record<string, any> | null;
    if (!payload) return;
    if (openZoneDropTimerRef.current) {
      clearTimeout(openZoneDropTimerRef.current);
    }
    // Defer 30ms para que Chromium complete el handshake HTML5 drag antes de montar el overlay
    openZoneDropTimerRef.current = setTimeout(() => {
      openZoneDropTimerRef.current = null;
      setActiveZoneDragPayload(payload);
    }, 30);
  }, []);

  // Ejecución efectiva de asignación por arrastre (estandarizada: 1 única card por zona con encargado_id = NULL)
  const executeZoneDrop = async (
    zoneId: string,
    data: Record<string, any>,
    _isPreasignadoSection = false,
    selectedEncargados?: Array<{ id: string; nombre_usuario: string }> | null,
    originRect?: FlightRect | null
  ) => {
    const encargadosIds =
      selectedEncargados && selectedEncargados.length > 0
        ? selectedEncargados.map((e) => e.id)
        : undefined;

    const triggerZoneFlight = (accent: 'emerald' | 'amber' = 'amber') => {
      if (!originRect || activeZoneViewId !== null) return;
      setBoardDropFlight({
        key: `zdrop_${zoneId}_${Date.now()}`,
        tractorPlate: String(data.tractorPlate || ''),
        semiPlate: String(data.semiPlate || ''),
        fallbackLabel: String(data.plate || 'Unidad'),
        originRect,
        targetKind: 'zone',
        targetZoneId: zoneId,
        targetCircuitoId: data.circuitoId ? String(data.circuitoId) : null,
        accent,
      });
    };

    // Desde Idle SIN ASIGNACIÓN -> pasa a PREASIGNADO de la zona destino
    if (data.type === 'CARD_CIRCUITO' && data.circuitoId) {
      const rawCircuitoId = String(data.circuitoId);
      const previousSnapshot = optimisticPromoteCircuitoToHold(
        rawCircuitoId,
        zoneId,
        null
      );
      triggerZoneFlight('emerald');

      try {
        let resolvedCircuitoId: string | null = rawCircuitoId.startsWith('temp_circ_')
          ? null
          : rawCircuitoId;
        if (!resolvedCircuitoId) {
          const pendingAlta = pendingAltaByTempIdRef.current.get(rawCircuitoId);
          if (pendingAlta) {
            const created = await pendingAlta;
            if (created?.circuito_id) resolvedCircuitoId = created.circuito_id;
          }
        }

        await crearHold({
          zoneId,
          boxId: null,
          circuitoId: resolvedCircuitoId,
          unidadId: data.unidadId || null,
          tractorId: data.tractorId || null,
          semiId: data.semiId || null,
          encargadosIds,
        });
      } catch (err) {
        console.error('Error al asignar unidad idle a zona:', err);
        rollbackBoard(previousSnapshot);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return;
        }
        toast.error(toFriendlyErrorMessage(err, 'No pudimos asignar la unidad a la zona.'));
      }
      return;
    }

    // Arrastrar un PREASIGNADO a otra zona (o a la misma zona multi-encargado para sumar intervenciones sobre la misma card)
    if (data.type === 'CARD_HOLD' && data.holdId) {
      if (data.zoneId === zoneId && (!encargadosIds || encargadosIds.length === 0)) return;
      const previousSnapshot =
        data.zoneId === zoneId
          ? undefined
          : optimisticCloneHoldToZone(data.holdId, zoneId, null);
      triggerZoneFlight('amber');

      try {
        await crearHold({
          zoneId,
          boxId: null,
          circuitoId:
            data.circuitoId && !String(data.circuitoId).startsWith('temp_')
              ? data.circuitoId
              : null,
          unidadId: data.unidadId || null,
          tractorId: data.tractorId || null,
          semiId: data.semiId || null,
          encargadosIds,
          procesoOrigenId: !String(data.holdId).startsWith('temp_') ? data.holdId : null,
        });
      } catch (err) {
        console.error('Error al desprender preasignación:', err);
        if (previousSnapshot) rollbackBoard(previousSnapshot);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return;
        }
        toast.error(toFriendlyErrorMessage(err, 'No pudimos preasignar la unidad en esta zona.'));
      }
      return;
    }

    if (data.type === 'CARD_PROCESO' && data.procesoId) {
      // Caso 1 · Desde FINALIZÓ: desprende PREASIGNADO en la nueva zona
      if (data.salidaAt) {
        const previousSnapshot = optimisticMoveFinalizadoToHold(
          data.procesoId,
          zoneId,
          null
        );
        triggerZoneFlight('emerald');

        try {
          await actualizarProceso(data.procesoId, {
            zoneId,
            action: 'REINTEGRAR_A_PREASIGNADO',
            encargadosIds,
          });
        } catch (err) {
          console.error('Error al trasladar unidad a preasignado:', err);
          rollbackBoard(previousSnapshot);
          if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
            forceAuthLogout(err.message);
            return;
          }
          toast.error(toFriendlyErrorMessage(err, 'No pudimos trasladar la unidad a preasignado.'));
        }
        return;
      }

      // Caso 2 · Desde TRABAJANDO / RESERVADO hacia otra zona (o misma zona para sumar intervenciones sin crear 2da card)
      const previousSnapshot =
        data.zoneId === zoneId
          ? undefined
          : optimisticCloneActiveToHold(data.procesoId, zoneId, null);
      triggerZoneFlight('amber');

      try {
        await crearHold({
          zoneId,
          boxId: null,
          circuitoId:
            data.circuitoId && !String(data.circuitoId).startsWith('temp_')
              ? data.circuitoId
              : null,
          unidadId: data.unidadId || null,
          tractorId: data.tractorId || null,
          semiId: data.semiId || null,
          encargadosIds,
          procesoOrigenId: !String(data.procesoId).startsWith('temp_') ? data.procesoId : null,
        });
        if (activeZoneViewId !== null) {
          const targetZoneName =
            catalog?.zones.find((z) => z.id === zoneId)?.zone_name || 'zona destino';
          toast.success(`Preasignada en ${targetZoneName}`);
        }
      } catch (err) {
        console.error('Error al preasignar unidad activa:', err);
        if (previousSnapshot) rollbackBoard(previousSnapshot);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return;
        }
        toast.error(toFriendlyErrorMessage(err, 'No pudimos preasignar la unidad en esta zona.'));
      }
      return;
    }
  };

  // Manejo de Drag & Drop a Zonas (estandarizado por datos: >1 encargado abre selector múltiple, <=1 directo)
  const handleDropOnZone = async (
    zoneId: string,
    e: React.DragEvent | React.MouseEvent,
    isPreasignadoSection = false,
    explicitData?: Record<string, any> | null
  ) => {
    e.preventDefault();
    lastDroppedColRef.current = null;
    setDragOverZoneId(null);
    setDragOverPreasignadoZoneId(null);
    try {
      const data =
        explicitData ??
        ('dataTransfer' in e ? (extractDragPayload(e as React.DragEvent) as Record<string, any> | null) : null);
      (window as unknown as Record<string, unknown>).__COORD_DRAG_PAYLOAD = null;
      if (!data) return;

      const multiEncargados = multiEncargadosByZoneId.get(zoneId);
      const isMultiEncargadoZone = Boolean(multiEncargados && multiEncargados.length > 1);
      const isCreatingHoldInZone =
        (data.type === 'CARD_CIRCUITO' && Boolean(data.circuitoId)) ||
        (data.type === 'CARD_HOLD' &&
          Boolean(data.holdId) &&
          (data.zoneId !== zoneId || isMultiEncargadoZone)) ||
        (data.type === 'CARD_PROCESO' &&
          Boolean(data.procesoId) &&
          (Boolean(data.salidaAt) || data.zoneId !== zoneId || isMultiEncargadoZone));

      if (!isCreatingHoldInZone) return;

      const dropOriginRect = buildPointOriginRect(e.clientX, e.clientY, 136, 76);

      if (isCreatingHoldInZone && isMultiEncargadoZone && multiEncargados) {
        const assignedEncargadoIds = new Set<string>();
        const targetCircuitoId = data.circuitoId ? String(data.circuitoId) : null;
        if (targetCircuitoId) {
          for (const h of holds) {
            if (h.circuito_id === targetCircuitoId && h.zone_id === zoneId) {
              for (const iv of h.asignaciones_zona || []) {
                if (iv.encargado_id) assignedEncargadoIds.add(iv.encargado_id);
              }
            }
          }
          for (const a of activos) {
            if (a.circuito_id === targetCircuitoId && a.zone_id === zoneId) {
              for (const iv of a.asignaciones_zona || []) {
                if (iv.encargado_id) assignedEncargadoIds.add(iv.encargado_id);
              }
            }
          }
        }
        const targetZoneName =
          catalog?.zones.find((z) => z.id === zoneId)?.zone_name || 'Zona';
        setPendingZoneDrop({
          zoneId,
          zoneName: targetZoneName,
          isPreasignadoSection,
          data,
          originRect: dropOriginRect,
          encargados: multiEncargados,
          assignedEncargadoIds,
          selectedEncargadoIds: [],
        });
        return;
      }

      await executeZoneDrop(zoneId, data, isPreasignadoSection, null, dropOriginRect);
    } catch (err) {
      console.error('Error al procesar asignación por arrastre:', err);
    }
  };

  // Manejo de Drop en TERMINADOS (abre pop-up de confirmación antes de cerrar el circuito completo)
  const handleDropOnEgreso = (
    e: React.DragEvent | React.MouseEvent,
    explicitData?: Record<string, any> | null
  ) => {
    e.preventDefault();
    lastDroppedColRef.current = null;
    setIsDragOverEgreso(false);

    const data =
      explicitData ??
      ('dataTransfer' in e ? (extractDragPayload(e as React.DragEvent) as Record<string, any> | null) : null);
    (window as unknown as Record<string, unknown>).__COORD_DRAG_PAYLOAD = null;
    if (!data) return;

    const isSupportedCard =
      (data.type === 'CARD_CIRCUITO' && Boolean(data.circuitoId)) ||
      (data.type === 'CARD_HOLD' && Boolean(data.holdId)) ||
      (data.type === 'CARD_PROCESO' && Boolean(data.procesoId));
    if (!isSupportedCard) return;

    const matchedHold =
      data.type === 'CARD_HOLD' && data.holdId
        ? holds.find((h) => h.hold_id === data.holdId)
        : undefined;
    const matchedActivo =
      data.type === 'CARD_PROCESO' && data.procesoId
        ? activos.find((a) => a.proceso_id === data.procesoId)
        : undefined;
    const rawCircuitoId =
      (typeof data.circuitoId === 'string' && data.circuitoId) ||
      matchedHold?.circuito_id ||
      matchedActivo?.circuito_id ||
      null;
    const matchedCirc = rawCircuitoId
      ? circuitosAbiertos.find((c) => c.circuito_id === rawCircuitoId)
      : undefined;

    const tractorPlate = String(
      data.tractorPlate ||
        matchedHold?.tractor_plate ||
        matchedActivo?.tractor_plate ||
        matchedCirc?.tractor_plate ||
        ''
    );
    const semiPlate = String(
      data.semiPlate ||
        matchedHold?.semi_plate ||
        matchedActivo?.semi_plate ||
        matchedCirc?.semi_plate ||
        ''
    );
    const tractorN =
      matchedCirc?.tractor_n ??
      matchedActivo?.tractor_n ??
      matchedHold?.tractor_n ??
      null;
    const semiN =
      matchedCirc?.semi_n ??
      matchedActivo?.semi_n ??
      matchedHold?.semi_n ??
      null;
    const unitLabel = String(
      data.plate ||
        [tractorPlate, semiPlate].filter(Boolean).join(' / ') ||
        matchedHold?.n_ute ||
        matchedActivo?.n_ute ||
        matchedCirc?.n_ute ||
        'Unidad'
    );

    const holdsInCircuit = rawCircuitoId
      ? holds.filter((h) => h.circuito_id === rawCircuitoId)
      : matchedHold
      ? [matchedHold]
      : [];
    const activosInCircuit = rawCircuitoId
      ? activos.filter((a) => a.circuito_id === rawCircuitoId)
      : matchedActivo
      ? [matchedActivo]
      : [];

    const activeProcesosCount = activosInCircuit.filter((a) => !a.salida_at).length;
    const finalizadosCount = activosInCircuit.filter((a) => Boolean(a.salida_at)).length;
    const holdsCount =
      holdsInCircuit.length > 0 ? holdsInCircuit.length : data.type === 'CARD_HOLD' ? 1 : 0;

    const zoneNamesSet = new Set<string>();
    for (const a of activosInCircuit) {
      if (a.zone_name) zoneNamesSet.add(a.zone_name);
    }
    for (const h of holdsInCircuit) {
      if (h.zone_name) zoneNamesSet.add(h.zone_name);
    }
    if (zoneNamesSet.size === 0 && typeof data.zoneName === 'string' && data.zoneName) {
      zoneNamesSet.add(data.zoneName);
    }

    const parkedName =
      matchedActivo?.estacionamiento_nombre ||
      matchedHold?.estacionamiento_nombre ||
      matchedCirc?.estacionamiento_nombre ||
      null;
    let sourceStageLabel = 'Unidad en circuito';
    if (data.type === 'CARD_CIRCUITO') {
      sourceStageLabel = parkedName ? `Estacionado · ${parkedName}` : 'Sin Asignación';
    } else if (data.type === 'CARD_HOLD') {
      const zName = String(data.zoneName || matchedHold?.zone_name || '').trim();
      sourceStageLabel = zName ? `Preasignado · ${zName}` : 'Preasignado';
    } else if (data.type === 'CARD_PROCESO') {
      const zName = String(data.zoneName || matchedActivo?.zone_name || '').trim();
      const bName = String(data.boxName || matchedActivo?.box_name || '').trim();
      if (data.salidaAt || matchedActivo?.salida_at) {
        sourceStageLabel = parkedName
          ? `Estacionado · ${parkedName}`
          : zName
          ? `Finalizó · ${zName}`
          : 'Finalizó';
      } else if (data.inicioAt || matchedActivo?.inicio_at) {
        sourceStageLabel = bName
          ? `Trabajando · ${bName}`
          : zName
          ? `Trabajando · ${zName}`
          : 'Trabajando';
      } else {
        sourceStageLabel = zName ? `Acercándose · ${zName}` : 'Acercándose';
      }
    }

    setPendingTerminar({
      payload: data,
      resolvedCircuitoId: rawCircuitoId,
      originRect: buildPointOriginRect(e.clientX, e.clientY, 136, 76),
      unitLabel,
      tractorPlate,
      semiPlate,
      tractorN,
      semiN,
      sourceStageLabel,
      activeProcesosCount,
      holdsCount,
      finalizadosCount,
      affectedZones: Array.from(zoneNamesSet),
    });
  };

  const handleConfirmTerminar = async () => {
    if (!pendingTerminar || isTerminating) return;
    const pending = pendingTerminar;
    setIsTerminating(true);

    let previousSnapshot: BoardResponse | undefined;
    if (pending.resolvedCircuitoId) {
      previousSnapshot = optimisticRemoveCircuito(pending.resolvedCircuitoId);
    } else if (pending.payload.type === 'CARD_HOLD' && pending.payload.holdId) {
      previousSnapshot = optimisticRemoveCard(String(pending.payload.holdId), true);
    } else if (pending.payload.type === 'CARD_PROCESO' && pending.payload.procesoId) {
      previousSnapshot = optimisticRemoveCard(String(pending.payload.procesoId), false);
    }

    try {
      let finalCircuitoId = pending.resolvedCircuitoId;
      if (finalCircuitoId && finalCircuitoId.startsWith('temp_circ_')) {
        const pendingAlta = pendingAltaByTempIdRef.current.get(finalCircuitoId);
        const created = pendingAlta ? await pendingAlta : null;
        if (!created?.circuito_id) {
          throw new Error('Todavía se está registrando el ingreso. Esperá un segundo y volvé a intentar.');
        }
        finalCircuitoId = created.circuito_id;
      }

      if (finalCircuitoId && !finalCircuitoId.startsWith('temp_')) {
        await bajaCircuito(finalCircuitoId);
      } else {
        const fallbackProcesoId =
          pending.payload.procesoId || pending.payload.holdId || null;
        if (!fallbackProcesoId || String(fallbackProcesoId).startsWith('temp_')) {
          throw new Error('Todavía se está registrando la unidad. Esperá un segundo y volvé a intentar.');
        }
        await actualizarProceso(String(fallbackProcesoId), { action: 'ARCHIVAR' });
      }

      setPendingTerminar(null);
      if (pending.originRect && activeZoneViewId === null) {
        setBoardDropFlight({
          key: `term_${finalCircuitoId || Date.now()}_${Date.now()}`,
          tractorPlate: pending.tractorPlate,
          semiPlate: pending.semiPlate,
          fallbackLabel: pending.unitLabel,
          originRect: pending.originRect,
          targetKind: 'terminados',
          targetCircuitoId: finalCircuitoId,
          accent: 'rose',
        });
      }
      toast.success('Circuito finalizado · Unidad en Terminados');
    } catch (err) {
      console.error('Error al finalizar circuito en Terminados:', err);
      rollbackBoard(previousSnapshot);
      if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
        setPendingTerminar(null);
        forceAuthLogout(err.message);
        return;
      }
      toast.error(toFriendlyErrorMessage(err, 'No pudimos finalizar el circuito.'));
    } finally {
      setIsTerminating(false);
    }
  };

  if (authStatus === 'checking') {
    return (
      <div className="min-h-screen w-full bg-[#F1F5F9] text-[#0F172A] flex items-center justify-center p-4 select-none">
        <div className="flex flex-col items-center gap-3 text-slate-700">
          <RefreshCw
            size={28}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className="animate-spin text-[#0F172A]"
          />
          <span className="text-sm font-bold font-mono">
            Verificando sesión de Coordinación...
          </span>
        </div>
      </div>
    );
  }

  if (authStatus !== 'authenticated' || !coordUser) {
    return <CoordinacionLoginWall onAuthenticated={handleLoginAuthenticated} />;
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col select-none bg-[#F1F5F9] text-[#0F172A] font-sans">
      {activeZoneViewId !== null ? (
        <CoordinacionZoneMatrixView
          zones={orderedZonesForView}
          activeZoneId={activeZoneViewId}
          onSelectZone={setActiveZoneViewId}
          onBack={() => {
            clearZoneDragOverlay();
            setActiveZoneViewId(null);
          }}
          boxes={catalog.boxes}
          activos={activos}
          circuitosTimelines={circuitosTimelines}
          coordUserName={coordUser.nombre_usuario}
          onLogout={handleCoordLogout}
          isDropOverlayOpen={activeZoneDragPayload !== null}
          hasBlockingModalOpen={Boolean(
            pendingUndoCard || pendingTerminar || pendingZoneDrop || isNewIngresoOpen
          )}
          justLandedZoneKey={justLandedZoneKey}
          onCardDragStart={handleZoneMatrixCardDragStart}
          onReorderTimeline={handleReorderCircuitoTimeline}
          onNoteAdded={handleNoteSynced}
          onUndoCard={handleUndoCard}
          onUpdateCircuitoNumeros={handleUpdateCircuitoNumeros}
        />
      ) : (
      <>
      {/* Header Coordinación · UI Design System compliant */}
      <header className="w-full px-4 md:px-6 py-2 flex items-center justify-between min-h-[52px] shrink-0 bg-[#F1F5F9] border-b border-slate-300">
        {/* Controles Izquierda: Buscador + Contador */}
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search
              size={16}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="text-slate-600 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            />
            <input
              type="text"
              defaultValue={searchQuery}
              onChange={(e) => {
                const value = e.target.value;
                startTransition(() => setSearchQuery(value));
              }}
              placeholder="Patente, box o zona..."
              aria-label="Buscar unidad por patente, box o zona"
              className="h-9 sm:h-8 pl-8 pr-3 bg-white border border-slate-500 rounded-lg text-[13px] text-[#0F172A] placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-1 w-48 sm:w-56 md:w-64 transition-all"
            />
          </div>

          <span
            className="hidden sm:inline-flex items-center h-8 text-xs font-mono font-bold px-2.5 rounded-lg bg-white border border-slate-400 text-slate-800 select-none"
            title="Unidades activas en planta"
          >
            {activosCount} activas
          </span>
        </div>

        {/* Controles Derecha: Primary CTA (+ Ingresar Unidad) + Sesión */}
        <div className="flex items-center gap-2">
          {/* Primary Action Button (btn-sm, height 32px desktop / 36px mobile, WCAG compliant >= 4.5:1) */}
          <button
            type="button"
            onClick={() => setIsNewIngresoOpen(true)}
            className="h-9 sm:h-8 inline-flex items-center gap-1.5 px-3 rounded-lg bg-emerald-700 text-white text-[13px] font-bold hover:bg-emerald-800 active:scale-[0.98] border border-transparent transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2"
          >
            <Plus size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
            <span>Ingresar Unidad</span>
          </button>

          {/* Sesión de Coordinación (Top Right: usuario + botón salir) */}
          <div className="flex items-center gap-2 pl-1">
            <span className="hidden md:inline-block text-xs font-semibold text-[#0F172A] tracking-tight font-mono select-none">
              {coordUser.nombre_usuario}
            </span>
            <button
              type="button"
              onClick={handleCoordLogout}
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              className="w-11 h-11 sm:w-8 sm:h-8 rounded-lg border border-transparent hover:border-red-300 text-slate-700 hover:text-red-700 hover:bg-red-50/80 inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            >
              <LogOut size={16} strokeWidth={2} aria-hidden="true" focusable="false" />
            </button>
          </div>
        </div>
      </header>

      {/* Cuerpo Principal: Tablero Kanban por Zonas + Contenedor Horizontal Inferior de Idles */}
      <main className="flex-1 min-h-0 w-full px-3 md:px-6 py-2.5 flex flex-col gap-2.5 overflow-hidden">
        <div
          ref={setBoardScrollRef}
          onWheel={handleBoardWheel}
          className="flex-1 min-h-0 w-full flex flex-col overflow-x-auto overflow-y-hidden no-scrollbar"
        >
          {isLoading ? (
            <div className="flex-1 flex items-center justify-center">
              <div className="flex flex-col items-center gap-3 text-slate-700">
                <RefreshCw
                  size={28}
                  strokeWidth={2}
                  aria-hidden="true"
                  focusable="false"
                  className="animate-spin text-[#0F172A]"
                />
                <span className="text-sm font-bold">Cargando tablero de planeación...</span>
              </div>
            </div>
          ) : columns.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-600 gap-2">
              <span className="text-sm font-bold text-[#0F172A]">Todavía no hay zonas cargadas</span>
              <span className="text-xs">Cuando se configuren las zonas y boxes vas a ver las columnas acá.</span>
            </div>
          ) : (
            (() => {
              const hasAnyExpandedZone =
                !isCardDragging &&
                Boolean(
                  hoveredColId ||
                    focusedColId ||
                    Object.keys(pinnedCardIds).length > 0
                );
              return (
            <div className="flex flex-row items-stretch flex-1 min-h-0 h-full gap-0 w-max">
              {columns.map((col, colIdx) => {
                const isDragOver = dragOverZoneId === col.id;
                const hasPinnedInCol = col.cards.some((c) => Boolean(pinnedCardIds[c.proceso_id]));
                const isZoneExpanded =
                  !isCardDragging &&
                  (hoveredColId === col.id || focusedColId === col.id || hasPinnedInCol);
                const salidaCards = col.cards
                  .filter(
                    (c) => !c.hold_id && c.etapa_ciclo !== 'PLANIFICADO_HOLD' && Boolean(c.salida_at)
                  )
                  .sort((a, b) => {
                    const tA = a.salida_at ? new Date(a.salida_at).getTime() : 0;
                    const tB = b.salida_at ? new Date(b.salida_at).getTime() : 0;
                    return tB - tA;
                  });
                const inicioCards = col.cards.filter(
                  (c) =>
                    !c.hold_id &&
                    c.etapa_ciclo !== 'PLANIFICADO_HOLD' &&
                    Boolean(c.inicio_at && !c.salida_at)
                );
                const reservadoCards = col.cards.filter(
                  (c) =>
                    !c.hold_id &&
                    c.etapa_ciclo !== 'PLANIFICADO_HOLD' &&
                    Boolean(c.llegada_at && !c.inicio_at && !c.salida_at)
                );
                const preasignadoCards = col.cards.filter((c) =>
                  Boolean(c.hold_id || c.etapa_ciclo === 'PLANIFICADO_HOLD')
                );
                // Merge unificado "EN ESPERA": 1° reservadas en zona, 2° preasignadas libres/en camino, 3° preasignadas activas en otra zona
                const preasignadoInmediatas = preasignadoCards.filter((c) => !c.en_proceso_activo);
                const preasignadoOtraZonaCards = preasignadoCards.filter((c) =>
                  Boolean(c.en_proceso_activo)
                );
                const enEsperaCards = [
                  ...reservadoCards,
                  ...preasignadoInmediatas,
                  ...preasignadoOtraZonaCards,
                ];

                const isTrabajandoOpen = isZoneSectionOpen(col.id, 'TRABAJANDO', inicioCards);
                const isEnEsperaOpen = isZoneSectionOpen(col.id, 'EN_ESPERA', enEsperaCards);
                const isFinalizoOpen = isZoneSectionOpen(col.id, 'FINALIZO', salidaCards);

                const handlePreasignadoDragOver = (e: React.DragEvent<HTMLDivElement>) => {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverPreasignadoZoneId !== col.id) {
                    setDragOverPreasignadoZoneId(col.id);
                  }
                };

                const handlePreasignadoDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
                  e.stopPropagation();
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    if (dragOverPreasignadoZoneId === col.id) {
                      setDragOverPreasignadoZoneId(null);
                    }
                  }
                };

                const handlePreasignadoDrop = (e: React.DragEvent<HTMLDivElement>) => {
                  e.stopPropagation();
                  handleDropOnZone(col.id, e, true);
                };

                const isNearRightEdge = columns.length >= 3 && colIdx >= columns.length - 2;

                return (
                  <div
                    key={col.id}
                    className="relative h-full w-[156px] shrink-0"
                  >
                  <section
                    data-zone-col-id={col.id}
                    data-zone-expanded={isZoneExpanded ? 'true' : 'false'}
                    onDoubleClick={(e) => {
                      const target = e.target as HTMLElement | null;
                      if (target?.closest('[data-drag-card="true"], button, input, textarea')) {
                        return;
                      }
                      openZoneMatrixView(col.id);
                    }}
                    onMouseEnter={() => handleColMouseEnter(col.id)}
                    onMouseLeave={() => handleColMouseLeave(col.id)}
                    onFocusCapture={() => setFocusedColId(col.id)}
                    onBlurCapture={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        setFocusedColId((prev) => (prev === col.id ? null : prev));
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverZoneId !== col.id) setDragOverZoneId(col.id);
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        if (dragOverZoneId === col.id) setDragOverZoneId(null);
                      }
                    }}
                    onDrop={(e) => handleDropOnZone(col.id, e)}
                    className={`h-full flex flex-col min-h-0 pt-1.5 pb-2 border-r border-slate-300 transition-[opacity,background-color,border-color] duration-150 ${
                      isZoneExpanded
                        ? `absolute inset-y-0 ${isNearRightEdge ? 'right-0' : 'left-0'} z-30 w-[360px] px-2.5 bg-white border border-slate-500 rounded-xl shadow-[14px_0_32px_-6px_rgba(15,23,42,0.28),-14px_0_32px_-6px_rgba(15,23,42,0.18)] animate-overlay-pop`
                        : `w-[156px] px-1.5 ${hasAnyExpandedZone ? 'opacity-45' : ''}`
                    } ${isDragOver ? 'bg-emerald-50/90 ring-2 ring-inset ring-emerald-600 border-r-emerald-600' : ''}`}
                  >
                    <div
                      title="Doble clic para visualizar zona"
                      className="mb-2 px-1 flex items-center justify-between gap-2 h-[38px] shrink-0 cursor-pointer"
                    >
                      <h2 className="text-[15px] xl:text-[17px] font-extrabold tracking-tight text-[#0F172A] lowercase font-mono truncate">
                        {col.title}
                      </h2>
                      <span
                        key={`col-count-${col.id}-${col.cards.length}`}
                        className="animate-counter-bump text-xs font-mono font-bold text-[#0F172A] bg-white border border-slate-400 rounded-full px-2 py-0.5 shrink-0"
                      >
                        {col.cards.length}
                      </span>
                    </div>

                    <AutoScrollColumn
                      itemsCount={col.cards.length}
                      isHovered={hoveredColId === col.id}
                      isPaused={Object.keys(pinnedCardIds).length > 0}
                      autoScrollTv={TENANT_UI_CONFIG.autoScrollTv}
                      ariaLabel={`Zona ${col.title}`}
                      className="flex flex-col gap-2 pr-0.5"
                    >
                      {/* 1. TRABAJANDO (abierto por defecto) */}
                      <div className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => toggleZoneSection(col.id, 'TRABAJANDO')}
                          aria-expanded={isTrabajandoOpen}
                          title={`En boxes de ${col.title}`}
                          className="w-full min-h-[32px] flex flex-col justify-center px-1.5 py-1 rounded-md text-left select-none cursor-pointer hover:bg-slate-900/[0.05] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                        >
                          <div className="flex items-center justify-between gap-1 text-xs font-mono font-bold tracking-wider uppercase text-slate-800 w-full">
                            <span className="inline-flex items-center gap-1 min-w-0">
                              <ChevronRight
                                size={16}
                                strokeWidth={2}
                                aria-hidden="true"
                                focusable="false"
                                className={`shrink-0 text-slate-600 transition-transform duration-150 ${
                                  isTrabajandoOpen ? 'rotate-90' : 'rotate-0'
                                }`}
                              />
                              <span className="truncate">TRABAJANDO</span>
                            </span>
                            <span className="tabular-nums font-bold shrink-0">{inicioCards.length}</span>
                          </div>
                        </button>
                        {isTrabajandoOpen && (
                          <div className="mt-1.5 flex flex-col gap-2">
                            {inicioCards.length === 0 ? (
                              <div className="py-1.5 px-2 text-center text-xs font-mono text-slate-600 italic select-none">
                                sin unidades
                              </div>
                            ) : (
                              inicioCards.map((card) => renderUnitCard(card, isZoneExpanded))
                            )}
                          </div>
                        )}
                      </div>

                      {/* DIVIDER */}
                      <div className="border-t border-slate-300" />

                      {/* 2. EN ESPERA (unificado: reservadas + preasignadas · desmontado si cerrado) */}
                      <div
                        onDragOver={handlePreasignadoDragOver}
                        onDragLeave={handlePreasignadoDragLeave}
                        onDrop={handlePreasignadoDrop}
                        className={`flex flex-col rounded-lg ui-stroke-dashed transition-colors duration-150 ${
                          isZoneExpanded ? 'p-1.5' : 'p-1'
                        } ${
                          dragOverPreasignadoZoneId === col.id
                            ? 'bg-amber-100/75 border-amber-600 ring-2 ring-amber-500/40'
                            : 'border-transparent'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleZoneSection(col.id, 'EN_ESPERA')}
                          aria-expanded={isEnEsperaOpen}
                          title={`Acercándose y preasignadas para ${col.title}`}
                          className="w-full min-h-[32px] flex flex-col justify-center px-1.5 py-1 rounded-md text-left select-none cursor-pointer hover:bg-slate-900/[0.05] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                        >
                          <div className="flex items-center justify-between gap-1 text-xs font-mono font-bold tracking-wider uppercase text-slate-800 w-full">
                            <span className="inline-flex items-center gap-1 min-w-0">
                              <ChevronRight
                                size={16}
                                strokeWidth={2}
                                aria-hidden="true"
                                focusable="false"
                                className={`shrink-0 text-slate-600 transition-transform duration-150 ${
                                  isEnEsperaOpen ? 'rotate-90' : 'rotate-0'
                                }`}
                              />
                              <span className="truncate">EN ESPERA</span>
                            </span>
                            <span className="tabular-nums font-bold shrink-0">
                              {enEsperaCards.length}
                            </span>
                          </div>
                        </button>
                        {isEnEsperaOpen && (
                          <div className="mt-1.5 flex flex-col gap-2 animate-overlay-pop">
                            {enEsperaCards.length === 0 ? (
                              <div className="py-1.5 px-2 text-center text-xs font-mono text-slate-600 italic select-none">
                                sin unidades
                              </div>
                            ) : (
                              enEsperaCards.map((card) => renderUnitCard(card, isZoneExpanded))
                            )}
                          </div>
                        )}
                      </div>

                      {/* DIVIDER */}
                      <div className="border-t border-slate-300" />

                      {/* 3. FINALIZÓ (desmontado si cerrado) */}
                      <div className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => toggleZoneSection(col.id, 'FINALIZO')}
                          aria-expanded={isFinalizoOpen}
                          title={`Finalizadas en ${col.title}`}
                          className="w-full min-h-[32px] flex flex-col justify-center px-1.5 py-1 rounded-md text-left select-none cursor-pointer hover:bg-slate-900/[0.05] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                        >
                          <div className="flex items-center justify-between gap-1 text-xs font-mono font-bold tracking-wider uppercase text-slate-800 w-full">
                            <span className="inline-flex items-center gap-1 min-w-0">
                              <ChevronRight
                                size={16}
                                strokeWidth={2}
                                aria-hidden="true"
                                focusable="false"
                                className={`shrink-0 text-slate-600 transition-transform duration-150 ${
                                  isFinalizoOpen ? 'rotate-90' : 'rotate-0'
                                }`}
                              />
                              <span className="truncate">FINALIZÓ</span>
                            </span>
                            <span className="tabular-nums font-bold shrink-0">{salidaCards.length}</span>
                          </div>
                        </button>
                        {isFinalizoOpen && (
                          <div className="mt-1.5 flex flex-col gap-2 animate-overlay-pop">
                            {salidaCards.length === 0 ? (
                              <div className="py-1.5 px-2 text-center text-xs font-mono text-slate-600 italic select-none">
                                sin unidades
                              </div>
                            ) : (
                              salidaCards.map((card) => renderUnitCard(card, isZoneExpanded))
                            )}
                          </div>
                        )}
                      </div>
                    </AutoScrollColumn>
                  </section>
                  </div>
                );
              })}

              {/* Columna / Drop Zone TERMINADOS: fin de circuito (retención sincronizada con sweep Cold) */}
              <section
                data-terminados-col="true"
                aria-label="Zona Terminados: arrastrá cualquier card para finalizar el circuito en planta"
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setIsDragOverEgreso(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setIsDragOverEgreso(false);
                  }
                }}
                onDrop={handleDropOnEgreso}
                className={`h-full flex flex-col min-h-0 shrink-0 ml-3 px-2.5 pt-1.5 pb-2 rounded-xl ui-stroke-dashed transition-[opacity,background-color,border-color,transform] duration-150 ${
                  hasAnyExpandedZone && !isDragOverEgreso ? 'opacity-45' : ''
                } ${
                  isDragOverEgreso
                    ? 'w-[236px] border-rose-600 bg-rose-50/85 text-rose-950 scale-[1.01]'
                    : circuitosTerminados.length > 0
                    ? 'w-[228px] border-slate-400 bg-slate-200/40 text-slate-700'
                    : 'w-[168px] border-slate-400 bg-slate-200/35 text-slate-700'
                }`}
              >
                <div className="mb-2 px-1 flex items-center justify-between gap-2 h-[38px] shrink-0">
                  <div className="flex items-center gap-1.5 font-mono text-[13px] font-black uppercase text-[#0F172A] min-w-0">
                    <LogOut
                      size={16}
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                      className="text-slate-700 shrink-0"
                    />
                    <span className="truncate">TERMINADOS</span>
                  </div>
                  <span
                    key={`term-count-${circuitosTerminados.length}`}
                    className="animate-counter-bump px-2 py-0.5 rounded-full bg-white border border-slate-400 text-[#0F172A] font-mono text-xs font-bold tabular-nums shrink-0"
                  >
                    {circuitosTerminados.length}
                  </span>
                </div>

                {circuitosTerminados.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-4 text-center ui-stroke-dashed-subtle border-slate-400/80 rounded-lg bg-transparent">
                    <CheckCircle2
                      size={32}
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                      className="text-slate-600 mb-2"
                    />
                    <span className="text-xs font-bold text-[#0F172A] uppercase tracking-wide">
                      Egreso de planta
                    </span>
                    <p className="text-xs text-slate-600 mt-1 leading-snug">
                      Arrastrá una unidad acá cuando termine su recorrido para cerrar el circuito.
                    </p>
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 flex flex-col gap-1.5">
                    <div className="px-2 py-1.5 rounded-lg ui-stroke-dashed-subtle border-slate-400/80 text-center text-[11px] font-mono text-slate-600 shrink-0 select-none">
                      Soltá aquí para finalizar circuito
                    </div>
                    <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 flex flex-col gap-1.5">
                      {circuitosTerminados.map((circ) => {
                        const primaryPlate =
                          [circ.tractor_plate, circ.semi_plate].filter(Boolean).join(' / ') ||
                          circ.n_ute ||
                          'Unidad';
                        const showTractorPlate =
                          Boolean(circ.tractor_plate) ||
                          (circ.modalidad_tracking === 'SOLO_TRACTOR' && !circ.semi_plate);
                        const showSemiPlate =
                          Boolean(circ.semi_plate) ||
                          (circ.modalidad_tracking === 'SOLO_SEMI' && !circ.tractor_plate);
                        const hasAnyPlate = showTractorPlate || showSemiPlate;
                        const egresoLabel = new Date(circ.egreso_at).toLocaleString('es-AR', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: false,
                        });
                        return (
                          <article
                            key={circ.circuito_id}
                            data-terminados-card={circ.circuito_id}
                            aria-label={`Circuito terminado ${primaryPlate}`}
                            className={`rounded-lg border border-slate-400/90 bg-white px-2.5 py-2 text-left select-none shadow-card ${
                              justLandedTerminadoId === circ.circuito_id
                                ? 'animate-card-land-bounce ring-2 ring-rose-400/60'
                                : ''
                            }`}
                          >
                            <div className="flex items-stretch justify-between gap-2 min-w-0">
                              <div className="flex flex-col justify-center gap-1 shrink-0">
                                {showTractorPlate && (
                                  <UnitLicensePlate
                                    plate={circ.tractor_plate}
                                    label="Tractor"
                                    size="xs"
                                    numberValue={circ.tractor_n}
                                  />
                                )}
                                {showSemiPlate && (
                                  <UnitLicensePlate
                                    plate={circ.semi_plate}
                                    label="Semi"
                                    size="xs"
                                    numberValue={circ.semi_n}
                                  />
                                )}
                                {!hasAnyPlate && (
                                  <span className="font-mono text-xs font-black text-[#0F172A]">
                                    UTE {circ.n_ute || 'S/N'}
                                  </span>
                                )}
                              </div>

                              <div className="flex-1 min-w-0 flex flex-col justify-between items-end text-right py-0.5">
                                <div className="flex items-center gap-1">
                                  <CheckCircle2
                                    size={15}
                                    strokeWidth={2}
                                    aria-hidden="true"
                                    focusable="false"
                                    className="text-emerald-700 shrink-0"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleSalidaTerminado(circ)}
                                    disabled={retiringTerminadoId === circ.circuito_id}
                                    title={`Dar salida de Terminados a ${primaryPlate}`}
                                    aria-label={`Dar salida de Terminados a ${primaryPlate}`}
                                    className="w-6 h-6 rounded-md inline-flex items-center justify-center text-slate-500 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                                  >
                                    <X size={13} strokeWidth={2.2} aria-hidden="true" focusable="false" />
                                  </button>
                                </div>
                                <div className="w-full min-w-0 flex flex-col gap-0.5 text-[11.5px] font-mono leading-tight">
                                  <span className="truncate font-semibold text-[#0F172A]">
                                    {circ.n_ute
                                      ? `UTE ${circ.n_ute}`
                                      : circ.es_desunido
                                      ? 'Desunido'
                                      : 'Egresado'}
                                  </span>
                                  <span className="tabular-nums text-slate-600">
                                    {egresoLabel}
                                  </span>
                                  {circ.baja_coord_nombre && (
                                    <span className="truncate text-slate-600">
                                      {circ.baja_coord_nombre}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            </div>
              );
            })()
          )}
        </div>

        {/* Contenedor Horizontal Inferior de Idles (orden jerárquico + zoom-in en hover) */}
        <IdleUnitsHorizontalDock
          ref={idleDockRef}
          items={idleItems}
          counts={idleCounts}
          circuitosTimelines={circuitosTimelines}
          onReorderTimeline={handleReorderCircuitoTimeline}
          flyingUnit={flyingCard?.unit ?? null}
          justLandedUnitKey={justLandedUnitKey}
          onNoteAdded={handleNoteSynced}
          onUpdateCircuitoNumeros={handleUpdateCircuitoNumeros}
        />
      </main>
      </>
      )}

      {/* Drop Overlay estilo DASH al arrastrar una card dentro de Visualización de Zona */}
      {activeZoneViewId !== null && (
        <CoordinacionZoneDropOverlay
          open={activeZoneDragPayload !== null}
          zones={orderedZonesForView}
          currentZoneId={activeZoneViewId}
          onDropZone={(zoneId, e) => {
            const payload = activeZoneDragPayload;
            clearZoneDragOverlay();
            void handleDropOnZone(zoneId, e, false, payload);
          }}
          onDropTerminados={(e) => {
            const payload = activeZoneDragPayload;
            clearZoneDragOverlay();
            handleDropOnEgreso(e, payload);
          }}
          onCancel={clearZoneDragOverlay}
        />
      )}

      {/* Selector de Patentes puro (sin box, zona ni nota) */}
      <NewIngresoModal
        open={isNewIngresoOpen}
        availableUnits={availableCatalogUnits}
        onClose={() => setIsNewIngresoOpen(false)}
        onSelectUnit={handleSelectPlateUnit}
      />

      {/* Pop-up minimalista de confirmación para eliminar/deshacer card */}
      <CoordinacionConfirmUndoModal
        open={Boolean(pendingUndoCard)}
        onCancel={() => setPendingUndoCard(null)}
        onConfirm={handleConfirmUndoCard}
      />

      {/* Pop-up de confirmación de usuario antes de cerrar el circuito en TERMINADOS */}
      <CoordinacionConfirmTerminarModal
        open={Boolean(pendingTerminar)}
        unitLabel={pendingTerminar?.unitLabel ?? 'Unidad'}
        tractorPlate={pendingTerminar?.tractorPlate ?? null}
        semiPlate={pendingTerminar?.semiPlate ?? null}
        tractorN={pendingTerminar?.tractorN ?? null}
        semiN={pendingTerminar?.semiN ?? null}
        sourceStageLabel={pendingTerminar?.sourceStageLabel ?? null}
        activeProcesosCount={pendingTerminar?.activeProcesosCount ?? 0}
        holdsCount={pendingTerminar?.holdsCount ?? 0}
        finalizadosCount={pendingTerminar?.finalizadosCount ?? 0}
        affectedZones={pendingTerminar?.affectedZones ?? []}
        isSubmitting={isTerminating}
        onCancel={() => {
          if (!isTerminating) setPendingTerminar(null);
        }}
        onConfirm={handleConfirmTerminar}
      />

      {/* Pop-up multi-encargado estandarizado para cualquier zona con >1 encargado_zona (/ui-design-system) */}
      {(() => {
        const displayDrop = pendingZoneDrop || lastZoneDropRef.current;
        return (
          <AnimatedModalShell
            open={Boolean(pendingZoneDrop)}
            onClose={() => setPendingZoneDrop(null)}
            backdropClassName="z-50 bg-slate-950/55"
            panelClassName="w-full max-w-sm rounded-xl border border-slate-400 bg-white shadow-xl p-5 flex flex-col gap-3.5"
            ariaLabelledBy="zone-encargado-modal-title"
          >
            {displayDrop && (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3
                      id="zone-encargado-modal-title"
                      className="text-sm font-extrabold font-mono text-[#0F172A] uppercase tracking-tight"
                    >
                      Confirmar asignación en {displayDrop.zoneName}
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Elegí uno o más encargados para esta unidad:
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-2 max-h-64 overflow-y-auto pr-0.5" role="group" aria-label={`Encargados de ${displayDrop.zoneName}`}>
                  {displayDrop.encargados.map((enc) => {
                    const isAlreadyAssigned = displayDrop.assignedEncargadoIds.has(enc.id);
                    const isSelected = displayDrop.selectedEncargadoIds.includes(enc.id);
                    return (
                      <button
                        key={enc.id}
                        type="button"
                        role="checkbox"
                        aria-checked={isAlreadyAssigned || isSelected}
                        disabled={isAlreadyAssigned}
                        onClick={() => {
                          if (isAlreadyAssigned) return;
                          setPendingZoneDrop((prev) => {
                            if (!prev) return prev;
                            const exists = prev.selectedEncargadoIds.includes(enc.id);
                            return {
                              ...prev,
                              selectedEncargadoIds: exists
                                ? prev.selectedEncargadoIds.filter((id) => id !== enc.id)
                                : [...prev.selectedEncargadoIds, enc.id],
                            };
                          });
                        }}
                        className={`w-full min-h-[44px] sm:min-h-[40px] flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left transition-[background-color,border-color,transform] duration-200 ease-[cubic-bezier(0.22,1.28,0.36,1)] active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 ${
                          isAlreadyAssigned
                            ? 'border-slate-300 bg-slate-100 text-slate-600 cursor-not-allowed'
                            : isSelected
                            ? 'border-[#0F172A] bg-amber-100 text-[#0F172A] ring-1 ring-[#0F172A]'
                            : 'border-slate-400 bg-slate-50 hover:bg-amber-50 hover:border-amber-600 text-[#0F172A]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 text-xs font-mono font-bold truncate">
                          {isSelected && (
                            <CheckCircle2
                              size={16}
                              strokeWidth={2}
                              aria-hidden="true"
                              focusable="false"
                              className="animate-check-pop text-[#0F172A] shrink-0"
                            />
                          )}
                          <span className="truncate">{enc.nombre_usuario}</span>
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          {isAlreadyAssigned && (
                            <span className="text-[11px] font-mono font-bold text-emerald-800 bg-emerald-100 border border-emerald-500 rounded px-1.5 py-0.5">
                              Ya asignado
                            </span>
                          )}
                          {enc.boxLabels.length > 0 && (
                            <span className="text-[11px] font-mono font-semibold text-slate-700 bg-white border border-slate-400 rounded px-1.5 py-0.5">
                              Box {enc.boxLabels.join(', ')}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3 pt-2 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setPendingZoneDrop(null)}
                    className="h-11 sm:h-10 px-4 rounded-lg border border-slate-500 bg-transparent text-[#0F172A] hover:bg-slate-100 active:scale-[0.98] text-base sm:text-sm font-semibold inline-flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={!pendingZoneDrop || pendingZoneDrop.selectedEncargadoIds.length === 0}
                    onClick={() => {
                      const drop = pendingZoneDrop;
                      if (!drop) return;
                      const chosen = drop.encargados.filter((e) =>
                        drop.selectedEncargadoIds.includes(e.id)
                      );
                      if (chosen.length === 0) return;
                      setPendingZoneDrop(null);
                      void executeZoneDrop(
                        drop.zoneId,
                        drop.data,
                        drop.isPreasignadoSection,
                        chosen,
                        drop.originRect
                      );
                    }}
                    className="h-11 sm:h-10 px-4 rounded-lg border border-transparent bg-[#0F172A] text-white hover:bg-slate-800 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed text-base sm:text-sm font-semibold inline-flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
                  >
                    Confirmar{displayDrop.selectedEncargadoIds.length > 1 ? ` (${displayDrop.selectedEncargadoIds.length})` : ''}
                  </button>
                </div>
              </>
            )}
          </AnimatedModalShell>
        );
      })()}

      {/* Portal de Confección y Desplazamiento de Card hacia Dock de Idles */}
      {flyingCard && (
        <FlyingCardTransition
          key={flyingCard.key}
          unit={flyingCard.unit}
          originRect={flyingCard.originRect}
          getTargetRect={() => idleDockRef.current?.getSlotRectForUnit(flyingCard.unit) ?? null}
          onComplete={handleFlightComplete}
        />
      )}

      {/* Portal de Vuelo Directo hacia Zona o Terminados */}
      {boardDropFlight && (
        <CardFlightPortal
          key={boardDropFlight.key}
          tractorPlate={boardDropFlight.tractorPlate}
          semiPlate={boardDropFlight.semiPlate}
          fallbackLabel={boardDropFlight.fallbackLabel}
          originRect={boardDropFlight.originRect}
          theme="light"
          mode="direct-fly"
          accent={boardDropFlight.accent}
          getTargetRect={() => {
            if (boardDropFlight.targetKind === 'terminados') {
              const cardEl = boardDropFlight.targetCircuitoId
                ? document.querySelector(`[data-terminados-card="${boardDropFlight.targetCircuitoId}"]`)
                : null;
              return (
                measureElementFlightRect(cardEl) ||
                measureElementFlightRect(document.querySelector('[data-terminados-col="true"]'))
              );
            }
            if (boardDropFlight.targetZoneId) {
              const cardEl = boardDropFlight.targetCircuitoId
                ? document.querySelector(
                    `[data-zone-id="${boardDropFlight.targetZoneId}"][data-circuito-id="${boardDropFlight.targetCircuitoId}"]`
                  )
                : null;
              return (
                measureElementFlightRect(cardEl) ||
                measureElementFlightRect(
                  document.querySelector(`[data-zone-col-id="${boardDropFlight.targetZoneId}"]`)
                )
              );
            }
            return null;
          }}
          onComplete={handleBoardDropFlightComplete}
        />
      )}
    </div>
  );
};
