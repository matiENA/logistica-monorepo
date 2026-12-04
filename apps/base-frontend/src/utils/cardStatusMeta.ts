import type { EstadoBox } from '../types/planeacion';

export type LocationMode = 'ACTUAL_LOCAL' | 'ACTIVA_OTRA_ZONA' | 'ULTIMA_UBICACION';

export interface LocationMeta {
  mode: LocationMode;
  label: string;
  shortLabel: string;
}

export type CardGeneralStatus =
  | 'RESERVADO_EN_ZONA'
  | 'PREASIGNADO_OTRA_ZONA'
  | 'PREASIGNADO_LIBRE'
  | 'PREASIGNADO_BASE'
  | 'TRABAJANDO_ADENTRO'
  | 'TRABAJANDO_AFUERA'
  | 'FINALIZADO'
  | 'SIN_ASIGNACION';

export interface CardGeneralStatusMeta {
  status: CardGeneralStatus;
  compactLabel: string;
  expandedLabel: string;
}

export function resolveLocationMeta(params: {
  isHold: boolean;
  isFinalizado: boolean;
  isReservado: boolean;
  isTrabajando: boolean;
  enProcesoActivo?: boolean;
  originZone?: string | null;
  currentZone?: string | null;
}): LocationMeta {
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

    return {
      mode: 'ULTIMA_UBICACION',
      label: 'ÚLTIMA UBICACIÓN',
      shortLabel: 'ÚLT. UBICACIÓN',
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

export function resolveCardGeneralStatus(params: {
  isSinAsignacion?: boolean;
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
      compactLabel: 'EN ZONA',
      expandedLabel: 'EN ZONA · SIN BOX',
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
        expandedLabel: fromZone ? `EN TRÁNSITO ← ${fromZone.toUpperCase()}` : 'EN TRÁNSITO',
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
