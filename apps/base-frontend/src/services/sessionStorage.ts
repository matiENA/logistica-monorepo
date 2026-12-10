import type {
  UsuarioCoordinacionSession,
  UsuarioTallerSession,
} from '../types/planeacion';

export const TALLER_AUTH_STORAGE_KEY = 'base_taller_user';
export const COORDINACION_AUTH_STORAGE_KEY = 'base_coordinacion_user';
const TALLER_TOKEN_STORAGE_KEY = 'base_taller_session_token';
const COORDINACION_TOKEN_STORAGE_KEY = 'base_coordinacion_session_token';

function expireLegacyJsCookie(name: string): void {
  if (typeof document === 'undefined') return;
  try {
    const secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
  } catch {
    // ignore
  }
}

function readStorageItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage quota / private mode errors
  }
}

function removeStorageItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function getSavedTallerToken(): string | null {
  return readStorageItem(TALLER_TOKEN_STORAGE_KEY);
}

export function saveTallerToken(token: string): void {
  if (!token) return;
  writeStorageItem(TALLER_TOKEN_STORAGE_KEY, token);
  expireLegacyJsCookie(TALLER_TOKEN_STORAGE_KEY);
}

export function getSavedCoordinacionToken(): string | null {
  return readStorageItem(COORDINACION_TOKEN_STORAGE_KEY);
}

export function saveCoordinacionToken(token: string): void {
  if (!token) return;
  writeStorageItem(COORDINACION_TOKEN_STORAGE_KEY, token);
  expireLegacyJsCookie(COORDINACION_TOKEN_STORAGE_KEY);
}

export function getSavedTallerUser(): UsuarioTallerSession | null {
  const raw = readStorageItem(TALLER_AUTH_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UsuarioTallerSession;
  } catch {
    return null;
  }
}

export function saveTallerUser(user: UsuarioTallerSession, sessionToken?: string): void {
  writeStorageItem(TALLER_AUTH_STORAGE_KEY, JSON.stringify(user));
  expireLegacyJsCookie(TALLER_AUTH_STORAGE_KEY);
  if (sessionToken) {
    saveTallerToken(sessionToken);
  }
}

export function clearTallerUser(): void {
  removeStorageItem(TALLER_AUTH_STORAGE_KEY);
  removeStorageItem(TALLER_TOKEN_STORAGE_KEY);
  expireLegacyJsCookie(TALLER_AUTH_STORAGE_KEY);
  expireLegacyJsCookie(TALLER_TOKEN_STORAGE_KEY);
}

export function getSavedCoordinacionUser(): UsuarioCoordinacionSession | null {
  const raw = readStorageItem(COORDINACION_AUTH_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UsuarioCoordinacionSession;
  } catch {
    return null;
  }
}

export function saveCoordinacionUser(
  user: UsuarioCoordinacionSession,
  sessionToken?: string
): void {
  writeStorageItem(COORDINACION_AUTH_STORAGE_KEY, JSON.stringify(user));
  expireLegacyJsCookie(COORDINACION_AUTH_STORAGE_KEY);
  if (sessionToken) {
    saveCoordinacionToken(sessionToken);
  }
}

export function clearCoordinacionUser(): void {
  removeStorageItem(COORDINACION_AUTH_STORAGE_KEY);
  removeStorageItem(COORDINACION_TOKEN_STORAGE_KEY);
  expireLegacyJsCookie(COORDINACION_AUTH_STORAGE_KEY);
  expireLegacyJsCookie(COORDINACION_TOKEN_STORAGE_KEY);
}

export function isTallerPathname(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.location.pathname.startsWith('/taller') ||
      window.location.pathname.startsWith('/qr') ||
      window.location.pathname.startsWith('/login'))
  );
}

export function getActiveSessionUser(): {
  id: string;
  nombre_usuario: string;
  rol: 'taller' | 'coordinacion';
} | null {
  if (isTallerPathname()) {
    const taller = getSavedTallerUser();
    if (taller) return { id: taller.id, nombre_usuario: taller.nombre_usuario, rol: 'taller' };
    return null;
  }
  const coord = getSavedCoordinacionUser();
  if (coord) return { id: coord.id, nombre_usuario: coord.nombre_usuario, rol: 'coordinacion' };
  return null;
}

export function buildSessionAuthHeaders(
  scope: 'taller' | 'coordinacion',
  options?: { includeJsonContentType?: boolean; extra?: Record<string, string> }
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(options?.includeJsonContentType ? { 'Content-Type': 'application/json' } : {}),
    'x-origen': scope,
    ...(options?.extra || {}),
  };
  const token = scope === 'taller' ? getSavedTallerToken() : getSavedCoordinacionToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}
