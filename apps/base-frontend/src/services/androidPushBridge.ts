import { getSavedTallerToken } from './sessionStorage';

declare global {
  interface Window {
    AndroidBridge?: {
      getFcmToken?: () => string;
      getAppVersion?: () => string;
      getPushDiagnostics?: () => string;
      setCrashlyticsContext?: (userName: string, role: string) => void;
      requestDiagnosticTestCrash?: (confirmToken: string) => void;
      retryFcmToken?: () => void;
      clearWebCache?: () => void;
    };
  }
}

export interface AndroidPushDiagnostics {
  hasFirebaseApp: boolean;
  hasToken: boolean;
  tokenPrefix: string;
  lastError: string;
  notificationsGranted: boolean;
  notificationsEnabled: boolean;
  channelImportance: number;
  appVersion: string;
  sdkInt: number;
}

const isLocalhost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

const API_BASE = (
  import.meta.env.VITE_API_URL ||
  (isLocalhost ? 'http://localhost:4000' : 'https://diaria-operativas.onrender.com')
).replace(/\/+$/, '');

let lastRegisteredKey: string | null = null;

export function getAndroidFcmToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return String(window.AndroidBridge?.getFcmToken?.() || '').trim();
  } catch {
    return '';
  }
}

export function getAndroidAppVersion(): string {
  if (typeof window === 'undefined') return '';
  try {
    return String(window.AndroidBridge?.getAppVersion?.() || '').trim();
  } catch {
    return '';
  }
}

export function isInsideAndroidBridge(): boolean {
  return typeof window !== 'undefined' && Boolean(window.AndroidBridge);
}

export function requestAndroidCrashlyticsTest(): boolean {
  if (typeof window === 'undefined') return false;
  const trigger = window.AndroidBridge?.requestDiagnosticTestCrash;
  if (typeof trigger !== 'function') return false;
  try {
    trigger('BASEQR_CRASH_TEST');
    return true;
  } catch {
    return false;
  }
}

export function getAndroidPushDiagnostics(): AndroidPushDiagnostics | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.AndroidBridge?.getPushDiagnostics?.();
    if (!raw) return null;
    return JSON.parse(raw) as AndroidPushDiagnostics;
  } catch {
    return null;
  }
}

export function retryAndroidFcmToken(): void {
  if (typeof window === 'undefined') return;
  try {
    window.AndroidBridge?.retryFcmToken?.();
  } catch {
    // ignore
  }
}

export async function registerAndroidPushTokenIfAvailable(
  user: { id: string; rol?: string } | null,
  explicitToken?: string
): Promise<boolean> {
  if (!user?.id || user.rol !== 'encargado_zona') return false;
  const fcmToken = (explicitToken || getAndroidFcmToken()).trim();
  if (!fcmToken || fcmToken.length < 10) return false;

  const dedupeKey = `${user.id}:${fcmToken}`;
  if (lastRegisteredKey === dedupeKey) return true;

  const authToken = getSavedTallerToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-origen': 'taller',
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  try {
    const res = await fetch(`${API_BASE}/api/planeacion/push/register`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        fcmToken,
        platform: 'android',
        appVersion: getAndroidAppVersion() || undefined,
      }),
    });
    if (res.ok) {
      lastRegisteredKey = dedupeKey;
      return true;
    }
  } catch {
    // Best-effort; se reintentará en el siguiente verify/token refresh
  }
  return false;
}

export function syncAndroidPushWithRetry(
  user: { id: string; nombre_usuario?: string; rol?: string } | null,
  onDiagnosticWarning?: (message: string) => void
): () => void {
  if (!user?.id || user.rol !== 'encargado_zona' || !isInsideAndroidBridge()) {
    return () => {};
  }

  try {
    window.AndroidBridge?.setCrashlyticsContext?.(
      user.nombre_usuario || user.id,
      user.rol || 'encargado_zona'
    );
  } catch {
    // ignore
  }

  let cancelled = false;
  let warned = false;
  const timers: number[] = [];

  const warnOnce = (msg: string) => {
    if (cancelled || warned || !onDiagnosticWarning) return;
    warned = true;
    onDiagnosticWarning(msg);
  };

  const checkPermissionsWarning = () => {
    const diag = getAndroidPushDiagnostics();
    if (!diag) return;
    if (!diag.notificationsEnabled || !diag.notificationsGranted || diag.channelImportance === 0) {
      warnOnce(
        'Notificaciones desactivadas en Ajustes de Android para Base QR (habilitá el permiso o el canal "Asignaciones de Zona").'
      );
    }
  };

  const attempt = async (allowRetryTrigger: boolean, isFinalCheck: boolean) => {
    if (cancelled) return;
    const token = getAndroidFcmToken();
    if (token.length >= 10) {
      const ok = await registerAndroidPushTokenIfAvailable(user, token);
      if (ok) {
        checkPermissionsWarning();
      } else if (isFinalCheck) {
        warnOnce('No se pudo registrar este teléfono para push en el servidor. Probá reabrir Base QR.');
      }
      return;
    }

    if (allowRetryTrigger) {
      retryAndroidFcmToken();
    }
    if (isFinalCheck) {
      const diag = getAndroidPushDiagnostics();
      if (diag?.lastError) {
        warnOnce(`Push FCM sin token en este equipo (${diag.lastError}).`);
      } else if (diag && !diag.hasFirebaseApp) {
        warnOnce('Esta compilación de Base QR no tiene Firebase FCM activo.');
      } else {
        warnOnce('No se obtuvo token FCM en este equipo (verificá Google Play Services y conexión).');
      }
    }
  };

  void attempt(true, false);
  timers.push(window.setTimeout(() => void attempt(false, false), 3000));
  timers.push(window.setTimeout(() => void attempt(true, false), 8000));
  timers.push(window.setTimeout(() => void attempt(false, true), 15000));

  const unsub = subscribeAndroidFcmTokenEvents((token) => {
    if (cancelled) return;
    void registerAndroidPushTokenIfAvailable(user, token).then((ok) => {
      if (ok) checkPermissionsWarning();
    });
  });

  return () => {
    cancelled = true;
    timers.forEach((id) => window.clearTimeout(id));
    unsub();
  };
}

export function resetRegisteredPushTokenCache(): void {
  lastRegisteredKey = null;
}

export function subscribeAndroidFcmTokenEvents(
  onToken: (token: string) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ token?: string }>).detail;
    const token = typeof detail?.token === 'string' ? detail.token.trim() : '';
    if (token) onToken(token);
  };
  window.addEventListener('android:fcm-token', handler);
  return () => window.removeEventListener('android:fcm-token', handler);
}

export function playAssignmentNotificationTone(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(990, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    // Autoplay bloqueado por el navegador hasta la primera interacción
  }
}
