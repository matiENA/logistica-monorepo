import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearQrBoardCache,
  fetchQrZoneBoard,
  QrApiError,
  subscribeQrZoneSocket,
  type EncargadoZonaSession,
  type QrZoneBoardData,
  type QrZoneSocketPayload,
} from '../services/qrApi';
import { toFriendlyErrorMessage } from '../utils/friendlyErrorCopy';
import type {
  PlaneacionCard,
  PlaneacionHold,
  TallerBoxOperario,
  TallerBoxSlot,
} from '../types/planeacion';

export interface ZoneOperarioOption {
  id: string;
  nombre_usuario: string;
  currentBoxId: string | null;
  currentBoxName: string | null;
}

function compareBoxNames(a: TallerBoxSlot, b: TallerBoxSlot): number {
  return a.box_name.localeCompare(b.box_name, 'es', { numeric: true, sensitivity: 'base' });
}

export function formatBoxShortCode(boxName: string): string {
  const trimmed = (boxName || '').trim();
  const match = trimmed.match(/(\d+)/);
  if (match) {
    return match[1].padStart(2, '0');
  }
  return trimmed.slice(0, 3).toUpperCase() || '--';
}

export interface MobileNotificationCopy {
  title: string;
  text: string;
  lines?: string[];
}

export function useQrZoneBoard(
  user: EncargadoZonaSession | null,
  onUnauthorized?: (message: string) => void,
  onAssignedNotification?: (notif: {
    title: string;
    body: string;
    mobile?: MobileNotificationCopy;
    holdId?: string;
  }) => void,
  onTerminadoPendingTask?: (notif: {
    title: string;
    body: string;
    mobile?: MobileNotificationCopy;
    procesoId?: string;
    intervencionId: string;
  }) => void,
  onCoEncargadoMovedNotification?: (notif: {
    title: string;
    body: string;
    mobile?: MobileNotificationCopy;
    procesoId?: string;
    boxId?: string;
    stage?: 'LLEGADA' | 'INICIO';
  }) => void
) {
  const [board, setBoard] = useState<QrZoneBoardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const onAssignedNotificationRef = useRef(onAssignedNotification);
  onAssignedNotificationRef.current = onAssignedNotification;
  const onTerminadoPendingTaskRef = useRef(onTerminadoPendingTask);
  onTerminadoPendingTaskRef.current = onTerminadoPendingTask;
  const onCoEncargadoMovedRef = useRef(onCoEncargadoMovedNotification);
  onCoEncargadoMovedRef.current = onCoEncargadoMovedNotification;
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasBoardRef = useRef(false);

  const zoneId = user?.zone_id || null;
  const userId = user?.id || null;

  const refresh = useCallback(
    async (forceInvalidate = false) => {
      if (!zoneId) {
        hasBoardRef.current = false;
        setBoard(null);
        return;
      }
      if (forceInvalidate) {
        clearQrBoardCache();
      }
      setLoading((prev) => prev || !hasBoardRef.current);
      try {
        const data = await fetchQrZoneBoard(zoneId);
        hasBoardRef.current = true;
        setBoard(data);
        setError(null);
      } catch (err) {
        if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
          onUnauthorizedRef.current?.(err.message);
          return;
        }
        setError(toFriendlyErrorMessage(err, 'No pudimos cargar los datos de tu zona. Revisá tu conexión.'));
      } finally {
        setLoading(false);
      }
    },
    [zoneId]
  );

  // Use a stable ref for refresh inside socket/visibility listeners to avoid re-subscribing
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!zoneId) {
      setBoard(null);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    void refreshRef.current(false);

    const scheduleSync = (payload?: QrZoneSocketPayload) => {
      if (
        userId &&
        Array.isArray(payload?.assignedEncargadoIds) &&
        payload.assignedEncargadoIds.includes(userId)
      ) {
        onAssignedNotificationRef.current?.({
          title: payload.notification?.title || 'Nueva asignación',
          body: payload.notification?.body || 'Tenés una unidad asignada en Pendientes.',
          mobile: payload.notification?.mobile,
          holdId: payload.notification?.holdId || payload.holdId,
        });
      }
      if (
        userId &&
        Array.isArray(payload?.coEncargadoMovedIds) &&
        payload.coEncargadoMovedIds.includes(userId) &&
        payload.movedNotification?.stage === 'INICIO'
      ) {
        onCoEncargadoMovedRef.current?.({
          title: payload.movedNotification?.title || 'Unidad ubicada en box',
          body: payload.movedNotification?.body || 'Tenés una tarea pendiente en esta zona.',
          mobile: payload.movedNotification?.mobile,
          procesoId: payload.movedNotification?.procesoId || payload.procesoId,
          boxId: payload.movedNotification?.boxId,
          stage: payload.movedNotification?.stage,
        });
      }
      if (
        userId &&
        payload?.action === 'FINALIZAR' &&
        Array.isArray(payload.notifyEncargadoIds) &&
        payload.notifyEncargadoIds.includes(userId)
      ) {
        const pendingIvId = payload.pendingTasksByEncargado?.[userId];
        if (pendingIvId) {
          onTerminadoPendingTaskRef.current?.({
            title: payload.terminadoNotification?.title || 'Unidad en Terminados',
            body:
              payload.terminadoNotification?.body ||
              'Tenés una tarea pendiente en esta zona. Tocá para marcarla hecha.',
            mobile: payload.terminadoNotification?.mobile,
            procesoId: payload.terminadoNotification?.procesoId || payload.procesoId,
            intervencionId: pendingIvId,
          });
        }
      }
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        void refreshRef.current(false);
      }, 250);
    };

    const unsubscribe = subscribeQrZoneSocket(zoneId, scheduleSync);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshRef.current(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [zoneId, userId]);

  const boxes = useMemo<TallerBoxSlot[]>(() => {
    const rawBoxes = board?.taller_zone_map?.boxes || [];
    const seenActivoIds = new Set<string>();
    const activosEnBox: PlaneacionCard[] = [];

    for (const c of board?.activos || []) {
      if (zoneId && c.zone_id !== zoneId) continue;
      if (!c.inicio_at || c.salida_at) continue;
      if (seenActivoIds.has(c.proceso_id)) continue;
      seenActivoIds.add(c.proceso_id);
      activosEnBox.push(c);
    }

    const mapped: TallerBoxSlot[] = [...rawBoxes].sort(compareBoxNames).map((b) => {
      const boxItems = activosEnBox.filter((c) => c.box_id === b.box_id);
      return {
        ...b,
        adentro: boxItems.filter((c) => c.estado !== 'afuera'),
        afuera: boxItems.filter((c) => c.estado === 'afuera'),
      };
    });

    const knownBoxIds = new Set(mapped.map((b) => b.box_id));
    const unmappedItems = activosEnBox.filter((c) => !c.box_id || !knownBoxIds.has(c.box_id));
    if (unmappedItems.length > 0) {
      mapped.push({
        box_id: '__SIN_BOX__',
        box_name: 'SIN BOX',
        operarios: board?.taller_zone_map?.sin_box?.operarios || [],
        adentro: unmappedItems.filter((c) => c.estado !== 'afuera'),
        afuera: unmappedItems.filter((c) => c.estado === 'afuera'),
      });
    }

    return mapped;
  }, [board, zoneId]);

  const reservados = useMemo<PlaneacionCard[]>(() => {
    if (!board || !zoneId) return [];
    return board.activos
      .filter((c) => c.zone_id === zoneId && !c.inicio_at && !c.salida_at)
      .sort((a, b) => new Date(a.llegada_at).getTime() - new Date(b.llegada_at).getTime());
  }, [board, zoneId]);

  const pendientes = useMemo<PlaneacionHold[]>(() => {
    if (!board || !zoneId) return [];
    return board.holds
      .filter((h) => h.zone_id === zoneId)
      .sort((a, b) => {
        const aApp = a.ubicacion_actual_estado === 'RESERVADO' ? 0 : 1;
        const bApp = b.ubicacion_actual_estado === 'RESERVADO' ? 0 : 1;
        if (aApp !== bApp) return aApp - bApp;
        const aEnt = a.entrega_en_camino ? 0 : 1;
        const bEnt = b.entrega_en_camino ? 0 : 1;
        if (aEnt !== bEnt) return aEnt - bEnt;
        const aNext = a.es_siguiente_en_timeline ? 0 : 1;
        const bNext = b.es_siguiente_en_timeline ? 0 : 1;
        if (aNext !== bNext) return aNext - bNext;
        if ((a.orden ?? 999) !== (b.orden ?? 999)) {
          return (a.orden ?? 999) - (b.orden ?? 999);
        }
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });
  }, [board, zoneId]);

  const terminados = useMemo<PlaneacionCard[]>(() => {
    if (!board || !zoneId) return [];
    return board.activos
      .filter((c) => Boolean(c.salida_at))
      .sort((a, b) => {
        const tA = a.salida_at ? new Date(a.salida_at).getTime() : 0;
        const tB = b.salida_at ? new Date(b.salida_at).getTime() : 0;
        return tB - tA;
      });
  }, [board, zoneId]);

  const unassignedOperarios = useMemo<TallerBoxOperario[]>(() => {
    const raw = board?.taller_zone_map?.sin_box?.operarios || [];
    return [...raw].sort((a, b) =>
      a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' })
    );
  }, [board]);

  const allZoneOperarios = useMemo<ZoneOperarioOption[]>(() => {
    const seen = new Set<string>();
    const list: ZoneOperarioOption[] = [];

    for (const op of unassignedOperarios) {
      if (seen.has(op.id)) continue;
      seen.add(op.id);
      list.push({
        id: op.id,
        nombre_usuario: op.nombre_usuario,
        currentBoxId: null,
        currentBoxName: null,
      });
    }

    for (const box of boxes) {
      if (box.box_id === '__SIN_BOX__') continue;
      for (const op of box.operarios || []) {
        if (seen.has(op.id)) continue;
        seen.add(op.id);
        list.push({
          id: op.id,
          nombre_usuario: op.nombre_usuario,
          currentBoxId: box.box_id,
          currentBoxName: box.box_name,
        });
      }
    }

    return list;
  }, [unassignedOperarios, boxes]);

  const counts = useMemo(() => {
    const physical = boxes.filter((b) => b.box_id !== '__SIN_BOX__');
    const boxesOcupados = physical.filter(
      (b) => b.adentro.length > 0 || b.afuera.length > 0
    ).length;
    return {
      reservados: reservados.length,
      pendientes: pendientes.length,
      pendientesReservados: pendientes.length,
      boxesOcupados,
      totalBoxes: physical.length,
      terminados: terminados.length,
    };
  }, [boxes, reservados.length, pendientes.length, terminados.length]);

  return {
    board,
    boxes,
    reservados,
    pendientes,
    terminados,
    unassignedOperarios,
    allZoneOperarios,
    zonasDestino: board?.zonas_destino ?? [],
    counts,
    loading,
    error,
    refresh,
  };
}
