import React from 'react';
import { History, MapPin, Navigation, User } from 'lucide-react';
import { CardTimestamp } from './CardTimestamp';
import type { CardTimestampMeta } from '../../utils/cardStatusMeta';

export type InterventionBadgeAccent = 'amber' | 'emerald' | 'sky' | 'danger' | 'neutral';

export interface CardInterventionBadgeProps {
  theme: 'light' | 'dark' | 'auto';
  accent: InterventionBadgeAccent;
  locationLabel: string;
  locationKind: 'other_zone' | 'last_intervention' | 'parked' | 'approaching';
  zoneName: string;
  boxName?: string | null;
  timestampMeta: CardTimestampMeta;
  userName?: string | null;
  userTitle?: string;
  density?: 'compact' | 'comfortable';
  title?: string;
  className?: string;
}

interface AccentThemeSpec {
  container: string;
  headerText: string;
  keyText: string;
  zoneText: string;
  boxText: string;
  userText: string;
}

const ACCENT_SPEC: Record<'light' | 'dark' | 'auto', Record<InterventionBadgeAccent, AccentThemeSpec>> = {
  light: {
    amber: {
      container: 'bg-amber-100/90 border-amber-700/45',
      headerText: 'text-[#78350F]',
      keyText: 'text-[#78350F]',
      zoneText: 'text-[#0F172A]',
      boxText: 'text-[#0F172A]',
      userText: 'text-[#0F172A]',
    },
    emerald: {
      container: 'bg-emerald-100/80 border-emerald-700/45',
      headerText: 'text-[#166534]',
      keyText: 'text-[#166534]',
      zoneText: 'text-[#0F172A]',
      boxText: 'text-[#0F172A]',
      userText: 'text-[#0F172A]',
    },
    sky: {
      container: 'bg-sky-100/90 border-sky-700/45',
      headerText: 'text-[#075985]',
      keyText: 'text-[#075985]',
      zoneText: 'text-[#0F172A]',
      boxText: 'text-[#0F172A]',
      userText: 'text-[#0F172A]',
    },
    danger: {
      container: 'bg-red-50 border-red-600/45',
      headerText: 'text-[#B91C1C]',
      keyText: 'text-[#B91C1C]',
      zoneText: 'text-[#0F172A]',
      boxText: 'text-[#0F172A]',
      userText: 'text-[#0F172A]',
    },
    neutral: {
      container: 'bg-slate-100/90 border-slate-400/70',
      headerText: 'text-[#475569]',
      keyText: 'text-[#475569]',
      zoneText: 'text-[#0F172A]',
      boxText: 'text-[#0F172A]',
      userText: 'text-[#0F172A]',
    },
  },
  dark: {
    amber: {
      container: 'bg-amber-500/15 border-amber-400/45',
      headerText: 'text-amber-200',
      keyText: 'text-amber-200/90',
      zoneText: 'text-[#F8FAFC]',
      boxText: 'text-amber-300',
      userText: 'text-amber-100',
    },
    emerald: {
      container: 'bg-emerald-500/15 border-emerald-400/45',
      headerText: 'text-emerald-300',
      keyText: 'text-emerald-200/90',
      zoneText: 'text-[#F8FAFC]',
      boxText: 'text-emerald-300',
      userText: 'text-emerald-100',
    },
    sky: {
      container: 'bg-sky-500/15 border-sky-400/45',
      headerText: 'text-sky-200',
      keyText: 'text-sky-200/90',
      zoneText: 'text-[#F8FAFC]',
      boxText: 'text-sky-300',
      userText: 'text-sky-100',
    },
    danger: {
      container: 'bg-red-500/15 border-red-400/45',
      headerText: 'text-red-300',
      keyText: 'text-red-200/90',
      zoneText: 'text-[#F8FAFC]',
      boxText: 'text-red-200',
      userText: 'text-red-100',
    },
    neutral: {
      container: 'bg-white/[0.06] border-white/20',
      headerText: 'text-slate-300',
      keyText: 'text-slate-300',
      zoneText: 'text-[#F8FAFC]',
      boxText: 'text-emerald-300',
      userText: 'text-[#F8FAFC]',
    },
  },
  auto: {
    amber: {
      container: 'bg-amber-50 dark:bg-amber-500/15 border-amber-700/40 dark:border-amber-400/45',
      headerText: 'text-[#78350F] dark:text-amber-200',
      keyText: 'text-[#78350F] dark:text-amber-200/90',
      zoneText: 'text-[#0F172A] dark:text-[#F8FAFC]',
      boxText: 'text-[#0F172A] dark:text-amber-300',
      userText: 'text-[#0F172A] dark:text-amber-100',
    },
    emerald: {
      container: 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-700/40 dark:border-emerald-400/45',
      headerText: 'text-[#166534] dark:text-emerald-300',
      keyText: 'text-[#166534] dark:text-emerald-200/90',
      zoneText: 'text-[#0F172A] dark:text-[#F8FAFC]',
      boxText: 'text-[#0F172A] dark:text-emerald-300',
      userText: 'text-[#0F172A] dark:text-emerald-100',
    },
    sky: {
      container: 'bg-sky-50 dark:bg-sky-500/15 border-sky-700/45 dark:border-sky-400/45',
      headerText: 'text-[#075985] dark:text-sky-200',
      keyText: 'text-[#075985] dark:text-sky-200/90',
      zoneText: 'text-[#0F172A] dark:text-[#F8FAFC]',
      boxText: 'text-[#0F172A] dark:text-sky-300',
      userText: 'text-[#0F172A] dark:text-sky-100',
    },
    danger: {
      container: 'bg-red-50 dark:bg-red-500/15 border-red-600/45 dark:border-red-400/45',
      headerText: 'text-[#B91C1C] dark:text-red-300',
      keyText: 'text-[#B91C1C] dark:text-red-200/90',
      zoneText: 'text-[#0F172A] dark:text-[#F8FAFC]',
      boxText: 'text-[#0F172A] dark:text-red-200',
      userText: 'text-[#0F172A] dark:text-red-100',
    },
    neutral: {
      container: 'bg-slate-100/90 dark:bg-white/[0.06] border-slate-400/70 dark:border-white/20',
      headerText: 'text-[#475569] dark:text-slate-300',
      keyText: 'text-[#475569] dark:text-slate-300',
      zoneText: 'text-[#0F172A] dark:text-[#F8FAFC]',
      boxText: 'text-[#0F172A] dark:text-emerald-300',
      userText: 'text-[#0F172A] dark:text-[#F8FAFC]',
    },
  },
};

/**
 * Badge con accent color (/ui-design-system: WCAG 2.2 AA >= 4.5:1 texto, SC 1.4.11 >= 3:1 borde, flat icons).
 * Encierra ubicación (Zona · Box) + TZ operativo + usuario responsable cuando la card está
 * finalizada, en espera con última intervención o activa en otra zona.
 */
export const CardInterventionBadge: React.FC<CardInterventionBadgeProps> = ({
  theme,
  accent,
  locationLabel,
  locationKind,
  zoneName,
  boxName,
  timestampMeta,
  userName,
  userTitle,
  density = 'compact',
  title,
  className = '',
}) => {
  const spec = ACCENT_SPEC[theme][accent];
  const isComfortable = density === 'comfortable';
  const cleanZone = zoneName?.trim() || 'Sin Zona';
  const cleanBox = boxName?.trim() || '';
  const cleanUser = userName?.trim() || '';

  return (
    <div
      title={title}
      className={`border w-full min-w-0 flex flex-col ${
        isComfortable
          ? 'rounded-xl px-2.5 py-1.5 gap-1'
          : 'rounded-md px-2 py-1 gap-0.5'
      } ${spec.container} ${className}`}
    >
      <div className="flex items-center gap-1 min-w-0 leading-none">
        {locationKind === 'other_zone' || locationKind === 'approaching' ? (
          <Navigation
            size={isComfortable ? 11 : 10}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className={`shrink-0 ${spec.headerText}`}
          />
        ) : locationKind === 'parked' ? (
          <MapPin
            size={isComfortable ? 11 : 10}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className={`shrink-0 ${spec.headerText}`}
          />
        ) : (
          <History
            size={isComfortable ? 11 : 10}
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
            className={`shrink-0 ${spec.headerText}`}
          />
        )}
        <span
          className={`font-mono font-extrabold uppercase tracking-wider truncate ${
            isComfortable ? 'text-[9.5px]' : 'text-[9px]'
          } ${spec.headerText}`}
        >
          {locationLabel}
        </span>
      </div>

      <div
        className={`flex items-baseline flex-wrap gap-x-2 gap-y-0.5 leading-tight w-full min-w-0 ${
          isComfortable ? 'text-[11.5px]' : 'text-[11px]'
        }`}
      >
        {locationKind === 'approaching' ? (
          <span className={`font-extrabold truncate ${spec.zoneText}`} title={cleanZone}>
            {cleanZone}
          </span>
        ) : (
          <>
            <span className="inline-flex items-baseline gap-1 min-w-0">
              <span className={`text-[9px] font-mono font-bold uppercase shrink-0 ${spec.keyText}`}>
                {locationKind === 'parked' ? 'UBICACIÓN' : 'ZONA'}
              </span>
              <span className={`font-extrabold truncate ${spec.zoneText}`} title={cleanZone}>
                {cleanZone}
              </span>
            </span>
            {locationKind !== 'parked' && cleanBox && (
              <span className="inline-flex items-baseline gap-1 shrink-0">
                <span className={`text-[9px] font-mono font-bold uppercase shrink-0 ${spec.keyText}`}>
                  BOX
                </span>
                <span className={`font-extrabold font-mono truncate ${spec.boxText}`} title={cleanBox}>
                  {cleanBox}
                </span>
              </span>
            )}
          </>
        )}
      </div>

      {(timestampMeta.iso || cleanUser) && (
        <div className="flex items-center justify-between flex-wrap gap-x-2 gap-y-0.5 min-w-0 pt-0.5">
          {timestampMeta.iso && (
            <CardTimestamp
              iso={timestampMeta.iso}
              theme={theme}
              size={isComfortable ? 'sm' : 'xs'}
              label={timestampMeta.label}
              labelTone={timestampMeta.tone}
              icon={timestampMeta.icon}
              title={timestampMeta.tooltip}
            />
          )}
          {cleanUser && (
            <span
              title={userTitle || `Responsable: ${cleanUser}`}
              className={`inline-flex items-center gap-1 min-w-0 max-w-full font-mono font-bold leading-none ${
                isComfortable ? 'text-[10.5px]' : 'text-[9.5px]'
              } ${spec.userText}`}
            >
              <User
                size={isComfortable ? 11 : 10}
                strokeWidth={2}
                aria-hidden="true"
                focusable="false"
                className={`shrink-0 ${spec.headerText}`}
              />
              <span className="truncate">{cleanUser}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
};
