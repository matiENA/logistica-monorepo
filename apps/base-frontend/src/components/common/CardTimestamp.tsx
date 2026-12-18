import React from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import {
  getCardMetaTitleColorClass,
  type CardTimestampTone,
} from '../../utils/cardStatusMeta';

export function splitHourAndDate(
  iso: string | null | undefined
): { hour: string; date: string; isToday: boolean } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hour = d.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const date = d.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
  });
  return { hour, date, isToday };
}

interface CardTimestampProps {
  iso: string | null | undefined;
  theme: 'light' | 'dark' | 'auto';
  size?: 'sm' | 'xs';
  label?: string;
  labelTone?: CardTimestampTone;
  labelClassName?: string;
  icon?: 'clock' | 'check' | 'none';
  minimalRepose?: boolean;
  stackDateBelow?: boolean;
  title?: string;
  className?: string;
}

function resolveAutoLabelToneClass(tone: CardTimestampTone): string {
  switch (tone) {
    case 'success':
      return 'text-[#166534] dark:text-emerald-300';
    case 'primary':
      return 'text-[#1E40AF] dark:text-blue-300';
    case 'warning':
      return 'text-[#78350F] dark:text-amber-200';
    case 'danger':
      return 'text-[#B91C1C] dark:text-red-300';
    default:
      return 'text-[#475569] dark:text-slate-300';
  }
}

export const CardTimestamp: React.FC<CardTimestampProps> = ({
  iso,
  theme,
  size = 'sm',
  label,
  labelTone = 'neutral',
  labelClassName,
  icon = 'none',
  minimalRepose = false,
  stackDateBelow = false,
  title,
  className = '',
}) => {
  const parts = splitHourAndDate(iso);
  if (!parts) return null;
  const showDate = !minimalRepose || !parts.isToday;
  const showLabel = Boolean(label) && !minimalRepose;

  const hourColorClass =
    theme === 'auto'
      ? 'text-[#0F172A] dark:text-[#F8FAFC]'
      : theme === 'light'
      ? 'text-[#0F172A]'
      : 'text-[#F8FAFC]';

  // WCAG 2.2 AA (>= 4.5:1) sobre superficies claras y oscuras (/ui-design-system)
  const dateColorClass =
    theme === 'auto'
      ? 'text-[#475569] dark:text-slate-300'
      : theme === 'light'
      ? 'text-[#475569]'
      : 'text-slate-300';

  const resolvedLabelColor =
    labelClassName ||
    (theme === 'auto'
      ? resolveAutoLabelToneClass(labelTone)
      : getCardMetaTitleColorClass(labelTone, theme));

  const sizeClasses =
    size === 'xs'
      ? { label: 'text-[10.5px]', hour: 'text-[12px]', date: 'text-[11px]', icon: 14 }
      : { label: 'text-[11px]', hour: 'text-[13px]', date: 'text-[11.5px]', icon: 14 };

  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 leading-none shrink-0 ${className}`}
    >
      {showLabel && (
        <span
          className={`inline-flex items-center gap-1 font-mono font-bold uppercase tracking-wide shrink-0 ${sizeClasses.label} ${resolvedLabelColor}`}
        >
          {icon === 'clock' && (
            <Clock
              size={sizeClasses.icon}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="shrink-0"
            />
          )}
          {icon === 'check' && (
            <CheckCircle2
              size={sizeClasses.icon}
              strokeWidth={2}
              aria-hidden="true"
              focusable="false"
              className="shrink-0"
            />
          )}
          <span>{label}</span>
        </span>
      )}
      {stackDateBelow ? (
        <span className="relative inline-flex flex-col items-end font-numeric tabular-nums leading-none shrink-0">
          <span className={`font-bold ${sizeClasses.hour} ${hourColorClass}`}>{parts.hour}</span>
          {showDate && (
            <span
              className={`absolute right-0 top-full mt-0.5 whitespace-nowrap text-right font-medium ${sizeClasses.date} ${dateColorClass}`}
            >
              {parts.date}
            </span>
          )}
        </span>
      ) : (
        <span className="inline-flex items-baseline gap-1 font-numeric tabular-nums leading-none shrink-0">
          <span className={`font-bold ${sizeClasses.hour} ${hourColorClass}`}>{parts.hour}</span>
          {showDate && (
            <span className={`font-medium ${sizeClasses.date} ${dateColorClass}`}>{parts.date}</span>
          )}
        </span>
      )}
    </span>
  );
};
