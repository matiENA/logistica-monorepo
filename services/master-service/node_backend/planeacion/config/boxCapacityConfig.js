"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_ACTIVE_PER_BOX_ESTADO = void 0;
/**
 * Cupo máximo de registros activos simultáneos en `base.ubicacion` por (box_id, estado).
 * Regla vigente: 2 por estado -> 4 lugares máx. por box (2 adentro + 2 afuera).
 * Zonas sin boxes físicos (`box_id IS NULL`) quedan exentas de cupo.
 *
 * Para revertir a 1 por estado (2 lugares máx. por box: 1 adentro + 1 afuera):
 * ver `procesos/cupo_boxes_reversion_2_a_1.md` en la bóveda Obsidian `db`.
 */
exports.MAX_ACTIVE_PER_BOX_ESTADO = 2;
