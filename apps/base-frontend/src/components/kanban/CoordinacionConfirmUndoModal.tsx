import React, { useEffect, useRef } from 'react';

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

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-zinc-950/35 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="coord-undo-confirm-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[360px] bg-white border border-[#CBD5E1] rounded-xl p-5 shadow-lg text-[#0F172A]"
      >
        <h2
          id="coord-undo-confirm-title"
          className="text-base font-semibold text-[#0F172A] leading-snug"
        >
          ¿Confirmás eliminar esta card?
        </h2>

        <div className="mt-5 flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            className="h-11 sm:h-10 px-4 rounded-lg border border-[#CBD5E1] bg-transparent hover:bg-zinc-100 active:scale-[0.98] text-[#0F172A] text-base sm:text-sm font-semibold inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-11 sm:h-10 px-4 rounded-lg border border-transparent bg-[#DC2626] hover:bg-[#B91C1C] active:scale-[0.98] text-white text-base sm:text-sm font-semibold inline-flex items-center justify-center shadow-xs transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626] focus-visible:ring-offset-2"
          >
            Aceptar
          </button>
        </div>
      </div>
    </div>
  );
};
