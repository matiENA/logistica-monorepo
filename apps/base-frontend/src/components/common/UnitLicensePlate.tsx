import React, { useEffect, useRef, useState } from 'react';

export function formatPlateDisplay(raw: string): string {
  const clean = (raw || '').replace(/[\s-]/g, '').toUpperCase();
  if (!clean) return '---';
  const mercosur = clean.match(/^([A-Z]{2})(\d{3})([A-Z]{2})$/);
  if (mercosur) {
    return `${mercosur[1]} ${mercosur[2]} ${mercosur[3]}`;
  }
  const nacional = clean.match(/^([A-Z]{3})(\d{3})$/);
  if (nacional) {
    return `${nacional[1]} ${nacional[2]}`;
  }
  return clean;
}

export function sanitizeCircuitoNumeroInput(raw: string): string {
  return String(raw || '').replace(/\D/g, '').slice(0, 5);
}

interface UnitLicensePlateProps {
  plate: string;
  label: 'Tractor' | 'Semi';
  /** Dato numérico de circuito (tractor_n / semi_n, máx. 5 dígitos) */
  numberValue?: string | null;
  /** Compatibilidad previa: alias de solo lectura si no se pasa numberValue */
  topBadge?: string | null;
  /** Mostrar la pestaña vacía con placeholder 00000 (ej. Estado 2 Hover / Estado 3 Fijada en Coordinación) */
  showEmptyBadge?: boolean;
  /** Habilita clic-para-editar / primer input en Coordinación (bloqueado en Taller) */
  editableNumber?: boolean;
  /** Callback al confirmar edición (Enter o blur) */
  onCommitNumber?: (nextValue: string | null) => Promise<void> | void;
  /** Notifica al contenedor padre mientras el input inline está activo (evita cierre del hover) */
  onEditStateChange?: (isEditing: boolean) => void;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

export const UnitLicensePlate: React.FC<UnitLicensePlateProps> = ({
  plate,
  label,
  numberValue,
  topBadge,
  showEmptyBadge = false,
  editableNumber = false,
  onCommitNumber,
  onEditStateChange,
  size = 'md',
  className = '',
}) => {
  const cleanNumber = sanitizeCircuitoNumeroInput(
    numberValue !== undefined ? numberValue ?? '' : topBadge ?? ''
  );
  const hasNumber = cleanNumber.length > 0;
  const canEdit = Boolean(editableNumber && onCommitNumber);

  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(cleanNumber);
  const [isSaving, setIsSaving] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const ignoreBlurCommitRef = useRef(false);
  const onEditStateChangeRef = useRef(onEditStateChange);
  onEditStateChangeRef.current = onEditStateChange;

  useEffect(() => {
    if (!isEditing) {
      setDraft(cleanNumber);
    }
  }, [cleanNumber, isEditing]);

  useEffect(() => {
    if (!isEditing) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [isEditing]);

  useEffect(() => {
    return () => {
      onEditStateChangeRef.current?.(false);
    };
  }, []);

  const hasPlate = Boolean(plate && plate.trim() !== '');
  const formattedPlate = hasPlate ? formatPlateDisplay(plate) : '---';

  const widthClass =
    size === 'xs' ? 'w-[88px]' : size === 'sm' ? 'w-[108px]' : 'w-[122px]';
  const textClass =
    size === 'xs'
      ? 'text-[11.5px] py-0.5'
      : size === 'sm'
      ? 'text-[12.5px] py-0.5'
      : 'text-[13.5px] py-1';

  const badgeSizeClass =
    size === 'xs'
      ? 'w-[50px] h-[18px] text-[10.5px] px-1'
      : size === 'sm'
      ? 'w-[56px] h-[19px] text-[11px] px-1.5'
      : 'w-[64px] h-[21px] text-[11.5px] px-2';

  const shouldShowBadge = hasNumber || isEditing || showEmptyBadge;

  const startEditing = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    if (!canEdit || isSaving) return;
    ignoreBlurCommitRef.current = false;
    setDraft(cleanNumber);
    setIsEditing(true);
    onEditStateChangeRef.current?.(true);
  };

  const stopEditing = () => {
    setIsEditing(false);
    onEditStateChangeRef.current?.(false);
  };

  const commitDraft = async () => {
    if (ignoreBlurCommitRef.current) {
      ignoreBlurCommitRef.current = false;
      return;
    }
    const sanitized = sanitizeCircuitoNumeroInput(draft);
    const nextVal = sanitized.length > 0 ? sanitized : null;
    const prevVal = cleanNumber.length > 0 ? cleanNumber : null;

    stopEditing();
    if (nextVal === prevVal || !onCommitNumber) return;

    setIsSaving(true);
    try {
      await onCommitNumber(nextVal);
    } finally {
      setIsSaving(false);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitDraft();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ignoreBlurCommitRef.current = true;
      setDraft(cleanNumber);
      stopEditing();
    }
  };

  const stopDragPropagation = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const titleText = hasNumber
    ? `${label}: ${formattedPlate} · OT ${cleanNumber}`
    : `${label}: ${formattedPlate}`;

  return (
    <div
      className={`flex flex-col items-stretch transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${widthClass} ${className}`}
      title={titleText}
    >
      {/* Pestaña superior derecha (OT tractor_n / semi_n) — transición suave sin salto de layout */}
      <div
        aria-hidden={!shouldShowBadge}
        className={`grid transition-[grid-template-rows,opacity] duration-[220ms] ease-[cubic-bezier(0.16,1,0.36,1)] motion-reduce:transition-none ${
          shouldShowBadge
            ? 'grid-rows-[1fr] opacity-100'
            : 'grid-rows-[0fr] opacity-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0 flex justify-end pr-[3px]">
          {isEditing ? (
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={5}
              draggable={false}
              onDragStart={stopDragPropagation}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              value={draft}
              disabled={isSaving}
              placeholder="00000"
              aria-label={`OT ${label} (${formattedPlate}), máximo 5 dígitos`}
              onChange={(e) => setDraft(sanitizeCircuitoNumeroInput(e.target.value))}
              onKeyDown={handleInputKeyDown}
              onBlur={() => void commitDraft()}
              className={`${badgeSizeClass} font-slashed-zero font-semibold tracking-[0.04em] text-center bg-slate-200 text-[#0F172A] placeholder:text-slate-600 border-x border-t border-slate-700 rounded-t-[4px] leading-none outline-none ring-2 ring-[#2563EB] select-text`}
            />
          ) : canEdit ? (
            <button
              type="button"
              tabIndex={shouldShowBadge ? 0 : -1}
              draggable={false}
              disabled={isSaving}
              onDragStart={stopDragPropagation}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={startEditing}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  startEditing(e);
                }
              }}
              title={
                hasNumber
                  ? `Editar OT ${label}: ${cleanNumber}`
                  : `Ingresar OT ${label} (máx. 5 dígitos)`
              }
              aria-label={
                hasNumber
                  ? `Editar OT de ${label} ${formattedPlate}: ${cleanNumber}`
                  : `Ingresar OT de ${label} ${formattedPlate}`
              }
              className={`${badgeSizeClass} relative after:content-[''] after:absolute after:-inset-y-1.5 after:-inset-x-1 inline-flex items-center justify-center font-slashed-zero font-semibold tracking-[0.04em] leading-none rounded-t-[4px] border-x border-t border-slate-700 bg-slate-200 hover:bg-slate-300 transition-colors cursor-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-1 ${
                hasNumber
                  ? 'text-[#0F172A]'
                  : 'text-slate-700 hover:text-[#0F172A]'
              } ${isSaving ? 'opacity-60 cursor-wait' : ''}`}
            >
              {hasNumber ? cleanNumber : '00000'}
            </button>
          ) : (
            <span
              className={`${badgeSizeClass} inline-flex items-center justify-center font-slashed-zero font-semibold tracking-[0.04em] leading-none rounded-t-[4px] border-x border-t border-slate-700 bg-slate-200 select-none ${
                hasNumber ? 'text-[#0F172A]' : 'text-slate-700'
              }`}
            >
              {hasNumber ? cleanNumber : '00000'}
            </span>
          )}
        </div>
      </div>

      {/* Chapa patente */}
      <div className="w-full bg-white border-[1.5px] border-slate-800 rounded-[5px] overflow-hidden shadow-xs">
        <div className="w-full h-[5px] bg-[#0046B8]" />
        <div
          className={`w-full text-center px-1 leading-tight font-extrabold tracking-tight whitespace-nowrap font-plate ${textClass} ${
            hasPlate ? 'text-[#0F172A]' : 'text-slate-500'
          }`}
        >
          {formattedPlate}
        </div>
      </div>
    </div>
  );
};
