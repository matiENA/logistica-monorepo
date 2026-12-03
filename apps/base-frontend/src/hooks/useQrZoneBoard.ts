import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearQrBoardCache,
  fetchQrZoneBoard,
  QrApiError,
  subscribeQrZoneSocket,
  type EncargadoZonaSession,
  type QrZoneBoardData,
} from '../services/qrApi';
import type { PlaneacionCard, PlaneacionHold, TallerBoxSlot } from '../types/planeacion';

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

export function useQrZoneBoard(
  user: EncargadoZonaSession | null,
  onUnauthorized?: (message: string) => void
) {
  const [board, setBoard] = useState<QrZoneBoardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const zoneId = user?.zone_id || null;

  const refresh = useCallback(
    async (forceInvalidate = false) => {
      if (!zoneId) {
        setBoard(null);
        return;
      }
      if (forceInvalidate) {
        clearQrBoardCache();
      }
      setLoading((prev) => prev || !board);
      try {
        const data = await fetchQrZoneBoard(zoneId);
        setBoard(data);
        setError(null);
      } catch (err) {
        if (err instanceof QrApiError && (err.status === 401 || err.status === 403)) {
          onUnauthorizedRef.current?.(err.message);
          return;
        }
        setError(err instanceof Error ? err.message : 'Error cargando tablero de zona.');
      } finally {
        setLoading(false);
      }
    },
    [zoneId, board]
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

    const scheduleSync = () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        void refreshRef.current(false);
      }, 250);
    };

    const unsubscribe = subscribeQrZoneSocket(scheduleSync);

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
  }, [zoneId]);

  const boxes = useMemo<TallerBoxSlot[]>(() => {
    const rawBoxes = board?.taller_zone_map?.boxes || [];
    return [...rawBoxes].sort(compareBoxNames);
  }, [board]);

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
        if ((a.orden ?? 999) !== (b.orden ?? 999)) {
          return (a.orden ?? 999) - (b.orden ?? 999);
        }
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });
  }, [board, zoneId]);

  const counts = useMemo(() => {
    const boxesOcupados = boxes.filter(
      (b) => b.adentro.length > 0 || b.afuera.length > 0
    ).length;
    return {
      reservados: reservados.length,
      pendientes: pendientes.length,
      pendientesReservados: reservados.length + pendientes.length,
      boxesOcupados,
      totalBoxes: boxes.length,
    };
  }, [boxes, reservados.length, pendientes.length]);

  return {
    board,
    boxes,
    reservados,
    pendientes,
    counts,
    loading,
    error,
    refresh,
  };
}
