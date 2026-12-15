import { useMemo } from 'react';
import type { EstadoBox, PlaneacionCard, PlaneacionHold } from '../types/planeacion';

export type MyTaskStage = 'HOLD' | 'LLEGADA' | 'INICIO' | 'SALIDA';

export interface MyZoneInterventionItem {
  id: string;
  intervencionId: string;
  stage: MyTaskStage;
  tractorPlate: string;
  semiPlate: string;
  tractorN: string | null;
  semiN: string | null;
  nUte: string;
  boxId: string | null;
  boxName: string;
  estado: EstadoBox | null;
  locationLabel: string;
}

function hasOpenOwnTask(
  asignaciones: PlaneacionCard['asignaciones_zona'] | PlaneacionHold['asignaciones_zona'],
  fallbackEncargadoId: string | null | undefined,
  currentUserId: string
): string | null {
  if (asignaciones && asignaciones.length > 0) {
    const match = asignaciones.find(
      (a) => a.encargado_id === currentUserId && a.estado !== 'TERMINADO' && !a.termino_at
    );
    return match ? match.intervencion_id || match.proceso_id : null;
  }
  if (fallbackEncargadoId && fallbackEncargadoId === currentUserId) {
    return fallbackEncargadoId;
  }
  return null;
}

function formatLocationLabel(
  stage: MyTaskStage,
  boxName: string,
  estado: EstadoBox | null,
  isApproaching = false
): string {
  if (stage === 'LLEGADA' || isApproaching) return 'ACERCÁNDOSE';
  if (stage === 'HOLD') return 'PENDIENTE';
  if (stage === 'SALIDA') {
    const cleanBox = (boxName || '').trim();
    return cleanBox ? `TERMINADO · ${cleanBox.toUpperCase()}` : 'TERMINADO';
  }
  const cleanBox = (boxName || '').trim();
  const baseBox = cleanBox
    ? /^box\b/i.test(cleanBox)
      ? cleanBox.toUpperCase()
      : `BOX ${cleanBox.toUpperCase()}`
    : 'EN BOX';
  if (estado === 'afuera') return `${baseBox} · AFUERA`;
  if (estado === 'adentro') return `${baseBox} · ADENTRO`;
  return baseBox;
}

const STAGE_ORDER: Record<MyTaskStage, number> = {
  INICIO: 0,
  LLEGADA: 1,
  HOLD: 2,
  SALIDA: 3,
};

/**
 * Derivación 100% C0 (en memoria, O(N), 0 llamadas DB/red) sobre el snapshot Hot RAM C1 (G1).
 * Reúne todas las unidades donde el encargado actual tiene una intervención abierta en su zona,
 * sin importar si otro usuario la sacó de PENDIENTE hacia EN ZONA, BOX o TERMINADO.
 */
export function useMyZoneInterventions(params: {
  holds: readonly PlaneacionHold[] | null | undefined;
  activos: readonly PlaneacionCard[] | null | undefined;
  currentUserId: string | null | undefined;
  currentZoneId: string | null | undefined;
}): {
  items: MyZoneInterventionItem[];
  count: number;
} {
  const { holds, activos, currentUserId, currentZoneId } = params;

  const items = useMemo<MyZoneInterventionItem[]>(() => {
    if (!currentUserId) return [];

    const out: MyZoneInterventionItem[] = [];
    const seenIds = new Set<string>();

    for (const h of holds || []) {
      if (currentZoneId && h.zone_id !== currentZoneId) continue;
      if (seenIds.has(h.hold_id)) continue;
      const ownIvId = hasOpenOwnTask(h.asignaciones_zona, h.encargado_id, currentUserId);
      if (!ownIvId) continue;
      seenIds.add(h.hold_id);
      const isApproaching = h.ubicacion_actual_estado === 'RESERVADO';
      out.push({
        id: h.hold_id,
        intervencionId: ownIvId,
        stage: isApproaching ? 'LLEGADA' : 'HOLD',
        tractorPlate: h.tractor_plate || '',
        semiPlate: h.semi_plate || '',
        tractorN: h.tractor_n ?? null,
        semiN: h.semi_n ?? null,
        nUte: h.n_ute || '',
        boxId: null,
        boxName: '',
        estado: null,
        locationLabel: formatLocationLabel('HOLD', '', null, isApproaching),
      });
    }

    for (const c of activos || []) {
      if (currentZoneId && c.zone_id !== currentZoneId) continue;
      if (seenIds.has(c.proceso_id)) continue;
      const ownIvId = hasOpenOwnTask(c.asignaciones_zona, c.encargado_id, currentUserId);
      if (!ownIvId) continue;
      seenIds.add(c.proceso_id);
      const stage: MyTaskStage = c.salida_at
        ? 'SALIDA'
        : c.inicio_at
        ? 'INICIO'
        : 'LLEGADA';
      const estado = c.estado ?? null;
      const boxName = c.box_name || '';
      out.push({
        id: c.proceso_id,
        intervencionId: ownIvId,
        stage,
        tractorPlate: c.tractor_plate || '',
        semiPlate: c.semi_plate || '',
        tractorN: c.tractor_n ?? null,
        semiN: c.semi_n ?? null,
        nUte: c.n_ute || '',
        boxId: c.box_id || null,
        boxName,
        estado,
        locationLabel: formatLocationLabel(stage, boxName, estado),
      });
    }

    out.sort((a, b) => {
      const stageDiff = STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage];
      if (stageDiff !== 0) return stageDiff;
      if (a.stage === 'INICIO' && b.stage === 'INICIO') {
        return a.boxName.localeCompare(b.boxName, 'es', { numeric: true, sensitivity: 'base' });
      }
      return (a.tractorPlate || a.semiPlate || a.nUte).localeCompare(
        b.tractorPlate || b.semiPlate || b.nUte,
        'es',
        { sensitivity: 'base' }
      );
    });

    return out;
  }, [holds, activos, currentUserId, currentZoneId]);

  return {
    items,
    count: items.length,
  };
}
