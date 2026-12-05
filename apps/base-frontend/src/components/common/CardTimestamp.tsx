import React from 'react';

export function splitHourAndDate(iso: string | null | undefined): { hour: string; date: string } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const hour = d.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const date = d.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
  });
  return { hour, date };
}

interface CardTimestampProps {
  iso: string | null | undefined;
  theme: 'light' | 'dark';
  size?: 'sm' | 'xs';
  title?: string;
  className?: string;
}

export const CardTimestamp: React.FC<CardTimestampProps> = ({
  iso,
  theme,
  size = 'sm',
  title,
  className = '',
}) => {
  const parts = splitHourAndDate(iso);
  if (!parts) return null;

  const hexClass = theme === 'light' ? 'text-[#0F172A]' : 'text-[#F8FAFC]';
  const sizeClasses =
    size === 'xs'
      ? { hour: 'text-[10px]', date: 'text-[9.5px]' }
      : { hour: 'text-[11px]', date: 'text-[10.5px]' };

  return (
    <span
      title={title}
      className={`inline-flex items-baseline gap-1 font-roboto tabular-nums leading-none shrink-0 ${hexClass} ${className}`}
    >
      <span className={`font-black ${sizeClasses.hour}`}>{parts.hour}</span>
      <span className={`font-normal opacity-65 ${sizeClasses.date}`}>{parts.date}</span>
    </span>
  );
};
