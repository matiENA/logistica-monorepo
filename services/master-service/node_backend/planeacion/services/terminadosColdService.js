'use strict';

const { and, desc, eq, ilike, or, sql } = require('drizzle-orm');
const { db } = require('../db/index.js');
const { circuitosCold } = require('../db/schema.js');
const reactivityHub = require('../../utils/reactivityHub');

const SAFE_INTERVAL_REGEX = /^\d+\s+(minutes?|hours?|days?|weeks?|months?)$/i;
const PERIODO_MES_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeInterval(raw, fallback) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    return SAFE_INTERVAL_REGEX.test(clean) ? clean : fallback;
}

/**
 * Ejecuta la función ACID base.fn_archivar_terminados_cold(p_retencion_archivados, p_retencion_colgados).
 * Mueve circuitos cerrados fuera de la ventana caliente hacia base.circuitos_cold con snapshots JSONB
 * y purga atómicamente sus filas en las tablas calientes de base.
 */
async function ejecutarArchivadoTerminadosCold({
    retencionArchivados = '7 days',
    retencionColgados = '14 days',
    ioPlaneacion = null,
    hotRamService = null,
} = {}) {
    if (!db) {
        return {
            ok: false,
            skipped: true,
            reason: 'DATABASE_URL no configurada',
            archived_circuitos: 0,
            archived_ubicaciones: 0,
            archived_intervenciones: 0,
            archived_notas: 0,
            retired_from_terminados: 0,
        };
    }

    const retArch = sanitizeInterval(retencionArchivados, '7 days');
    const retColg = sanitizeInterval(retencionColgados, '14 days');

    const res = await db.execute(
        sql`SELECT archived_circuitos, archived_ubicaciones, archived_intervenciones, archived_notas, retired_from_terminados, oldest_egreso_at, newest_egreso_at
            FROM base.fn_archivar_terminados_cold(${retArch}::interval, ${retColg}::interval)`
    );

    const row = res.rows?.[0] || {};
    const summary = {
        ok: true,
        retencion_archivados: retArch,
        retencion_colgados: retColg,
        archived_circuitos: Number(row.archived_circuitos || 0),
        archived_ubicaciones: Number(row.archived_ubicaciones || 0),
        archived_intervenciones: Number(row.archived_intervenciones || 0),
        archived_notas: Number(row.archived_notas || 0),
        retired_from_terminados: Number(row.retired_from_terminados || 0),
        oldest_egreso_at: row.oldest_egreso_at ? new Date(String(row.oldest_egreso_at)).toISOString() : null,
        newest_egreso_at: row.newest_egreso_at ? new Date(String(row.newest_egreso_at)).toISOString() : null,
    };

    if (summary.retired_from_terminados > 0) {
        try {
            const svc = hotRamService || require('./hotRamBaseService').hotRamBaseService;
            svc.invalidate();
            await svc.hydrateBoard();
        } catch (err) {
            console.warn('⚠️ [TerminadosCold] Error re-hidratando Hot RAM tras sweep:', err.message);
        }
        if (ioPlaneacion) {
            ioPlaneacion.emit('planeacion_board_updated', {
                action: 'COLD_SWEEP',
                archived_circuitos: summary.archived_circuitos,
                retired_from_terminados: summary.retired_from_terminados,
                updatedAt: Date.now(),
            });
        }
        reactivityHub.emitInvalidation({ scope: 'flota', action: 'COLD_SWEEP' });
    }

    return summary;
}

/**
 * Consulta C2 On-Demand paginada sobre base.circuitos_cold vía Drizzle ORM.
 */
async function listarTerminadosCold({
    periodoMes = null,
    search = null,
    tractorId = null,
    semiId = null,
    limit = 50,
    offset = 0,
    drizzleDb = undefined,
} = {}) {
    const orm = drizzleDb !== undefined ? drizzleDb : db;
    if (!orm) {
        return { total: 0, items: [] };
    }

    const limitNum = Math.min(Math.max(parseInt(String(limit), 10) || 50, 1), 200);
    const offsetNum = Math.max(parseInt(String(offset), 10) || 0, 0);

    const conditions = [];
    if (periodoMes && PERIODO_MES_REGEX.test(String(periodoMes).trim())) {
        conditions.push(eq(circuitosCold.periodoMes, String(periodoMes).trim()));
    }
    if (tractorId && UUID_REGEX.test(String(tractorId).trim())) {
        conditions.push(eq(circuitosCold.tractorId, String(tractorId).trim()));
    }
    if (semiId && UUID_REGEX.test(String(semiId).trim())) {
        conditions.push(eq(circuitosCold.semiId, String(semiId).trim()));
    }
    if (search && String(search).trim().length > 0) {
        const pattern = `%${String(search).trim()}%`;
        conditions.push(
            or(
                ilike(circuitosCold.tractorPatente, pattern),
                ilike(circuitosCold.semiPatente, pattern),
                ilike(circuitosCold.nUte, pattern),
                ilike(circuitosCold.bajaCoordNombre, pattern)
            )
        );
    }

    const whereExpr = conditions.length === 0
        ? undefined
        : conditions.length === 1
        ? conditions[0]
        : and(...conditions);

    const [countRows, rows] = await Promise.all([
        orm
            .select({ total: sql`COUNT(*)::int` })
            .from(circuitosCold)
            .where(whereExpr),
        orm
            .select()
            .from(circuitosCold)
            .where(whereExpr)
            .orderBy(desc(circuitosCold.egresoAt))
            .limit(limitNum)
            .offset(offsetNum),
    ]);

    const total = Number(countRows?.[0]?.total || 0);
    const items = (rows || []).map((r) => ({
        circuito_id: String(r.id),
        parent_circuito_id: r.parentCircuitoId ? String(r.parentCircuitoId) : null,
        unidad_id: r.unidadId ? String(r.unidadId) : null,
        n_ute: r.nUte || '',
        tractor_id: r.tractorId ? String(r.tractorId) : null,
        tractor_plate: r.tractorPatente || '',
        tractor_n: r.tractorN ?? null,
        semi_id: r.semiId ? String(r.semiId) : null,
        semi_plate: r.semiPatente || '',
        semi_n: r.semiN ?? null,
        modalidad_tracking: r.modalidadTracking || 'CONJUNTO',
        desenganchado: Boolean(r.desenganchado),
        ingreso_at: r.ingresoAt ? new Date(r.ingresoAt).toISOString() : null,
        desunion_at: r.desunionAt ? new Date(r.desunionAt).toISOString() : null,
        reenganche_at: r.reengancheAt ? new Date(r.reengancheAt).toISOString() : null,
        egreso_at: r.egresoAt ? new Date(r.egresoAt).toISOString() : null,
        salida_terminados_at: r.salidaTerminadosAt ? new Date(r.salidaTerminadosAt).toISOString() : null,
        cierre_motivo: r.cierreMotivo ?? null,
        alta_actor_nombre: r.altaActorNombre || '',
        baja_coord_nombre: r.bajaCoordNombre || '',
        ubicaciones_snapshot: Array.isArray(r.ubicacionesSnapshot) ? r.ubicacionesSnapshot : [],
        intervenciones_snapshot: Array.isArray(r.intervencionesSnapshot) ? r.intervencionesSnapshot : [],
        notas_snapshot: Array.isArray(r.notasSnapshot) ? r.notasSnapshot : [],
        periodo_mes: r.periodoMes,
        cold_archived_at: r.coldArchivedAt ? new Date(r.coldArchivedAt).toISOString() : null,
    }));

    return {
        total,
        limit: limitNum,
        offset: offsetNum,
        hay_mas: offsetNum + items.length < total,
        items,
    };
}

/**
 * Obtiene circuitos históricos en base.circuitos_cold para un tractor/semi (continuidad C2 en /trayectoria).
 */
async function obtenerCircuitosColdPorActivos({ tractorId = null, semiId = null, drizzleDb = undefined } = {}) {
    const orm = drizzleDb !== undefined ? drizzleDb : db;
    const cleanT = typeof tractorId === 'string' && UUID_REGEX.test(tractorId.trim()) ? tractorId.trim() : null;
    const cleanS = typeof semiId === 'string' && UUID_REGEX.test(semiId.trim()) ? semiId.trim() : null;
    if (!orm || (!cleanT && !cleanS)) {
        return [];
    }

    const conds = [];
    if (cleanT) conds.push(eq(circuitosCold.tractorId, cleanT));
    if (cleanS) conds.push(eq(circuitosCold.semiId, cleanS));

    return await orm
        .select()
        .from(circuitosCold)
        .where(conds.length === 1 ? conds[0] : or(...conds))
        .orderBy(desc(circuitosCold.egresoAt))
        .limit(100);
}

/**
 * Scheduler periódico (default 24h) para mantener livianas las tablas calientes de base.
 */
function iniciarArchivadorTerminadosCold(
    intervaloMs = 24 * 60 * 60 * 1000,
    { retencionArchivados = '7 days', retencionColgados = '14 days', ioPlaneacion = null } = {}
) {
    if (!db) return null;

    const runSweep = async () => {
        try {
            const res = await ejecutarArchivadoTerminadosCold({
                retencionArchivados,
                retencionColgados,
                ioPlaneacion,
            });
            if (res.archived_circuitos > 0) {
                console.log(
                    `🧊 [TerminadosCold] Archivados ${res.archived_circuitos} circuitos (${res.archived_ubicaciones} ubicaciones, ${res.archived_intervenciones} intervenciones, ${res.archived_notas} notas).`
                );
            }
        } catch (err) {
            console.warn('⚠️ [TerminadosCold] Advertencia en ciclo automático:', err.message);
        }
    };

    const bootTimer = setTimeout(runSweep, 60 * 1000);
    if (bootTimer.unref) bootTimer.unref();

    const intervalTimer = setInterval(runSweep, intervaloMs);
    if (intervalTimer.unref) intervalTimer.unref();

    return { bootTimer, intervalTimer };
}

module.exports = {
    sanitizeInterval,
    ejecutarArchivadoTerminadosCold,
    listarTerminadosCold,
    obtenerCircuitosColdPorActivos,
    iniciarArchivadorTerminadosCold,
};
