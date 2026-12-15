export interface FlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FlightDelta {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(max, Math.max(min, value));
}

/**
 * Calcula los deltas GPU (`translate3d` + `scale`) desde el rect inicial del portal
 * hacia el rect real del slot destino, con límites seguros para evitar deformaciones.
 */
export function computeFlightDelta(
  startLeft: number,
  startTop: number,
  cardWidth: number,
  cardHeight: number,
  target: FlightRect | null
): FlightDelta {
  if (!target || cardWidth <= 0 || cardHeight <= 0) {
    return { dx: 0, dy: 0, sx: 1, sy: 1 };
  }

  return {
    dx: Math.round((target.left - startLeft) * 10) / 10,
    dy: Math.round((target.top - startTop) * 10) / 10,
    sx: clamp(target.width / cardWidth, 0.55, 1.85),
    sy: clamp(target.height / cardHeight, 0.55, 1.85),
  };
}

/**
 * Construye un rect de origen centrado alrededor de coordenadas de puntero (ej. evento drop).
 */
export function buildPointOriginRect(
  clientX: number,
  clientY: number,
  width = 136,
  height = 76
): FlightRect {
  return {
    left: clientX - width / 2,
    top: clientY - height / 2,
    width,
    height,
  };
}

/**
 * Captura el `FlightRect` actual de un elemento DOM si está visible en pantalla.
 */
export function measureElementFlightRect(el: Element | null | undefined): FlightRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
  };
}
