import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/api/supabaseClient';
import { BASE_API_URL } from '@/api/apiClient';
import { queryKeys } from '@/api/queryKeys';

/**
 * Hook de Reactividad Push Zero-Quota ("Listen on Event, Fetch from View" + "Pestaña Oculta = Tráfico Cero").
 *
 * 1. Conecta por defecto al stream nativo SSE del backend Node (`GET /api/events`),
 *    recibiendo invalidaciones exactas cuando Google Sheets sincroniza cambios (Particiones 5, 6, 7)
 *    o cuando otro operador edita diagramas, unidades, documentos u observaciones (0 cuota Realtime Supabase).
 * 2. Al ocultar la pestaña (`document.hidden`), cierra la conexión para Tráfico Cero;
 *    al regresar a primer plano, reconecta y revalida las vistas activas.
 * 3. Conserva soporte opcional para Supabase Realtime únicamente si `VITE_ENABLE_REALTIME === 'true'`.
 */
export function useRealtimeSync(isAuthenticated = true) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!isAuthenticated || typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }

    const pendingInvalidations = new Map();
    let flushTimer = null;
    let eventSource = null;
    let reconnectTimer = null;
    let disposed = false;

    const scheduleInvalidate = (queryKey) => {
      if (!queryKey) return;
      pendingInvalidations.set(JSON.stringify(queryKey), queryKey);
      if (flushTimer) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        const keysToFlush = Array.from(pendingInvalidations.values());
        pendingInvalidations.clear();
        keysToFlush.forEach((key) => {
          queryClient.invalidateQueries({ queryKey: key });
        });
      }, 400);
    };

    const handleInvalidatePayload = (payload = {}) => {
      const { scope, choferId } = payload;
      switch (scope) {
        case 'diagramas':
          scheduleInvalidate(queryKeys.diaria.all);
          scheduleInvalidate(queryKeys.diagramas.all);
          if (choferId) {
            scheduleInvalidate(queryKeys.individual.calendar(choferId));
            scheduleInvalidate(queryKeys.individual.detail(choferId));
          } else {
            scheduleInvalidate(['calendario_diagrama_km']);
          }
          break;
        case 'km':
          scheduleInvalidate(['daily_km_feed']);
          if (choferId) {
            scheduleInvalidate(queryKeys.individual.calendar(choferId));
            scheduleInvalidate(queryKeys.individual.detail(choferId));
          } else {
            scheduleInvalidate(['calendario_diagrama_km']);
            scheduleInvalidate(queryKeys.individual.all);
          }
          break;
        case 'movimientos':
          scheduleInvalidate(queryKeys.diaria.all);
          scheduleInvalidate(queryKeys.flota.all);
          scheduleInvalidate(['unidades_para_asignar']);
          scheduleInvalidate(queryKeys.movimientos.all);
          if (choferId) {
            scheduleInvalidate(queryKeys.individual.detail(choferId));
          } else {
            scheduleInvalidate(queryKeys.individual.all);
          }
          break;
        case 'flota':
          scheduleInvalidate(queryKeys.flota.all);
          scheduleInvalidate(['unidades_para_asignar']);
          break;
        case 'docs':
          scheduleInvalidate(queryKeys.diaria.all);
          if (choferId) {
            scheduleInvalidate(queryKeys.individual.docs(choferId));
            scheduleInvalidate(queryKeys.individual.detail(choferId));
          }
          break;
        case 'observaciones':
          if (choferId) {
            scheduleInvalidate(queryKeys.individual.observations(choferId));
          }
          break;
        case 'choferes':
          scheduleInvalidate(queryKeys.individual.catalog);
          scheduleInvalidate(queryKeys.diaria.all);
          if (choferId) {
            scheduleInvalidate(queryKeys.individual.detail(choferId));
          }
          break;
        case 'novedades':
          scheduleInvalidate(queryKeys.auth.badge);
          scheduleInvalidate(['cards_diarias_infinite']);
          break;
        default:
          scheduleInvalidate(queryKeys.diaria.all);
          scheduleInvalidate(['calendario_diagrama_km']);
          scheduleInvalidate(queryKeys.individual.all);
          break;
      }
    };

    const closeSse = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    };

    const connectSse = () => {
      if (disposed || eventSource || document.visibilityState === 'hidden') return;
      try {
        const sseUrl = `${BASE_API_URL}/api/events`;
        const es = new EventSource(sseUrl);
        eventSource = es;

        es.addEventListener('invalidate', (evt) => {
          try {
            const data = JSON.parse(evt.data || '{}');
            handleInvalidatePayload(data);
          } catch (_) {}
        });

        es.onerror = () => {
          closeSse();
          if (!disposed && document.visibilityState !== 'hidden') {
            reconnectTimer = setTimeout(connectSse, 8000);
          }
        };
      } catch (_) {}
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // Pestaña Oculta = Tráfico Cero
        closeSse();
      } else {
        connectSse();
        scheduleInvalidate(['calendario_diagrama_km']);
        scheduleInvalidate(queryKeys.diaria.all);
      }
    };

    connectSse();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Canal opcional Supabase Realtime (solo si se activa explícitamente VITE_ENABLE_REALTIME=true)
    let sbChannel = null;
    if (import.meta.env.VITE_ENABLE_REALTIME === 'true') {
      sbChannel = supabase
        .channel('schema-db-changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'diagramas' }, (p) =>
          handleInvalidatePayload({ scope: 'diagramas', choferId: p.new?.chofer_id || p.old?.chofer_id })
        )
        .on('postgres_changes', { event: '*', schema: 'public', table: 'choferes_km_mensual' }, (p) =>
          handleInvalidatePayload({ scope: 'km', choferId: p.new?.chofer_id || p.old?.chofer_id })
        )
        .on('postgres_changes', { event: '*', schema: 'public', table: 'movimientos' }, () =>
          handleInvalidatePayload({ scope: 'movimientos' })
        )
        .subscribe((status) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            if (sbChannel) supabase.removeChannel(sbChannel);
            sbChannel = null;
          }
        });
    }

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      closeSse();
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      pendingInvalidations.clear();
      if (sbChannel) {
        supabase.removeChannel(sbChannel);
      }
    };
  }, [queryClient, isAuthenticated]);
}
