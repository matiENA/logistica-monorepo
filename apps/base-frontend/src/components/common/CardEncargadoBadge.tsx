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
    confirmed: 'bg-emerald-100 text-[#065F46] border-emerald-700/45',
    pending: 'bg-indigo-50 text-[#312E81] border-indigo-600/60',
    pendingIcon: 'text-indigo-700',
  },
  dark: {
    confirmed: 'bg-emerald-500/15 text-emerald-200 border-emerald-400/50',
    pending: 'bg-indigo-500/20 text-indigo-100 border-indigo-400/55',
    pendingIcon: 'text-indigo-300',
  },
  auto: {
    confirmed:
      'bg-emerald-100 text-[#065F46] border-emerald-700/45 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-400/50',
    pending:
      'bg-indigo-50 text-[#312E81] border-indigo-600/60 dark:bg-indigo-500/20 dark:text-indigo-100 dark:border-indigo-400/55',
    pendingIcon: 'text-indigo-700 dark:text-indigo-300',
  },
};

/**
 * Badge atómico de encargado asignado (/ui-design-system: WCAG 2.2 AA >= 4.5:1 texto,
 * SC 1.4.11 >= 3:1 borde, flat icons stroke-width 2). Muestra únicamente icono flat + nombre.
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
  const iconSize = isSm ? 12 : 11;

  return (
    <span
      className={`inline-flex items-center gap-1 max-w-full font-mono font-bold rounded border truncate min-w-0 ${
        isSm ? 'text-[11px] px-2 py-0.5' : 'text-[10px] px-1.5 py-0.5'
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
