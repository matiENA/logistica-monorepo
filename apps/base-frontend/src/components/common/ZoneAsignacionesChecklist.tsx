import React from 'react';
import { Check, Loader2, ShieldCheck } from 'lucide-react';
import type { ZoneAsignacionItem } from '../../types/planeacion';

interface ZoneAsignacionesChecklistProps {
  asignaciones: ZoneAsignacionItem[];
  currentUserId?: string | null;
  interactive?: boolean;
  isZoneActive?: boolean;
  busyProcesoId?: string | null;
  theme?: 'dark' | 'light' | 'auto';
  compact?: boolean;
  showHeader?: boolean;
  onCompleteOwn?: (procesoId: string) => void;
}

export const ZoneAsignacionesChecklist: React.FC<ZoneAsignacionesChecklistProps> = ({
  asignaciones,
  currentUserId = null,
  interactive = false,
  isZoneActive: _isZoneActive = false,
  busyProcesoId = null,
  theme = 'dark',
  compact = false,
  showHeader = false,
  onCompleteOwn,
}) => {
  const validAsignaciones = (asignaciones || []).filter((a) => Boolean(a.encargado_id));
  if (validAsignaciones.length === 0) return null;

  const openItems = validAsignaciones.filter((a) => a.estado !== 'TERMINADO' && !a.termino_at);
  const openCount = openItems.length;
  const doneCount = validAsignaciones.length - openCount;
  const isMobileTheme = theme === 'auto';

  const containerCls =
    theme === 'light'
      ? 'rounded-lg border border-slate-400 bg-slate-50 px-2.5 py-2 space-y-1.5'
      : isMobileTheme
      ? 'rounded-xl border border-slate-400 dark:border-slate-600 bg-slate-50 dark:bg-slate-900/75 px-3 py-2.5 space-y-2'
      : 'rounded-lg border border-slate-600 bg-[#0B111E] px-2.5 py-2 space-y-1.5';

  const headerTextCls =
    theme === 'light'
      ? 'text-[11px] font-semibold uppercase tracking-wide text-slate-700'
      : isMobileTheme
      ? 'text-[11px] font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300'
      : 'text-[11px] font-semibold uppercase tracking-wide text-slate-300';

  const stopBubble = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      className={containerCls}
      onClick={stopBubble}
      onPointerDown={stopBubble}
      onMouseDown={stopBubble}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {showHeader && (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className={headerTextCls}>Asignaciones zona</span>
          <span
            key={`check-count-${doneCount}-${validAsignaciones.length}`}
            className={`animate-counter-bump font-numeric tabular-nums text-[11px] font-bold ${
              openCount === 0
                ? theme === 'light'
                  ? 'text-emerald-700'
                  : isMobileTheme
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-emerald-300'
                : theme === 'light'
                ? 'text-slate-700'
                : isMobileTheme
                ? 'text-slate-700 dark:text-slate-200'
                : 'text-slate-200'
            }`}
          >
            {doneCount}/{validAsignaciones.length}
          </span>
        </div>
      )}

      <ul className={isMobileTheme ? 'space-y-2' : compact ? 'space-y-1.5' : 'space-y-2'}>
        {validAsignaciones.map((item) => {
          const isDone = item.estado === 'TERMINADO' || Boolean(item.termino_at);
          const itemId = item.intervencion_id || item.proceso_id;
          const isOwn = Boolean(currentUserId && item.encargado_id === currentUserId);
          const isBusy = busyProcesoId === itemId;
          const canCheckOwn = Boolean(interactive && isOwn && !isDone && onCompleteOwn);

          // Fila propia accionable: toda la fila es botón WCAG 2.2 (32px desktop btn-sm / 44px mobile)
          if (canCheckOwn) {
            return (
              <li key={itemId}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={false}
                  draggable={false}
                  disabled={isBusy}
                  aria-label={`Marcar tarea de ${item.encargado_nombre || 'Encargado'} como hecha`}
                  title="Clic para marcar tu tarea como hecha"
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isBusy && onCompleteOwn) {
                      onCompleteOwn(itemId);
                    }
                  }}
                  className={`w-full flex items-center justify-between gap-2 rounded-lg border transition-[background-color,border-color,transform] duration-200 ease-[cubic-bezier(0.22,1.28,0.36,1)] active:scale-[0.98] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 ${
                    isMobileTheme
                      ? 'min-h-[44px] px-3 py-2 text-base font-semibold bg-white dark:bg-slate-800/90 border-emerald-700 dark:border-emerald-400/80 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-slate-900 dark:text-white focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900'
                      : theme === 'light'
                      ? 'min-h-[32px] px-2.5 py-1 text-xs font-semibold bg-white border-emerald-700 hover:bg-emerald-50 text-slate-900 focus-visible:ring-offset-white'
                      : 'min-h-[32px] px-2.5 py-1 text-xs font-semibold bg-[#111827] border-emerald-400/80 hover:bg-emerald-500/15 text-slate-100 focus-visible:ring-offset-[#0B111E]'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      aria-hidden="true"
                      className={`shrink-0 inline-flex items-center justify-center rounded border-2 ${
                        isMobileTheme ? 'w-[22px] h-[22px]' : 'w-[18px] h-[18px]'
                      } ${
                        isMobileTheme
                          ? 'border-emerald-700 dark:border-emerald-400 bg-white dark:bg-slate-900'
                          : theme === 'light'
                          ? 'border-emerald-700 bg-white'
                          : 'border-emerald-400 bg-[#0B111E]'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2
                          size={14}
                          strokeWidth={2}
                          aria-hidden="true"
                          focusable="false"
                          className="animate-spin text-emerald-700 dark:text-emerald-300"
                        />
                      ) : null}
                    </span>
                    <span className="truncate">{item.encargado_nombre || 'Mi tarea'}</span>
                  </span>

                  <span
                    className={`shrink-0 text-[11px] font-mono font-bold uppercase tracking-wide px-2 py-0.5 rounded ${
                      isMobileTheme
                        ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200'
                        : theme === 'light'
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-emerald-500/20 text-emerald-200'
                    }`}
                  >
                    {isBusy ? 'Guardando' : 'Marcar'}
                  </span>
                </button>
              </li>
            );
          }

          const rowToneCls = isDone
            ? theme === 'light'
              ? 'text-slate-600'
              : isMobileTheme
              ? 'text-slate-600 dark:text-slate-300'
              : 'text-slate-400'
            : item.es_titular_box
            ? theme === 'light'
              ? 'text-slate-900 font-semibold'
              : isMobileTheme
              ? 'text-slate-900 dark:text-white font-semibold'
              : 'text-slate-100 font-semibold'
            : theme === 'light'
            ? 'text-slate-800'
            : isMobileTheme
            ? 'text-slate-800 dark:text-slate-200'
            : 'text-slate-200';

          return (
            <li
              key={itemId}
              className={`flex items-center justify-between gap-2 px-1.5 py-1 rounded-md ${
                isMobileTheme ? 'text-[13px] min-h-[34px]' : 'text-xs min-h-[26px]'
              } leading-tight ${rowToneCls}`}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span
                  aria-hidden="true"
                  className={`shrink-0 inline-flex items-center justify-center rounded transition-colors ${
                    isMobileTheme ? 'w-5 h-5' : 'w-4 h-4'
                  } ${
                    isDone
                      ? 'animate-check-pop bg-[#047857] text-white'
                      : interactive
                      ? isMobileTheme
                        ? 'border border-slate-500 dark:border-slate-500 bg-slate-100 dark:bg-slate-800/70'
                        : theme === 'light'
                        ? 'border border-slate-500 bg-white'
                        : 'border border-slate-500 bg-[#0D131F]'
                      : item.es_titular_box
                      ? theme === 'light'
                        ? 'bg-sky-100 text-[#075985] rounded-full'
                        : isMobileTheme
                        ? 'bg-sky-100 text-[#075985] dark:bg-sky-500/20 dark:text-sky-300 rounded-full'
                        : 'bg-sky-500/20 text-sky-300 rounded-full'
                      : theme === 'light'
                      ? 'bg-amber-100 text-[#78350F] rounded-full'
                      : isMobileTheme
                      ? 'bg-amber-100 text-[#78350F] dark:bg-amber-500/20 dark:text-amber-300 rounded-full'
                      : 'bg-amber-500/20 text-amber-300 rounded-full'
                  }`}
                >
                  {isDone ? (
                    <Check size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                  ) : !interactive && item.es_titular_box ? (
                    <ShieldCheck size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
                  ) : !interactive ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  ) : null}
                </span>

                <span className={`truncate ${isDone ? 'line-through opacity-80' : ''}`}>
                  {item.encargado_nombre || 'Sin encargado'}
                </span>
              </div>

              <span className="shrink-0 text-[11px] font-mono font-semibold uppercase tracking-wide">
                {isDone ? (
                  <span
                    className={
                      theme === 'light'
                        ? 'text-emerald-700'
                        : isMobileTheme
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-emerald-300'
                    }
                  >
                    Listo
                  </span>
                ) : item.es_titular_box ? (
                  <span
                    className={
                      theme === 'light'
                        ? 'text-sky-700'
                        : isMobileTheme
                        ? 'text-sky-700 dark:text-sky-300'
                        : 'text-sky-300'
                    }
                  >
                    En box
                  </span>
                ) : (
                  <span
                    className={
                      theme === 'light'
                        ? 'text-amber-700'
                        : isMobileTheme
                        ? 'text-amber-800 dark:text-amber-300'
                        : 'text-amber-300'
                    }
                  >
                    Pend.
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
