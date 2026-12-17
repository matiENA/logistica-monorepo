import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  QrCode,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { GerLogo } from '../common/GerLogo';
import { MisTareasDropdown } from '../common/MisTareasDropdown';
import type { MyZoneInterventionItem } from '../../hooks/useMyZoneInterventions';
import type { EncargadoZonaSession } from '../../services/qrApi';
import type { QrThemeMode } from '../../hooks/useQrTheme';

export type FieldTab = 'scanner' | 'pendientes' | 'boxes' | 'terminados';

interface QrMobileShellProps {
  activeTab: FieldTab;
  user: EncargadoZonaSession;
  theme: QrThemeMode;
  pendientesCount: number;
  boxesOcupados: number;
  totalBoxes: number;
  terminadosCount: number;
  myTaskItems?: MyZoneInterventionItem[];
  onSelectMyTask?: (item: MyZoneInterventionItem) => void;
  onSelectTab: (tab: FieldTab) => void;
  onSelectTheme: (next: QrThemeMode) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]';

export const QrMobileShell: React.FC<QrMobileShellProps> = ({
  activeTab,
  user,
  theme,
  pendientesCount,
  boxesOcupados,
  totalBoxes,
  terminadosCount,
  myTaskItems = [],
  onSelectMyTask,
  onSelectTab,
  onSelectTheme,
  onLogout,
  children,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <div className="min-h-[100dvh] bg-[#F8FAFC] text-[#0F172A] dark:bg-[#070A0F] dark:text-[#F8FAFC] flex flex-col transition-colors duration-150">
      {/* Header limpio (56px + safe-area · sin h1 redundante · menú ≡ con claro/oscuro/salir) */}
      <header className="sticky top-0 z-20 min-h-[3.5rem] pt-[env(safe-area-inset-top)] bg-white dark:bg-[#11161F] border-b border-slate-200 dark:border-slate-800 px-3 py-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-slate-900 text-white dark:bg-emerald-500/15 dark:border dark:border-emerald-500/40 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <GerLogo className="w-7 h-7" />
          </div>

          <div className="min-w-0 leading-tight">
            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              {user.nombre_usuario}
            </p>
            {user.zone_name && (
              <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                {user.zone_name}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onSelectMyTask && (
            <MisTareasDropdown
              items={myTaskItems}
              theme="auto"
              triggerVariant="icon"
              onSelectItem={onSelectMyTask}
            />
          )}

          <div ref={menuWrapRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="Menú"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className={`relative w-11 h-11 rounded-xl border active:scale-[0.98] flex items-center justify-center transition-transform ${FOCUS_RING} ${
                activeTab === 'terminados'
                  ? 'bg-slate-900 border-slate-900 text-white dark:bg-emerald-500/20 dark:border-emerald-400 dark:text-emerald-300'
                  : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100'
              }`}
            >
              <Menu className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
              {terminadosCount > 0 && activeTab !== 'terminados' && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#047857] dark:bg-emerald-400"
                />
              )}
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label="Menú de vistas, apariencia y cuenta"
                className="absolute right-0 mt-2 w-56 rounded-2xl bg-white dark:bg-[#11161F] border border-slate-300 dark:border-slate-700 shadow-xl p-1.5 space-y-1 z-40"
              >
                <button
                  type="button"
                  role="menuitem"
                  aria-current={activeTab === 'terminados' ? 'page' : undefined}
                  onClick={() => {
                    onSelectTab('terminados');
                    setMenuOpen(false);
                  }}
                  className={`w-full min-h-[44px] px-3 rounded-xl text-sm font-semibold flex items-center justify-between gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 ${
                    activeTab === 'terminados'
                      ? 'bg-emerald-50 text-[#065F46] border border-[#047857]/40 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-400/50'
                      : 'text-slate-900 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <CheckCircle2
                      className="w-4 h-4 shrink-0 text-[#047857] dark:text-emerald-400"
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                    />
                    <span className="truncate">Terminados</span>
                  </span>
                  {terminadosCount > 0 && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-numeric font-bold leading-none shrink-0 ${
                        activeTab === 'terminados'
                          ? 'bg-[#047857] text-white dark:bg-emerald-400 dark:text-slate-950'
                          : 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
                      }`}
                    >
                      {terminadosCount}
                    </span>
                  )}
                </button>

                <div role="separator" className="my-1 border-t border-slate-200 dark:border-slate-800" />

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={theme === 'light'}
                  onClick={() => {
                    onSelectTheme('light');
                    setMenuOpen(false);
                  }}
                  className={`w-full min-h-[44px] px-3 rounded-xl text-sm font-semibold flex items-center justify-between gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 ${
                    theme === 'light'
                      ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Sun className="w-4 h-4 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                    <span>Claro</span>
                  </span>
                  {theme === 'light' && (
                    <Check className="w-4 h-4 text-[#047857] dark:text-emerald-400 shrink-0" strokeWidth={2.25} aria-hidden="true" focusable="false" />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={theme === 'dark'}
                  onClick={() => {
                    onSelectTheme('dark');
                    setMenuOpen(false);
                  }}
                  className={`w-full min-h-[44px] px-3 rounded-xl text-sm font-semibold flex items-center justify-between gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 ${
                    theme === 'dark'
                      ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Moon className="w-4 h-4 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                    <span>Oscuro</span>
                  </span>
                  {theme === 'dark' && (
                    <Check className="w-4 h-4 text-[#047857] dark:text-emerald-400 shrink-0" strokeWidth={2.25} aria-hidden="true" focusable="false" />
                  )}
                </button>

                <div role="separator" className="my-1 border-t border-slate-200 dark:border-slate-800" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onLogout();
                  }}
                  className="w-full min-h-[44px] px-3 rounded-xl text-sm font-semibold text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center gap-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                >
                  <LogOut className="w-4 h-4 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Salir</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Área de contenido principal (con despeje inferior para QR elevado) */}
      <main
        className={`flex-1 flex flex-col px-4 pb-[calc(6.25rem+env(safe-area-inset-bottom))] max-w-md w-full mx-auto ${
          activeTab === 'scanner' ? 'pt-3 justify-center' : 'pt-4 justify-start'
        }`}
      >
        {children}
      </main>

      {/* Bottom Navigation Bar de 3 columnas estilo app bancaria: Pendientes | QR elevado | Boxes */}
      <nav
        aria-label="Navegación principal de campo"
        className="fixed bottom-0 inset-x-0 z-30 overflow-visible bg-white dark:bg-[#11161F] border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)] shadow-[0_-2px_12px_rgba(15,23,42,0.06)] dark:shadow-[0_-2px_14px_rgba(0,0,0,0.45)]"
      >
        <div className="max-w-md mx-auto grid grid-cols-3 items-center h-16 px-3 gap-2">
          {([
            {
              id: 'pendientes' as const,
              label: 'Pendientes',
              Icon: Clock,
              badge: pendientesCount > 0 ? String(pendientesCount) : null,
            },
          ] as ReadonlyArray<{ id: FieldTab; label: string; Icon: LucideIcon; badge: string | null }>).map(
            ({ id, label, Icon, badge }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectTab(id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative min-h-[48px] px-2 flex flex-col items-center justify-center gap-0.5 rounded-xl text-xs font-semibold transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-inset ${
                    isActive
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="relative flex items-center gap-1">
                    <Icon className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                    {badge && (
                      <span
                        className={`px-1.5 py-[1px] rounded-full text-[11px] font-numeric font-bold leading-tight ${
                          isActive
                            ? 'bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-950'
                            : 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
                        }`}
                      >
                        {badge}
                      </span>
                    )}
                  </div>
                  <span className="leading-none truncate max-w-full">{label}</span>
                </button>
              );
            }
          )}

          {/* Botón central QR elevado estilo app bancaria (squircle 56x56 + acento esmeralda + recorte) */}
          <div className="flex flex-col items-center justify-end h-full pb-1.5">
            <button
              type="button"
              onClick={() => onSelectTab('scanner')}
              aria-label="Escáner QR"
              aria-current={activeTab === 'scanner' ? 'page' : undefined}
              className={`w-14 h-14 -mt-6 rounded-2xl ring-4 ring-white dark:ring-[#11161F] border flex items-center justify-center transition-all active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] ${
                activeTab === 'scanner'
                  ? 'bg-[#047857] hover:bg-[#065F46] dark:bg-[#059669] dark:hover:bg-[#047857] border-emerald-300/50 text-white shadow-[0_8px_20px_-4px_rgba(4,120,87,0.58)]'
                  : 'bg-[#047857]/95 hover:bg-[#047857] dark:bg-[#047857] dark:hover:bg-[#059669] border-emerald-400/30 text-white shadow-[0_6px_16px_-4px_rgba(4,120,87,0.42)]'
              }`}
            >
              <QrCode className="w-6 h-6" strokeWidth={2.2} aria-hidden="true" focusable="false" />
            </button>
            <span
              className={`mt-1 text-[11.5px] leading-none font-bold ${
                activeTab === 'scanner'
                  ? 'text-[#047857] dark:text-emerald-400'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              QR
            </span>
          </div>

          {([
            {
              id: 'boxes' as const,
              label: 'Boxes',
              Icon: LayoutGrid,
              badge: totalBoxes > 0 ? `${boxesOcupados}/${totalBoxes}` : null,
            },
          ] as ReadonlyArray<{ id: FieldTab; label: string; Icon: LucideIcon; badge: string | null }>).map(
            ({ id, label, Icon, badge }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectTab(id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative min-h-[48px] px-2 flex flex-col items-center justify-center gap-0.5 rounded-xl text-xs font-semibold transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-inset ${
                    isActive
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="relative flex items-center gap-1">
                    <Icon className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                    {badge && (
                      <span
                        className={`px-1.5 py-[1px] rounded-full text-[11px] font-numeric font-bold leading-tight ${
                          isActive
                            ? 'bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-950'
                            : 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
                        }`}
                      >
                        {badge}
                      </span>
                    )}
                  </div>
                  <span className="leading-none truncate max-w-full">{label}</span>
                </button>
              );
            }
          )}
        </div>
      </nav>
    </div>
  );
};
