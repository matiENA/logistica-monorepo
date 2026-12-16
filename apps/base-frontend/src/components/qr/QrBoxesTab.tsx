import React from 'react';
import { Plus, UserPlus, Users } from 'lucide-react';
import type {
  EstadoBox,
  PlaneacionCard,
  TallerBoxOperario,
  TallerBoxSlot,
} from '../../types/planeacion';
import { formatBoxShortCode } from '../../hooks/useQrZoneBoard';
import { QrSwipeableBoxUnitRow } from './QrSwipeableBoxUnitRow';

interface QrBoxesTabProps {
  boxes: TallerBoxSlot[];
  unassignedOperarios: TallerBoxOperario[];
  currentUserId?: string | null;
  focusProcesoId?: string | null;
  busyAsignacionProcesoId?: string | null;
  loading: boolean;
  onCompleteAsignacion?: (procesoId: string) => void;
  onSelectOccupiedUnit: (card: PlaneacionCard, box: TallerBoxSlot, estado: EstadoBox) => void;
  onSwipeUnitToTerminados: (card: PlaneacionCard, box: TallerBoxSlot) => void;
  onSelectBoxToAssignUnit: (box: TallerBoxSlot) => void;
  onManageBoxOperarios: (box: TallerBoxSlot) => void;
  onPressQuickAdd: () => void;
}

export const QrBoxesTab: React.FC<QrBoxesTabProps> = ({
  boxes,
  unassignedOperarios,
  currentUserId = null,
  focusProcesoId = null,
  busyAsignacionProcesoId = null,
  loading,
  onCompleteAsignacion,
  onSelectOccupiedUnit,
  onSwipeUnitToTerminados,
  onSelectBoxToAssignUnit,
  onManageBoxOperarios,
  onPressQuickAdd,
}) => {
  return (
    <div className="space-y-3">
      {/* Operarios disponibles (Sin box) — flujo compartido con /taller */}
      {unassignedOperarios.length > 0 && (
        <section
          aria-label="Operarios disponibles sin box"
          className="rounded-2xl bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 space-y-2 shadow-xs"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            <Users size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
            <span>Disponibles sin box ({unassignedOperarios.length})</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {unassignedOperarios.map((op) => (
              <span
                key={op.id}
                className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-800 border border-slate-400 dark:border-slate-500 text-slate-800 dark:text-slate-200"
              >
                {op.nombre_usuario}
              </span>
            ))}
          </div>
        </section>
      )}

      {!loading && boxes.length === 0 && (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center text-sm text-slate-600 dark:text-slate-300">
          No hay boxes configurados para esta zona.
        </div>
      )}

      {/* Mapa vertical: 1 único badge/card por Box (nunca repetido), creciendo verticalmente con dividers */}
      {boxes.map((box) => {
        const isVirtualSinBox = box.box_id === '__SIN_BOX__';
        const shortCode = isVirtualSinBox ? 'SB' : formatBoxShortCode(box.box_name);
        const items: Array<{ card: PlaneacionCard; estado: EstadoBox }> = [
          ...box.adentro.map((card) => ({ card, estado: 'adentro' as const })),
          ...box.afuera.map((card) => ({ card, estado: 'afuera' as const })),
        ];
        const isOccupied = items.length > 0;
        const operarios = box.operarios || [];
        const maxPorEstado = box.max_por_estado ?? 2;
        const adentroDisponible =
          isVirtualSinBox || (box.permite_adentro !== false && box.adentro.length < maxPorEstado);
        const afueraDisponible =
          isVirtualSinBox || (box.permite_afuera !== false && box.afuera.length < maxPorEstado);
        const isBoxDisabled =
          !isVirtualSinBox && box.permite_adentro === false && box.permite_afuera === false;
        const hasAnySlotAvailable = !isBoxDisabled && (adentroDisponible || afueraDisponible);

        return (
          <article
            key={box.box_id}
            className={`rounded-2xl bg-white dark:bg-[#11161F] border overflow-hidden shadow-xs ${
              isOccupied
                ? 'border-slate-300 dark:border-slate-700'
                : 'border-slate-200 dark:border-slate-800'
            }`}
          >
            {/* Cabecera del Box: número, nombre, acción + Unidad y gestión de Operarios */}
            <div className="px-3.5 py-2.5 bg-slate-50/90 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-2xl leading-none font-numeric font-bold text-slate-900 dark:text-white">
                    {shortCode}
                  </span>
                  {!isVirtualSinBox && !isBoxDisabled && (
                    <div
                      className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider"
                      aria-label="Disponibilidad de posiciones en box"
                    >
                      {box.permite_adentro !== false && (
                        <span
                          className={`inline-flex items-center gap-1 ${
                            adentroDisponible
                              ? 'text-slate-700 dark:text-slate-200'
                              : 'text-slate-600 dark:text-slate-300 line-through'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${
                              adentroDisponible ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-slate-500 dark:bg-slate-400'
                            }`}
                          />
                          <span>Ad</span>
                        </span>
                      )}
                      {box.permite_afuera !== false && (
                        <span
                          className={`inline-flex items-center gap-1 ${
                            afueraDisponible
                              ? 'text-slate-700 dark:text-slate-200'
                              : 'text-slate-600 dark:text-slate-300 line-through'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${
                              afueraDisponible ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-slate-500 dark:bg-slate-400'
                            }`}
                          />
                          <span>Af</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {!isVirtualSinBox && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onManageBoxOperarios(box)}
                      aria-label={`Gestionar operarios de ${box.box_name}`}
                      className="h-11 px-3.5 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-[#11161F] hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-sm font-semibold text-[#0F172A] dark:text-slate-100 inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
                    >
                      <UserPlus className="w-4 h-4" strokeWidth={2} aria-hidden="true" focusable="false" />
                      <span>Operarios</span>
                    </button>

                    {isOccupied && hasAnySlotAvailable && (
                      <button
                        type="button"
                        onClick={() => onSelectBoxToAssignUnit(box)}
                        aria-label={`Agregar otra unidad a ${box.box_name}`}
                        className="w-11 h-11 rounded-xl border border-slate-500 dark:border-slate-500 bg-white dark:bg-[#11161F] hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-[#0F172A] dark:text-slate-100 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
                      >
                        <Plus className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Chips de operarios asignados al box (tocar abre selector de operarios) */}
              {!isVirtualSinBox && operarios.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {operarios.map((op) => (
                    <button
                      key={op.id}
                      type="button"
                      onClick={() => onManageBoxOperarios(box)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-500 dark:border-slate-500 bg-slate-900 text-white dark:bg-slate-800 dark:text-slate-100 hover:bg-slate-800 dark:hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-colors"
                    >
                      <span>{op.nombre_usuario}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Cuerpo del Box: unidades adheridas con dividers y gesto deslizable -> Terminados */}
            {isOccupied ? (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {items.map(({ card, estado }) => (
                  <QrSwipeableBoxUnitRow
                    key={card.proceso_id}
                    card={card}
                    estado={estado}
                    currentUserId={currentUserId}
                    isFocused={Boolean(focusProcesoId && card.proceso_id === focusProcesoId)}
                    busyAsignacionProcesoId={busyAsignacionProcesoId}
                    onCompleteAsignacion={onCompleteAsignacion}
                    onTapUnit={() => onSelectOccupiedUnit(card, box, estado)}
                    onSwipeToTerminados={() => onSwipeUnitToTerminados(card, box)}
                  />
                ))}
              </div>
            ) : isBoxDisabled ? (
              <div className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-2 bg-slate-100/80 dark:bg-slate-900/50">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Box no disponible para ingreso de unidades
                </span>
              </div>
            ) : (
              <div className="p-2.5">
                <button
                  type="button"
                  onClick={() => onSelectBoxToAssignUnit(box)}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl ui-stroke-dashed border-slate-500 dark:border-slate-500 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/50 active:scale-[0.99] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
                >
                  <span className="text-base font-semibold text-slate-700 dark:text-slate-200">
                    Box libre · Tocar para asignar unidad
                  </span>
                  <Plus className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" strokeWidth={2} aria-hidden="true" focusable="false" />
                </button>
              </div>
            )}
          </article>
        );
      })}

      {/* Tarjeta "+" para asignación rápida a Box */}
      <button
        type="button"
        onClick={onPressQuickAdd}
        aria-label="Asignar unidad a un box"
        className="w-full min-h-[48px] py-3.5 rounded-2xl ui-stroke-dashed border-slate-500 dark:border-slate-500 bg-white/80 dark:bg-[#11161F]/80 hover:border-slate-900 dark:hover:border-slate-300 hover:bg-slate-100/70 dark:hover:bg-slate-800/70 active:scale-[0.99] text-[#0F172A] dark:text-slate-100 flex items-center justify-center gap-2 font-semibold text-base transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
      >
        <Plus className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
        <span>Asignar unidad a Box</span>
      </button>
    </div>
  );
};
