import React, { useEffect, useState } from 'react';

const MODAL_EXIT_MS = 155;

export interface AnimatedModalShellProps {
  open: boolean;
  onClose: () => void;
  closeDisabled?: boolean;
  backdropClassName?: string;
  panelClassName?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  children: React.ReactNode;
}

/**
 * Contenedor modal reutilizable con entrada suave con bounce-back (`fxModalPanelIn`)
 * y salida limpia sin rebote (`fxModalPanelOut`), manteniendo el contenido montado
 * durante los 155ms de cierre para eliminar cortes secos.
 */
export const AnimatedModalShell: React.FC<AnimatedModalShellProps> = ({
  open,
  onClose,
  closeDisabled = false,
  backdropClassName = 'z-50 bg-zinc-950/45 backdrop-blur-[2px]',
  panelClassName = '',
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  children,
}) => {
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);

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
    }, MODAL_EXIT_MS);

    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  if (!rendered) return null;

  return (
    <div
      className={`fixed inset-0 flex items-center justify-center p-4 ${backdropClassName} ${
        closing ? 'animate-modal-backdrop-out pointer-events-none' : 'animate-modal-backdrop-in'
      }`}
      onClick={() => {
        if (!closeDisabled && !closing) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        onClick={(e) => e.stopPropagation()}
        className={`${panelClassName} ${
          closing ? 'animate-modal-panel-out' : 'animate-modal-panel-in'
        }`}
      >
        {children}
      </div>
    </div>
  );
};
