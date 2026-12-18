import React, { useEffect, useState } from 'react';
import { LogOut } from 'lucide-react';

export interface CoordinacionZoneDropOverlayProps {
  open: boolean;
  zones: Array<{ id: string; zone_name: string }>;
  currentZoneId: string;
  onDropZone: (zoneId: string, e: React.DragEvent | React.MouseEvent) => void;
  onDropTerminados: (e: React.DragEvent | React.MouseEvent) => void;
  onCancel: () => void;
}

const TERMINADOS_KEY = '__TERMINADOS__';

export const CoordinacionZoneDropOverlay: React.FC<CoordinacionZoneDropOverlayProps> = ({
  open,
  zones,
  currentZoneId,
  onDropZone,
  onDropTerminados,
  onCancel,
}) => {
  const [highlightedTarget, setHighlightedTarget] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setHighlightedTarget(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHighlightedTarget(null);
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const destinationZones = zones.filter((z) => z.id !== currentZoneId);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Asignar unidad a zona o terminados"
      onDragOver={handleDragOver}
      onClick={onCancel}
      className="fixed inset-0 z-[90] bg-slate-900/45 flex flex-col items-center justify-center p-4 md:p-6 select-none overflow-y-auto animate-overlay-pop"
    >
      <div
        onDragOver={handleDragOver}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 my-auto"
      >
        {destinationZones.map((zone) => {
          const isHighlighted = highlightedTarget === zone.id;
          return (
            <div
              key={zone.id}
              data-drop-zone-tile={zone.id}
              onDragOver={handleDragOver}
              onDragEnter={() => setHighlightedTarget(zone.id)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setHighlightedTarget((prev) => (prev === zone.id ? null : prev));
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setHighlightedTarget(null);
                onDropZone(zone.id, e);
              }}
              onClick={(e) => {
                e.stopPropagation();
                setHighlightedTarget(null);
                onDropZone(zone.id, e);
              }}
              className={`min-h-[96px] md:min-h-[108px] px-3 py-4 rounded-xl border-2 border-dashed flex items-center justify-center text-center cursor-pointer transition-[background-color,border-color,color,box-shadow,transform] duration-150 ${
                isHighlighted
                  ? 'bg-emerald-50 border-[#047857] text-[#065F46] ring-2 ring-[#047857] scale-[1.01] shadow-md'
                  : 'bg-white border-slate-500 text-[#0F172A] shadow-xs'
              }`}
            >
              <span className="pointer-events-none font-mono font-extrabold text-base md:text-lg uppercase tracking-wide truncate">
                {zone.zone_name}
              </span>
            </div>
          );
        })}

        <div
          data-drop-terminados-tile="true"
          onDragOver={handleDragOver}
          onDragEnter={() => setHighlightedTarget(TERMINADOS_KEY)}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setHighlightedTarget((prev) => (prev === TERMINADOS_KEY ? null : prev));
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setHighlightedTarget(null);
            onDropTerminados(e);
          }}
          onClick={(e) => {
            e.stopPropagation();
            setHighlightedTarget(null);
            onDropTerminados(e);
          }}
          className={`min-h-[96px] md:min-h-[108px] px-3 py-4 rounded-xl border-2 border-dashed flex items-center justify-center gap-2 text-center cursor-pointer transition-[background-color,border-color,color,box-shadow,transform] duration-150 ${
            highlightedTarget === TERMINADOS_KEY
              ? 'bg-red-50 border-[#DC2626] text-[#991B1B] ring-2 ring-[#DC2626] scale-[1.01] shadow-md'
              : 'bg-white border-slate-500 text-[#0F172A] shadow-xs'
          }`}
        >
          <LogOut
            size={18}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className="pointer-events-none shrink-0"
          />
          <span className="pointer-events-none font-mono font-extrabold text-base md:text-lg uppercase tracking-wide truncate">
            TERMINADOS
          </span>
        </div>
      </div>

      <div className="mt-5 shrink-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setHighlightedTarget(null);
            onCancel();
          }}
          className="h-10 px-4 rounded-lg border border-slate-500 bg-white hover:bg-slate-100 active:scale-[0.98] text-sm font-semibold text-[#0F172A] transition-[background-color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
        >
          Cancelar
        </button>
      </div>
    </div>
  );
};
