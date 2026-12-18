import { io, type Socket } from 'socket.io-client';
import {
  buildSessionAuthHeaders,
  clearTallerUser,
  getSavedTallerToken,
  getSavedTallerUser,
  saveTallerUser,
} from './sessionStorage';
import {
  getAndroidFcmToken,
  resetRegisteredPushTokenCache,
} from './androidPushBridge';
import { sanitizeBackendMessage } from '../utils/friendlyErrorCopy';
import type {
  EstadoBox,
  EstacionamientoOption,
  PlaneacionCard,
  PlaneacionHold,
  ProcesoNota,
  SiguienteDestinoStep,
  TallerZoneRenderMap,
} from '../types/planeacion';

export interface EncargadoZonaSession {
  id: string;
  nombre_usuario: string;
  rol: 'encargado_zona';
  box_id: string | null;
  box_name: string;
  zone_id: string | null;
  zone_name: string;
}

export type QrZoneEstado =
  | 'NINGUNO'
  | 'PREASIGNADO'
  | 'RESERVADO'
  | 'TRABAJANDO'
  | 'TERMINADO'
  | 'TERMINADO_OTRA_ZONA';

export interface QrResolveZoneState {
  zone_id: string;
  zone_name: string;
  estado_en_zona: QrZoneEstado;
  hold_id: string | null;
  proceso_id: string | null;
  box_id?: string | null;
  box_name: string | null;
  estado_box: 'adentro' | 'afuera' | null;
  en_otra_zona: string | null;
  termino_at?: string | null;
  encargado_nombre?: string | null;
  entregado_at?: string | null;
  entregado_por_nombre?: string | null;
  entregado_destino_zone_id?: string | null;
  entregado_destino_zone_name?: string | null;
  siguiente_destino?: SiguienteDestinoStep | null;
  hold_pendiente_id?: string | null;
  asignaciones_zona?: import('../types/planeacion').ZoneAsignacionItem[];
}

export interface QrEntregaEntrante {
  desde_zone_id: string;
  desde_zone_name: string;
  entregado_at: string;
  entregado_por_nombre: string | null;
  destino_zone_id: string | null;
  destino_zone_name: string | null;
}

export interface QrResolveTractorResult {
  found: boolean;
  dominio_normalizado: string;
  tractor_id: string | null;
  dominio_registrado: string | null;
  semi_id: string | null;
  semi_dominio: string | null;
  n_ute: string | null;
  tractor_n: string | null;
  semi_n: string | null;
  ya_en_circuito: boolean;
  semi_ya_en_circuito: boolean;
  circuito_abierto_id: string | null;
  ingreso_at: string | null;
  mi_zona: QrResolveZoneState | null;
  entrega_entrante?: QrEntregaEntrante | null;
  zonas_disponibles?: Array<{ id: string; zone_name: string }>;
  estacionamientos_disponibles?: EstacionamientoOption[];
  estacionamiento_actual?: {
    estacionamiento_id: string;
    estacionamiento_nombre: string;
    llegada_at: string;
  } | null;
}

export interface QrAltaCircuitoResult {
  circuito_id: string;
  tractor_id: string | null;
  semi_id: string | null;
  tractor_n: string | null;
  semi_n: string | null;
  ingreso_at: string;
  llegada_zona?: {
    proceso_id: string;
    zone_id: string;
    zone_name: string;
  } | null;
  estacionamiento?: {
    proceso_id: string;
    estacionamiento_id: string;
    estacionamiento_nombre: string;
    llegada_at: string;
  } | null;
}

export interface QrZoneBoardData {
  activos: PlaneacionCard[];
  holds: PlaneacionHold[];
  taller_zone_map: TallerZoneRenderMap | null;
  zonas_destino: Array<{ id: string; zone_name: string }>;
  estacionamientos: EstacionamientoOption[];
  updatedAt: number;
}

export interface QrEntregaResult {
  proceso_id: string;
  circuito_id: string;
  zone_id: string;
  zone_name: string;
  destino_zone_id: string;
  destino_zone_name: string;
  entregado_at: string;
  entregado_por_nombre: string | null;
}

export interface QrLlegadaZonaResult {
  mode: 'PROMOTED_HOLD' | 'CREATED_RESERVADO';
  circuito_id: string;
  proceso_id: string;
  zone_id: string;
  zone_name: string;
}

export class QrApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'QrApiError';
    this.status = status;
  }
}

const API_BASE = import.meta.env.VITE_API_URL || '';
const SOCKET_BASE = import.meta.env.VITE_SOCKET_URL || API_BASE;
const REQUEST_TIMEOUT_MS = 50_000; // Poka-Yoke Cold Start (Render)

export function getCachedEncargadoZonaUser(): EncargadoZonaSession | null {
  const saved = getSavedTallerUser();
  if (saved && typeof saved.id === 'string' && saved.rol === 'encargado_zona') {
    return saved as EncargadoZonaSession;
  }
  return null;
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  return buildSessionAuthHeaders('taller', { includeJsonContentType: true, extra });
}

async function fetchWithTimeout(input: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(input, {
      ...init,
      credentials: 'include',
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new QrApiError('El servidor tardó demasiado en responder. Revisá tu señal e intentá de nuevo.', 408);
    }
    throw new QrApiError('No pudimos conectar con el servidor. Revisá tu conexión e intentá de nuevo.', 0);
  } finally {
    window.clearTimeout(timer);
  }
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function verifyEncargadoZonaSession(): Promise<{
  authorized: boolean;
  user?: EncargadoZonaSession;
  error?: string;
  transientError?: boolean;
}> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/verify`, {
    method: 'GET',
    headers: buildAuthHeaders(),
  });
  const body = await parseJsonSafe(res);

  if (res.status === 401 || res.status === 403 || (res.ok && !body.authorized)) {
    clearTallerUser();
    return {
      authorized: false,
      error:
        typeof body.error === 'string'
          ? sanitizeBackendMessage(body.error, 'Tu sesión venció. Volvé a iniciar sesión.')
          : undefined,
    };
  }

  if (!res.ok || !body.user) {
    return {
      authorized: false,
      transientError: true,
      error: 'No pudimos validar tu sesión en este momento.',
    };
  }

  const user = body.user as Partial<EncargadoZonaSession>;
  if (user.rol !== 'encargado_zona') {
    return {
      authorized: false,
      error: 'Acceso exclusivo para Encargados de Zona.',
    };
  }

  const sessionUser = user as EncargadoZonaSession;
  saveTallerUser(sessionUser, typeof body.sessionToken === 'string' ? body.sessionToken : undefined);
  return { authorized: true, user: sessionUser };
}

export async function loginEncargadoZona(
  nombreUsuario: string,
  password: string
): Promise<EncargadoZonaSession> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-origen': 'taller' },
    body: JSON.stringify({
      nombre_usuario: nombreUsuario.trim(),
      password,
    }),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.authenticated || !body.user) {
    throw new QrApiError(
      typeof body.error === 'string'
        ? sanitizeBackendMessage(body.error, 'Usuario o contraseña incorrectos.')
        : 'Usuario o contraseña incorrectos.',
      res.status
    );
  }

  const user = body.user as Partial<EncargadoZonaSession>;
  if (user.rol !== 'encargado_zona') {
    // No retener sesión si el usuario no es encargado_zona
    try {
      await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/logout`, { method: 'POST' });
    } catch {
      // ignore
    }
    clearTallerUser();
    throw new QrApiError(
      'Esta pantalla es exclusiva para Encargados de Zona.',
      403
    );
  }

  const sessionUser = user as EncargadoZonaSession;
  saveTallerUser(sessionUser, typeof body.sessionToken === 'string' ? body.sessionToken : undefined);
  return sessionUser;
}

export async function logoutEncargadoZona(): Promise<void> {
  const fcmToken = getAndroidFcmToken();
  resetRegisteredPushTokenCache();
  try {
    await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/logout`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(fcmToken ? { fcmToken } : {}),
    });
  } catch {
    // ignore
  } finally {
    clearTallerUser();
  }
}

export async function resolveDominioTractor(dominio: string): Promise<QrResolveTractorResult> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/qr/resolve?dominio=${encodeURIComponent(dominio)}`,
    {
      method: 'GET',
      headers: buildAuthHeaders(),
    }
  );
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No pudimos consultar la patente. Intentá de nuevo.'),
      res.status
    );
  }

  const rawZone =
    body.mi_zona && typeof body.mi_zona === 'object'
      ? (body.mi_zona as Record<string, unknown>)
      : null;
  const rawEntregaEntrante =
    body.entrega_entrante && typeof body.entrega_entrante === 'object'
      ? (body.entrega_entrante as Record<string, unknown>)
      : null;
  const rawSiguiente =
    rawZone?.siguiente_destino && typeof rawZone.siguiente_destino === 'object'
      ? (rawZone.siguiente_destino as Record<string, unknown>)
      : null;

  return {
    found: Boolean(body.found),
    dominio_normalizado: String(body.dominio_normalizado || ''),
    tractor_id: typeof body.tractor_id === 'string' ? body.tractor_id : null,
    dominio_registrado: typeof body.dominio_registrado === 'string' ? body.dominio_registrado : null,
    semi_id: typeof body.semi_id === 'string' ? body.semi_id : null,
    semi_dominio: typeof body.semi_dominio === 'string' ? body.semi_dominio : null,
    n_ute: typeof body.n_ute === 'string' ? body.n_ute : null,
    tractor_n: typeof body.tractor_n === 'string' ? body.tractor_n : null,
    semi_n: typeof body.semi_n === 'string' ? body.semi_n : null,
    ya_en_circuito: Boolean(body.ya_en_circuito),
    semi_ya_en_circuito: Boolean(body.semi_ya_en_circuito),
    circuito_abierto_id: typeof body.circuito_abierto_id === 'string' ? body.circuito_abierto_id : null,
    ingreso_at: typeof body.ingreso_at === 'string' ? body.ingreso_at : null,
    mi_zona: rawZone
      ? {
          zone_id: String(rawZone.zone_id || ''),
          zone_name: String(rawZone.zone_name || ''),
          estado_en_zona: (rawZone.estado_en_zona as QrZoneEstado) || 'NINGUNO',
          hold_id: typeof rawZone.hold_id === 'string' ? rawZone.hold_id : null,
          proceso_id: typeof rawZone.proceso_id === 'string' ? rawZone.proceso_id : null,
          box_id: typeof rawZone.box_id === 'string' ? rawZone.box_id : null,
          box_name: typeof rawZone.box_name === 'string' ? rawZone.box_name : null,
          estado_box:
            rawZone.estado_box === 'adentro' || rawZone.estado_box === 'afuera'
              ? rawZone.estado_box
              : null,
          en_otra_zona: typeof rawZone.en_otra_zona === 'string' ? rawZone.en_otra_zona : null,
          termino_at: typeof rawZone.termino_at === 'string' ? rawZone.termino_at : null,
          encargado_nombre:
            typeof rawZone.encargado_nombre === 'string' ? rawZone.encargado_nombre : null,
          entregado_at: typeof rawZone.entregado_at === 'string' ? rawZone.entregado_at : null,
          entregado_por_nombre:
            typeof rawZone.entregado_por_nombre === 'string' ? rawZone.entregado_por_nombre : null,
          entregado_destino_zone_id:
            typeof rawZone.entregado_destino_zone_id === 'string'
              ? rawZone.entregado_destino_zone_id
              : null,
          entregado_destino_zone_name:
            typeof rawZone.entregado_destino_zone_name === 'string'
              ? rawZone.entregado_destino_zone_name
              : null,
          siguiente_destino: rawSiguiente
            ? {
                proceso_id: String(rawSiguiente.proceso_id || ''),
                zone_id: String(rawSiguiente.zone_id || ''),
                zone_name: String(rawSiguiente.zone_name || ''),
                orden: typeof rawSiguiente.orden === 'number' ? rawSiguiente.orden : null,
                encargado_nombre:
                  typeof rawSiguiente.encargado_nombre === 'string'
                    ? rawSiguiente.encargado_nombre
                    : null,
              }
            : null,
          hold_pendiente_id:
            typeof rawZone.hold_pendiente_id === 'string' ? rawZone.hold_pendiente_id : null,
          asignaciones_zona: Array.isArray(rawZone.asignaciones_zona)
            ? (rawZone.asignaciones_zona as import('../types/planeacion').ZoneAsignacionItem[])
            : [],
        }
      : null,
    entrega_entrante: rawEntregaEntrante
      ? {
          desde_zone_id: String(rawEntregaEntrante.desde_zone_id || ''),
          desde_zone_name: String(rawEntregaEntrante.desde_zone_name || ''),
          entregado_at: String(rawEntregaEntrante.entregado_at || ''),
          entregado_por_nombre:
            typeof rawEntregaEntrante.entregado_por_nombre === 'string'
              ? rawEntregaEntrante.entregado_por_nombre
              : null,
          destino_zone_id:
            typeof rawEntregaEntrante.destino_zone_id === 'string'
              ? rawEntregaEntrante.destino_zone_id
              : null,
          destino_zone_name:
            typeof rawEntregaEntrante.destino_zone_name === 'string'
              ? rawEntregaEntrante.destino_zone_name
              : null,
        }
      : null,
    zonas_disponibles: Array.isArray(body.zonas_disponibles)
      ? (body.zonas_disponibles as Array<{ id: string; zone_name: string }>)
      : [],
    estacionamientos_disponibles: Array.isArray(body.estacionamientos_disponibles)
      ? (body.estacionamientos_disponibles as EstacionamientoOption[])
      : [],
    estacionamiento_actual:
      body.estacionamiento_actual && typeof body.estacionamiento_actual === 'object'
        ? {
            estacionamiento_id: String(
              (body.estacionamiento_actual as Record<string, unknown>).estacionamiento_id || ''
            ),
            estacionamiento_nombre: String(
              (body.estacionamiento_actual as Record<string, unknown>).estacionamiento_nombre || ''
            ),
            llegada_at: String(
              (body.estacionamiento_actual as Record<string, unknown>).llegada_at || ''
            ),
          }
        : null,
  };
}

function extractQrApiError(body: Record<string, unknown>, fallback: string): string {
  const raw = body.error;
  if (typeof raw === 'string' && raw.trim()) return sanitizeBackendMessage(raw, fallback);
  if (raw && typeof raw === 'object') {
    const flat = raw as { formErrors?: unknown; fieldErrors?: Record<string, unknown> };
    const parts: string[] = [];
    if (Array.isArray(flat.formErrors)) {
      parts.push(...flat.formErrors.filter((m): m is string => typeof m === 'string' && m.trim().length > 0));
    }
    if (flat.fieldErrors && typeof flat.fieldErrors === 'object') {
      for (const v of Object.values(flat.fieldErrors)) {
        if (Array.isArray(v) && v.length > 0) parts.push(v.map(String).join(', '));
      }
    }
    if (parts.length > 0) return sanitizeBackendMessage(parts.join(' · '), fallback);
  }
  return fallback;
}

export async function confirmarAltaCircuitoQr(
  dominioTractor: string,
  options?: {
    tractorN?: string | null;
    semiN?: string | null;
    registrarLlegadaZona?: boolean;
    estacionamientoId?: string | null;
  }
): Promise<QrAltaCircuitoResult> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/qr/alta-circuito`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({
      dominioTractor,
      ...(options?.tractorN !== undefined ? { tractorN: options.tractorN } : {}),
      ...(options?.semiN !== undefined ? { semiN: options.semiN } : {}),
      ...(options?.registrarLlegadaZona ? { registrarLlegadaZona: true } : {}),
      ...(options?.estacionamientoId ? { estacionamientoId: options.estacionamientoId } : {}),
    }),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.success || !body.circuito) {
    throw new QrApiError(
      extractQrApiError(body, 'No pudimos registrar el ingreso a Base.'),
      res.status
    );
  }

  clearQrBoardCache();
  const circuito = body.circuito as QrAltaCircuitoResult;
  const llegadaZona =
    body.llegada_zona && typeof body.llegada_zona === 'object'
      ? (body.llegada_zona as QrAltaCircuitoResult['llegada_zona'])
      : circuito.llegada_zona ?? null;
  const estacionamiento =
    body.estacionamiento && typeof body.estacionamiento === 'object'
      ? (body.estacionamiento as QrAltaCircuitoResult['estacionamiento'])
      : circuito.estacionamiento ?? null;

  return {
    ...circuito,
    llegada_zona: llegadaZona,
    estacionamiento,
  };
}

export async function confirmarLlegadaZonaQr(
  dominioTractor: string
): Promise<QrLlegadaZonaResult> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/qr/llegada-zona`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({ dominioTractor }),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo registrar la llegada a zona.'),
      res.status
    );
  }

  clearQrBoardCache();
  return {
    mode: body.mode === 'PROMOTED_HOLD' ? 'PROMOTED_HOLD' : 'CREATED_RESERVADO',
    circuito_id: String(body.circuito_id || ''),
    proceso_id: String(body.proceso_id || ''),
    zone_id: String(body.zone_id || ''),
    zone_name: String(body.zone_name || ''),
  };
}

export async function confirmarEntregaPorDominioQr(
  dominioTractor: string,
  destinoZoneId?: string | null
): Promise<QrEntregaResult> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/qr/entregar`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({
      dominioTractor,
      ...(destinoZoneId ? { destinoZoneId } : {}),
    }),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo confirmar la entrega de la unidad.'),
      res.status
    );
  }

  clearQrBoardCache();
  return {
    proceso_id: String(body.proceso_id || ''),
    circuito_id: String(body.circuito_id || ''),
    zone_id: String(body.zone_id || ''),
    zone_name: String(body.zone_name || ''),
    destino_zone_id: String(body.destino_zone_id || ''),
    destino_zone_name: String(body.destino_zone_name || ''),
    entregado_at: typeof body.entregado_at === 'string' ? body.entregado_at : new Date().toISOString(),
    entregado_por_nombre:
      typeof body.entregado_por_nombre === 'string' ? body.entregado_por_nombre : null,
  };
}

export async function confirmarEntregaProcesoQr(
  procesoId: string,
  destinoZoneId?: string | null
): Promise<QrEntregaResult> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}/entregar`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({
      ...(destinoZoneId ? { destinoZoneId } : {}),
    }),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo confirmar la entrega de la unidad.'),
      res.status
    );
  }

  clearQrBoardCache();
  return {
    proceso_id: String(body.proceso_id || ''),
    circuito_id: String(body.circuito_id || ''),
    zone_id: String(body.zone_id || ''),
    zone_name: String(body.zone_name || ''),
    destino_zone_id: String(body.destino_zone_id || ''),
    destino_zone_name: String(body.destino_zone_name || ''),
    entregado_at: typeof body.entregado_at === 'string' ? body.entregado_at : new Date().toISOString(),
    entregado_por_nombre:
      typeof body.entregado_por_nombre === 'string' ? body.entregado_por_nombre : null,
  };
}

const qrBoardCache: Record<string, { etag: string | null; data: QrZoneBoardData | null }> = {};

export function clearQrBoardCache(): void {
  for (const key of Object.keys(qrBoardCache)) {
    delete qrBoardCache[key];
  }
}

export async function fetchQrZoneBoard(zoneId: string): Promise<QrZoneBoardData> {
  const cleanZoneId = zoneId.trim();
  const entry = qrBoardCache[cleanZoneId] || { etag: null, data: null };
  qrBoardCache[cleanZoneId] = entry;

  const headers = buildAuthHeaders();
  delete headers['Content-Type'];
  if (entry.etag) {
    headers['If-None-Match'] = entry.etag;
  }

  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/board?includeCatalog=0&includeTimelines=0&zoneId=${encodeURIComponent(cleanZoneId)}`,
    {
      method: 'GET',
      headers,
    }
  );

  if (res.status === 304 && entry.data) {
    return entry.data;
  }

  const body = await parseJsonSafe(res);
  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, `No pudimos cargar los datos de tu zona. Revisá tu conexión.`),
      res.status
    );
  }

  const etag = res.headers.get('ETag');
  const data: QrZoneBoardData = {
    activos: Array.isArray(body.activos) ? (body.activos as PlaneacionCard[]) : [],
    holds: Array.isArray(body.holds) ? (body.holds as PlaneacionHold[]) : [],
    taller_zone_map:
      body.taller_zone_map && typeof body.taller_zone_map === 'object'
        ? (body.taller_zone_map as TallerZoneRenderMap)
        : null,
    zonas_destino: Array.isArray(body.zonas_destino)
      ? (body.zonas_destino as Array<{ id: string; zone_name: string }>)
      : [],
    estacionamientos: Array.isArray(body.estacionamientos)
      ? (body.estacionamientos as EstacionamientoOption[])
      : [],
    updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now(),
  };

  if (etag) entry.etag = etag;
  entry.data = data;
  return data;
}

export async function activarHoldQr(
  holdId: string,
  options?: {
    boxId?: string | null;
    iniciarInmediato?: boolean;
    estado?: EstadoBox | null;
  }
): Promise<void> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/holds/${holdId}/activar`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({
      boxId: options?.boxId || null,
      iniciarInmediato: Boolean(options?.iniciarInmediato),
      ...(options?.estado !== undefined ? { estado: options.estado } : {}),
    }),
  });
  const body = await parseJsonSafe(res);
  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo actualizar la unidad preasignada.'),
      res.status
    );
  }
  clearQrBoardCache();
}

export interface QrActualizarProcesoResult {
  proceso_id: string;
  salida_at: string | null;
  mi_tarea_completada: boolean;
  estacionamiento: {
    proceso_id: string;
    estacionamiento_id: string;
    estacionamiento_nombre: string;
    llegada_at: string;
  } | null;
}

export async function actualizarProcesoQr(
  procesoId: string,
  patch: {
    boxId?: string;
    estado?: EstadoBox | null;
    usuariosIds?: string[];
    action?: 'INICIAR' | 'FINALIZAR' | 'VOLVER_A_RESERVADO' | 'MOVER_A_PENDIENTE_TALLER' | 'REABRIR';
    targetEstado?: 'LLEGADA' | 'INICIO' | 'PENDIENTE';
    completarMiTarea?: boolean;
    estacionamientoId?: string | null;
  }
): Promise<QrActualizarProcesoResult> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}`, {
    method: 'PATCH',
    headers: buildAuthHeaders(),
    body: JSON.stringify(patch),
  });
  const body = await parseJsonSafe(res);
  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo actualizar el estado del proceso.'),
      res.status
    );
  }
  clearQrBoardCache();
  const proc =
    body.proceso && typeof body.proceso === 'object'
      ? (body.proceso as Record<string, unknown>)
      : {};
  const est =
    proc.estacionamiento && typeof proc.estacionamiento === 'object'
      ? (proc.estacionamiento as Record<string, unknown>)
      : null;
  return {
    proceso_id: typeof proc.proceso_id === 'string' ? proc.proceso_id : procesoId,
    salida_at: typeof proc.salida_at === 'string' ? proc.salida_at : null,
    mi_tarea_completada: Boolean(proc.mi_tarea_completada),
    estacionamiento: est
      ? {
          proceso_id: String(est.proceso_id || ''),
          estacionamiento_id: String(est.estacionamiento_id || ''),
          estacionamiento_nombre: String(est.estacionamiento_nombre || ''),
          llegada_at: typeof est.llegada_at === 'string' ? est.llegada_at : new Date().toISOString(),
        }
      : null,
  };
}

export async function completarAsignacionProcesoQr(procesoId: string): Promise<{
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
      headers: buildAuthHeaders(),
    }
  );
  const body = await parseJsonSafe(res);
  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No pudimos marcar tu tarea como hecha.'),
      res.status
    );
  }
  clearQrBoardCache();
  return {
    completedProcesoId: String(body.completedProcesoId || procesoId),
    delegatedTo: (body.delegatedTo as {
      proceso_id: string;
      encargado_id: string | null;
      encargado_nombre: string | null;
    } | null) ?? null,
  };
}

export async function fetchProcesoNotasQr(procesoId: string): Promise<ProcesoNota[]> {
  const headers = buildAuthHeaders();
  delete headers['Content-Type'];
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}/notas`, {
    method: 'GET',
    headers,
  });
  const body = await parseJsonSafe(res);
  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudieron cargar las notas.'),
      res.status
    );
  }
  return Array.isArray(body.notes) ? (body.notes as ProcesoNota[]) : [];
}

export async function agregarNotaProcesoQr(
  procesoId: string,
  texto: string,
  user: EncargadoZonaSession
): Promise<ProcesoNota[]> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/procesos/${procesoId}/notas`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({
      texto,
      location: user.zone_name || user.box_name || 'Zona',
    }),
  });
  const body = await parseJsonSafe(res);
  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo guardar la nota.'),
      res.status
    );
  }
  clearQrBoardCache();
  const result = body.result as { notes?: ProcesoNota[] } | undefined;
  return Array.isArray(result?.notes) ? result.notes : [];
}

export interface QrZoneSocketPayload {
  action?: string;
  procesoId?: string;
  holdId?: string;
  circuitoId?: string;
  zoneId?: string | null;
  destinoZoneId?: string | null;
  zoneIds?: string[];
  assignedEncargadoIds?: string[];
  notification?: {
    title: string;
    body: string;
    mobile?: {
      title: string;
      text: string;
      lines?: string[];
    };
    holdId?: string;
    circuitoId?: string;
  };
  notifyEncargadoIds?: string[];
  pendingTasksByEncargado?: Record<string, string>;
  terminadoNotification?: {
    title: string;
    body: string;
    mobile?: {
      title: string;
      text: string;
      lines?: string[];
    };
    procesoId?: string;
    circuitoId?: string;
    zoneName?: string;
  };
  coEncargadoMovedIds?: string[];
  movedNotification?: {
    title: string;
    body: string;
    mobile?: {
      title: string;
      text: string;
      lines?: string[];
    };
    procesoId?: string;
    circuitoId?: string;
    zoneName?: string;
    boxId?: string;
    boxName?: string;
    stage?: 'LLEGADA' | 'INICIO';
  };
  updatedAt?: number;
}

export function subscribeQrZoneSocket(
  zoneId: string,
  onUpdate: (payload?: QrZoneSocketPayload) => void
): () => void {
  const baseUrl = (SOCKET_BASE || window.location.origin).replace(/\/+$/, '');
  const token = getSavedTallerToken();
  const cleanZoneId = zoneId.trim();
  const authPayload: Record<string, string> = {};
  if (token) authPayload.token = token;
  if (cleanZoneId) authPayload.zoneId = cleanZoneId;
  const socket: Socket = io(`${baseUrl}/planeacion`, {
    transports: ['websocket', 'polling'],
    withCredentials: true,
    auth: Object.keys(authPayload).length > 0 ? authPayload : undefined,
  });
  const handleUpdate = (payload?: QrZoneSocketPayload) => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    if (payload && typeof payload === 'object') {
      const targets = [
        payload.zoneId,
        payload.destinoZoneId,
        ...(Array.isArray(payload.zoneIds) ? payload.zoneIds : []),
      ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
      if (targets.length > 0 && !targets.includes(zoneId)) {
        return;
      }
    }
    onUpdate(payload);
  };
  socket.on('planeacion_board_updated', handleUpdate);
  return () => {
    socket.off('planeacion_board_updated', handleUpdate);
    socket.disconnect();
  };
}
