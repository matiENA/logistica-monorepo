import { useCallback, useEffect, useState } from 'react';
import { syncAndroidThemeMode } from '../services/androidPushBridge';

export type QrThemeMode = 'light' | 'dark';

const QR_THEME_STORAGE_KEY = 'base_qr_theme';

function readInitialQrTheme(): QrThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    return localStorage.getItem(QR_THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function applyQrThemeToDocument(theme: QrThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#11161F' : '#FFFFFF');
  }
  syncAndroidThemeMode(theme);
}

/**
 * Hook de tema visual para /qr: Light Theme por defecto con persistencia opcional en localStorage.
 */
export function useQrTheme() {
  const [theme, setTheme] = useState<QrThemeMode>(() => readInitialQrTheme());

  useEffect(() => {
    applyQrThemeToDocument(theme);
    try {
      localStorage.setItem(QR_THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    return () => {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.remove('dark');
      }
    };
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  return { theme, setTheme, toggleTheme };
}
