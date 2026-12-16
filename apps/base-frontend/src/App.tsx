import React, { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Toaster } from 'sonner';
import { PlaneacionKanbanPage } from './pages/PlaneacionKanbanPage';
import { TallerLoginTerminalPage } from './pages/TallerLoginTerminalPage';

const QrIngresoPage = lazy(() => import('./pages/QrIngresoPage'));
const SeguimientoRankingPage = lazy(() => import('./pages/SeguimientoRankingPage'));

export const App: React.FC = () => {
  const location = useLocation();
  const isQrRoute = location.pathname.startsWith('/qr');
  const isSeguimientoRoute =
    location.pathname.startsWith('/seguimiento') ||
    location.pathname.startsWith('/coordinacion/seguimiento');
  const isTallerRoute =
    location.pathname.startsWith('/taller') || location.pathname.startsWith('/login');

  if (isSeguimientoRoute) {
    return (
      <>
        <Toaster position="top-right" richColors />
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#070A0F] text-[#F8FAFC] flex items-center justify-center text-sm">
              Cargando seguimiento...
            </div>
          }
        >
          <Routes>
            <Route path="/seguimiento/*" element={<SeguimientoRankingPage />} />
            <Route path="/coordinacion/seguimiento/*" element={<SeguimientoRankingPage />} />
          </Routes>
        </Suspense>
      </>
    );
  }

  if (isQrRoute) {
    return (
      <>
        <Toaster
          position="top-center"
          richColors
          toastOptions={{ className: 'qr-toast' }}
        />
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] dark:bg-[#070A0F] dark:text-[#F8FAFC] flex items-center justify-center text-sm">
              Cargando ingreso QR...
            </div>
          }
        >
          <Routes>
            <Route path="/qr/*" element={<QrIngresoPage />} />
          </Routes>
        </Suspense>
      </>
    );
  }

  if (isTallerRoute) {
    return (
      <>
        <Toaster position="top-right" richColors />
        <Routes>
          <Route path="/taller/*" element={<TallerLoginTerminalPage />} />
          <Route path="/login/*" element={<Navigate to="/taller" replace />} />
        </Routes>
      </>
    );
  }

  return (
    <div className="h-screen w-full flex flex-col bg-[#EDEDED] text-[#0F172A] overflow-hidden">
      <Toaster position="top-right" richColors />
      <Routes>
        <Route path="/coordinacion/*" element={<PlaneacionKanbanPage />} />
        <Route path="*" element={<Navigate to="/coordinacion" replace />} />
      </Routes>
    </div>
  );
};

export default App;
