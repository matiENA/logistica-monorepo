import React, { useEffect, useId, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { UnitLicensePlate } from './UnitLicensePlate';
import type { MyTaskStage, MyZoneInterventionItem } from '../../hooks/useMyZoneInterventions';

interface MisTareasDropdownProps {
  items: MyZoneInterventionItem[];
  theme: 'dark' | 'auto';
  triggerVariant?: 'text' | 'icon';
  onSelectItem: (item: MyZoneInterventionItem) => void;
}

function getStageBadgeClass(stage: MyTaskStage, theme: 'dark' | 'auto'): string {
  if (theme === 'dark') {
    switch (stage) {
      case 'INICIO':
        return 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300';
      case 'LLEGADA':
        return 'bg-blue-500/15 border-blue-500/40 text-blue-300';
      case 'HOLD':
        return 'bg-amber-500/15 border-amber-500/40 text-amber-200';
      case 'SALIDA':
        return 'bg-slate-700/50 border-slate-500/60 text-slate-200';
    }
  }

  switch (stage) {
    case 'INICIO':
      return 'bg-emerald-100 border-emerald-700/50 text-emerald-900 dark:bg-emerald-950/80 dark:border-emerald-700/70 dark:text-emerald-300';
    case 'LLEGADA':
      return 'bg-blue-100 border-blue-700/50 text-blue-900 dark:bg-blue-950/80 dark:border-blue-700/70 dark:text-blue-200';
    case 'HOLD':
      return 'bg-amber-100 border-amber-700/50 text-amber-900 dark:bg-amber-950/80 dark:border-amber-700/70 dark:text-amber-200';
    case 'SALIDA':
      return 'bg-slate-100 border-slate-500/70 text-slate-800 dark:bg-slate-800 dark:border-slate-500 dark:text-slate-200';
  }
}

export const MisTareasDropdown: React.FC<MisTareasDropdownProps> = ({
  items,
  theme,
  triggerVariant = 'text',
  onSelectItem,
}) => {
  const [open, setOpen] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [closing, setClosing] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const count = items.length;
  const isDark = theme === 'dark';

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      return;
    }
    if (!rendered) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setRendered(false);
      setClosing(false);
      return;
    }
    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 145);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const isIconTrigger = triggerVariant === 'icon';

  const triggerClass = isIconTrigger
    ? `w-11 h-11 rounded-xl border active:scale-[0.98] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform cursor-pointer shrink-0 ${
        open
          ? 'border-slate-600 dark:border-slate-400 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
          : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
      }`
    : isDark
    ? `h-8 px-3 rounded-md border text-[13px] font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer active:scale-[0.98] outline-none focus-visible:ring-2 focus-visible:ring-[#10B981] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B0F17] shrink-0 ${
        open
          ? 'border-[#10B981] bg-[#10B981]/20 text-white'
          : count > 0
          ? 'border-emerald-400/65 bg-emerald-500/[0.15] hover:bg-emerald-500/20 text-emerald-200'
          : 'border-slate-500 bg-transparent hover:bg-white/5 text-slate-100'
      }`
    : `h-11 px-3 rounded-xl border text-base font-semibold inline-flex items-center gap-2 transition-transform cursor-pointer active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] shrink-0 ${
        open
          ? 'border-emerald-700 bg-emerald-50 text-emerald-950 dark:border-emerald-400 dark:bg-emerald-500/20 dark:text-white'
          : count > 0
          ? 'border-emerald-700/75 bg-emerald-50 hover:bg-emerald-100/80 text-emerald-950 dark:border-emerald-400/60 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 dark:text-emerald-200'
          : 'border-slate-500 dark:border-slate-500 bg-white dark:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100'
      }`;

  const countPillClass = isDark
    ? count > 0
      ? 'px-1.5 py-[1px] rounded-full bg-[#047857] text-white font-numeric tabular-nums text-[11px] font-bold leading-tight'
      : 'px-1.5 py-[1px] rounded-full bg-slate-800 text-slate-200 font-numeric tabular-nums text-[11px] font-bold leading-tight'
    : count > 0
    ? 'px-1.5 py-[1px] rounded-full bg-[#047857] text-white font-numeric tabular-nums text-xs font-bold leading-tight'
    : 'px-1.5 py-[1px] rounded-full bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200 font-numeric tabular-nums text-xs font-bold leading-tight';

  const panelClass = isDark
    ? 'absolute right-0 top-[calc(100%+8px)] z-50 w-[348px] max-w-[calc(100vw-24px)] rounded-xl bg-[#0E131E] border border-slate-600 shadow-2xl overflow-hidden'
    : 'fixed left-3 right-3 top-[calc(3.75rem+env(safe-area-inset-top))] z-50 sm:absolute sm:left-auto sm:right-0 sm:top-[calc(100%+8px)] sm:w-[340px] sm:max-w-[calc(100vw-24px)] rounded-2xl bg-white dark:bg-[#11161F] border border-slate-400 dark:border-slate-600 shadow-xl overflow-hidden';

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={isIconTrigger ? (count > 0 ? `Mis tareas (${count} pendientes)` : 'Mis tareas') : undefined}
        title={isIconTrigger ? 'Mis tareas' : undefined}
        onClick={() => setOpen((prev) => !prev)}
        className={triggerClass}
      >
        {isIconTrigger ? (
          <span className="relative inline-flex items-center justify-center">
            <Bell
              className="w-5 h-5"
              strokeWidth={2}
              fill="none"
              aria-hidden="true"
              focusable="false"
            />
            {count > 0 && (
              <span
                key={`mis-tareas-count-${count}`}
                className={`animate-counter-bump absolute -top-1.5 -right-2 min-w-[18px] h-[18px] px-1 rounded-full bg-[#047857] text-white font-numeric tabular-nums text-[11px] font-bold leading-none flex items-center justify-center ring-2 ${
                  open ? 'ring-slate-100 dark:ring-slate-800' : 'ring-white dark:ring-[#11161F]'
                }`}
              >
                {count > 99 ? '99+' : count}
              </span>
            )}
          </span>
        ) : (
          <>
            <span>Mis tareas</span>
            <span key={`mis-tareas-count-${count}`} className={`animate-counter-bump ${countPillClass}`}>
              {count}
            </span>
          </>
        )}
      </button>

      {rendered && (
        <div
          id={menuId}
          role="menu"
          aria-label="Mis tareas pendientes"
          className={`${panelClass} origin-top-right ${
            closing ? 'animate-popover-out pointer-events-none' : 'animate-popover-in'
          }`}
        >
          <div
            className={`px-3.5 py-2.5 flex items-center justify-between gap-2 ${
              isDark
                ? 'border-b border-[#1E2530] bg-[#0B0F17]/90'
                : 'border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/60'
            }`}
          >
            <span
              className={`text-xs font-bold uppercase tracking-wider ${
                isDark ? 'text-white' : 'text-slate-900 dark:text-white'
              }`}
            >
              Mis tareas
            </span>
            <span
              className={`font-numeric tabular-nums text-xs font-bold ${
                isDark ? 'text-emerald-300' : 'text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {count}
            </span>
          </div>

          {count === 0 ? (
            <div
              className={`px-4 py-6 text-center text-xs ${
                isDark ? 'text-zinc-400' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Sin tareas pendientes en esta zona.
            </div>
          ) : (
            <ul
              className={`max-h-[380px] overflow-y-auto p-2 space-y-2 ${
                isDark ? 'no-scrollbar' : ''
              }`}
            >
              {items.map((item) => {
                const hasTractor = Boolean(item.tractorPlate);
                const hasSemi = Boolean(item.semiPlate);
                const plateSize = isDark ? 'xs' : 'sm';

                return (
                  <li key={`${item.stage}-${item.id}`} role="none">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpen(false);
                        onSelectItem(item);
                      }}
                      className={`w-full text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 ${
                        isDark
                          ? 'min-h-[48px] px-2.5 py-2 rounded-lg bg-[#111827]/80 hover:bg-[#172033] border border-[#1E2530] hover:border-emerald-500/45 focus-visible:ring-[#10B981]'
                          : 'min-h-[56px] px-3 py-2.5 rounded-xl bg-slate-50/80 dark:bg-[#0D131F] hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 hover:border-emerald-500/60 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400'
                      }`}
                    >
                      <div className="flex flex-wrap items-end gap-1.5 min-w-0">
                        {hasTractor && (
                          <UnitLicensePlate
                            plate={item.tractorPlate}
                            label="Tractor"
                            size={plateSize}
                            numberValue={item.tractorN}
                          />
                        )}
                        {hasSemi && (
                          <UnitLicensePlate
                            plate={item.semiPlate}
                            label="Semi"
                            size={plateSize}
                            numberValue={item.semiN}
                          />
                        )}
                        {!hasTractor && !hasSemi && (
                          <span
                            className={`font-numeric font-bold text-xs ${
                              isDark ? 'text-white' : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            UTE {item.nUte || 'S/N'}
                          </span>
                        )}
                      </div>

                      <span
                        className={`shrink-0 px-2 py-1 rounded-md border font-mono text-[11px] font-bold uppercase tracking-wide whitespace-nowrap ${getStageBadgeClass(
                          item.stage,
                          theme
                        )}`}
                      >
                        {item.locationLabel}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
