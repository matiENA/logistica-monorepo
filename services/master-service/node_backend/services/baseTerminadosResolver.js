const { inArray, or, desc } = require('drizzle-orm');
const { db: drizzleDb } = require('../planeacion/db/index.js');
const { circuitos } = require('../planeacion/db/schema.js');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(val) {
    return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function toIsoString(val) {
    if (!val) return null;
    if (val instanceof Date) {
        return Number.isNaN(val.getTime()) ? null : val.toISOString();
    }
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toTimestampMs(val) {
    if (!val) return -1;
    const d = val instanceof Date ? val : new Date(val);
    const ms = d.getTime();
    return Number.isNaN(ms) ? -1 : ms;
}

/**
 * Indexa circuitos de base.circuitos por tractor_id y semi_id:
 * - Si el activo tiene cualquier circuito abierto (egreso_at IS NULL), se marca como abierto.
 * - Si no tiene circuito abierto, se conserva el último circuito cerrado (mayor egreso_at),
 *   preservando su archived_at para distinguir los que siguen en columna TERMINADOS
 *   (archived_at IS NULL) de los que ya tuvieron salida definitiva (archived_at IS NOT NULL).
 */
function computeTerminadosByAssets(circuitoRows) {
    const openTractors = new Set();
    const openSemis = new Set();
    const latestClosedByTractor = new Map();
    const latestClosedBySemi = new Map();

    for (const row of circuitoRows || []) {
        const tractorId = row.tractorId || row.tractor_id || null;
        const semiId = row.semiId || row.semi_id || null;
        const egresoAt = row.egresoAt ?? row.egreso_at ?? null;
        const archivedAt = row.archivedAt ?? row.archived_at ?? null;
        const cierreMotivo = row.cierreMotivo ?? row.cierre_motivo ?? null;
        const circuitoId = row.id || row.circuito_id || null;

        if (!egresoAt) {
            if (tractorId) openTractors.add(String(tractorId));
            if (semiId) openSemis.add(String(semiId));
            continue;
        }

        const egresoMs = toTimestampMs(egresoAt);
        const egresoIso = toIsoString(egresoAt);
        if (!egresoIso) continue;

        const entry = {
            circuito_id: circuitoId ? String(circuitoId) : null,
            egreso_at: egresoIso,
            egreso_ms: egresoMs,
            archived_at: toIsoString(archivedAt),
            cierre_motivo: cierreMotivo ? String(cierreMotivo) : null,
        };

        if (tractorId) {
            const key = String(tractorId);
            const prev = latestClosedByTractor.get(key);
            if (!prev || entry.egreso_ms > prev.egreso_ms) {
                latestClosedByTractor.set(key, entry);
            }
        }

        if (semiId) {
            const key = String(semiId);
            const prev = latestClosedBySemi.get(key);
            if (!prev || entry.egreso_ms > prev.egreso_ms) {
                latestClosedBySemi.set(key, entry);
            }
        }
    }

    return {
        openTractors,
        openSemis,
        latestClosedByTractor,
        latestClosedBySemi,
    };
}

/**
 * Compara las FKs (tractor_id / semi_id) de una unidad de schema public contra el estado
 * de último circuito en base.circuitos.
 * Regla:
 * - Si tractor o semi tiene un circuito abierto en base.circuitos -> base_terminado = false.
 * - Si no hay circuito abierto y el último circuito egresado sigue vigente en TERMINADOS
 *   (archived_at IS NULL) -> base_terminado = true con el egreso_at más reciente.
 * - Si el último circuito egresado ya tuvo salida de TERMINADOS (archived_at IS NOT NULL) -> base_terminado = false.
 */
function resolveUnitTerminadoStatus(unit, state) {
    const tractorId = unit?.tractor_id ? String(unit.tractor_id) : null;
    const semiId = unit?.semi_id ? String(unit.semi_id) : null;

    if (
        (tractorId && state.openTractors.has(tractorId)) ||
        (semiId && state.openSemis.has(semiId))
    ) {
        return {
            base_terminado: false,
            base_egreso_at: null,
            base_cierre_motivo: null,
            base_circuito_id: null,
        };
    }

    const closedTractor = tractorId ? state.latestClosedByTractor.get(tractorId) || null : null;
    const closedSemi = semiId ? state.latestClosedBySemi.get(semiId) || null : null;

    let best = null;
    if (closedTractor && closedSemi) {
        best = closedTractor.egreso_ms >= closedSemi.egreso_ms ? closedTractor : closedSemi;
    } else {
        best = closedTractor || closedSemi;
    }

    if (!best || best.archived_at) {
        return {
            base_terminado: false,
            base_egreso_at: null,
            base_cierre_motivo: null,
            base_circuito_id: null,
        };
    }

    return {
        base_terminado: true,
        base_egreso_at: best.egreso_at,
        base_cierre_motivo: best.cierre_motivo,
        base_circuito_id: best.circuito_id,
    };
}

/**
 * Enriquece filas de public.view_flota_operativa con estado de último circuito terminado
 * usando 1 única consulta Drizzle sobre base.circuitos (0 tablas/vistas nuevas en public).
 * Degrada silenciosamente a base_terminado=false si Drizzle o base.circuitos no están disponibles.
 */
async function enrichFlotaWithBaseTerminados(flotaRows, deps = {}) {
    if (!Array.isArray(flotaRows) || flotaRows.length === 0) {
        return flotaRows || [];
    }

    const tractorIdSet = new Set();
    const semiIdSet = new Set();

    for (const row of flotaRows) {
        if (isUuid(row?.tractor_id)) tractorIdSet.add(row.tractor_id.trim());
        if (isUuid(row?.semi_id)) semiIdSet.add(row.semi_id.trim());
    }

    const tractorIds = Array.from(tractorIdSet);
    const semiIds = Array.from(semiIdSet);
    const orm = deps.drizzleDb !== undefined ? deps.drizzleDb : drizzleDb;

    if (!orm || (tractorIds.length === 0 && semiIds.length === 0)) {
        return flotaRows.map((row) => ({
            ...row,
            base_terminado: false,
            base_egreso_at: null,
            base_cierre_motivo: null,
            base_circuito_id: null,
        }));
    }

    try {
        const conditions = [];
        if (tractorIds.length > 0) conditions.push(inArray(circuitos.tractorId, tractorIds));
        if (semiIds.length > 0) conditions.push(inArray(circuitos.semiId, semiIds));

        const circuitoRows = await orm
            .select({
                id: circuitos.id,
                tractorId: circuitos.tractorId,
                semiId: circuitos.semiId,
                egresoAt: circuitos.egresoAt,
                archivedAt: circuitos.archivedAt,
                cierreMotivo: circuitos.cierreMotivo,
            })
            .from(circuitos)
            .where(conditions.length === 1 ? conditions[0] : or(...conditions))
            .orderBy(desc(circuitos.egresoAt));

        const state = computeTerminadosByAssets(circuitoRows);

        return flotaRows.map((row) => ({
            ...row,
            ...resolveUnitTerminadoStatus(row, state),
        }));
    } catch (err) {
        console.warn('⚠️ [baseTerminadosResolver] No se pudo cruzar base.circuitos; devolviendo flota public pura:', err.message);
        return flotaRows.map((row) => ({
            ...row,
            base_terminado: false,
            base_egreso_at: null,
            base_cierre_motivo: null,
            base_circuito_id: null,
        }));
    }
}

module.exports = {
    computeTerminadosByAssets,
    resolveUnitTerminadoStatus,
    enrichFlotaWithBaseTerminados,
};
