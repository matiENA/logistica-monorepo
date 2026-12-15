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
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            <Users className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
            <span>Disponibles sin box ({unassignedOperarios.length})</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {unassignedOperarios.map((op) => (
              <span
                key={op.id}
                className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-200"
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
                      className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider"
                      aria-label="Disponibilidad de posiciones en box"
                    >
                      {box.permite_adentro !== false && (
                        <span
                          className={`inline-flex items-center gap-1 ${
                            adentroDisponible
                              ? 'text-slate-700 dark:text-slate-200'
                              : 'text-slate-400 dark:text-slate-500 line-through'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${
                              adentroDisponible ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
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
                              : 'text-slate-400 dark:text-slate-500 line-through'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${
                              afueraDisponible ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
                            }`}
                          />
                          <span>Af</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {!isVirtualSinBox && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onManageBoxOperarios(box)}
                      aria-label={`Gestionar operarios de ${box.box_name}`}
                      className="h-9 px-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#11161F] hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
                    >
                      <UserPlus className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                      <span>Operarios</span>
                    </button>

                    {isOccupied && hasAnySlotAvailable && (
                      <button
                        type="button"
                        onClick={() => onSelectBoxToAssignUnit(box)}
                        aria-label={`Agregar otra unidad a ${box.box_name}`}
                        className="w-9 h-9 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#11161F] hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] text-slate-800 dark:text-slate-200 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
                      >
                        <Plus className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Chips de operarios asignados al box (tocar abre selector de operarios) */}
              {!isVirtualSinBox && operarios.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {operarios.map((op) => (
                    <button
                      key={op.id}
                      type="button"
                      onClick={() => onManageBoxOperarios(box)}
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-900/90 text-white dark:bg-slate-700 dark:text-slate-100 hover:opacity-90"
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
              <div className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/30 opacity-65">
                <span className="text-sm text-slate-500 dark:text-slate-400">
                  Box no disponible para ingreso de unidades
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onSelectBoxToAssignUnit(box)}
                className="w-full min-h-[60px] px-4 py-3 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/50 active:scale-[0.99] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
              >
                <span className="text-sm text-slate-500 dark:text-slate-400">
                  Box libre · Tocar para asignar unidad
                </span>
                <Plus className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </article>
        );
      })}

      {/* Tarjeta "+" para asignación rápida a Box */}
      <button
        type="button"
        onClick={onPressQuickAdd}
        aria-label="Asignar unidad a un box"
        className="w-full min-h-[64px] rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-600 bg-white/80 dark:bg-[#11161F]/80 hover:border-slate-900 dark:hover:border-slate-300 hover:bg-slate-100/70 dark:hover:bg-slate-800/70 active:scale-[0.99] text-slate-700 dark:text-slate-200 flex items-center justify-center gap-2 font-semibold text-base transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
      >
        <Plus className="w-6 h-6" strokeWidth={2} aria-hidden="true" />
        <span>Asignar unidad a Box</span>
      </button>
    </div>
  );
};
