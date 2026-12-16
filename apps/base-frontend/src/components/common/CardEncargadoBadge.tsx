import React from 'react';
import { User, UserCheck } from 'lucide-react';

export interface CardEncargadoBadgeProps {
  name: string;
  confirmed?: boolean;
  theme: 'light' | 'dark' | 'auto';
  size?: 'xs' | 'sm';
  className?: string;
}

const THEME_STYLES: Record<'light' | 'dark' | 'auto', { confirmed: string; pending: string; pendingIcon: string }> = {
  light: {
    confirmed: 'bg-emerald-50 text-[#065F46] border-emerald-700/65',
    pending: 'bg-blue-50 text-[#1E3A8A] border-blue-700/60',
    pendingIcon: 'text-[#1D4ED8]',
  },
  dark: {
    confirmed: 'bg-emerald-500/15 text-emerald-200 border-emerald-400/60',
    pending: 'bg-blue-500/20 text-blue-100 border-blue-400/60',
    pendingIcon: 'text-blue-300',
  },
  auto: {
    confirmed:
      'bg-emerald-50 text-[#065F46] border-emerald-700/65 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-400/60',
    pending:
      'bg-blue-50 text-[#1E3A8A] border-blue-700/60 dark:bg-blue-500/20 dark:text-blue-100 dark:border-blue-400/60',
    pendingIcon: 'text-[#1D4ED8] dark:text-blue-300',
  },
};

/**
 * Badge atómico de encargado asignado (/ui-design-system: WCAG 2.2 AA >= 4.5:1 texto,
 * SC 1.4.11 >= 3:1 borde, flat icons >= 14px stroke-width 2). Muestra únicamente icono flat + nombre.
 */
export const CardEncargadoBadge: React.FC<CardEncargadoBadgeProps> = ({
  name,
  confirmed = false,
  theme,
  size = 'xs',
  className = '',
}) => {
  const cleanName = name.trim();
  if (!cleanName) return null;

  const palette = THEME_STYLES[theme];
  const isSm = size === 'sm';
  const iconSize = 14;

  return (
    <span
      className={`inline-flex items-center gap-1.5 max-w-full font-sans font-semibold rounded-md border truncate min-w-0 ${
        isSm ? 'text-xs px-2 py-0.5' : 'text-[11px] px-1.5 py-0.5'
      } ${confirmed ? palette.confirmed : palette.pending} ${className}`}
      title={confirmed ? `Encargado confirmado: ${cleanName}` : `Encargado asignado: ${cleanName}`}
    >
      {confirmed ? (
        <UserCheck
          size={iconSize}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
          className="shrink-0"
        />
      ) : (
        <User
          size={iconSize}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
          className={`shrink-0 ${palette.pendingIcon}`}
        />
      )}
      <span className="truncate">{cleanName}</span>
    </span>
  );
};
