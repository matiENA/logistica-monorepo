import { io, type Socket } from 'socket.io-client';
import {
  COORDINACION_AUTH_STORAGE_KEY,
  TALLER_AUTH_STORAGE_KEY,
  buildSessionAuthHeaders,
  clearCoordinacionUser,
  clearTallerUser,
  getActiveSessionUser,
  getSavedCoordinacionToken,
  getSavedCoordinacionUser,
  getSavedTallerToken,
  getSavedTallerUser,
  isTallerPathname,
  saveCoordinacionToken,
  saveCoordinacionUser,
  saveTallerToken,
  saveTallerUser,
} from './sessionStorage';
import {
  getAndroidFcmToken,
  resetRegisteredPushTokenCache,
} from './androidPushBridge';
import { sanitizeBackendMessage } from '../utils/friendlyErrorCopy';
import type {
  BoardResponse,
  CircuitoAbierto,
  CircuitoCierreMotivo,
  CircuitoTimelineStep,
  EstadoBox,
  PlaneacionCard,
  PlaneacionUnidadDetalle,
  ProcesoAlcance,
  ProcesoNota,
  QuitarOperarioProcesoResponse,
  ReasignarOperarioBoxResponse,
  SeguimientoOverviewResponse,
  SeguimientoPeriodo,
  SeguimientoUsuarioHistorialResponse,
  TrayectoriaResponse,
  UsuarioCoordinacionSession,
  UsuarioTallerSession,
} from '../types/planeacion';

export class PlaneacionApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'PlaneacionApiError';
    this.status = status;
  }
}

function extractApiErrorMessage(errBody: unknown, fallback: string): string {
  if (!errBody || typeof errBody !== 'object') return fallback;
  const rawError = (errBody as { error?: unknown }).error;
  if (typeof rawError === 'string' && rawError.trim()) {
    return sanitizeBackendMessage(rawError, fallback);
  }
  if (rawError && typeof rawError === 'object') {
    const flat = rawError as { formErrors?: unknown; fieldErrors?: Record<string, unknown> };
    const parts: string[] = [];
    if (Array.isArray(flat.formErrors)) {
      parts.push(...flat.formErrors.filter((m): m is string => typeof m === 'string' && m.trim().length > 0));
    }
    if (flat.fieldErrors && typeof flat.fieldErrors === 'object') {
      for (const msgs of Object.values(flat.fieldErrors)) {
        if (Array.isArray(msgs) && msgs.length > 0) {
          parts.push(msgs.map(String).join(', '));
        }
      }
    }
    if (parts.length > 0) {
      return sanitizeBackendMessage(parts.join(' · '), fallback);
    }
  }
  return fallback;
}

const API_BASE = import.meta.env.VITE_API_URL || '';
const SOCKET_BASE = import.meta.env.VITE_SOCKET_URL || API_BASE;
const REQUEST_TIMEOUT_MS = 50_000; // Poka-Yoke Cold Start (Render)

export {
  COORDINACION_AUTH_STORAGE_KEY,
  TALLER_AUTH_STORAGE_KEY,
  clearCoordinacionUser,
  clearTallerUser,
  getActiveSessionUser,
  getSavedCoordinacionToken,
  getSavedCoordinacionUser,
  getSavedTallerToken,
  getSavedTallerUser,
  saveCoordinacionToken,
  saveCoordinacionUser,
  saveTallerToken,
  saveTallerUser,
};

const boardCache: Record<string, { etag: string | null; data: BoardResponse | null }> = {
  full: { etag: null, data: null },
  lite: { etag: null, data: null },
};

export function clearBoardCache() {
  for (const key of Object.keys(boardCache)) {
    boardCache[key].etag = null;
    boardCache[key].data = null;
  }
}

function buildAuthHeaders(
  mode?: 'full' | 'lite',
  includeJsonContentType = false
): Record<string, string> {
  const useTaller = mode === 'lite' || (mode === undefined && isTallerPathname());
  if (useTaller) {
    const tallerToken = getSavedTallerToken();
    const tallerUser = getSavedTallerUser();
    if (tallerToken || tallerUser) {
      return buildSessionAuthHeaders('taller', { includeJsonContentType });
    }
    if (mode === 'lite' && (getSavedCoordinacionToken() || getSavedCoordinacionUser())) {
      return buildSessionAuthHeaders('coordinacion', { includeJsonContentType });
    }
    return buildSessionAuthHeaders('taller', { includeJsonContentType });
  }
  return buildSessionAuthHeaders('coordinacion', { includeJsonContentType });
}

async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(input, {
      credentials: 'include',
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(id);
  }
}

async function loadBoardWithEtag(mode: 'full' | 'lite', zoneId?: string): Promise<BoardResponse> {
  const cacheKey = mode === 'lite' && zoneId ? `lite:${zoneId}` : mode;
  if (!boardCache[cacheKey]) {
    boardCache[cacheKey] = { etag: null, data: null };
  }
  const entry = boardCache[cacheKey];
  const headers: Record<string, string> = {
    ...buildAuthHeaders(mode, false),
    ...(entry.etag ? { 'If-None-Match': entry.etag } : {}),
  };
  const qs =
    mode === 'lite'
      ? `?includeCatalog=0${zoneId ? `&zoneId=${encodeURIComponent(zoneId)}` : ''}`
      : '';

  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/board${qs}`, { headers });

  if (res.status === 304 && entry.data) {
    return entry.data;
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cargar el tablero en este momento. Intentá de nuevo.'),
      res.status
    );
  }

  const etag = res.headers.get('ETag');
  const raw = (await res.json()) as Partial<BoardResponse>;
  const data: BoardResponse = {
    success: Boolean(raw.success),
    activos: raw.activos || [],
    holds: raw.holds || [],
    circuitos_abiertos: raw.circuitos_abiertos || [],
    circuitos_terminados: raw.circuitos_terminados || [],
    circuitos_timelines: raw.circuitos_timelines || {},
    catalog: raw.catalog || { zones: [], boxes: [], usuarios: [], unidades: [] },
    taller_zone_map: raw.taller_zone_map ?? null,
    updatedAt: raw.updatedAt || Date.now(),
  };

  if (etag) entry.etag = etag;
  entry.data = data;
  return data;
}

export async function fetchPlaneacionBoard(): Promise<BoardResponse> {
  return loadBoardWithEtag('full');
}

export async function fetchTallerBoard(zoneId?: string): Promise<BoardResponse> {
  return loadBoardWithEtag('lite', zoneId);
}

export async function fetchFinalizados(limit = 50, offset = 0): Promise<PlaneacionCard[]> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/finalizados?limit=${limit}&offset=${offset}`,
    {
      headers: buildAuthHeaders(undefined, false),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cargar las unidades finalizadas.'),
      res.status
    );
  }
  const data = await res.json();
  return data.items || [];
}

export async function fetchUnidadDetalleDeployed(params: {
  tractor?: string;
  semi?: string;
  n_ute?: string;
}): Promise<PlaneacionUnidadDetalle | null> {
  const qs = new URLSearchParams();
  if (params.tractor) qs.set('tractor', params.tractor);
  if (params.semi) qs.set('semi', params.semi);
  if (params.n_ute) qs.set('n_ute', params.n_ute);

  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/unidad-detalle?${qs.toString()}`, {
    headers: buildAuthHeaders(undefined, false),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.detail || null;
}

function buildSessionHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    ...buildAuthHeaders(undefined, true),
    ...(extra || {}),
  };
}

export async function registrarLlegadaBox(payload: {
  boxId: string;
  circuitoId?: string | null;
  alcance?: ProcesoAlcance;
  unidadId?: string | null;
  tractorId?: string | null;
  semiId?: string | null;
  usuariosIds?: string[];
  notaTexto?: string | null;
  notaUsuarioId?: string | null;
}) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/llegada`, {
    method: 'POST',
    headers: buildSessionHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos registrar la llegada al box.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function actualizarProceso(
  procesoId: string,
  patch: {
    boxId?: string;
    zoneId?: string;
    estado?: EstadoBox | null;
    usuariosIds?: string[];
    targetEstado?: 'LLEGADA' | 'INICIO' | 'PENDIENTE';
    encargadoId?: string | null;
    encargadosIds?: string[];
    completarMiTarea?: boolean;
    action?:
      | 'INICIAR'
      | 'FINALIZAR'
      | 'REABRIR'
      | 'DESHACER_INICIO'
      | 'DESHACER'
      | 'REVERTIR_A_HOLD'
      | 'MOVER_A_PENDIENTE_TALLER'
      | 'VOLVER_A_RESERVADO'
      | 'REINTEGRAR_A_PREASIGNADO'
      | 'ARCHIVAR';
  }
) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}`, {
    method: 'PATCH',
    headers: buildSessionHeaders(),
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos actualizar el estado de la unidad.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function completarAsignacionProceso(procesoId: string): Promise<{
  success: boolean;
  completedProcesoId: string;
  delegatedTo: {
    proceso_id: string;
    encargado_id: string | null;
    encargado_nombre: string | null;
  } | null;
}> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/procesos/${procesoId}/completar-asignacion`,
    {
      method: 'POST',
      headers: buildSessionHeaders(),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos marcar tu tarea como hecha.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function crearHold(payload: {
  zoneId: string;
  boxId?: string | null;
  circuitoId?: string | null;
  alcance?: ProcesoAlcance;
  unidadId?: string | null;
  tractorId?: string | null;
  semiId?: string | null;
  orden?: number;
  usuariosIds?: string[];
  encargadoId?: string | null;
  encargadosIds?: string[];
  notaPlanificacion?: string | null;
  procesoOrigenId?: string | null;
}) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/holds`, {
    method: 'POST',
    headers: buildSessionHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos preasignar la unidad a esta zona.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function altaCircuito(payload: {
  unidadId?: string | null;
  tractorId?: string | null;
  semiId?: string | null;
  tractorN?: string | null;
  semiN?: string | null;
  notaTexto?: string | null;
}): Promise<{ success: boolean; circuito: CircuitoAbierto }> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/circuitos`, {
    method: 'POST',
    headers: buildSessionHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos ingresar la unidad al tablero.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function bajaCircuito(circuitoId: string) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/circuitos/${circuitoId}/baja`, {
    method: 'POST',
    headers: buildSessionHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos finalizar el circuito.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function desengancharCircuito(circuitoId: string): Promise<{
  success: boolean;
  circuito_id: string;
  desenganchado: boolean;
  desunion_at: string | null;
  pasos_conjunto_pausados: number;
}> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/circuitos/${circuitoId}/desenganchar`,
    {
      method: 'POST',
      headers: buildSessionHeaders(),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos registrar el desenganche.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function reengancharCircuito(circuitoId: string): Promise<{
  success: boolean;
  circuito_id: string;
  desenganchado: boolean;
  reenganche_at: string | null;
  pasos_conjunto_reactivados: number;
}> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/circuitos/${circuitoId}/reenganchar`,
    {
      method: 'POST',
      headers: buildSessionHeaders(),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos registrar el reenganche.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function cerrarCircuitoDirectoCold(
  circuitoId: string,
  motivo: CircuitoCierreMotivo = 'NUEVO_ENGANCHE'
): Promise<{
  success: boolean;
  circuito_id: string;
  egreso_at: string | null;
  archived_at: string | null;
  archived_rows: number;
  cierre_motivo: CircuitoCierreMotivo;
}> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/circuitos/${circuitoId}/cerrar-cold`,
    {
      method: 'POST',
      headers: buildSessionHeaders(),
      body: JSON.stringify({ motivo }),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cerrar el circuito de la unidad.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function actualizarNumerosCircuito(
  circuitoId: string,
  payload: { tractorN?: string | null; semiN?: string | null }
): Promise<{
  success: boolean;
  circuito_id: string;
  tractor_n: string | null;
  semi_n: string | null;
}> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/circuitos/${circuitoId}/numeros`,
    {
      method: 'PATCH',
      headers: buildSessionHeaders(),
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos guardar el número de OT.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function reordenarProcesosCircuito(
  circuitoId: string,
  procesoIds: string[]
): Promise<{ success: boolean; circuitoId: string; timeline: CircuitoTimelineStep[] }> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/circuitos/${circuitoId}/procesos-orden`,
    {
      method: 'PATCH',
      headers: buildSessionHeaders(),
      body: JSON.stringify({ procesoIds }),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cambiar el orden de las zonas.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function fetchProcesoNotas(procesoId: string): Promise<ProcesoNota[]> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}/notas`, {
    headers: buildAuthHeaders(undefined, false),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cargar las notas.'),
      res.status
    );
  }
  const data = await res.json();
  return Array.isArray(data.notes) ? data.notes : [];
}

export interface NotaMutationResponse {
  success: boolean;
  result?: {
    procesoId?: string;
    circuitoId?: string;
    notes: ProcesoNota[];
  };
}

export async function agregarNotaProceso(
  procesoId: string,
  payload: {
    usuarioId?: string | null;
    usuario_id?: string | null;
    usuario?: string;
    location?: string;
    alcance?: ProcesoAlcance;
    texto: string;
  }
): Promise<NotaMutationResponse> {
  const isTaller = isTallerPathname();
  const tallerUser = isTaller ? getSavedTallerUser() : null;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  let usuarioId = payload.usuarioId ?? payload.usuario_id ?? null;
  let usuario: string | null = payload.usuario ?? null;
  let location = payload.location ?? null;

  if (isTaller && tallerUser) {
    usuarioId = tallerUser.id;
    usuario = tallerUser.nombre_usuario;
    location = tallerUser.box_name || 'Box';
    const tallerToken = getSavedTallerToken();
    if (tallerToken) headers['Authorization'] = `Bearer ${tallerToken}`;
    headers['x-usuario-nombre'] = tallerUser.nombre_usuario;
    headers['x-origen'] = 'taller';
  } else {
    // Coordinación: sin usuario en nota, location = 'Coordinación', envía Bearer/Cookie de sesión
    usuarioId = null;
    usuario = null;
    location = 'Coordinación';
    headers['x-origen'] = 'coordinacion';
    const coordToken = getSavedCoordinacionToken();
    if (coordToken) headers['Authorization'] = `Bearer ${coordToken}`;
  }

  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}/notas`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      texto: payload.texto,
      usuarioId,
      usuario: usuario ?? undefined,
      location: location ?? undefined,
      alcance: payload.alcance ?? undefined,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos guardar la nota.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function loginUsuarioCoordinacion(payload: {
  nombre_usuario: string;
  password: string;
}): Promise<{
  authenticated: boolean;
  user?: UsuarioCoordinacionSession;
  sessionToken?: string;
  error?: string;
}> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/coordinacion/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.authenticated || !data.user) {
    throw new Error(
      sanitizeBackendMessage(data.error, 'Usuario o contraseña de Coordinación incorrectos.')
    );
  }
  saveCoordinacionUser(data.user, typeof data.sessionToken === 'string' ? data.sessionToken : undefined);
  return data;
}

export async function logoutUsuarioCoordinacion(): Promise<void> {
  clearCoordinacionUser();
  clearBoardCache();
  try {
    await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/coordinacion/logout`, {
      method: 'POST',
    });
  } catch {
    // Best-effort: el estado local ya se limpió
  }
}

export async function verificarAccesoCoordinacion(
  _userId?: string
): Promise<{
  authorized: boolean;
  user?: UsuarioCoordinacionSession;
  error?: string;
  transientError?: boolean;
}> {
  const headers = buildSessionAuthHeaders('coordinacion');

  try {
    const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/coordinacion/verify`, {
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403 || (res.ok && !data.authorized)) {
      clearCoordinacionUser();
      return {
        authorized: false,
        error: sanitizeBackendMessage(
          data.error,
          'Tu usuario no tiene permisos para acceder a Coordinación.'
        ),
      };
    }
    if (!res.ok || !data.user) {
      // Error transitorio (5xx / cold start): conservar la sesión persistida en el dispositivo
      return {
        authorized: false,
        transientError: true,
        error: 'No pudimos validar tu sesión en este momento.',
      };
    }
    saveCoordinacionUser(data.user, typeof data.sessionToken === 'string' ? data.sessionToken : undefined);
    return { authorized: true, user: data.user };
  } catch {
    // Fallo de red / timeout: nunca borrar sesión persistida
    return {
      authorized: false,
      transientError: true,
      error: 'Sin conexión temporal con el servidor',
    };
  }
}

export async function loginUsuarioTaller(payload: {
  nombre_usuario: string;
  password: string;
}): Promise<{
  authenticated: boolean;
  user?: UsuarioTallerSession;
  sessionToken?: string;
  error?: string;
}> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.authenticated || !data.user) {
    throw new Error(sanitizeBackendMessage(data.error, 'Usuario o contraseña incorrectos.'));
  }
  saveTallerUser(data.user, typeof data.sessionToken === 'string' ? data.sessionToken : undefined);
  return data;
}

export async function logoutUsuarioTaller(): Promise<void> {
  const fcmToken = getAndroidFcmToken();
  const headers = buildSessionAuthHeaders('taller');
  if (fcmToken) {
    headers['Content-Type'] = 'application/json';
  }
  resetRegisteredPushTokenCache();
  clearTallerUser();
  clearBoardCache();
  try {
    await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/logout`, {
      method: 'POST',
      headers,
      ...(fcmToken ? { body: JSON.stringify({ fcmToken }) } : {}),
    });
  } catch {
    // Best-effort: el estado local ya se limpió
  }
}

export async function verificarAccesoTaller(
  _userId?: string
): Promise<{
  authorized: boolean;
  user?: UsuarioTallerSession;
  error?: string;
  transientError?: boolean;
}> {
  const headers = buildSessionAuthHeaders('taller');

  try {
    const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/verify`, {
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403 || (res.ok && !data.authorized)) {
      clearTallerUser();
      return {
        authorized: false,
        error: sanitizeBackendMessage(
          data.error,
          'Tu usuario no está habilitado para acceder a Taller.'
        ),
      };
    }
    if (!res.ok || !data.user) {
      // Error transitorio (5xx / cold start): conservar la sesión persistida en el dispositivo
      return {
        authorized: false,
        transientError: true,
        error: 'No pudimos validar tu sesión en este momento.',
      };
    }
    saveTallerUser(data.user, typeof data.sessionToken === 'string' ? data.sessionToken : undefined);
    return { authorized: true, user: data.user };
  } catch {
    // Fallo de red / timeout: nunca borrar sesión persistida
    return {
      authorized: false,
      transientError: true,
      error: 'Sin conexión temporal con el servidor',
    };
  }
}

export async function editarNotaProceso(
  procesoId: string,
  noteId: string,
  payload: { usuarioId?: string | null; usuario_id?: string | null; usuario?: string; texto: string }
) {
  const activeUser = getActiveSessionUser();
  const usuarioId = payload.usuarioId || payload.usuario_id || activeUser?.id || null;
  const usuario = payload.usuario || activeUser?.nombre_usuario || undefined;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (activeUser?.rol === 'coordinacion') {
    const coordToken = getSavedCoordinacionToken();
    if (coordToken) headers['Authorization'] = `Bearer ${coordToken}`;
    headers['x-origen'] = 'coordinacion';
  } else if (activeUser?.rol === 'taller') {
    const tallerToken = getSavedTallerToken();
    if (tallerToken) headers['Authorization'] = `Bearer ${tallerToken}`;
    headers['x-origen'] = 'taller';
  } else {
    const fallbackToken = isTallerPathname() ? getSavedTallerToken() : getSavedCoordinacionToken();
    if (fallbackToken) headers['Authorization'] = `Bearer ${fallbackToken}`;
  }
  if (usuario) {
    headers['x-usuario-nombre'] = usuario;
  }

  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}/notas/${noteId}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      texto: payload.texto,
      usuarioId,
      usuario,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos editar la nota.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function eliminarNotaProceso(procesoId: string, noteId: string) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}/notas/${noteId}`, {
    method: 'DELETE',
    headers: buildSessionHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos borrar la nota.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function activarHoldProceso(
  holdId: string,
  boxId?: string | null,
  iniciarInmediato = false,
  estado?: EstadoBox | null
) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/holds/${holdId}/activar`, {
    method: 'POST',
    headers: buildSessionHeaders(),
    body: JSON.stringify({
      boxId: boxId || null,
      iniciarInmediato,
      ...(estado !== undefined ? { estado } : {}),
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos ingresar la unidad al box.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function actualizarHold(
  id: string,
  patch: {
    zoneId?: string;
    boxId?: string | null;
    orden?: number;
    usuariosIds?: string[];
    notaPlanificacion?: string | null;
  }
) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/holds/${id}`, {
    method: 'PATCH',
    headers: buildSessionHeaders(),
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos actualizar la preasignación.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function eliminarHold(id: string) {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/holds/${id}`, {
    method: 'DELETE',
    headers: buildSessionHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(extractApiErrorMessage(err, 'No pudimos quitar la preasignación.'), res.status);
  }
  clearBoardCache();
  return res.json();
}

export async function fetchTrayectoriaUnidad(params: {
  unidadId?: string | null;
  tractorId?: string | null;
  semiId?: string | null;
}): Promise<TrayectoriaResponse> {
  const qs = new URLSearchParams();
  if (params.unidadId) qs.set('unidad_id', params.unidadId);
  if (params.tractorId) qs.set('tractor_id', params.tractorId);
  if (params.semiId) qs.set('semi_id', params.semiId);

  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/trayectoria?${qs.toString()}`, {
    headers: buildAuthHeaders(undefined, false),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos consultar el recorrido de la unidad.'),
      res.status
    );
  }
  return res.json();
}

export interface UnidadSalidaHoldEvent {
  procesoId: string;
  unidadId: string | null;
  tractorId: string | null;
  semiId: string | null;
  origenBox: string;
  salidaAt: string;
  ultimaTarea: string | null;
  pendingHold: {
    id: string;
    zone_id: string;
    zone_name: string;
    box_id: string | null;
    box_name: string;
    orden: number;
    usuarios_ids: string[];
  } | null;
  updatedAt: number;
}

export interface PlaneacionBoardUpdateEvent {
  action?: string;
  procesoId?: string;
  holdId?: string;
  circuitoId?: string;
  operarioId?: string;
  boxId?: string | null;
  zoneId?: string | null;
  zoneIds?: string[];
  assignedEncargadoIds?: string[];
  notification?: {
    title: string;
    body: string;
    holdId?: string;
    circuitoId?: string;
  };
  notifyEncargadoIds?: string[];
  pendingTasksByEncargado?: Record<string, string>;
  terminadoNotification?: {
    title: string;
    body: string;
    procesoId?: string;
    circuitoId?: string;
    zoneName?: string;
  };
  coEncargadoMovedIds?: string[];
  movedNotification?: {
    title: string;
    body: string;
    procesoId?: string;
    circuitoId?: string;
    zoneName?: string;
    boxId?: string;
    boxName?: string;
    stage?: 'LLEGADA' | 'INICIO';
  };
  updatedAt?: number;
}

export async function reasignarBoxOperario(
  operarioId: string,
  boxId: string | null
): Promise<ReasignarOperarioBoxResponse> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/taller/operarios/${operarioId}/box`,
    {
      method: 'PATCH',
      headers: buildSessionHeaders(),
      body: JSON.stringify({ boxId }),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cambiar el box del operario.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function quitarOperarioDeProceso(
  procesoId: string,
  operarioId: string
): Promise<QuitarOperarioProcesoResponse> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/procesos/${procesoId}/usuarios/${operarioId}`,
    {
      method: 'DELETE',
      headers: buildSessionHeaders(),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos quitar al operario de esta unidad.'),
      res.status
    );
  }
  clearBoardCache();
  return res.json();
}

export async function fetchSeguimientoOverview(params?: {
  periodo?: SeguimientoPeriodo;
  zoneId?: string | null;
}): Promise<SeguimientoOverviewResponse> {
  const qs = new URLSearchParams();
  if (params?.periodo) qs.set('periodo', params.periodo);
  if (params?.zoneId) qs.set('zoneId', params.zoneId);
  const query = qs.toString();
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/seguimiento/overview${query ? `?${query}` : ''}`,
    {
      headers: buildAuthHeaders(undefined, false),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cargar los datos de seguimiento.'),
      res.status
    );
  }
  return res.json();
}

export async function fetchSeguimientoUsuarioHistorial(
  userId: string,
  params?: { periodo?: SeguimientoPeriodo; limit?: number; offset?: number }
): Promise<SeguimientoUsuarioHistorialResponse> {
  const qs = new URLSearchParams();
  if (params?.periodo) qs.set('periodo', params.periodo);
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.offset) qs.set('offset', String(params.offset));
  const query = qs.toString();
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/seguimiento/usuarios/${userId}/historial${query ? `?${query}` : ''}`,
    {
      headers: buildAuthHeaders(undefined, false),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new PlaneacionApiError(
      extractApiErrorMessage(err, 'No pudimos cargar el historial de este usuario.'),
      res.status
    );
  }
  return res.json();
}

export function subscribePlaneacionSocket(
  onUpdate: (event?: PlaneacionBoardUpdateEvent) => void,
  onUnidadSalidaHold?: (event: UnidadSalidaHoldEvent) => void
): () => void {
  const baseUrl = (SOCKET_BASE || window.location.origin).replace(/\/+$/, '');
  const token = isTallerPathname()
    ? getSavedTallerToken() || getSavedCoordinacionToken()
    : getSavedCoordinacionToken() || getSavedTallerToken();
  const tallerUser = isTallerPathname() ? getSavedTallerUser() : null;
  const authPayload: Record<string, string> = {};
  if (token) authPayload.token = token;
  if (tallerUser?.zone_id) authPayload.zoneId = tallerUser.zone_id;
  const socket: Socket = io(`${baseUrl}/planeacion`, {
    transports: ['websocket', 'polling'],
    withCredentials: true,
    auth: Object.keys(authPayload).length > 0 ? authPayload : undefined,
  });
  socket.on('planeacion_board_updated', onUpdate);
  if (onUnidadSalidaHold) {
    socket.on('unidad_salida_hold', onUnidadSalidaHold);
  }
  return () => {
    socket.off('planeacion_board_updated', onUpdate);
    if (onUnidadSalidaHold) {
      socket.off('unidad_salida_hold', onUnidadSalidaHold);
    }
    socket.disconnect();
  };
}
