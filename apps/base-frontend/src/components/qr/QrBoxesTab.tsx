import React from 'react';
import { MessageSquare, Plus, Users } from 'lucide-react';
import type { EstadoBox, PlaneacionCard, TallerBoxSlot } from '../../types/planeacion';
import { formatBoxShortCode } from '../../hooks/useQrZoneBoard';
import { UnitLicensePlate } from '../common/UnitLicensePlate';

interface QrBoxesTabProps {
  boxes: TallerBoxSlot[];
  loading: boolean;
  onSelectOccupiedUnit: (card: PlaneacionCard, box: TallerBoxSlot, estado: EstadoBox) => void;
  onSelectEmptyBox: (box: TallerBoxSlot) => void;
  onPressQuickAdd: () => void;
}

function formatHourShort(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const QrBoxesTab: React.FC<QrBoxesTabProps> = ({
  boxes,
  loading,
  onSelectOccupiedUnit,
  onSelectEmptyBox,
  onPressQuickAdd,
}) => {
  return (
    <div className="space-y-3">
      {/* Cabecera de columnas del wireframe (BOX | TRACTOR | SEMI) */}
      <div className="grid grid-cols-[60px_1fr] gap-3 px-2 text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
        <span className="text-center">BOX</span>
        <div className="flex items-center gap-12 pl-2">
          <span>TRACTOR</span>
          <span>SEMI</span>
        </div>
      </div>

      {!loading && boxes.length === 0 && (
        <div className="bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center text-sm text-slate-600 dark:text-slate-300">
          No hay boxes configurados para esta zona.
        </div>
      )}

      {boxes.map((box) => {
        const shortCode = formatBoxShortCode(box.box_name);
        const items: Array<{ card: PlaneacionCard; estado: EstadoBox }> = [
          ...box.adentro.map((card) => ({ card, estado: 'adentro' as const })),
          ...box.afuera.map((card) => ({ card, estado: 'afuera' as const })),
        ];
        const isOccupied = items.length > 0;
        const operariosNames = (box.operarios || []).map((o) => o.nombre_usuario);

        if (!isOccupied) {
          return (
            <button
              key={box.box_id}
              type="button"
              onClick={() => onSelectEmptyBox(box)}
              className="w-full min-h-[72px] rounded-2xl bg-white dark:bg-[#11161F] border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 active:scale-[0.99] p-3.5 shadow-xs flex flex-col gap-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
            >
              <div className="flex items-center gap-3 w-full">
                <div className="w-[60px] shrink-0 text-center">
                  <span className="text-[28px] leading-none font-numeric font-bold text-slate-800 dark:text-slate-200">
                    {shortCode}
                  </span>
                </div>
                <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {box.box_name} · Libre
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Tocar para asignar unidad
                    </p>
                  </div>
                </div>
              </div>

              {operariosNames.length > 0 && (
                <div className="w-full border-t border-slate-100 dark:border-slate-800 pt-2 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                  <Users className="w-3.5 h-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                  <span className="truncate">Operarios: {operariosNames.join(', ')}</span>
                </div>
              )}
            </button>
          );
        }

        return (
          <article
            key={box.box_id}
            className="rounded-2xl bg-white dark:bg-[#11161F] border border-slate-300 dark:border-slate-700 p-3.5 shadow-xs space-y-2.5"
          >
            <div className="flex items-start gap-3">
              <div className="w-[60px] shrink-0 text-center pt-1">
                <span className="block text-[28px] leading-none font-numeric font-bold text-slate-900 dark:text-white">
                  {shortCode}
                </span>
                <span className="block mt-1 text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {box.box_name}
                </span>
              </div>

              <div className="flex-1 min-w-0 space-y-2.5">
                {items.map(({ card, estado }) => {
                  const hasTractor = Boolean(card.tractor_plate);
                  const hasSemi = Boolean(card.semi_plate);
                  const notesCount = card.notes_count ?? card.notes?.length ?? 0;

                  return (
                    <button
                      key={card.proceso_id}
                      type="button"
                      onClick={() => onSelectOccupiedUnit(card, box, estado)}
                      className="w-full text-left rounded-xl p-2 -m-1 hover:bg-slate-100/90 dark:hover:bg-slate-800/70 active:scale-[0.99] transition-all space-y-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
                    >
                      <div className="flex flex-wrap items-end gap-2">
                        {hasTractor && (
                          <UnitLicensePlate
                            plate={card.tractor_plate}
                            label="Tractor"
                            size="sm"
                            numberValue={card.tractor_n}
                          />
                        )}
                        {hasSemi && (
                          <UnitLicensePlate
                            plate={card.semi_plate}
                            label="Semi"
                            size="sm"
                            numberValue={card.semi_n}
                          />
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide ${
                              estado === 'adentro'
                                ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-300'
                                : 'bg-amber-100 text-amber-950 dark:bg-amber-950/80 dark:text-amber-200'
                            }`}
                          >
                            {estado}
                          </span>
                          {card.inicio_at && (
                            <span className="text-[11px] font-numeric text-slate-500 dark:text-slate-400">
                              {formatHourShort(card.inicio_at)}
                            </span>
                          )}
                        </div>

                        {notesCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-numeric text-slate-600 dark:text-slate-300">
                            <MessageSquare className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                            <span>{notesCount}</span>
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {operariosNames.length > 0 && (
              <div className="border-t border-slate-100 dark:border-slate-800 pt-2 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <Users className="w-3.5 h-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                <span className="truncate">Operarios: {operariosNames.join(', ')}</span>
              </div>
            )}
          </article>
        );
      })}

      {/* Tarjeta "+" del wireframe para asignación rápida a Box */}
      <button
        type="button"
        onClick={onPressQuickAdd}
        aria-label="Asignar unidad a un box"
        className="w-full min-h-[68px] rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-600 bg-white/80 dark:bg-[#11161F]/80 hover:border-slate-900 dark:hover:border-slate-300 hover:bg-slate-100/70 dark:hover:bg-slate-800/70 active:scale-[0.99] text-slate-700 dark:text-slate-200 flex items-center justify-center gap-2 font-semibold text-base transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
      >
        <Plus className="w-6 h-6" strokeWidth={2} aria-hidden="true" />
        <span>Asignar unidad a Box</span>
      </button>
    </div>
  );
};
