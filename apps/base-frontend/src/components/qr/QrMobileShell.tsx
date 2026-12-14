import React, { useRef } from 'react';
import {
  CheckCircle2,
  Clock,
  LayoutGrid,
  LogOut,
  Moon,
  QrCode,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { GerLogo } from '../common/GerLogo';
import { MisTareasDropdown } from '../common/MisTareasDropdown';
import {
  isInsideAndroidBridge,
  requestAndroidCrashlyticsTest,
} from '../../services/androidPushBridge';
import type { MyZoneInterventionItem } from '../../hooks/useMyZoneInterventions';
import type { EncargadoZonaSession } from '../../services/qrApi';
import type { QrThemeMode } from '../../hooks/useQrTheme';

export type FieldTab = 'scanner' | 'pendientes' | 'boxes' | 'terminados';

interface QrMobileShellProps {
  activeTab: FieldTab;
  title: string;
  user: EncargadoZonaSession;
  theme: QrThemeMode;
  pendientesCount: number;
  boxesOcupados: number;
  totalBoxes: number;
  terminadosCount: number;
  myTaskItems?: MyZoneInterventionItem[];
  onSelectMyTask?: (item: MyZoneInterventionItem) => void;
  onSelectTab: (tab: FieldTab) => void;
  onToggleTheme: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}

const TAB_ITEMS: ReadonlyArray<{
  id: FieldTab;
  label: string;
  Icon: LucideIcon;
}> = [
  { id: 'scanner', label: 'Escáner', Icon: QrCode },
  { id: 'pendientes', label: 'Pendientes', Icon: Clock },
  { id: 'boxes', label: 'Boxes', Icon: LayoutGrid },
  { id: 'terminados', label: 'Terminados', Icon: CheckCircle2 },
];

export const QrMobileShell: React.FC<QrMobileShellProps> = ({
  activeTab,
  title,
  user,
  theme,
  pendientesCount,
  boxesOcupados,
  totalBoxes,
  terminadosCount,
  myTaskItems = [],
  onSelectMyTask,
  onSelectTab,
  onToggleTheme,
  onLogout,
  children,
}) => {
  const crashTapStateRef = useRef<{ count: number; startedAt: number }>({
    count: 0,
    startedAt: 0,
  });

  const handleDiagnosticLogoTap = () => {
    if (!isInsideAndroidBridge()) return;
    const now = Date.now();
    const state = crashTapStateRef.current;
    if (now - state.startedAt > 3000) {
      crashTapStateRef.current = { count: 1, startedAt: now };
      return;
    }
    const nextCount = state.count + 1;
    if (nextCount >= 7) {
      crashTapStateRef.current = { count: 0, startedAt: 0 };
      requestAndroidCrashlyticsTest();
    } else {
      crashTapStateRef.current = { count: nextCount, startedAt: state.startedAt };
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#F8FAFC] text-[#0F172A] dark:bg-[#070A0F] dark:text-[#F8FAFC] flex flex-col transition-colors duration-150">
      {/* Header compacto (56px + safe-area-inset-top, targets >= 44px, Light Default + Toggle Dark) */}
      <header className="sticky top-0 z-20 min-h-[3.5rem] pt-[env(safe-area-inset-top)] bg-white dark:bg-[#11161F] border-b border-slate-200 dark:border-slate-800 px-3 py-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            onClick={handleDiagnosticLogoTap}
            className="w-9 h-9 rounded-xl bg-slate-900 text-white dark:bg-emerald-500/15 dark:border dark:border-emerald-500/40 dark:text-emerald-400 flex items-center justify-center shrink-0"
          >
            <GerLogo className="w-7 h-7" />
          </div>

          <div className="min-w-0">
            <h1 className="text-[15px] font-semibold text-slate-900 dark:text-white truncate leading-tight">
              {title}
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-300 truncate leading-tight">
              {user.zone_name ? `${user.zone_name} · ` : ''}
              {user.nombre_usuario}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {onSelectMyTask && (
            <MisTareasDropdown
              items={myTaskItems}
              theme="auto"
              onSelectItem={onSelectMyTask}
            />
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? 'Activar modo oscuro' : 'Activar modo claro'}
            title={theme === 'light' ? 'Modo oscuro' : 'Modo claro'}
            className="w-11 h-11 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-slate-700 dark:text-slate-200 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            {theme === 'light' ? (
              <Moon className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
            ) : (
              <Sun className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
            )}
          </button>

          <button
            type="button"
            onClick={onLogout}
            aria-label="Cerrar sesión"
            className="h-11 px-3 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-slate-900 dark:text-slate-100 text-sm font-medium inline-flex items-center gap-1.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            <LogOut className="w-4 h-4" strokeWidth={2} aria-hidden="true" focusable="false" />
            <span className="hidden min-[420px]:inline">Salir</span>
          </button>
        </div>
      </header>

      {/* Área de contenido principal */}
      <main
        className={`flex-1 flex flex-col px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] max-w-md w-full mx-auto ${
          activeTab === 'scanner' ? 'pt-3 justify-center' : 'pt-4 justify-start'
        }`}
      >
        {children}
      </main>

      {/* Bottom Navigation Bar fija de 4 tabs (64px + safe-area · WCAG 2.2) */}
      <nav
        aria-label="Navegación principal de campo"
        className="fixed bottom-0 inset-x-0 z-30 bg-white dark:bg-[#11161F] border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)] shadow-[0_-2px_10px_rgba(15,23,42,0.05)] dark:shadow-none"
      >
        <div className="max-w-md mx-auto grid grid-cols-4 h-16 px-1.5 py-1.5 gap-1.5">
          {TAB_ITEMS.map(({ id, label, Icon }) => {
            const isActive = activeTab === id;
            const badgeText =
              id === 'pendientes' && pendientesCount > 0
                ? String(pendientesCount)
                : id === 'boxes' && totalBoxes > 0
                ? `${boxesOcupados}/${totalBoxes}`
                : id === 'terminados' && terminadosCount > 0
                ? String(terminadosCount)
                : null;

            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTab(id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative min-h-[48px] px-1 flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-inset ${
                  isActive
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800/70'
                }`}
              >
                <div className="relative flex items-center gap-1">
                  <Icon className="w-[18px] h-[18px]" strokeWidth={2} aria-hidden={true} />
                  {badgeText && (
                    <span
                      className={`px-1.5 py-[1px] rounded-full text-[10px] font-numeric font-bold leading-tight ${
                        isActive
                          ? 'bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-950'
                          : 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
                      }`}
                    >
                      {badgeText}
                    </span>
                  )}
                </div>
                <span className="leading-none truncate max-w-full">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
