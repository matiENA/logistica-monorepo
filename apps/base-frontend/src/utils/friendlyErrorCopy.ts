const TECHNICAL_AUTH_COORD_PATTERN =
  /base\.user_coordinacion|acceso delimitado a.*coordinaci|sesión activa firmada de coordinaci/i;

const TECHNICAL_AUTH_TALLER_PATTERN =
  /base\.usuarios_taller|usuarios_taller|acceso delimitado a.*taller|encargado de zona/i;

const TECHNICAL_NETWORK_PATTERN =
  /failed to fetch|networkerror|load failed|fetch error|err_connection|timeout|aborted|aborterror/i;

const TECHNICAL_SQL_OR_INTERNAL_PATTERN =
  /base\.[a-z_]+|zoneid inválido|uuid requerido|z\.\w+|zoderror|syntaxerror|unexpected token|error http \d{3}|cerrando circuito a cold|cold/i;

/**
 * Normaliza mensajes técnicos del backend o del navegador a español rioplatense
 * claro y accionable para el usuario final, evitando exponer nombres de tablas,
 * campos internos, códigos HTTP o siglas técnicas.
 */
export function sanitizeBackendMessage(raw: string | null | undefined, fallback: string): string {
  const clean = (raw || '').trim();
  if (!clean) return fallback;

  if (TECHNICAL_AUTH_COORD_PATTERN.test(clean)) {
    return 'Tu usuario no tiene permisos para acceder a Coordinación.';
  }

  if (TECHNICAL_AUTH_TALLER_PATTERN.test(clean) && /delimitado|tabla|permiso denegado/i.test(clean)) {
    return 'Tu usuario no está habilitado para ingresar a esta pantalla.';
  }

  if (TECHNICAL_NETWORK_PATTERN.test(clean)) {
    return 'No pudimos conectar con el servidor. Revisá tu conexión e intentá de nuevo.';
  }

  if (TECHNICAL_SQL_OR_INTERNAL_PATTERN.test(clean)) {
    return fallback;
  }

  // Unificar "dominio" -> "patente" si viene desde validaciones del backend
  return clean
    .replace(/\bDominio del tractor\b/g, 'Patente del tractor')
    .replace(/\bdominio del tractor\b/g, 'patente del tractor')
    .replace(/\bDominio\b/g, 'Patente')
    .replace(/\bdominio\b/g, 'patente');
}

/**
 * Convierte cualquier error capturado en un mensaje amigable listo para toasts y alertas.
 */
export function toFriendlyErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return 'El servidor tardó demasiado en responder. Revisá tu señal e intentá de nuevo.';
  }
  if (err instanceof Error) {
    return sanitizeBackendMessage(err.message, fallback);
  }
  if (typeof err === 'string') {
    return sanitizeBackendMessage(err, fallback);
  }
  return fallback;
}
