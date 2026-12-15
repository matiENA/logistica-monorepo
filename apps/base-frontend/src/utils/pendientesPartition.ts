import type { ZoneAsignacionItem } from '../types/planeacion';

export interface PendienteUuidAssignable {
  asignaciones_zona?: ZoneAsignacionItem[];
  encargado_id?: string | null;
  usuarios_ids?: string[];
}

export interface PartitionedPendientes<T> {
  mine: T[];
  zone: T[];
}

/**
 * Determina si una card pendiente contiene el UUID del usuario autenticado.
 * Derivación 100% C0 en memoria sobre el DTO hidratado (0 queries DB / 0 egress).
 *
 * - Si `asignaciones_zona` viene poblado, evalúa intervenciones abiertas del UUID.
 * - Mantiene fallback legacy sobre `encargado_id` y `usuarios_ids`.
 */
export function isPendienteAssignedToUser(
  item: PendienteUuidAssignable,
  currentUserId?: string | null
): boolean {
  const uid = currentUserId?.trim();
  if (!uid) return false;

  if (item.asignaciones_zona && item.asignaciones_zona.length > 0) {
    return item.asignaciones_zona.some(
      (a) => a.encargado_id === uid && a.estado !== 'TERMINADO' && !a.termino_at
    );
  }

  if (item.encargado_id && item.encargado_id === uid) {
    return true;
  }

  if (item.usuarios_ids && item.usuarios_ids.includes(uid)) {
    return true;
  }

  return false;
}

/**
 * Partición estrictamente disjunta según UUID del usuario:
 * `mine ∩ zone = ∅` y `mine ∪ zone = items`.
 * Ninguna card se duplica entre «Mis asignaciones» y el apartado de la zona.
 */
export function partitionPendientesByUserUuid<T extends PendienteUuidAssignable>(
  items: readonly T[],
  currentUserId?: string | null
): PartitionedPendientes<T> {
  const mine: T[] = [];
  const zone: T[] = [];

  for (const item of items) {
    if (isPendienteAssignedToUser(item, currentUserId)) {
      mine.push(item);
    } else {
      zone.push(item);
    }
  }

  return { mine, zone };
}
