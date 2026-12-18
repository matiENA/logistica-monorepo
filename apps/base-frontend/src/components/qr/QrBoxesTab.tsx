import React from 'react';
import { Plus } from 'lucide-react';
import type {
  EstadoBox,
  PlaneacionCard,
  TallerBoxSlot,
} from '../../types/planeacion';
import { formatBoxShortCode } from '../../hooks/useQrZoneBoard';
import { QrSwipeableBoxUnitRow } from './QrSwipeableBoxUnitRow';

interface QrBoxesTabProps {
  boxes: TallerBoxSlot[];
  currentUserId?: string | null;
  focusProcesoId?: string | null;
  busyAsignacionProcesoId?: string | null;
  loading: boolean;
  onCompleteAsignacion?: (procesoId: string) => void;
  onSelectOccupiedUnit: (card: PlaneacionCard, box: TallerBoxSlot, estado: EstadoBox) => void;
  onSelectBoxToAssignUnit: (box: TallerBoxSlot) => void;
}

export const QrBoxesTab: React.FC<QrBoxesTabProps> = ({
  boxes,
  currentUserId = null,
  focusProcesoId = null,
  busyAsignacionProcesoId = null,
  loading,
  onCompleteAsignacion,
  onSelectOccupiedUnit,
  onSelectBoxToAssignUnit,
}) => {
  return (
    <div className="space-y-3">
      {!loading && boxes.length === 0 && (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center text-sm text-slate-600 dark:text-slate-300">
          No hay boxes configurados para esta zona.
        </div>
      )}

      {/* Mapa vertical sin subcontainers de header: número de Box solo en 1ª fila + dividers horizontales */}
      {boxes.map((box) => {
        const isVirtualSinBox = box.box_id === '__SIN_BOX__';
        const shortCode = isVirtualSinBox ? 'SB' : formatBoxShortCode(box.box_name);
        const items: Array<{ card: PlaneacionCard; estado: EstadoBox }> = [
          ...box.adentro.map((card) => ({ card, estado: 'adentro' as const })),
          ...box.afuera.map((card) => ({ card, estado: 'afuera' as const })),
        ];
        const isOccupied = items.length > 0;
        const maxPorEstado = box.max_por_estado ?? 2;
        const adentroDisponible =
          isVirtualSinBox || (box.permite_adentro !== false && box.adentro.length < maxPorEstado);
        const afueraDisponible =
          isVirtualSinBox || (box.permite_afuera !== false && box.afuera.length < maxPorEstado);
        const isBoxDisabled =
          !isVirtualSinBox && box.permite_adentro === false && box.permite_afuera === false;
        const hasAnySlotAvailable = !isBoxDisabled && (adentroDisponible || afueraDisponible);

        // Box ocupado: 1 contenedor único con dividers entre unidades + CTA bottom persistente "Ingresar unidad"
        if (isOccupied) {
          return (
            <article
              key={box.box_id}
              className="rounded-2xl bg-white dark:bg-[#11161F] border border-slate-300 dark:border-slate-700 overflow-hidden shadow-xs"
            >
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {items.map(({ card, estado }, idx) => (
                  <QrSwipeableBoxUnitRow
                    key={card.proceso_id}
                    card={card}
                    estado={estado}
                    boxShortCode={idx === 0 ? shortCode : null}
                    currentUserId={currentUserId}
                    isFocused={Boolean(focusProcesoId && card.proceso_id === focusProcesoId)}
                    busyAsignacionProcesoId={busyAsignacionProcesoId}
                    onCompleteAsignacion={onCompleteAsignacion}
                    onTapUnit={() => onSelectOccupiedUnit(card, box, estado)}
                  />
                ))}
              </div>

              {!isVirtualSinBox && (
                <div className="px-3.5 pt-0.5 pb-3 bg-white dark:bg-[#11161F] border-r-[3px] border-r-emerald-600/45 dark:border-r-emerald-400/45">
                  <button
                    type="button"
                    disabled={!hasAnySlotAvailable}
                    aria-disabled={!hasAnySlotAvailable}
                    onClick={() => {
                      if (hasAnySlotAvailable) {
                        onSelectBoxToAssignUnit(box);
                      }
                    }}
                    aria-label={
                      hasAnySlotAvailable
                        ? `Ingresar unidad a ${box.box_name}`
                        : `${box.box_name} en capacidad máxima`
                    }
                    title={
                      hasAnySlotAvailable
                        ? `Ingresar unidad a ${box.box_name}`
                        : 'Capacidad máxima alcanzada en este box'
                    }
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-xl ui-stroke-dashed border-slate-400 dark:border-slate-500 bg-slate-50/60 dark:bg-slate-900/40 enabled:hover:border-[#047857] dark:enabled:hover:border-emerald-400 enabled:hover:bg-emerald-50/60 dark:enabled:hover:bg-emerald-950/30 enabled:hover:text-[#065F46] dark:enabled:hover:text-emerald-200 enabled:active:scale-[0.99] text-[#0F172A] dark:text-slate-100 text-base font-semibold inline-flex items-center justify-center gap-2 transition-[background-color,border-color,color,transform] duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-slate-100/60 dark:disabled:bg-slate-900/30 disabled:border-slate-300 dark:disabled:border-slate-700 disabled:text-slate-500 dark:disabled:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
                  >
                    <Plus
                      className="w-5 h-5 shrink-0"
                      strokeWidth={2}
                      aria-hidden="true"
                      focusable="false"
                    />
                    <span>Ingresar unidad</span>
                  </button>
                </div>
              )}
            </article>
          );
        }

        // Box deshabilitado
        if (isBoxDisabled) {
          return (
            <article
              key={box.box_id}
              className="rounded-2xl bg-slate-100/80 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 px-3.5 py-3 flex items-center justify-between gap-2"
            >
              <span className="text-xl leading-none font-numeric font-bold text-slate-500 dark:text-slate-400">
                {shortCode}
              </span>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                No disponible
              </span>
            </article>
          );
        }

        // Box libre: 1 sola fila compacta ("03 · Libre · +") sin subcontainers internos
        return (
          <button
            key={box.box_id}
            type="button"
            onClick={() => onSelectBoxToAssignUnit(box)}
            aria-label={`Asignar unidad a ${box.box_name}`}
            className="w-full min-h-[52px] px-3.5 py-2.5 rounded-2xl bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800/50 active:scale-[0.99] flex items-center justify-between gap-3 text-left transition-all shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
          >
            <span className="inline-flex items-baseline gap-2.5 min-w-0">
              <span className="text-xl leading-none font-numeric font-bold text-slate-900 dark:text-white tabular-nums">
                {shortCode}
              </span>
              <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
                Libre
              </span>
            </span>
            <Plus className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
          </button>
        );
      })}
    </div>
  );
};
