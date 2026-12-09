import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  LogOut,
  Plus,
  RefreshCw,
  Search,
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
import { CoordinacionLoginWall } from '../components/kanban/CoordinacionLoginWall';
import { CoordinacionConfirmTerminarModal } from '../components/kanban/CoordinacionConfirmTerminarModal';
import { CoordinacionConfirmUndoModal } from '../components/kanban/CoordinacionConfirmUndoModal';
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

interface PendingTerminarState {
  payload: Record<string, any>;
  resolvedCircuitoId: string | null;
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
    optimisticRemoveCard,
    optimisticUndoCard,
    optimisticSyncCircuitoNotes,
    optimisticReorderCircuitoTimeline,
    optimisticUpdateCircuitoNumeros,
    rollbackBoard,
  } = usePlaneacionKanban(authStatus === 'authenticated');

  const [hoveredColId, setHoveredColId] = useState<string | null>(null);
  const [focusedColId, setFocusedColId] = useState<string | null>(null);
  const [dragOverZoneId, setDragOverZoneId] = useState<string | null>(null);
  const [dragOverPreasignadoZoneId, setDragOverPreasignadoZoneId] = useState<string | null>(null);
  const [isDragOverEgreso, setIsDragOverEgreso] = useState(false);
  const [isNewIngresoOpen, setIsNewIngresoOpen] = useState(false);
  const [pendingTerminar, setPendingTerminar] = useState<PendingTerminarState | null>(null);
  const [isTerminating, setIsTerminating] = useState(false);
  const [pendingTallerDrop, setPendingTallerDrop] = useState<{
    zoneId: string;
    isPreasignadoSection: boolean;
    data: Record<string, any>;
    encargados: Array<{ id: string; nombre_usuario: string; boxLabels: string[] }>;
    assignedEncargadoIds: Set<string>;
    selectedEncargadoId: string | null;
  } | null>(null);

  const tallerEncargadosByZoneId = useMemo(() => {
    const map = new Map<
      string,
      Array<{ id: string; nombre_usuario: string; boxLabels: string[] }>
    >();
    const zones = catalog?.zones || [];
    const boxes = catalog?.boxes || [];
    const usuarios = catalog?.usuarios || [];
    const boxNameById = new Map(boxes.map((b) => [b.id, b.box_name]));

    for (const z of zones) {
      if (z.zone_name.trim().toUpperCase() !== 'TALLER') continue;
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

  const soleEncargadoByZoneId = useMemo(() => {
    const map = new Map<string, { id: string; nombre_usuario: string }>();
    const zones = catalog?.zones || [];
    const usuarios = catalog?.usuarios || [];
    for (const z of zones) {
      if (z.zone_name.trim().toUpperCase() === 'TALLER') continue;
      const zoneEncargados = usuarios.filter(
        (u) => u.rol === 'encargado_zona' && u.zone_id === z.id
      );
      if (zoneEncargados.length === 1) {
        map.set(z.id, {
          id: zoneEncargados[0].id,
          nombre_usuario: zoneEncargados[0].nombre_usuario,
        });
      }
    }
    return map;
  }, [catalog?.zones, catalog?.usuarios]);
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
  const [justLandedUnitKey, setJustLandedUnitKey] = useState<string | null>(null);

  const idleDockRef = useRef<IdleDockHandle | null>(null);
  const pendingAltaByTempIdRef = useRef<Map<string, Promise<CircuitoAbierto | null>>>(new Map());
  const landedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
      return;
    }
    setDragOverZoneId(null);
    setDragOverPreasignadoZoneId(null);
    setIsDragOverEgreso(false);
    setHoveredColId(lastDroppedColRef.current);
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
      forceAuthLogout(boardError.message || 'Sesión inválida o sin acceso de Coordinación.');
    }
  }, [boardError, forceAuthLogout]);

  useEffect(() => {
    return () => {
      if (landedTimerRef.current) clearTimeout(landedTimerRef.current);
      if (colEnterTimerRef.current) clearTimeout(colEnterTimerRef.current);
      if (colLeaveTimerRef.current) clearTimeout(colLeaveTimerRef.current);
    };
  }, []);

  const handleColMouseEnter = useCallback((colId: string) => {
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
    }, 45);
  }, []);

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
      toast.error(err instanceof Error ? err.message : 'No se pudo deshacer la card');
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
          err instanceof Error ? err.message : 'No se pudo incorporar la unidad al circuito'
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
        toast.error(err instanceof Error ? err.message : 'Error al reordenar zonas del circuito');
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
          err instanceof Error ? err.message : 'No se pudo actualizar el número de circuito'
        );
      }
    },
    [optimisticUpdateCircuitoNumeros, rollbackBoard, forceAuthLogout]
  );

  const renderUnitCard = (card: PlaneacionCard, isZoneExpanded: boolean) => (
    <UnitPlaneacionCard
      key={card.proceso_id}
      card={card}
      isZoneExpanded={isZoneExpanded}
      timelineSteps={card.circuito_id ? circuitosTimelines[card.circuito_id] : undefined}
      onReorderTimeline={handleReorderCircuitoTimeline}
      onPinChange={handlePinChange}
      onNoteAdded={handleNoteSynced}
      onUndoCard={handleUndoCard}
      onUpdateCircuitoNumeros={handleUpdateCircuitoNumeros}
    />
  );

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

  // Ejecución efectiva de asignación por arrastre (inmediata en todas las zonas, o tras elegir encargado en TALLER)
  const executeZoneDrop = async (
    zoneId: string,
    data: Record<string, any>,
    isPreasignadoSection = false,
    selectedEncargado?: { id: string; nombre_usuario: string } | null
  ) => {
    const optimisticEncargado = selectedEncargado
      ? { id: selectedEncargado.id, nombre: selectedEncargado.nombre_usuario }
      : null;

    // Desde Idle SIN ASIGNACIÓN -> pasa a PREASIGNADO de la zona destino
    if (data.type === 'CARD_CIRCUITO' && data.circuitoId) {
      const rawCircuitoId = String(data.circuitoId);
      const previousSnapshot = optimisticPromoteCircuitoToHold(
        rawCircuitoId,
        zoneId,
        optimisticEncargado
      );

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
          encargadoId: selectedEncargado?.id ?? null,
        });
      } catch (err) {
        console.error('Error al asignar unidad idle a zona:', err);
        rollbackBoard(previousSnapshot);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return;
        }
        toast.error(err instanceof Error ? err.message : 'Error asignando unidad a zona');
      }
      return;
    }

    // Multi-PREASIGNADO: arrastrar un PREASIGNADO a otra zona (o a TALLER con otro encargado) desprende un nuevo PREASIGNADO sin ocultar el origen
    if (data.type === 'CARD_HOLD' && data.holdId) {
      if (data.zoneId === zoneId && !selectedEncargado) return;
      const previousSnapshot = optimisticCloneHoldToZone(
        data.holdId,
        zoneId,
        optimisticEncargado
      );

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
          encargadoId: selectedEncargado?.id ?? null,
          procesoOrigenId: !String(data.holdId).startsWith('temp_') ? data.holdId : null,
        });
      } catch (err) {
        console.error('Error al desprender preasignación:', err);
        rollbackBoard(previousSnapshot);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return;
        }
        toast.error(err instanceof Error ? err.message : 'Error preasignando unidad');
      }
      return;
    }

    if (data.type === 'CARD_PROCESO' && data.procesoId) {
      // Caso 1 · Desde FINALIZÓ: la card queda en FINALIZÓ hasta que el siguiente destino confirme recepción, y desprende PREASIGNADO en la nueva zona
      if (data.salidaAt) {
        const previousSnapshot = optimisticMoveFinalizadoToHold(
          data.procesoId,
          zoneId,
          optimisticEncargado
        );

        try {
          await actualizarProceso(data.procesoId, {
            zoneId,
            action: 'REINTEGRAR_A_PREASIGNADO',
            encargadoId: selectedEncargado?.id ?? null,
          });
        } catch (err) {
          console.error('Error al trasladar unidad a preasignado:', err);
          rollbackBoard(previousSnapshot);
          if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
            forceAuthLogout(err.message);
            return;
          }
          toast.error(err instanceof Error ? err.message : 'Error trasladando unidad a preasignado');
        }
        return;
      }

      // Caso 2 · Desde otra instancia (TRABAJANDO / ESPERANDO A SER INGRESADO A BOX) hacia cualquier zona (incluso la misma): mantiene carta activa y desprende nuevo PREASIGNADO
      const previousSnapshot = optimisticCloneActiveToHold(
        data.procesoId,
        zoneId,
        optimisticEncargado
      );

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
          encargadoId: selectedEncargado?.id ?? null,
          procesoOrigenId: !String(data.procesoId).startsWith('temp_') ? data.procesoId : null,
        });
      } catch (err) {
        console.error('Error al preasignar unidad activa:', err);
        rollbackBoard(previousSnapshot);
        if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
          forceAuthLogout(err.message);
          return;
        }
        toast.error(err instanceof Error ? err.message : 'Error preasignando unidad activa');
      }
      return;
    }
  };

  // Manejo de Drag & Drop a Zonas (Optimistic UI 0 ms sin formularios extra; solo TALLER solicita encargado)
  const handleDropOnZone = async (
    zoneId: string,
    e: React.DragEvent,
    isPreasignadoSection = false
  ) => {
    e.preventDefault();
    lastDroppedColRef.current = zoneId;
    setDragOverZoneId(null);
    setDragOverPreasignadoZoneId(null);
    try {
      const data = extractDragPayload(e) as Record<string, any> | null;
      (window as unknown as Record<string, unknown>).__COORD_DRAG_PAYLOAD = null;
      if (!data) return;

      const tallerEncargados = tallerEncargadosByZoneId.get(zoneId);
      const isTallerMultiStop = Boolean(tallerEncargados && tallerEncargados.length > 1);
      const isCreatingHoldInZone =
        (data.type === 'CARD_CIRCUITO' && Boolean(data.circuitoId)) ||
        (data.type === 'CARD_HOLD' &&
          Boolean(data.holdId) &&
          (data.zoneId !== zoneId || isTallerMultiStop)) ||
        (data.type === 'CARD_PROCESO' &&
          Boolean(data.procesoId) &&
          (Boolean(data.salidaAt) || data.zoneId !== zoneId || isPreasignadoSection));

      if (!isCreatingHoldInZone) return;

      if (isCreatingHoldInZone && isTallerMultiStop && tallerEncargados) {
        const assignedEncargadoIds = new Set<string>();
        const targetCircuitoId = data.circuitoId ? String(data.circuitoId) : null;
        if (targetCircuitoId) {
          for (const h of holds) {
            if (h.circuito_id === targetCircuitoId && h.zone_id === zoneId && h.encargado_id) {
              assignedEncargadoIds.add(h.encargado_id);
            }
          }
          for (const a of activos) {
            if (
              a.circuito_id === targetCircuitoId &&
              a.zone_id === zoneId &&
              !a.salida_at &&
              a.encargado_id
            ) {
              assignedEncargadoIds.add(a.encargado_id);
            }
          }
        }
        setPendingTallerDrop({
          zoneId,
          isPreasignadoSection,
          data,
          encargados: tallerEncargados,
          assignedEncargadoIds,
          selectedEncargadoId: null,
        });
        return;
      }

      const soleEncargado = isCreatingHoldInZone ? soleEncargadoByZoneId.get(zoneId) ?? null : null;
      await executeZoneDrop(zoneId, data, isPreasignadoSection, soleEncargado);
    } catch (err) {
      console.error('Error al procesar asignación por arrastre:', err);
    }
  };

  // Manejo de Drop en TERMINADOS (abre pop-up de confirmación antes de cerrar el circuito completo)
  const handleDropOnEgreso = (e: React.DragEvent) => {
    e.preventDefault();
    lastDroppedColRef.current = null;
    setIsDragOverEgreso(false);

    const data = extractDragPayload(e) as Record<string, any> | null;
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

    let sourceStageLabel = 'Unidad en circuito';
    if (data.type === 'CARD_CIRCUITO') {
      sourceStageLabel = 'Sin Asignación';
    } else if (data.type === 'CARD_HOLD') {
      const zName = String(data.zoneName || matchedHold?.zone_name || '').trim();
      sourceStageLabel = zName ? `Preasignado · ${zName}` : 'Preasignado';
    } else if (data.type === 'CARD_PROCESO') {
      const zName = String(data.zoneName || matchedActivo?.zone_name || '').trim();
      const bName = String(data.boxName || matchedActivo?.box_name || '').trim();
      if (data.salidaAt || matchedActivo?.salida_at) {
        sourceStageLabel = zName ? `Finalizó · ${zName}` : 'Finalizó';
      } else if (data.inicioAt || matchedActivo?.inicio_at) {
        sourceStageLabel = bName
          ? `Trabajando · ${bName}`
          : zName
          ? `Trabajando · ${zName}`
          : 'Trabajando';
      } else {
        sourceStageLabel = zName ? `Esperando Box · ${zName}` : 'Esperando Box';
      }
    }

    setPendingTerminar({
      payload: data,
      resolvedCircuitoId: rawCircuitoId,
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
          throw new Error('No se pudo resolver el circuito recién creado para finalizarlo.');
        }
        finalCircuitoId = created.circuito_id;
      }

      if (finalCircuitoId && !finalCircuitoId.startsWith('temp_')) {
        await bajaCircuito(finalCircuitoId);
      } else {
        const fallbackProcesoId =
          pending.payload.procesoId || pending.payload.holdId || null;
        if (!fallbackProcesoId || String(fallbackProcesoId).startsWith('temp_')) {
          throw new Error('No se pudo identificar el circuito de la unidad para finalizar.');
        }
        await actualizarProceso(String(fallbackProcesoId), { action: 'ARCHIVAR' });
      }

      setPendingTerminar(null);
      toast.success('Circuito finalizado · Unidad en Terminados');
    } catch (err) {
      console.error('Error al finalizar circuito en Terminados:', err);
      rollbackBoard(previousSnapshot);
      if (err instanceof PlaneacionApiError && (err.status === 401 || err.status === 403)) {
        setPendingTerminar(null);
        forceAuthLogout(err.message);
        return;
      }
      toast.error(err instanceof Error ? err.message : 'Error al finalizar el circuito');
    } finally {
      setIsTerminating(false);
    }
  };

  if (authStatus === 'checking') {
    return (
      <div className="min-h-screen w-full bg-[#EDEDED] text-zinc-950 flex items-center justify-center p-4 select-none">
        <div className="flex flex-col items-center gap-3 text-zinc-700">
          <RefreshCw className="w-7 h-7 animate-spin text-zinc-950" />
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
    <div className="flex-1 min-h-0 flex flex-col select-none bg-[#EDEDED] text-zinc-950 font-sans">
      {/* Header Coordinación · UI Design System compliant */}
      <header className="w-full px-4 md:px-6 py-2 flex items-center justify-between min-h-[48px] shrink-0 bg-[#EDEDED] border-b border-zinc-300/80">
        {/* Controles Izquierda: Buscador + Contador */}
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search
              size={16}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="text-zinc-600 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Patente, box o zona..."
              aria-label="Buscar unidad por patente, box o zona"
              className="h-8 pl-8 pr-3 bg-white border border-zinc-400 rounded-full text-xs text-zinc-950 placeholder:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-1 w-48 sm:w-56 md:w-64 transition-all"
            />
          </div>

          <span
            className="hidden sm:inline-flex items-center h-8 text-[11px] font-mono font-bold px-2.5 rounded-full ui-stroke-dashed-subtle border-zinc-400 text-zinc-800 select-none"
            title="Unidades activas en planta"
          >
            {activosCount} activas
          </span>
        </div>

        {/* Controles Derecha: Primary CTA (+ Ingresar Unidad) + Sesión */}
        <div className="flex items-center gap-2">
          {/* Primary Action Button (btn-sm, height 32px, WCAG compliant >= 4.5:1) */}
          <button
            type="button"
            onClick={() => setIsNewIngresoOpen(true)}
            className="h-8 inline-flex items-center gap-1.5 px-3 rounded-full bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 active:scale-[0.98] border border-transparent transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2"
          >
            <Plus size={16} strokeWidth={2.25} aria-hidden="true" focusable="false" />
            <span>Ingresar Unidad</span>
          </button>

          {/* Sesión de Coordinación (Top Right: usuario + botón salir) */}
          <div className="flex items-center gap-2 pl-1">
            <span className="hidden md:inline-block text-xs font-semibold text-zinc-900 tracking-tight font-mono select-none">
              {coordUser.nombre_usuario}
            </span>
            <button
              type="button"
              onClick={handleCoordLogout}
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              className="w-8 h-8 rounded-lg border border-transparent hover:border-red-300 text-zinc-700 hover:text-red-700 hover:bg-red-50/70 inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2"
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
              <div className="flex flex-col items-center gap-3 text-zinc-700">
                <RefreshCw className="w-7 h-7 animate-spin text-zinc-950" />
                <span className="text-sm font-bold">Cargando tablero de planeación...</span>
              </div>
            </div>
          ) : columns.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-zinc-600 gap-2">
              <span className="text-sm font-bold">Sin zonas configuradas en base.zones</span>
              <span className="text-xs">Agregá zonas y boxes para visualizar columnas.</span>
            </div>
          ) : (
            <div className="flex flex-row items-stretch flex-1 min-h-0 h-full gap-0 w-max">
              {columns.map((col) => {
                const isDragOver = dragOverZoneId === col.id;
                const hasPinnedInCol = col.cards.some((c) => Boolean(pinnedCardIds[c.proceso_id]));
                const isZoneExpanded =
                  hoveredColId === col.id ||
                  focusedColId === col.id ||
                  dragOverZoneId === col.id ||
                  dragOverPreasignadoZoneId === col.id ||
                  hasPinnedInCol;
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

                return (
                  <section
                    key={col.id}
                    data-zone-expanded={isZoneExpanded ? 'true' : 'false'}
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
                    className={`h-full flex flex-col min-h-0 shrink-0 pt-1.5 pb-2 ui-divider-dashed-r border-amber-400 transition-[width,padding,background-color,border-color] duration-[360ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none will-change-[width] ${
                      isZoneExpanded ? 'w-[348px] px-2.5' : 'w-[148px] px-1.5'
                    } ${isDragOver ? 'bg-emerald-50/70 border-emerald-500' : ''}`}
                  >
                    <div className="mb-2 px-1 flex items-center justify-between gap-2 h-[38px] shrink-0">
                      <h2 className="text-[15px] xl:text-[17px] font-extrabold tracking-tight text-zinc-950 lowercase font-mono truncate">
                        {col.title}
                      </h2>
                      <span className="text-xs font-mono font-bold text-zinc-800 bg-white border border-zinc-400/80 rounded-full px-2 py-0.5 shrink-0">
                        {col.cards.length}
                      </span>
                    </div>

                    <AutoScrollColumn
                      itemsCount={col.cards.length}
                      isHovered={hoveredColId === col.id}
                      isPaused={Object.keys(pinnedCardIds).length > 0}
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
                          className="w-full flex flex-col px-1 py-1 rounded text-left select-none cursor-pointer hover:bg-zinc-950/[0.04] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900"
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono font-bold tracking-wider uppercase text-zinc-700 w-full">
                            <span className="inline-flex items-center gap-1 min-w-0">
                              {isTrabajandoOpen ? (
                                <ChevronDown size={12} strokeWidth={2.25} aria-hidden="true" className="shrink-0 text-zinc-600" />
                              ) : (
                                <ChevronRight size={12} strokeWidth={2.25} aria-hidden="true" className="shrink-0 text-zinc-600" />
                              )}
                              <span className="truncate">TRABAJANDO</span>
                            </span>
                            <span className="tabular-nums font-semibold shrink-0">{inicioCards.length}</span>
                          </div>
                          <div
                            aria-hidden={!isZoneExpanded}
                            className={`grid transition-[grid-template-rows,opacity,margin] duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                              isZoneExpanded
                                ? 'grid-rows-[1fr] opacity-100 mt-0.5'
                                : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                            }`}
                          >
                            <span className="overflow-hidden min-h-0 text-[10px] text-zinc-600 truncate leading-tight pl-4">
                              En boxes de {col.title}
                            </span>
                          </div>
                        </button>
                        <div
                          aria-hidden={!isTrabajandoOpen}
                          className={`grid transition-[grid-template-rows,opacity,margin] duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                            isTrabajandoOpen
                              ? 'grid-rows-[1fr] opacity-100 mt-1.5'
                              : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                          }`}
                        >
                          <div className="overflow-hidden min-h-0 flex flex-col gap-2">
                            {isTrabajandoOpen &&
                              (inicioCards.length === 0 ? (
                                <div className="py-1 px-2 text-center text-[10px] font-mono text-zinc-500 italic select-none">
                                  sin unidades
                                </div>
                              ) : (
                                inicioCards.map((card) => renderUnitCard(card, isZoneExpanded))
                              ))}
                          </div>
                        </div>
                      </div>

                      {/* DIVIDER */}
                      <div className="ui-divider-dashed-subtle-t border-zinc-400/70" />

                      {/* 2. EN ESPERA (unificado: reservadas + preasignadas · colapsado por defecto) */}
                      <div
                        onDragOver={handlePreasignadoDragOver}
                        onDragLeave={handlePreasignadoDragLeave}
                        onDrop={handlePreasignadoDrop}
                        className={`flex flex-col rounded-lg ui-stroke-dashed transition-[padding,background-color,border-color,box-shadow] duration-[340ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                          isZoneExpanded ? 'p-1.5' : 'p-1'
                        } ${
                          dragOverPreasignadoZoneId === col.id
                            ? 'bg-amber-100/70 border-amber-500 ring-2 ring-amber-400/40'
                            : 'border-transparent'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleZoneSection(col.id, 'EN_ESPERA')}
                          aria-expanded={isEnEsperaOpen}
                          title={`En zona y preasignadas para ${col.title}`}
                          className="w-full flex flex-col px-1 py-1 rounded text-left select-none cursor-pointer hover:bg-zinc-950/[0.04] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900"
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono font-bold tracking-wider uppercase text-zinc-700 w-full">
                            <span className="inline-flex items-center gap-1 min-w-0">
                              {isEnEsperaOpen ? (
                                <ChevronDown size={12} strokeWidth={2.25} aria-hidden="true" className="shrink-0 text-zinc-600" />
                              ) : (
                                <ChevronRight size={12} strokeWidth={2.25} aria-hidden="true" className="shrink-0 text-zinc-600" />
                              )}
                              <span className="truncate">EN ESPERA</span>
                            </span>
                            <span className="tabular-nums font-semibold shrink-0">
                              {enEsperaCards.length}
                            </span>
                          </div>
                          <div
                            aria-hidden={!isZoneExpanded}
                            className={`grid transition-[grid-template-rows,opacity,margin] duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                              isZoneExpanded
                                ? 'grid-rows-[1fr] opacity-100 mt-0.5'
                                : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                            }`}
                          >
                            <span className="overflow-hidden min-h-0 text-[10px] text-zinc-600 truncate leading-tight pl-4">
                              En zona y preasignadas para {col.title}
                            </span>
                          </div>
                        </button>
                        <div
                          aria-hidden={!isEnEsperaOpen}
                          className={`grid transition-[grid-template-rows,opacity,margin] duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                            isEnEsperaOpen
                              ? 'grid-rows-[1fr] opacity-100 mt-1.5'
                              : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                          }`}
                        >
                          <div className="overflow-hidden min-h-0 flex flex-col gap-2">
                            {isEnEsperaOpen &&
                              (enEsperaCards.length === 0 ? (
                                <div className="py-1 px-2 text-center text-[10px] font-mono text-zinc-500 italic select-none">
                                  sin unidades
                                </div>
                              ) : (
                                enEsperaCards.map((card) => renderUnitCard(card, isZoneExpanded))
                              ))}
                          </div>
                        </div>
                      </div>

                      {/* DIVIDER */}
                      <div className="ui-divider-dashed-subtle-t border-zinc-400/70" />

                      {/* 3. FINALIZÓ (colapsado por defecto) */}
                      <div className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => toggleZoneSection(col.id, 'FINALIZO')}
                          aria-expanded={isFinalizoOpen}
                          title={`Finalizadas en ${col.title}`}
                          className="w-full flex flex-col px-1 py-1 rounded text-left select-none cursor-pointer hover:bg-zinc-950/[0.04] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900"
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono font-bold tracking-wider uppercase text-zinc-700 w-full">
                            <span className="inline-flex items-center gap-1 min-w-0">
                              {isFinalizoOpen ? (
                                <ChevronDown size={12} strokeWidth={2.25} aria-hidden="true" className="shrink-0 text-zinc-600" />
                              ) : (
                                <ChevronRight size={12} strokeWidth={2.25} aria-hidden="true" className="shrink-0 text-zinc-600" />
                              )}
                              <span className="truncate">FINALIZÓ</span>
                            </span>
                            <span className="tabular-nums font-semibold shrink-0">{salidaCards.length}</span>
                          </div>
                          <div
                            aria-hidden={!isZoneExpanded}
                            className={`grid transition-[grid-template-rows,opacity,margin] duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                              isZoneExpanded
                                ? 'grid-rows-[1fr] opacity-100 mt-0.5'
                                : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                            }`}
                          >
                            <span className="overflow-hidden min-h-0 text-[10px] text-zinc-600 truncate leading-tight pl-4">
                              Finalizadas en {col.title}
                            </span>
                          </div>
                        </button>
                        <div
                          aria-hidden={!isFinalizoOpen}
                          className={`grid transition-[grid-template-rows,opacity,margin] duration-[320ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                            isFinalizoOpen
                              ? 'grid-rows-[1fr] opacity-100 mt-1.5'
                              : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                          }`}
                        >
                          <div className="overflow-hidden min-h-0 flex flex-col gap-2">
                            {isFinalizoOpen &&
                              (salidaCards.length === 0 ? (
                                <div className="py-1 px-2 text-center text-[10px] font-mono text-zinc-500 italic select-none">
                                  sin unidades
                                </div>
                              ) : (
                                salidaCards.map((card) => renderUnitCard(card, isZoneExpanded))
                              ))}
                          </div>
                        </div>
                      </div>
                    </AutoScrollColumn>
                  </section>
                );
              })}

              {/* Columna / Drop Zone TERMINADOS: fin de circuito (retención sincronizada con sweep Cold) */}
              <section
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
                className={`h-full flex flex-col min-h-0 shrink-0 ml-3 px-2.5 pt-1.5 pb-2 rounded-xl ui-stroke-dashed transition-[width,background-color,border-color,transform] duration-[340ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                  isDragOverEgreso
                    ? 'w-[232px] border-rose-500 bg-rose-50/80 text-rose-950 scale-[1.01]'
                    : circuitosTerminados.length > 0
                    ? 'w-[220px] border-zinc-400/75 bg-zinc-200/35 text-zinc-700'
                    : 'w-[160px] border-zinc-400/75 bg-zinc-200/30 text-zinc-700'
                }`}
              >
                <div className="mb-2 px-1 flex items-center justify-between gap-2 h-[38px] shrink-0">
                  <div className="flex items-center gap-1.5 font-mono text-[13px] font-black uppercase text-zinc-900 min-w-0">
                    <LogOut size={16} strokeWidth={2} aria-hidden="true" className="text-zinc-700 shrink-0" />
                    <span className="truncate">TERMINADOS</span>
                  </div>
                  <span className="px-1.5 py-0.5 rounded bg-zinc-900/10 text-zinc-800 font-mono text-[11px] font-bold tabular-nums shrink-0">
                    {circuitosTerminados.length}
                  </span>
                </div>

                {circuitosTerminados.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-4 text-center ui-stroke-dashed-subtle border-zinc-400/60 rounded-lg bg-transparent">
                    <CheckCircle2
                      size={28}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="text-zinc-500 mb-2"
                    />
                    <span className="text-xs font-bold text-zinc-800 uppercase tracking-wide">
                      Fin del flow · Egreso Planta
                    </span>
                    <p className="text-[11px] text-zinc-600 mt-1 leading-snug">
                      Arrastrá aquí cualquier card para finalizar el circuito y terminar todos los procesos de la unidad en esta instancia.
                    </p>
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 flex flex-col gap-1.5">
                    <div className="px-2 py-1.5 rounded-lg ui-stroke-dashed-subtle border-zinc-400/60 text-center text-[10px] font-mono text-zinc-600 shrink-0 select-none">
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
                            aria-label={`Circuito terminado ${primaryPlate}`}
                            className="rounded-lg border border-zinc-300/90 bg-white/90 px-2.5 py-2 text-left select-none shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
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
                                  <span className="font-mono text-[11px] font-black text-zinc-900">
                                    UTE {circ.n_ute || 'S/N'}
                                  </span>
                                )}
                              </div>

                              <div className="flex-1 min-w-0 flex flex-col justify-between items-end text-right py-0.5">
                                <CheckCircle2
                                  size={14}
                                  strokeWidth={2}
                                  aria-hidden="true"
                                  className="text-emerald-700 shrink-0"
                                />
                                <div className="w-full min-w-0 flex flex-col gap-0.5 text-[10px] font-mono leading-tight">
                                  <span className="truncate font-semibold text-zinc-700">
                                    {circ.n_ute
                                      ? `UTE ${circ.n_ute}`
                                      : circ.es_desunido
                                      ? 'Desunido'
                                      : 'Egresado'}
                                  </span>
                                  <span className="tabular-nums text-zinc-600">
                                    {egresoLabel}
                                  </span>
                                  {circ.baja_coord_nombre && (
                                    <span className="truncate text-zinc-600">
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

      {/* Pop-up de confirmación e impresión en procesos para subdivisión TALLER (/ui-design-system) */}
      {pendingTallerDrop && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 backdrop-blur-[1px] p-4"
          onClick={() => setPendingTallerDrop(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="taller-encargado-modal-title"
        >
          <div
            className="w-full max-w-sm rounded-xl border border-zinc-300 bg-white shadow-xl p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3
                  id="taller-encargado-modal-title"
                  className="text-sm font-extrabold font-mono text-zinc-950 uppercase tracking-tight"
                >
                  Confirmar asignación en Taller
                </h3>
                <p className="text-xs text-zinc-600 mt-0.5">
                  Elegí el encargado de boxes para registrar la preasignación en procesos:
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2 max-h-64 overflow-y-auto pr-0.5" role="radiogroup" aria-label="Encargados de Taller">
              {pendingTallerDrop.encargados.map((enc) => {
                const isAlreadyAssigned = pendingTallerDrop.assignedEncargadoIds.has(enc.id);
                const isSelected = pendingTallerDrop.selectedEncargadoId === enc.id;
                return (
                  <button
                    key={enc.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={isAlreadyAssigned}
                    onClick={() => {
                      if (isAlreadyAssigned) return;
                      setPendingTallerDrop((prev) =>
                        prev ? { ...prev, selectedEncargadoId: enc.id } : prev
                      );
                    }}
                    className={`w-full min-h-[40px] flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2 ${
                      isAlreadyAssigned
                        ? 'border-zinc-200 bg-zinc-100 text-zinc-400 cursor-not-allowed'
                        : isSelected
                        ? 'border-zinc-950 bg-amber-100 text-zinc-950 ring-1 ring-zinc-950'
                        : 'border-zinc-300 bg-zinc-50 hover:bg-amber-50 hover:border-amber-500 text-zinc-950'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-mono font-bold truncate">
                      {isSelected && (
                        <CheckCircle2 size={16} strokeWidth={2} className="text-zinc-950 shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{enc.nombre_usuario}</span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {isAlreadyAssigned && (
                        <span className="text-[10px] font-mono font-bold text-emerald-800 bg-emerald-100 border border-emerald-400 rounded px-1.5 py-0.5">
                          Ya asignado
                        </span>
                      )}
                      {enc.boxLabels.length > 0 && (
                        <span className="text-[11px] font-mono font-semibold text-zinc-700 bg-white border border-zinc-300 rounded px-1.5 py-0.5">
                          Box {enc.boxLabels.join(', ')}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-3 pt-1 border-t border-zinc-200">
              <button
                type="button"
                onClick={() => setPendingTallerDrop(null)}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-zinc-400 bg-transparent text-zinc-900 hover:bg-zinc-100 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!pendingTallerDrop.selectedEncargadoId}
                onClick={() => {
                  const drop = pendingTallerDrop;
                  const chosen = drop.encargados.find((e) => e.id === drop.selectedEncargadoId);
                  if (!chosen) return;
                  setPendingTallerDrop(null);
                  void executeZoneDrop(
                    drop.zoneId,
                    drop.data,
                    drop.isPreasignadoSection,
                    chosen
                  );
                }}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-zinc-950 bg-zinc-950 text-white hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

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
    </div>
  );
};
