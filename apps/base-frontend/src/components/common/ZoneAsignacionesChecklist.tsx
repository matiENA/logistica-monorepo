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
  onCompleteOwn?: (procesoId: string) => void;
}

export const ZoneAsignacionesChecklist: React.FC<ZoneAsignacionesChecklistProps> = ({
  asignaciones,
  currentUserId = null,
  interactive = false,
  isZoneActive = false,
  busyProcesoId = null,
  theme = 'dark',
  compact = false,
  onCompleteOwn,
}) => {
  if (!asignaciones || asignaciones.length <= 1) return null;

  const openItems = asignaciones.filter((a) => a.estado !== 'TERMINADO');
  const openCount = openItems.length;
  const doneCount = asignaciones.length - openCount;

  const containerCls =
    theme === 'light'
      ? 'rounded-lg border border-slate-200 bg-slate-50/90 px-2 py-1.5 space-y-1'
      : theme === 'auto'
      ? 'rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-900/50 px-2.5 py-2 space-y-1.5'
      : 'rounded-lg border border-white/10 bg-[#0A0F1A]/85 px-2 py-1.5 space-y-1';

  const headerTextCls =
    theme === 'light'
      ? 'text-[9.5px] font-semibold uppercase tracking-wider text-slate-600'
      : theme === 'auto'
      ? 'text-[10px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300'
      : 'text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400';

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
      <div className="flex items-center justify-between gap-2">
        <span className={headerTextCls}>Asignaciones zona</span>
        <span
          className={`font-numeric tabular-nums text-[10px] font-bold ${
            openCount === 0
              ? theme === 'auto'
                ? 'text-emerald-700 dark:text-emerald-300'
                : 'text-emerald-300'
              : theme === 'auto'
              ? 'text-slate-700 dark:text-slate-200'
              : 'text-zinc-300'
          }`}
        >
          {openCount === 0
            ? theme === 'light'
              ? <span className="text-emerald-700">{doneCount}/{asignaciones.length}</span>
              : theme === 'auto'
              ? <span className="text-emerald-700 dark:text-emerald-300">{doneCount}/{asignaciones.length}</span>
              : <span className="text-emerald-300">{doneCount}/{asignaciones.length}</span>
            : theme === 'light'
            ? <span className="text-slate-700">{doneCount}/{asignaciones.length}</span>
            : theme === 'auto'
            ? <span className="text-slate-700 dark:text-slate-200">{doneCount}/{asignaciones.length}</span>
            : <span className="text-zinc-300">{doneCount}/{asignaciones.length}</span>}
        </span>
      </div>

      <ul className={compact ? 'space-y-1' : 'space-y-1.5'}>
        {asignaciones.map((item) => {
          const isDone = item.estado === 'TERMINADO';
          const isOwn = Boolean(currentUserId && item.encargado_id === currentUserId);
          const isBusy = busyProcesoId === item.proceso_id;
          const isLastOpen = !isDone && openCount === 1;
          const canCheckOwn = Boolean(
            interactive && isZoneActive && isOwn && !isDone && openCount > 1 && onCompleteOwn
          );

          const rowBg = isDone
            ? theme === 'light'
              ? 'text-slate-500'
              : theme === 'auto'
              ? 'text-slate-500 dark:text-slate-400'
              : 'text-zinc-400'
            : item.es_titular_box
            ? theme === 'light'
              ? 'text-slate-900 font-semibold'
              : theme === 'auto'
              ? 'text-slate-900 dark:text-white font-semibold'
              : 'text-zinc-100 font-semibold'
            : theme === 'light'
            ? 'text-slate-700'
            : theme === 'auto'
            ? 'text-slate-700 dark:text-slate-200'
            : 'text-zinc-200';

          return (
            <li
              key={item.proceso_id}
              className={`flex items-center justify-between gap-2 text-[11px] leading-tight ${rowBg}`}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {interactive ? (
                  <button
                    type="button"
                    disabled={!canCheckOwn || isBusy}
                    aria-label={
                      isDone
                        ? `${item.encargado_nombre || 'Encargado'} terminado`
                        : canCheckOwn
                        ? `Marcar tarea de ${item.encargado_nombre || 'Encargado'} como terminada`
                        : isLastOpen && isOwn
                        ? 'Último pendiente: mover a Terminado'
                        : `Asignación de ${item.encargado_nombre || 'Encargado'}`
                    }
                    title={
                      isDone
                        ? 'Tarea terminada'
                        : canCheckOwn
                        ? item.es_titular_box
                          ? 'Marcar terminado y delegar box al siguiente encargado'
                          : 'Marcar mi tarea como terminada'
                        : isLastOpen && isOwn
                        ? 'Sos el último pendiente: arrastrá o deslizá a Terminado'
                        : !isZoneActive
                        ? 'Ingresá la unidad a la zona/box para tildar'
                        : isOwn
                        ? 'Pendiente'
                        : 'Solo el encargado asignado puede tildar'
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      if (canCheckOwn && onCompleteOwn) {
                        onCompleteOwn(item.proceso_id);
                      }
                    }}
                    className={`shrink-0 flex items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      theme === 'auto' ? 'w-6 h-6' : 'w-4 h-4'
                    } ${
                      isDone
                        ? 'bg-emerald-600 border-emerald-600 text-white cursor-default'
                        : canCheckOwn
                        ? theme === 'auto'
                          ? 'bg-white dark:bg-slate-800 border-slate-400 dark:border-emerald-400 hover:border-emerald-600 text-transparent cursor-pointer'
                          : 'bg-[#111827] border-emerald-400/80 hover:bg-emerald-500/20 text-transparent cursor-pointer'
                        : theme === 'auto'
                        ? 'bg-slate-100 dark:bg-slate-800/60 border-slate-300 dark:border-slate-700 text-transparent opacity-60 cursor-not-allowed'
                        : 'bg-[#0D131F] border-white/15 text-transparent opacity-55 cursor-not-allowed'
                    }`}
                  >
                    {isBusy ? (
                      <Loader2
                        className="w-3 h-3 animate-spin text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : isDone ? (
                      <Check className="w-3 h-3" strokeWidth={3} aria-hidden="true" />
                    ) : null}
                  </button>
                ) : (
                  <span
                    aria-hidden="true"
                    className={`w-3.5 h-3.5 shrink-0 rounded-full flex items-center justify-center ${
                      isDone
                        ? 'bg-emerald-500/20 text-emerald-400'
                        : item.es_titular_box
                        ? 'bg-sky-500/20 text-sky-400'
                        : 'bg-amber-500/20 text-amber-400'
                    }`}
                  >
                    {isDone ? (
                      <Check className="w-2.5 h-2.5" strokeWidth={2.5} />
                    ) : item.es_titular_box ? (
                      <ShieldCheck className="w-2.5 h-2.5" strokeWidth={2.2} />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-current" />
                    )}
                  </span>
                )}

                <span className={`truncate ${isDone ? 'line-through opacity-75' : ''}`}>
                  {item.encargado_nombre || 'Sin encargado'}
                </span>
              </div>

              <span className="shrink-0 text-[9.5px] font-mono uppercase tracking-wide">
                {isDone ? (
                  <span className={theme === 'light' ? 'text-emerald-700' : theme === 'auto' ? 'text-emerald-700 dark:text-emerald-300' : 'text-emerald-300'}>
                    Listo
                  </span>
                ) : item.es_titular_box ? (
                  <span className={theme === 'light' ? 'text-sky-700' : theme === 'auto' ? 'text-sky-700 dark:text-sky-300' : 'text-sky-300'}>
                    En box
                  </span>
                ) : (
                  <span className={theme === 'light' ? 'text-amber-700' : theme === 'auto' ? 'text-amber-700 dark:text-amber-300' : 'text-amber-300'}>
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
