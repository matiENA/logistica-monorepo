import { getSavedTallerToken } from './sessionStorage';

declare global {
  interface Window {
    AndroidBridge?: {
      getFcmToken?: () => string;
      getAppVersion?: () => string;
      clearWebCache?: () => void;
    };
  }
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
