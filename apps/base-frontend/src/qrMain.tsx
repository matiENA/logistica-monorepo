import React from 'react';
import ReactDOM from 'react-dom/client';
import { Toaster } from 'sonner';
import { QrIngresoPage } from './pages/QrIngresoPage';
import './index.css';

if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  (window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1')
) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw-qr.js', { scope: '/' }).catch(() => {
      // ignore registration error in unsupported contexts
    });
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Toaster
      position="bottom-center"
      richColors
      visibleToasts={3}
      offset={{ bottom: 'calc(76px + env(safe-area-inset-bottom))', left: 12, right: 12 }}
      mobileOffset={{ bottom: 'calc(76px + env(safe-area-inset-bottom))', left: 12, right: 12 }}
      toastOptions={{ className: 'qr-toast' }}
    />
    <QrIngresoPage />
  </React.StrictMode>
);
