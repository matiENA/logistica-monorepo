import type { EstadoBox, UbicacionActualEstado } from '../types/planeacion';

export function areAllZoneAsignacionesCompleted(
  asignaciones:
    | ReadonlyArray<{
        encargado_id?: string | null;
        estado?: string;
        termino_at?: string | null;
      }>
    | null
    | undefined
): boolean {
  const assigned = (asignaciones || []).filter((a) => Boolean(a.encargado_id));
  if (assigned.length === 0) return false;
  return assigned.every((a) => a.estado === 'TERMINADO' || Boolean(a.termino_at));
}

export function hasOpenZoneAsignaciones(
  asignaciones:
    | ReadonlyArray<{
        encargado_id?: string | null;
        estado?: string;
        termino_at?: string | null;
      }>
    | null
    | undefined
): boolean {
  return (asignaciones || []).some(
    (a) => Boolean(a.encargado_id) && a.estado !== 'TERMINADO' && !a.termino_at
  );
}

export type LocationMode =
  | 'ACTUAL_LOCAL'
  | 'ACERCANDOSE_ZONA'
  | 'ACTIVA_OTRA_ZONA'
  | 'ESTACIONADO'
  | 'ULTIMA_UBICACION'
  | 'SIN_UBICACION';

export interface LocationMeta {
  mode: LocationMode;
  label: string;
  shortLabel: string;
}

export type CardTimestampTone = 'success' | 'primary' | 'warning' | 'danger' | 'neutral';

export interface CardTimestampMeta {
  iso: string | null;
  label: string;
  tooltip: string;
  tone: CardTimestampTone;
  icon: 'clock' | 'check';
}

export type CardGeneralStatus =
  | 'RESERVADO_EN_ZONA'
  | 'PREASIGNADO_OTRA_ZONA'
  | 'PREASIGNADO_LIBRE'
  | 'PREASIGNADO_BASE'
  | 'TRABAJANDO_ADENTRO'
  | 'TRABAJANDO_AFUERA'
  | 'FINALIZADO'
  | 'INTERRUMPIDO'
  | 'ESTACIONADO'
  | 'SIN_ASIGNACION';

export interface CardGeneralStatusMeta {
  status: CardGeneralStatus;
  compactLabel: string;
  expandedLabel: string;
}

export function resolveLocationMeta(params: {
  isSinAsignacion?: boolean;
  isEstacionado?: boolean;
  isApproaching?: boolean;
  isHold: boolean;
  isFinalizado: boolean;
  isReservado: boolean;
  isTrabajando: boolean;
  enProcesoActivo?: boolean;
  originZone?: string | null;
  currentZone?: string | null;
}): LocationMeta {
  const hasOriginZone = Boolean(params.originZone?.trim());

  if ((params.isApproaching || params.isReservado) && !params.isTrabajando && !params.isFinalizado) {
    return {
      mode: 'ACERCANDOSE_ZONA',
      label: 'ACERCÁNDOSE A:',
      shortLabel: 'ACERCÁNDOSE A:',
    };
  }

  if (params.isEstacionado && !params.isTrabajando && !params.isReservado && !params.enProcesoActivo) {
    return {
      mode: 'ESTACIONADO',
      label: 'ESTACIONADO',
      shortLabel: 'ESTACIONADO',
    };
  }

  if (params.isSinAsignacion) {
    if (hasOriginZone) {
      return {
        mode: 'ULTIMA_UBICACION',
        label: 'ÚLTIMA UBICACIÓN',
        shortLabel: 'ÚLT. UBICACIÓN',
      };
    }
    return {
      mode: 'SIN_UBICACION',
      label: 'EN PLANTA',
      shortLabel: 'EN PLANTA',
    };
  }

  if (params.isFinalizado) {
    return {
      mode: 'ULTIMA_UBICACION',
      label: 'ÚLTIMA UBICACIÓN',
      shortLabel: 'ÚLT. UBICACIÓN',
    };
  }

  if (params.isHold) {
    if (params.enProcesoActivo) {
      const origin = params.originZone?.trim();
      const current = params.currentZone?.trim();
      const isDifferentZone =
        Boolean(origin) &&
        (!current || origin!.toLowerCase() !== current.toLowerCase());
      return {
        mode: 'ACTIVA_OTRA_ZONA',
        label: isDifferentZone ? 'EN OTRA ZONA' : 'UBICACIÓN ACTUAL',
        shortLabel: isDifferentZone ? 'EN OTRA ZONA' : 'UBIC. ACTUAL',
      };
    }

    if (hasOriginZone) {
      return {
        mode: 'ULTIMA_UBICACION',
        label: 'ÚLTIMA UBICACIÓN',
        shortLabel: 'ÚLT. UBICACIÓN',
      };
    }

    return {
      mode: 'SIN_UBICACION',
      label: 'SIN UBICACIÓN',
      shortLabel: 'SIN UBICACIÓN',
    };
  }

  if (params.isReservado || params.isTrabajando) {
    return {
      mode: 'ACTUAL_LOCAL',
      label: 'UBICACIÓN ACTUAL',
      shortLabel: 'UBIC. ACTUAL',
    };
  }

  return {
    mode: 'ULTIMA_UBICACION',
    label: 'ÚLTIMA UBICACIÓN',
    shortLabel: 'ÚLT. UBICACIÓN',
  };
}

/**
 * Fuente única de verdad para el TZ operativo y su título correspondiente al estado de la card
 * en los 3 links (/coordinacion, /taller, /qr). Nunca recurre a timestamps de comentarios.
 *
 * Reglas aprobadas:
 * - Trabajando: cuándo empezó (`inicioAt`).
 * - Preasignado activo en otra zona: cuándo empezó/llegó en esa ubicación (`ubicacionActualAt`).
 * - En espera con última ubicación (PREASIGNADO / SIN_ASIGNACION): TZ de finalizado de la última tarea
 *   (`salidaPreviaAt` / `ubicacionActualAt`) hasta que se confirme la transferencia/recepción en zona.
 * - Reservado (ya recibido en zona, `llegadaAt`): desde cuándo está en la zona actual (`llegadaAt`).
 * - Finalizó / Terminado: horario de terminado (`salidaAt`).
 */
export function resolveCardTimestampMeta(params: {
  isSinAsignacion?: boolean;
  isInterrumpido?: boolean;
  isHold: boolean;
  isReservado: boolean;
  isTrabajando: boolean;
  isFinalizado: boolean;
  enProcesoActivo?: boolean;
  liberadoCircuito?: boolean;
  inicioAt?: string | null;
  llegadaAt?: string | null;
  salidaAt?: string | null;
  salidaPreviaAt?: string | null;
  ubicacionActualAt?: string | null;
  ubicacionActualEstado?: UbicacionActualEstado | null;
  createdAt?: string | null;
  fallbackTimestamp?: string | null;
}): CardTimestampMeta {
  if (params.isFinalizado) {
    if (params.ubicacionActualEstado === 'ESTACIONADO' && params.ubicacionActualAt) {
      return {
        iso: params.ubicacionActualAt,
        label: 'DESDE',
        tooltip: 'Estacionado desde',
        tone: 'primary',
        icon: 'clock',
      };
    }
    return {
      iso: params.salidaAt || null,
      label: 'TERMINADO',
      tooltip: 'Horario de terminado en zona',
      tone: 'neutral',
      icon: 'check',
    };
  }

  if (params.isTrabajando) {
    return {
      iso: params.inicioAt || params.llegadaAt || null,
      label: 'DESDE',
      tooltip: 'Horario de inicio de trabajo en box',
      tone: 'success',
      icon: 'clock',
    };
  }

  if (params.isReservado) {
    return {
      iso: params.llegadaAt || params.ubicacionActualAt || null,
      label: 'DESDE',
      tooltip: 'Acercándose a zona desde',
      tone: 'primary',
      icon: 'clock',
    };
  }

  if (params.isHold) {
    if (params.ubicacionActualEstado === 'RESERVADO') {
      return {
        iso: params.ubicacionActualAt || params.llegadaAt || params.createdAt || null,
        label: 'DESDE',
        tooltip: 'Acercándose a zona desde',
        tone: 'primary',
        icon: 'clock',
      };
    }

    if (params.enProcesoActivo) {
      const activeIso =
        params.ubicacionActualAt || params.salidaPreviaAt || params.createdAt || null;
      return {
        iso: activeIso,
        label: 'DESDE',
        tooltip: 'Trabajando en otra zona desde',
        tone: 'warning',
        icon: 'clock',
      };
    }

    if (params.ubicacionActualEstado === 'ESTACIONADO' && params.ubicacionActualAt) {
      return {
        iso: params.ubicacionActualAt,
        label: 'DESDE',
        tooltip: 'Estacionado desde',
        tone: 'primary',
        icon: 'clock',
      };
    }

    const prevFinishIso = params.salidaPreviaAt || params.ubicacionActualAt || null;
    if (prevFinishIso) {
      const wasInterrupted =
        Boolean(params.isInterrumpido) || params.ubicacionActualEstado === 'INTERRUMPIDO';
      return {
        iso: prevFinishIso,
        label: wasInterrupted ? 'INTERRUMPIDO' : 'FINALIZÓ',
        tooltip: wasInterrupted
          ? 'Horario de interrupción en última ubicación'
          : 'Horario de terminado de la última tarea',
        tone: wasInterrupted ? 'danger' : params.liberadoCircuito ? 'success' : 'neutral',
        icon: 'check',
      };
    }

    return {
      iso: params.createdAt || params.fallbackTimestamp || null,
      label: 'PREASIGNADO',
      tooltip: 'Horario de preasignación en zona',
      tone: 'neutral',
      icon: 'clock',
    };
  }

  if (params.isSinAsignacion) {
    if (params.ubicacionActualEstado === 'ESTACIONADO' && params.ubicacionActualAt) {
      return {
        iso: params.ubicacionActualAt,
        label: 'DESDE',
        tooltip: 'Estacionado desde',
        tone: 'primary',
        icon: 'clock',
      };
    }
    const prevIso = params.ubicacionActualAt || params.salidaPreviaAt || null;
    if (prevIso) {
      return {
        iso: prevIso,
        label: params.isInterrumpido ? 'INTERRUMPIDO' : 'FINALIZÓ',
        tooltip: params.isInterrumpido
          ? 'Horario de interrupción en última ubicación'
          : 'Horario de terminado en última ubicación',
        tone: params.isInterrumpido ? 'danger' : 'neutral',
        icon: 'check',
      };
    }
    return {
      iso: params.fallbackTimestamp || params.createdAt || null,
      label: 'INGRESO',
      tooltip: 'Horario de ingreso a planta',
      tone: 'success',
      icon: 'clock',
    };
  }

  return {
    iso:
      params.salidaAt ||
      params.inicioAt ||
      params.llegadaAt ||
      params.salidaPreviaAt ||
      params.createdAt ||
      params.fallbackTimestamp ||
      null,
    label: 'ACTUAL',
    tooltip: 'Horario operativo actual',
    tone: 'neutral',
    icon: 'clock',
  };
}

/**
 * Tokens de color WCAG 2.2 AA (>= 4.5:1) para títulos de hora y zona (/ui-design-system).
 */
export function getCardMetaTitleColorClass(
  tone: CardTimestampTone,
  theme: 'light' | 'dark'
): string {
  if (theme === 'dark') {
    switch (tone) {
      case 'success':
        return 'text-emerald-300';
      case 'primary':
        return 'text-blue-300';
      case 'warning':
        return 'text-amber-200';
      case 'danger':
        return 'text-red-300';
      default:
        return 'text-slate-300';
    }
  }

  switch (tone) {
    case 'success':
      return 'text-[#166534]';
    case 'primary':
      return 'text-[#1E40AF]';
    case 'warning':
      return 'text-[#78350F]';
    case 'danger':
      return 'text-[#B91C1C]';
    default:
      return 'text-[#475569]';
  }
}

export function resolveCardGeneralStatus(params: {
  isSinAsignacion?: boolean;
  isEstacionado?: boolean;
  isInterrumpido?: boolean;
  isHold: boolean;
  isReservado: boolean;
  isTrabajando: boolean;
  isFinalizado: boolean;
  enProcesoActivo?: boolean;
  liberadoCircuito?: boolean;
  entregaEnCamino?: boolean;
  entregadoDesdeZone?: string | null;
  entregadoAt?: string | null;
  siguienteDestinoZone?: string | null;
  estadoBox?: EstadoBox | null;
  originZone?: string | null;
}): CardGeneralStatusMeta {
  if (params.isSinAsignacion) {
    if (params.isEstacionado) {
      return {
        status: 'ESTACIONADO',
        compactLabel: 'ESTACIONADO',
        expandedLabel: 'ESTACIONADO',
      };
    }
    if (params.isInterrumpido) {
      return {
        status: 'INTERRUMPIDO',
        compactLabel: 'INTERRUMP.',
        expandedLabel: 'INTERRUMPIDO',
      };
    }
    return {
      status: 'SIN_ASIGNACION',
      compactLabel: 'SIN ASIGNAR',
      expandedLabel: 'SIN ASIGNACIÓN',
    };
  }

  if (params.isFinalizado) {
    const dest = params.siguienteDestinoZone?.trim();
    if (params.entregadoAt && dest) {
      return {
        status: 'FINALIZADO',
        compactLabel: `ENV · ${dest}`,
        expandedLabel: `ENTREGADO A ${dest.toUpperCase()}`,
      };
    }
    if (dest) {
      return {
        status: 'FINALIZADO',
        compactLabel: dest,
        expandedLabel: `SIGUIENTE: ${dest.toUpperCase()}`,
      };
    }
    if (params.isEstacionado) {
      return {
        status: 'ESTACIONADO',
        compactLabel: 'ESTACIONADO',
        expandedLabel: 'ESTACIONADO',
      };
    }
    return {
      status: 'FINALIZADO',
      compactLabel: 'FIN',
      expandedLabel: 'FINALIZÓ',
    };
  }

  if (params.isTrabajando) {
    if (params.estadoBox === 'afuera') {
      return {
        status: 'TRABAJANDO_AFUERA',
        compactLabel: 'AFUERA',
        expandedLabel: 'AFUERA',
      };
    }
    return {
      status: 'TRABAJANDO_ADENTRO',
      compactLabel: 'ADENTRO',
      expandedLabel: 'ADENTRO',
    };
  }

  if (params.isReservado) {
    return {
      status: 'RESERVADO_EN_ZONA',
      compactLabel: 'ACERCÁNDOSE',
      expandedLabel: 'ACERCÁNDOSE',
    };
  }

  if (params.isHold) {
    if (params.enProcesoActivo) {
      const origin = params.originZone?.trim();
      return {
        status: 'PREASIGNADO_OTRA_ZONA',
        compactLabel: 'OTRA ZONA',
        expandedLabel: origin ? `EN ${origin.toUpperCase()}` : 'EN OTRA ZONA',
      };
    }
    if (params.entregaEnCamino) {
      const fromZone = params.entregadoDesdeZone?.trim();
      return {
        status: 'PREASIGNADO_LIBRE',
        compactLabel: fromZone ? `DE ${fromZone}` : 'EN CAMINO',
        expandedLabel: fromZone ? `EN TRÁNSITO · ${fromZone.toUpperCase()}` : 'EN TRÁNSITO',
      };
    }
    if (params.liberadoCircuito) {
      return {
        status: 'PREASIGNADO_LIBRE',
        compactLabel: 'LIBRE',
        expandedLabel: 'LIBRE PARA TRAER',
      };
    }
    return {
      status: 'PREASIGNADO_BASE',
      compactLabel: 'PENDIENTE',
      expandedLabel: 'PREASIGNADO',
    };
  }

  return {
    status: 'PREASIGNADO_BASE',
    compactLabel: 'PENDIENTE',
    expandedLabel: 'PREASIGNADO',
  };
}

/**
 * Fuente única de verdad en los 3 links (/coordinacion, /taller, /qr) para resolver el usuario
 * responsable de una card o ubicación: prioriza `encargadoNombre` y usa `usuariosNombres` como fallback.
 */
export function resolveCardResponsable(params: {
  encargadoNombre?: string | null;
  usuariosNombres?: readonly string[] | null;
  ubicacionResponsable?: string | null;
  preferUbicacion?: boolean;
}): string | null {
  const cleanUbic = params.ubicacionResponsable?.trim() || null;
  const cleanEnc = params.encargadoNombre?.trim() || null;
  const cleanUsers = (params.usuariosNombres || [])
    .map((u) => u.trim())
    .filter(Boolean);
  const joinedUsers = cleanUsers.length > 0 ? cleanUsers.join(', ') : null;

  if (params.preferUbicacion && cleanUbic) {
    return cleanUbic;
  }
  return cleanEnc || joinedUsers || cleanUbic || null;
}

/**
 * Determina si el encargado asignado a la card ya fue confirmado operativamente.
 * Toda card fuera de PREASIGNADO (RESERVADO, TRABAJANDO, FINALIZÓ) ya superó la instancia pendiente.
 */
export function isCardEncargadoConfirmed(params: {
  isHold: boolean;
  encargadoConfirmadoAt?: string | null;
}): boolean {
  if (!params.isHold) return true;
  return Boolean(params.encargadoConfirmadoAt);
}

/**
 * Acento cromático unificado WCAG 2.2 (regla 60-30-10) para el badge de última ubicación en FINALIZÓ:
 * - `sky` cuando ya se registró entrega hacia la siguiente zona.
 * - `neutral` en el resto de estados finalizados para no competir con alertas activas (amber/emerald).
 */
export function resolveFinalizadoBadgeAccent(params: {
  isEntregado?: boolean;
}): 'sky' | 'neutral' {
  if (params.isEntregado) return 'sky';
  return 'neutral';
}
