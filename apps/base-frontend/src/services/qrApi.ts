import { io, type Socket } from 'socket.io-client';
import type {
  EstadoBox,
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

export type QrZoneEstado = 'NINGUNO' | 'PREASIGNADO' | 'RESERVADO' | 'TRABAJANDO' | 'TERMINADO';

export interface QrResolveZoneState {
  zone_id: string;
  zone_name: string;
  estado_en_zona: QrZoneEstado;
  hold_id: string | null;
  proceso_id: string | null;
  box_name: string | null;
  estado_box: 'adentro' | 'afuera' | null;
  en_otra_zona: string | null;
  entregado_at?: string | null;
  entregado_por_nombre?: string | null;
  entregado_destino_zone_id?: string | null;
  entregado_destino_zone_name?: string | null;
  siguiente_destino?: SiguienteDestinoStep | null;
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
}

export interface QrZoneBoardData {
  activos: PlaneacionCard[];
  holds: PlaneacionHold[];
  taller_zone_map: TallerZoneRenderMap | null;
  zonas_destino: Array<{ id: string; zone_name: string }>;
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

export interface QrSalidaZonaResult {
  tipo: 'zona';
  proceso_id: string;
  circuito_id: string;
  zone_id: string;
  zone_name: string;
  salida_at: string;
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
const REQUEST_TIMEOUT_MS = 50_000; // Poka-Yoke Cold Start (Render)
const TALLER_AUTH_STORAGE_KEY = 'base_taller_user';
const TALLER_TOKEN_STORAGE_KEY = 'base_taller_session_token';
const DEVICE_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 días

function readDeviceCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const prefix = `${name}=`;
    const parts = document.cookie.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function writeDeviceCookie(name: string, value: string): void {
  if (typeof document === 'undefined') return;
  try {
    const secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secureAttr}`;
  } catch {
    // ignore
  }
}

function deleteDeviceCookie(name: string): void {
  if (typeof document === 'undefined') return;
  try {
    const secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
  } catch {
    // ignore
  }
}

function getSavedTallerToken(): string | null {
  try {
    const ls = localStorage.getItem(TALLER_TOKEN_STORAGE_KEY);
    if (ls) return ls;
  } catch {
    // ignore
  }
  const ck = readDeviceCookie(TALLER_TOKEN_STORAGE_KEY);
  if (ck) {
    try {
      localStorage.setItem(TALLER_TOKEN_STORAGE_KEY, ck);
    } catch {
      // ignore
    }
    return ck;
  }
  return null;
}

function saveTallerToken(token: string | null | undefined): void {
  if (!token) return;
  try {
    localStorage.setItem(TALLER_TOKEN_STORAGE_KEY, token);
  } catch {
    // ignore
  }
  writeDeviceCookie(TALLER_TOKEN_STORAGE_KEY, token);
}

function clearTallerSessionStorage(): void {
  try {
    localStorage.removeItem(TALLER_TOKEN_STORAGE_KEY);
    localStorage.removeItem(TALLER_AUTH_STORAGE_KEY);
  } catch {
    // ignore
  }
  deleteDeviceCookie(TALLER_TOKEN_STORAGE_KEY);
  deleteDeviceCookie(TALLER_AUTH_STORAGE_KEY);
}

function saveTallerUser(user: EncargadoZonaSession): void {
  try {
    localStorage.setItem(TALLER_AUTH_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // ignore
  }
}

export function getCachedEncargadoZonaUser(): EncargadoZonaSession | null {
  try {
    const raw = localStorage.getItem(TALLER_AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EncargadoZonaSession>;
    if (parsed && typeof parsed.id === 'string' && parsed.rol === 'encargado_zona') {
      return parsed as EncargadoZonaSession;
    }
  } catch {
    // ignore
  }
  return null;
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-origen': 'taller',
    ...(extra || {}),
  };
  const token = getSavedTallerToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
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
      throw new QrApiError('Tiempo de espera agotado conectando con el servidor.', 408);
    }
    throw new QrApiError('Error de red. Verificá tu conexión.', 0);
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
}> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/verify`, {
    method: 'GET',
    headers: buildAuthHeaders(),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.authorized || !body.user) {
    if (res.status === 401 || res.status === 403) {
      clearTallerSessionStorage();
    }
    return {
      authorized: false,
      error: typeof body.error === 'string' ? body.error : undefined,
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
  if (typeof body.sessionToken === 'string') {
    saveTallerToken(body.sessionToken);
  }
  saveTallerUser(sessionUser);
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
      typeof body.error === 'string' ? body.error : 'Credenciales inválidas.',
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
    clearTallerSessionStorage();
    throw new QrApiError(
      'Acceso restringido: solo Encargados de Zona pueden usar el ingreso QR.',
      403
    );
  }

  const sessionUser = user as EncargadoZonaSession;
  if (typeof body.sessionToken === 'string') {
    saveTallerToken(body.sessionToken);
  }
  saveTallerUser(sessionUser);
  return sessionUser;
}

export async function logoutEncargadoZona(): Promise<void> {
  try {
    await fetchWithTimeout(`${API_BASE}/api/planeacion/auth/logout`, {
      method: 'POST',
      headers: buildAuthHeaders(),
    });
  } catch {
    // ignore
  } finally {
    clearTallerSessionStorage();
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
      typeof body.error === 'string' ? body.error : 'No se pudo consultar el dominio.',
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
          box_name: typeof rawZone.box_name === 'string' ? rawZone.box_name : null,
          estado_box:
            rawZone.estado_box === 'adentro' || rawZone.estado_box === 'afuera'
              ? rawZone.estado_box
              : null,
          en_otra_zona: typeof rawZone.en_otra_zona === 'string' ? rawZone.en_otra_zona : null,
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
              }
            : null,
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
  };
}

function extractQrApiError(body: Record<string, unknown>, fallback: string): string {
  const raw = body.error;
  if (typeof raw === 'string' && raw.trim()) return raw;
  if (raw && typeof raw === 'object') {
    const flat = raw as { formErrors?: unknown; fieldErrors?: Record<string, unknown> };
    const parts: string[] = [];
    if (Array.isArray(flat.formErrors)) {
      parts.push(...flat.formErrors.filter((m): m is string => typeof m === 'string' && m.trim().length > 0));
    }
    if (flat.fieldErrors && typeof flat.fieldErrors === 'object') {
      for (const [k, v] of Object.entries(flat.fieldErrors)) {
        if (Array.isArray(v) && v.length > 0) parts.push(`${k}: ${v.map(String).join(', ')}`);
      }
    }
    if (parts.length > 0) return parts.join(' | ');
  }
  return fallback;
}

export async function confirmarAltaCircuitoQr(
  dominioTractor: string,
  options?: {
    tractorN?: string | null;
    semiN?: string | null;
    registrarLlegadaZona?: boolean;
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
    }),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.success || !body.circuito) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo registrar el ingreso al circuito.'),
      res.status
    );
  }

  clearQrBoardCache();
  const circuito = body.circuito as QrAltaCircuitoResult;
  const llegadaZona =
    body.llegada_zona && typeof body.llegada_zona === 'object'
      ? (body.llegada_zona as QrAltaCircuitoResult['llegada_zona'])
      : circuito.llegada_zona ?? null;

  return {
    ...circuito,
    llegada_zona: llegadaZona,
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

export async function confirmarSalidaZonaQr(
  dominioTractor: string
): Promise<QrSalidaZonaResult> {
  const res = await fetchWithTimeout(`${API_BASE}/api/planeacion/qr/salida`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({ dominioTractor, tipo: 'zona' }),
  });
  const body = await parseJsonSafe(res);

  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo registrar la salida de zona.'),
      res.status
    );
  }

  clearQrBoardCache();
  return {
    tipo: 'zona',
    proceso_id: String(body.proceso_id || ''),
    circuito_id: String(body.circuito_id || ''),
    zone_id: String(body.zone_id || ''),
    zone_name: String(body.zone_name || ''),
    salida_at: typeof body.salida_at === 'string' ? body.salida_at : new Date().toISOString(),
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
      extractQrApiError(body, `Error HTTP ${res.status} cargando tablero de zona.`),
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

export async function actualizarProcesoQr(
  procesoId: string,
  patch: {
    boxId?: string;
    estado?: EstadoBox | null;
    usuariosIds?: string[];
    action?: 'INICIAR' | 'FINALIZAR' | 'VOLVER_A_RESERVADO' | 'REABRIR';
    targetEstado?: 'LLEGADA' | 'INICIO';
  }
): Promise<void> {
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
      extractQrApiError(body, 'No se pudo completar tu asignación en la zona.'),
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

export async function reasignarBoxOperarioQr(
  operarioId: string,
  boxId: string | null
): Promise<void> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/planeacion/taller/operarios/${operarioId}/box`,
    {
      method: 'PATCH',
      headers: buildAuthHeaders(),
      body: JSON.stringify({ boxId }),
    }
  );
  const body = await parseJsonSafe(res);
  if (!res.ok || !body.success) {
    throw new QrApiError(
      extractQrApiError(body, 'No se pudo reasignar el operario al box.'),
      res.status
    );
  }
  clearQrBoardCache();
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
    headers: buildAuthHeaders({
      'x-user-id': user.id,
      'x-usuario-nombre': user.nombre_usuario,
    }),
    body: JSON.stringify({
      texto,
      usuarioId: user.id,
      usuario: user.nombre_usuario,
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

export function subscribeQrZoneSocket(onUpdate: () => void): () => void {
  const socket: Socket = io(API_BASE || window.location.origin, {
    transports: ['websocket', 'polling'],
  });
  socket.on('planeacion_board_updated', onUpdate);
  return () => {
    socket.off('planeacion_board_updated', onUpdate);
    socket.disconnect();
  };
}
