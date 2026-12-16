import React, { useEffect, useRef } from 'react';
import { AnimatedModalShell } from '../common/AnimatedModalShell';

export interface CoordinacionConfirmUndoModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Ventana minimalista de confirmación para eliminar/deshacer una card en /c.
 * Cumple /ui-design-system: Desktop btn-md 40px / Mobile 44px, box-model parity y WCAG 2.2.
 */
export const CoordinacionConfirmUndoModal: React.FC<CoordinacionConfirmUndoModalProps> = ({
  open,
  onCancel,
  onConfirm,
}) => {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      cancelBtnRef.current?.focus();
    });
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onCancel]);

  return (
    <AnimatedModalShell
      open={open}
      onClose={onCancel}
      backdropClassName="z-[70] bg-slate-950/40 backdrop-blur-[2px]"
      panelClassName="w-full max-w-[360px] bg-white border border-slate-400 rounded-xl p-5 shadow-xl text-[#0F172A]"
      ariaLabelledBy="coord-undo-confirm-title"
    >
        <h2
          id="coord-undo-confirm-title"
          className="text-base font-semibold text-[#0F172A] leading-snug"
        >
          ¿Querés quitar esta unidad de la zona?
        </h2>

        <div className="mt-5 flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            className="h-11 sm:h-10 px-4 rounded-lg border border-slate-500 bg-transparent hover:bg-slate-100 active:scale-[0.98] text-[#0F172A] text-base sm:text-sm font-semibold inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-11 sm:h-10 px-4 rounded-lg border border-transparent bg-[#DC2626] hover:bg-[#B91C1C] active:scale-[0.98] text-white text-base sm:text-sm font-semibold inline-flex items-center justify-center shadow-xs transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626] focus-visible:ring-offset-2"
          >
            Quitar
          </button>
        </div>
      </AnimatedModalShell>
  );
};
