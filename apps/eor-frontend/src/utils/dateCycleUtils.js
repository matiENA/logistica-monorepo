/**
 * dateCycleUtils.js
 * Utilidades para cálculo determinístico de ciclos de liquidación y diagramas operativos (del día 26 al día 25)
 * ancladas a la zona horaria oficial de Argentina (America/Argentina/Buenos_Aires, UTC-3).
 */

const MESES_ABREV = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const AR_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Extrae { year, month, monthIndex, day, iso } en zona horaria Argentina (UTC-3),
 * evitando saltos al día siguiente después de las 21:00 ART.
 */
export function getArgentinaDateParts(refDate = new Date()) {
  if (typeof refDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(refDate.trim())) {
    const [y, m, d] = refDate.trim().split('-').map(Number);
    return {
      year: y,
      month: m,
      monthIndex: m - 1,
      day: d,
      iso: refDate.trim(),
    };
  }

  const dateObj = refDate instanceof Date ? refDate : new Date(refDate);
  const parts = AR_DATE_FMT.formatToParts(isNaN(dateObj.getTime()) ? new Date() : dateObj);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const year = parseInt(map.year, 10);
  const month = parseInt(map.month, 10);
  const day = parseInt(map.day, 10);
  const iso = `${map.year}-${map.month}-${map.day}`;

  return {
    year,
    month,
    monthIndex: month - 1,
    day,
    iso,
  };
}

export function getArgentinaTodayIso(refDate = new Date()) {
  return getArgentinaDateParts(refDate).iso;
}

export function getArgentinaBaseDate(refDate = new Date()) {
  const { year, monthIndex, day } = getArgentinaDateParts(refDate);
  return new Date(year, monthIndex, day, 12, 0, 0);
}

/**
 * Retorna las fechas y etiqueta del ciclo de liquidación/diagrama (día 26 al día 25).
 */
export function getDiagramaCicloFechas(refDate = new Date()) {
  const { year, monthIndex: month, day } = getArgentinaDateParts(refDate);

  let dDesde, dHasta;
  if (day >= 26) {
    dDesde = new Date(year, month, 26);
    dHasta = new Date(year, month + 1, 25);
  } else {
    dDesde = new Date(year, month - 1, 26);
    dHasta = new Date(year, month, 25);
  }

  const startIso = `${dDesde.getFullYear()}-${String(dDesde.getMonth() + 1).padStart(2, '0')}-26`;
  const endIso = `${dHasta.getFullYear()}-${String(dHasta.getMonth() + 1).padStart(2, '0')}-25`;

  const mDesde = MESES_ABREV[dDesde.getMonth()];
  const mHasta = MESES_ABREV[dHasta.getMonth()];
  const label = `${mDesde} 26 - ${mHasta} 25`;

  return { startIso, endIso, label };
}

/**
 * Calcula la suma de kilómetros dentro de un ciclo (26 al 25) a partir de tripsMap.
 */
export function calcularKmCiclo(tripsMap, refDate = new Date()) {
  const defaultCiclo = getDiagramaCicloFechas(refDate);
  if (!tripsMap || typeof tripsMap !== 'object') {
    return { km: 0, label: defaultCiclo.label, startIso: defaultCiclo.startIso, endIso: defaultCiclo.endIso };
  }

  let kmActual = 0;
  let countActual = 0;

  for (const [isoDate, trip] of Object.entries(tripsMap)) {
    if (isoDate >= defaultCiclo.startIso && isoDate <= defaultCiclo.endIso) {
      const k = parseFloat(trip.km) || 0;
      if (k > 0) {
        kmActual += k;
        countActual++;
      }
    }
  }

  if (countActual > 0 || kmActual > 0) {
    return {
      km: Math.round(kmActual * 100) / 100,
      label: defaultCiclo.label,
      startIso: defaultCiclo.startIso,
      endIso: defaultCiclo.endIso,
    };
  }

  const [sy, sm] = defaultCiclo.startIso.split('-').map(Number);
  const prevIso = `${sy}-${String(sm).padStart(2, '0')}-25`;
  const cicloPrevio = getDiagramaCicloFechas(prevIso);
  let kmPrevio = 0;
  let countPrevio = 0;

  for (const [isoDate, trip] of Object.entries(tripsMap)) {
    if (isoDate >= cicloPrevio.startIso && isoDate <= cicloPrevio.endIso) {
      const k = parseFloat(trip.km) || 0;
      if (k > 0) {
        kmPrevio += k;
        countPrevio++;
      }
    }
  }

  if (countPrevio > 0 || kmPrevio > 0) {
    return {
      km: Math.round(kmPrevio * 100) / 100,
      label: cicloPrevio.label,
      startIso: cicloPrevio.startIso,
      endIso: cicloPrevio.endIso,
    };
  }

  return {
    km: 0,
    label: defaultCiclo.label,
    startIso: defaultCiclo.startIso,
    endIso: defaultCiclo.endIso,
  };
}

/**
 * Calcula tanto el ciclo actual como el ciclo anterior de liquidación (del 26 al 25).
 */
export function calcularCiclosComparativos(tripsMap, refDate = new Date()) {
  const cicloActualFechas = getDiagramaCicloFechas(refDate);

  const [sy, sm] = cicloActualFechas.startIso.split('-').map(Number);
  const prevIso = `${sy}-${String(sm).padStart(2, '0')}-25`;
  const cicloAnteriorFechas = getDiagramaCicloFechas(prevIso);

  let kmActual = 0;
  let kmAnterior = 0;

  if (tripsMap && typeof tripsMap === 'object') {
    for (const [isoDate, trip] of Object.entries(tripsMap)) {
      const k = parseFloat(trip?.km) || 0;
      if (k > 0) {
        if (isoDate >= cicloActualFechas.startIso && isoDate <= cicloActualFechas.endIso) {
          kmActual += k;
        } else if (isoDate >= cicloAnteriorFechas.startIso && isoDate <= cicloAnteriorFechas.endIso) {
          kmAnterior += k;
        }
      }
    }
  }

  return {
    actual: {
      km: Math.round(kmActual * 100) / 100,
      label: cicloActualFechas.label,
      startIso: cicloActualFechas.startIso,
      endIso: cicloActualFechas.endIso,
    },
    anterior: {
      km: Math.round(kmAnterior * 100) / 100,
      label: cicloAnteriorFechas.label,
      startIso: cicloAnteriorFechas.startIso,
      endIso: cicloAnteriorFechas.endIso,
    },
  };
}
