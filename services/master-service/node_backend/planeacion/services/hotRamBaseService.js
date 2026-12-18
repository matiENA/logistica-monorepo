"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.hotRamBaseService = exports.ForbiddenError = exports.NotFoundError = exports.ConflictError = void 0;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_perf_hooks_1 = require("node:perf_hooks");
const pg_1 = require("pg");
const drizzle_orm_1 = require("drizzle-orm");
const index_js_1 = require("../db/index.js");
const schema_js_1 = require("../db/schema.js");
const terminadosColdService = require("./terminadosColdService.js");
const boxCapacityConfig_js_1 = require("../config/boxCapacityConfig.js");
const planeacionAuthService_js_1 = require("./planeacionAuthService.js");
function isCircuitoAbierto(c) {
    return Boolean(c && !c.egresoAt && !c.egreso_at);
}
function normalizeProcesoAlcance(raw) {
    const val = String(raw || '').trim().toUpperCase();
    if (val === 'TRACTOR' || val === 'SEMI')
        return val;
    return 'CONJUNTO';
}
function resolveEffectiveAlcance(circ, requestedAlcance, inputAssets) {
    if (requestedAlcance !== undefined && requestedAlcance !== null && String(requestedAlcance).trim() !== '') {
        return normalizeProcesoAlcance(requestedAlcance);
    }
    if (circ?.desenganchado) {
        if (inputAssets?.tractorId && !inputAssets?.semiId)
            return 'TRACTOR';
        if (inputAssets?.semiId && !inputAssets?.tractorId)
            return 'SEMI';
    }
    return 'CONJUNTO';
}
class ConflictError extends Error {
    statusCode = 409;
    constructor(message) {
        super(message);
        this.name = 'ConflictError';
    }
}
exports.ConflictError = ConflictError;
class NotFoundError extends Error {
    statusCode = 404;
    constructor(message) {
        super(message);
        this.name = 'NotFoundError';
    }
}
exports.NotFoundError = NotFoundError;
class ForbiddenError extends Error {
    statusCode = 403;
    constructor(message) {
        super(message);
        this.name = 'ForbiddenError';
    }
}
exports.ForbiddenError = ForbiddenError;
function normalizeDominioKey(raw) {
    return String(raw || '')
        .trim()
        .replace(/[^a-z0-9]/gi, '')
        .toUpperCase();
}
function normalizeCircuitoNumero(raw, fieldLabel) {
    if (raw === null || raw === undefined)
        return null;
    const trimmed = String(raw).trim();
    if (!trimmed)
        return null;
    if (!/^\d{1,5}$/.test(trimmed)) {
        throw new ConflictError(`${fieldLabel} debe contener únicamente dígitos numéricos (máximo 5 caracteres).`);
    }
    return trimmed;
}
const CATALOG_TTL_MS = 5 * 60 * 1000;
class HotRamBaseService {
    instanceId = node_crypto_1.default.randomBytes(6).toString('hex');
    cache = null;
    cacheVersion = 0;
    cachedCatalog = null;
    catalogRefreshingPromise = null;
    refreshingPromise = null;
    refreshingVersion = -1;
    refreshingForceCatalog = false;
    lastCatalogRefresh = 0;
    runtimeIndex = null;
    crossSyncStarted = false;
    crossSyncClient = null;
    crossSyncDebounceTimer = null;
    crossSyncReconnectTimer = null;
    crossSyncNeedsCatalog = false;
    crossSyncRetryDelayMs = 2000;
    getInstanceId() {
        return this.instanceId;
    }
    getCacheVersion() {
        return this.cacheVersion;
    }
    /**
     * Ejecuta una transacción de escritura etiquetada con `app.instance_id` (transaction-local,
     * 100% compatible con Supavisor Transaction Mode 6543) para filtrar ecos propios en LISTEN/NOTIFY.
     */
    runWriteTx(fn) {
        return index_js_1.db.transaction(async (tx) => {
            await tx.execute((0, drizzle_orm_1.sql) `SELECT set_config('app.instance_id', ${this.instanceId}, true)`);
            return fn(tx);
        });
    }
    resolveUserIdByName(name) {
        if (!name || !this.runtimeIndex)
            return null;
        return this.runtimeIndex.userNameToIdMap.get(name.trim().toLowerCase()) || null;
    }
    getDefaultCoordinatorId() {
        return this.runtimeIndex?.defaultCoordinatorId || null;
    }
    isCatalogFresh() {
        return Boolean(this.cachedCatalog && this.runtimeIndex && Date.now() - this.lastCatalogRefresh <= CATALOG_TTL_MS);
    }
    /**
     * Verifica jerarquía de autorización estricta contra base.user_coordinacion.
     * Resolución O(1) en Hot RAM C1 con TTL (CATALOG_TTL_MS) y fallback DB.
     */
    async isCoordinacionUserAuthorized(userId) {
        const cleanId = (userId || '').trim();
        if (!cleanId)
            return false;
        if (this.isCatalogFresh() && this.runtimeIndex?.coordUserIds.has(cleanId)) {
            return true;
        }
        const { index } = await this.ensureRuntimeIndex();
        if (index.coordUserIds.has(cleanId)) {
            return true;
        }
        const check = await this.verificarAccesoCoordinacion(cleanId, true);
        return Boolean(check.authorized);
    }
    /**
     * Verifica autorización de usuario de taller contra base.usuarios_taller.
     * Resolución O(1) en Hot RAM C1 con TTL (CATALOG_TTL_MS) y fallback DB.
     */
    async isTallerUserAuthorized(userId) {
        const cleanId = (userId || '').trim();
        if (!cleanId)
            return false;
        if (this.isCatalogFresh() && this.runtimeIndex?.tallerUsersMetaMap.has(cleanId)) {
            return true;
        }
        const { index } = await this.ensureRuntimeIndex();
        if (index.tallerUsersMetaMap.has(cleanId)) {
            return true;
        }
        const check = await this.verificarAccesoTaller(cleanId, true);
        return Boolean(check.authorized);
    }
    /**
     * Verifica autorización estricta de Encargado de Zona (base.usuarios_taller con rol='encargado_zona').
     * Resolución O(1) en Hot RAM C1 con TTL (CATALOG_TTL_MS).
     */
    async isEncargadoZonaAuthorized(userId) {
        const cleanId = (userId || '').trim();
        if (!cleanId) {
            return {
                authorized: false,
                existsInTaller: false,
                role: null,
                nombre_usuario: null,
                zone_id: null,
                zone_name: null,
            };
        }
        const resolveFromIndex = (idx, meta) => {
            const boxMeta = meta.box_id ? idx.boxesMap.get(meta.box_id) : null;
            const resolvedZoneId = meta.zone_id || boxMeta?.zone_id || null;
            const resolvedZoneName = resolvedZoneId
                ? idx.zonesMap.get(resolvedZoneId) || boxMeta?.zone_name || null
                : null;
            return {
                authorized: meta.rol === 'encargado_zona',
                existsInTaller: true,
                role: meta.rol,
                nombre_usuario: idx.usersMap.get(cleanId) ?? null,
                zone_id: resolvedZoneId,
                zone_name: resolvedZoneName,
            };
        };
        const cached = this.isCatalogFresh() ? this.runtimeIndex?.tallerUsersMetaMap.get(cleanId) : null;
        if (cached && this.runtimeIndex) {
            return resolveFromIndex(this.runtimeIndex, cached);
        }
        const { index } = await this.ensureRuntimeIndex();
        const hydrated = index.tallerUsersMetaMap.get(cleanId);
        if (hydrated) {
            return resolveFromIndex(index, hydrated);
        }
        const check = await this.verificarAccesoTaller(cleanId, true);
        if (!check.authorized || !check.user) {
            return {
                authorized: false,
                existsInTaller: false,
                role: null,
                nombre_usuario: null,
                zone_id: null,
                zone_name: null,
            };
        }
        return {
            authorized: check.user.rol === 'encargado_zona',
            existsInTaller: true,
            role: check.user.rol,
            nombre_usuario: check.user.nombre_usuario ?? null,
            zone_id: check.user.zone_id ?? null,
            zone_name: check.user.zone_name ?? null,
        };
    }
    computeEtag(payload) {
        return `"${node_crypto_1.default.createHash('sha1').update(JSON.stringify(payload)).digest('hex')}"`;
    }
    computeBoardEtag(activos, holds, circuitos_abiertos, catalog, circuitos_timelines = {}) {
        return this.computeEtag({
            activos,
            holds,
            circuitos_abiertos,
            circuitos_timelines,
            zones: catalog.zones,
            boxes: catalog.boxes,
            estacionamientos: catalog.estacionamientos || [],
        });
    }
    resolveModalidad(trId, smId) {
        if (trId && smId)
            return 'EQUIPO_ACOPLADO';
        if (trId && !smId)
            return 'SOLO_TRACTOR';
        if (!trId && smId)
            return 'SOLO_SEMI';
        return 'UNIDAD';
    }
    resolveEstado(llegadaZonaAt, ingresoBoxAt, salidaAt) {
        if (salidaAt)
            return 'FINALIZADO';
        if (ingresoBoxAt)
            return 'EN_PROCESO';
        if (llegadaZonaAt)
            return 'EN_ESPERA';
        return 'PREASIGNADO';
    }
    normalizeBoxEstado(raw) {
        if (typeof raw !== 'string')
            return null;
        const normalized = raw.trim().toLowerCase();
        if (normalized === 'adentro' || normalized === 'afuera') {
            return normalized;
        }
        return null;
    }
    /**
     * Fuente única en BFF (Hot RAM C1 + On-Demand C2) para el usuario responsable de una ubicación/etapa:
     * prioriza `encargado_nombre` y usa `usuarios_nombres` como fallback cuando no hubo encargado explícito.
     */
    resolveResponsableLabel(encargadoNombre, usuariosNombres) {
        const cleanEncargado = encargadoNombre?.trim();
        if (cleanEncargado)
            return cleanEncargado;
        const cleanUsers = usuariosNombres.map((u) => u.trim()).filter(Boolean);
        return cleanUsers.length > 0 ? cleanUsers.join(', ') : null;
    }
    /**
     * Construye el mapeo relacional O(1) en Hot RAM C1 para renderizado de /taller (TALLER YC.md):
     * - "RESERVADO EN BOX" -> "RESERVADO"
     * - "TRABAJANDO" -> denominación de la zona (zone_name)
     * - Mapeo de los boxes contenidos en la zona, cada uno dividido en `adentro` y `afuera`.
     */
    buildTallerZoneMaps(catalog, activos) {
        const map = new Map();
        const boxesByZone = new Map();
        for (const b of catalog.boxes) {
            const boxItem = {
                id: b.id,
                box_name: b.box_name,
                permite_adentro: b.permite_adentro,
                permite_afuera: b.permite_afuera,
            };
            const list = boxesByZone.get(b.zone_id);
            if (list)
                list.push(boxItem);
            else
                boxesByZone.set(b.zone_id, [boxItem]);
        }
        for (const list of boxesByZone.values()) {
            list.sort((a, b) => a.box_name.localeCompare(b.box_name, 'es', { numeric: true, sensitivity: 'base' }));
        }
        const boxSlotLookup = new Map();
        for (const z of catalog.zones) {
            const zoneBoxes = boxesByZone.get(z.id) || [];
            const slots = zoneBoxes.map((b) => {
                const slot = {
                    box_id: b.id,
                    box_name: b.box_name,
                    permite_adentro: b.permite_adentro,
                    permite_afuera: b.permite_afuera,
                    max_por_estado: boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO,
                    adentro_ocupados: 0,
                    afuera_ocupados: 0,
                    adentro_disponible: b.permite_adentro !== false,
                    afuera_disponible: b.permite_afuera !== false,
                    adentro: [],
                    afuera: [],
                };
                boxSlotLookup.set(b.id, slot);
                return slot;
            });
            map.set(z.id, {
                zone_id: z.id,
                zone_name: z.zone_name,
                etapa_labels: {
                    reservado: 'RESERVADO',
                    trabajando: z.zone_name,
                    terminado: 'TERMINADO',
                    pendiente: 'PENDIENTE',
                },
                boxes: slots,
                sin_box: {
                    adentro: [],
                    afuera: [],
                },
            });
        }
        for (const card of activos) {
            if (card.estado_proceso !== 'EN_PROCESO')
                continue;
            const zoneMap = map.get(card.zone_id);
            if (!zoneMap)
                continue;
            const bucket = card.estado === 'afuera' ? 'afuera' : 'adentro';
            const slot = card.box_id ? boxSlotLookup.get(card.box_id) : undefined;
            if (slot) {
                slot[bucket].push(card);
                slot.adentro_ocupados = slot.adentro.length;
                slot.afuera_ocupados = slot.afuera.length;
                slot.adentro_disponible =
                    slot.permite_adentro !== false &&
                        slot.adentro.length < boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO;
                slot.afuera_disponible =
                    slot.permite_afuera !== false &&
                        slot.afuera.length < boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO;
            }
            else {
                zoneMap.sin_box[bucket].push(card);
            }
        }
        return map;
    }
    isPendingRow(row) {
        return !row.llegadaZonaAt && !row.ingresoBoxAt && !row.salidaAt && !row.anuladoAt;
    }
    isRowPendingAny(row) {
        return !(row.llegadaZonaAt ?? row.llegada_zona_at) &&
            !(row.ingresoBoxAt ?? row.ingreso_box_at) &&
            !(row.salidaAt ?? row.salida_at) &&
            !(row.anuladoAt ?? row.anulado_at);
    }
    collapseContiguousZoneTimeline(steps) {
        const result = [];
        for (const step of steps) {
            const prev = result[result.length - 1];
            const canCollapse = Boolean(prev &&
                prev.alcance === step.alcance &&
                prev.zone_id === step.zone_id &&
                prev.status === 'TERMINADO' &&
                (step.status === 'TERMINADO' || step.status === 'EN_CURSO'));
            if (canCollapse) {
                result[result.length - 1] = step;
            }
            else {
                result.push(step);
            }
        }
        return result;
    }
    async resolveIntervencionesEncargados(encargadosIds, encargadoId, zoneId, index, tx = null) {
        const rawIds = [];
        if (Array.isArray(encargadosIds) && encargadosIds.length > 0) {
            for (const id of encargadosIds) {
                const clean = typeof id === 'string' ? id.trim() : '';
                if (clean)
                    rawIds.push(clean);
            }
        }
        else if (typeof encargadoId === 'string' && encargadoId.trim()) {
            rawIds.push(encargadoId.trim());
        }
        if (rawIds.length > 0) {
            const unique = [];
            const seen = new Set();
            for (const uid of rawIds) {
                const valid = await this.resolveValidEncargadoId(uid, zoneId, index, tx);
                if (valid && !seen.has(valid)) {
                    seen.add(valid);
                    unique.push(valid);
                }
            }
            return unique.length > 0 ? unique : [null];
        }
        const zoneEncargados = new Set();
        for (const meta of index.tallerUsersMetaMap.values()) {
            if (meta.rol === 'encargado_zona' && meta.zone_id === zoneId) {
                zoneEncargados.add(meta.id);
            }
        }
        if (zoneEncargados.size === 1) {
            return Array.from(zoneEncargados);
        }
        // Zonas con 0 encargados configurados registran 1 fila de asignación con encargado_id NULL
        return [null];
    }
    async upsertCircuitosIntervenciones(tx, params) {
        const rawIds = Array.isArray(params.encargadosIds) && params.encargadosIds.length > 0
            ? params.encargadosIds
            : [null];
        const existingOpenRes = await tx.execute((0, drizzle_orm_1.sql) `
          SELECT id, orden, encargado_id, asignado_at
          FROM base.circuitos_intervenciones
          WHERE circuito_id = ${params.circuitoId}::uuid
            AND alcance = ${params.alcance}::text
            AND zone_id = ${params.zoneId}::uuid
            AND termino_at IS NULL
            AND anulado_at IS NULL
          ORDER BY asignado_at ASC, id ASC
        `);
        let resolvedOrden = existingOpenRes.rows.find((r) => r.orden !== null && r.orden !== undefined)?.orden ?? null;
        if (resolvedOrden === null) {
            if (typeof params.orden === 'number' && Number.isFinite(params.orden) && params.orden >= 1) {
                resolvedOrden = Math.trunc(params.orden);
            }
            else {
                const maxOrdRes = await tx.execute((0, drizzle_orm_1.sql) `
                  SELECT COALESCE(MAX(COALESCE(orden, 0)), 0)::int AS max_ord
                  FROM base.circuitos_intervenciones
                  WHERE circuito_id = ${params.circuitoId}::uuid
                    AND termino_at IS NULL
                    AND anulado_at IS NULL
                `);
                resolvedOrden = Math.max(1, Number(maxOrdRes.rows[0]?.max_ord || 0) + 1);
            }
        }
        // Si ya existía una fila genérica con encargado_id IS NULL y ahora se asignan encargados reales, anular la genérica abierta
        const hasSpecificEncargados = rawIds.some((id) => Boolean(id));
        if (hasSpecificEncargados) {
            await tx.execute((0, drizzle_orm_1.sql) `
              UPDATE base.circuitos_intervenciones
              SET anulado_at = now(),
                  updated_at = now()
              WHERE circuito_id = ${params.circuitoId}::uuid
                AND alcance = ${params.alcance}::text
                AND zone_id = ${params.zoneId}::uuid
                AND encargado_id IS NULL
                AND termino_at IS NULL
                AND anulado_at IS NULL
            `);
        }
        const newlyAssignedEncargadoIds = [];
        for (const encargadoId of rawIds) {
            const insRes = await tx.execute((0, drizzle_orm_1.sql) `
              INSERT INTO base.circuitos_intervenciones (
                circuito_id, alcance, zone_id, encargado_id, orden
              ) VALUES (
                ${params.circuitoId}::uuid,
                ${params.alcance}::text,
                ${params.zoneId}::uuid,
                ${encargadoId}::uuid,
                ${resolvedOrden}::smallint
              )
              ON CONFLICT (
                circuito_id,
                alcance,
                zone_id,
                COALESCE(encargado_id, '00000000-0000-0000-0000-000000000000'::uuid)
              ) WHERE termino_at IS NULL AND anulado_at IS NULL
              DO NOTHING
              RETURNING encargado_id
            `);
            const insertedEncargadoId = insRes.rows[0]?.encargado_id;
            if (insertedEncargadoId) {
                newlyAssignedEncargadoIds.push(String(insertedEncargadoId));
            }
        }
        const firstOpenRes = await tx.execute((0, drizzle_orm_1.sql) `
          SELECT id, circuito_id, alcance, zone_id, encargado_id, orden, asignado_at, updated_at
          FROM base.circuitos_intervenciones
          WHERE circuito_id = ${params.circuitoId}::uuid
            AND alcance = ${params.alcance}::text
            AND zone_id = ${params.zoneId}::uuid
            AND termino_at IS NULL
            AND anulado_at IS NULL
          ORDER BY asignado_at ASC, id ASC
          LIMIT 1
        `);
        const r = firstOpenRes.rows[0];
        return r
            ? {
                id: String(r.id),
                circuitoId: String(r.circuito_id),
                alcance: normalizeProcesoAlcance(r.alcance),
                zoneId: String(r.zone_id),
                encargadoId: r.encargado_id ? String(r.encargado_id) : null,
                orden: r.orden !== null && r.orden !== undefined ? Number(r.orden) : resolvedOrden,
                asignadoAt: this.toDateOrNull(r.asignado_at) || new Date(),
                updatedAt: this.toDateOrNull(r.updated_at) || new Date(),
                newlyAssignedEncargadoIds: Array.from(new Set(newlyAssignedEncargadoIds)),
            }
            : null;
    }
    async resolveTallerActorMeta(actorUsuarioId, index, tx = null) {
        const cleanId = (actorUsuarioId || '').trim();
        if (!cleanId)
            return null;
        const cached = index.tallerUsersMetaMap.get(cleanId);
        if (cached)
            return cached;
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId)) {
            return null;
        }
        const res = tx
            ? await tx.execute((0, drizzle_orm_1.sql) `SELECT
         ut.id,
         ut.auth_user_id,
         ut.rol,
         ut.box_id,
         ut.box_ids,
         COALESCE(ut.zone_id, b.zone_id) AS zone_id
       FROM base.usuarios_taller ut
       LEFT JOIN base.boxes b ON b.id = ut.box_id
       WHERE ut.id = ${cleanId}::uuid OR ut.auth_user_id = ${cleanId}::uuid
       LIMIT 1;`)
            : await index_js_1.pool.query(`SELECT
         ut.id,
         ut.auth_user_id,
         ut.rol,
         ut.box_id,
         ut.box_ids,
         COALESCE(ut.zone_id, b.zone_id) AS zone_id
       FROM base.usuarios_taller ut
       LEFT JOIN base.boxes b ON b.id = ut.box_id
       WHERE ut.id = $1::uuid OR ut.auth_user_id = $1::uuid
       LIMIT 1;`, [cleanId]);
        if (res.rows.length === 0)
            return null;
        const row = res.rows[0];
        const normalizedBoxIds = Array.isArray(row.box_ids) && row.box_ids.length > 0
            ? row.box_ids.map(String)
            : row.box_id
                ? [String(row.box_id)]
                : [];
        const meta = {
            id: String(row.id),
            rol: row.rol === 'encargado_zona' ? 'encargado_zona' : 'operario',
            zone_id: row.zone_id ? String(row.zone_id) : null,
            box_id: row.box_id ? String(row.box_id) : normalizedBoxIds[0] ?? null,
            box_ids: normalizedBoxIds,
        };
        index.tallerUsersMetaMap.set(meta.id, meta);
        if (row.auth_user_id) {
            index.tallerUsersMetaMap.set(String(row.auth_user_id), meta);
        }
        return meta;
    }
    async sanitizeAndValidateUsuariosIds(usuariosIds, targetZoneId, restrictToZone, index, tx = null) {
        const resolved = new Set();
        for (const uid of usuariosIds) {
            const meta = index.tallerUsersMetaMap.get(uid) ??
                (await this.resolveTallerActorMeta(uid, index, tx));
            if (!meta) {
                throw new ConflictError('Uno o más usuarios seleccionados no pertenecen a base.usuarios_taller.');
            }
            if (restrictToZone && (!meta.zone_id || meta.zone_id !== targetZoneId)) {
                throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede asignar operarios pertenecientes a su zona.');
            }
            resolved.add(meta.id);
        }
        return Array.from(resolved);
    }
    assertBoxAllowsEstado(index, boxId, estado) {
        if (!boxId || !estado)
            return;
        const boxInfo = index.boxesMap.get(boxId);
        if (!boxInfo) {
            throw new NotFoundError(`El Box indicado (${boxId}) no existe en base.boxes.`);
        }
        if (estado === 'adentro' && !boxInfo.permite_adentro) {
            throw new ConflictError(`El Box ${boxInfo.box_name} no admite posicionamiento ADENTRO.`);
        }
        if (estado === 'afuera' && !boxInfo.permite_afuera) {
            throw new ConflictError(`El Box ${boxInfo.box_name} no admite posicionamiento AFUERA.`);
        }
    }
    async assertBoxSlotCapacityTx(tx, index, boxId, estado, excludeUbicacionId = null) {
        if (!boxId || !estado)
            return;
        this.assertBoxAllowsEstado(index, boxId, estado);
        const boxInfo = index.boxesMap.get(boxId);
        const countRes = excludeUbicacionId
            ? await tx.execute((0, drizzle_orm_1.sql) `SELECT COUNT(*)::int AS cnt
                FROM base.ubicacion
                WHERE box_id = ${boxId}::uuid
                  AND estado = ${estado}::text
                  AND salida_at IS NULL
                  AND anulado_at IS NULL
                  AND id <> ${excludeUbicacionId}::uuid`)
            : await tx.execute((0, drizzle_orm_1.sql) `SELECT COUNT(*)::int AS cnt
                FROM base.ubicacion
                WHERE box_id = ${boxId}::uuid
                  AND estado = ${estado}::text
                  AND salida_at IS NULL
                  AND anulado_at IS NULL`);
        const activeCount = Number(countRes.rows[0]?.cnt || 0);
        if (activeCount >= boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO) {
            throw new ConflictError(`Cupo completo en Box ${boxInfo?.box_name || boxId} (${estado.toUpperCase()} · máx. ${boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO} por estado).`);
        }
    }
    buildRuntimeIndex(catalog, tractoresRows, semisRows, coordUsersRows, tallerUsersMetaRows) {
        const zonesMap = new Map();
        for (const z of catalog.zones)
            zonesMap.set(z.id, z.zone_name);
        const estacionamientosMap = new Map();
        for (const e of catalog.estacionamientos || [])
            estacionamientosMap.set(e.id, e.nombre);
        const boxesMap = new Map();
        for (const b of catalog.boxes) {
            boxesMap.set(b.id, {
                box_name: b.box_name,
                zone_id: b.zone_id,
                zone_name: b.zone_name,
                permite_adentro: b.permite_adentro,
                permite_afuera: b.permite_afuera,
            });
        }
        const usersMap = new Map();
        for (const u of catalog.usuarios)
            usersMap.set(u.id, u.nombre_usuario);
        for (const c of coordUsersRows)
            usersMap.set(c.id, c.nombre_usuario);
        const tallerUsersMetaMap = new Map();
        for (const ut of tallerUsersMetaRows) {
            const normalizedBoxIds = ut.box_ids && ut.box_ids.length > 0 ? ut.box_ids : ut.box_id ? [ut.box_id] : [];
            const meta = {
                id: ut.id,
                rol: ut.rol === 'encargado_zona' ? 'encargado_zona' : 'operario',
                zone_id: ut.zone_id,
                box_id: ut.box_id ?? normalizedBoxIds[0] ?? null,
                box_ids: normalizedBoxIds,
            };
            tallerUsersMetaMap.set(ut.id, meta);
            if (ut.auth_user_id) {
                tallerUsersMetaMap.set(ut.auth_user_id, meta);
            }
        }
        const userNameToIdMap = new Map();
        for (const [id, name] of usersMap.entries()) {
            userNameToIdMap.set(name.trim().toLowerCase(), id);
        }
        const tractoresMap = new Map();
        const tractorIdByDominio = new Map();
        for (const t of tractoresRows) {
            const dom = t.dominio || '';
            tractoresMap.set(t.id, dom);
            const normKey = normalizeDominioKey(dom);
            if (normKey && !tractorIdByDominio.has(normKey)) {
                tractorIdByDominio.set(normKey, t.id);
            }
        }
        const semisMap = new Map();
        for (const s of semisRows)
            semisMap.set(s.id, s.dominio || '');
        // Índice virtual de unidades (base.unidades solo como índice en memoria para renderizado y re-acople futuro)
        const unidadById = new Map();
        const unidadByPair = new Map();
        const unidadByTractor = new Map();
        const unidadBySemi = new Map();
        for (const u of catalog.unidades) {
            unidadById.set(u.unidad_id, u);
            if (u.tractor_id && u.semi_id) {
                unidadByPair.set(`${u.tractor_id}_${u.semi_id}`, u);
            }
            if (u.tractor_id && !unidadByTractor.has(u.tractor_id)) {
                unidadByTractor.set(u.tractor_id, u);
            }
            if (u.semi_id && !unidadBySemi.has(u.semi_id)) {
                unidadBySemi.set(u.semi_id, u);
            }
        }
        const coordUserIds = new Set(coordUsersRows.map((c) => c.id));
        const coordUsersMetaMap = new Map();
        for (const c of coordUsersRows) {
            const boxMeta = c.box_id ? boxesMap.get(c.box_id) : null;
            const resolvedZoneId = c.zone_id || boxMeta?.zone_id || null;
            const resolvedZoneName = resolvedZoneId ? zonesMap.get(resolvedZoneId) || boxMeta?.zone_name || '' : '';
            coordUsersMetaMap.set(c.id, {
                id: c.id,
                nombre_usuario: c.nombre_usuario,
                box_id: c.box_id || null,
                box_name: boxMeta?.box_name || '',
                zone_id: resolvedZoneId,
                zone_name: resolvedZoneName,
            });
        }
        const defaultCoord = coordUsersRows[0] || null;
        return {
            zonesMap,
            estacionamientosMap,
            boxesMap,
            usersMap,
            tallerUsersMetaMap,
            coordUsersMetaMap,
            userNameToIdMap,
            tractoresMap,
            tractorIdByDominio,
            semisMap,
            unidadById,
            unidadByPair,
            unidadByTractor,
            unidadBySemi,
            coordUserIds,
            defaultCoordinatorId: defaultCoord?.id || null,
            defaultCoordinatorName: defaultCoord?.nombre_usuario || 'coordinacion',
        };
    }
    /**
     * Resuelve dinámicamente la unidad virtual (unidad_id + n_ute) desde el índice en memoria
     * usando (tractor_id, semi_id) sin almacenar unidad_id FK en base.procesos.
     */
    resolveVirtualUnit(idx, tractorId, semiId) {
        if (tractorId && semiId) {
            const exact = idx.unidadByPair.get(`${tractorId}_${semiId}`);
            if (exact)
                return { unidad_id: exact.unidad_id, n_ute: exact.n_ute };
        }
        if (tractorId) {
            const byTr = idx.unidadByTractor.get(tractorId);
            if (byTr)
                return { unidad_id: byTr.unidad_id, n_ute: byTr.n_ute };
        }
        if (semiId) {
            const bySm = idx.unidadBySemi.get(semiId);
            if (bySm)
                return { unidad_id: bySm.unidad_id, n_ute: bySm.n_ute };
        }
        return { unidad_id: null, n_ute: '' };
    }
    /**
     * Resuelve activos físicos (tractorId, semiId) a partir de inputs legacy que puedan enviar solo unidadId.
     */
    async resolvePhysicalAssets(tx, input) {
        let tractorId = input.tractorId || null;
        let semiId = input.semiId || null;
        if (!tractorId && !semiId && input.unidadId) {
            const cached = this.runtimeIndex?.unidadById.get(input.unidadId);
            if (cached) {
                tractorId = cached.tractor_id;
                semiId = cached.semi_id;
            }
            else {
                const uRes = await tx
                    .select({ tractorId: schema_js_1.unidades.tractorId, semiId: schema_js_1.unidades.semiId })
                    .from(schema_js_1.unidades)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.unidades.id, input.unidadId))
                    .limit(1);
                if (uRes.length > 0) {
                    tractorId = uRes[0].tractorId;
                    semiId = uRes[0].semiId;
                }
            }
        }
        if (!tractorId && !semiId) {
            throw new ConflictError('Se requiere al menos tractorId o semiId (o unidadId válida) para registrar el proceso.');
        }
        return { tractorId, semiId };
    }
    mapNotaRow(n, usersMap) {
        const isCoord = !n.usuarioId || n.location === 'Coordinación';
        return {
            id: n.id,
            usuario_id: isCoord ? null : n.usuarioId,
            usuario: isCoord ? null : (n.usuarioId ? usersMap.get(n.usuarioId) || 'Operario' : null),
            location: isCoord ? 'Coordinación' : (n.location || 'Box'),
            texto: n.texto || '',
            alcance: normalizeProcesoAlcance(n.alcance),
            en_desunion: Boolean(n.enDesunion ?? n.en_desunion),
            timestamp: n.createdAt instanceof Date ? n.createdAt.toISOString() : String(n.createdAt),
            edited_at: n.editedAt ? (n.editedAt instanceof Date ? n.editedAt.toISOString() : String(n.editedAt)) : null,
        };
    }
    async fetchCatalogAndIndex() {
        // Dos lotes acotados (4 + 3 queries) para nunca saturar un pool de 5 conexiones
        const [zonesRows, boxesRows, tallerUsersRows, coordUsersRows] = await Promise.all([
            index_js_1.db.select().from(schema_js_1.zones).orderBy(schema_js_1.zones.zoneName),
            index_js_1.db
                .select({
                id: schema_js_1.boxes.id,
                box_name: schema_js_1.boxes.boxName,
                zone_id: schema_js_1.boxes.zoneId,
                zone_name: schema_js_1.zones.zoneName,
                permite_adentro: schema_js_1.boxes.permiteAdentro,
                permite_afuera: schema_js_1.boxes.permiteAfuera,
            })
                .from(schema_js_1.boxes)
                .innerJoin(schema_js_1.zones, (0, drizzle_orm_1.eq)(schema_js_1.boxes.zoneId, schema_js_1.zones.id))
                .orderBy(schema_js_1.boxes.boxName),
            index_js_1.db
                .select({
                id: schema_js_1.usuariosTaller.id,
                auth_user_id: schema_js_1.usuariosTaller.authUserId,
                nombre_usuario: schema_js_1.usuariosTaller.nombreUsuario,
                rol: schema_js_1.usuariosTaller.rol,
                box_id: schema_js_1.usuariosTaller.boxId,
                box_ids: schema_js_1.usuariosTaller.boxIds,
                box_name: schema_js_1.boxes.boxName,
                zone_id: (0, drizzle_orm_1.sql) `COALESCE(${schema_js_1.usuariosTaller.zoneId}, ${schema_js_1.boxes.zoneId})`,
            })
                .from(schema_js_1.usuariosTaller)
                .leftJoin(schema_js_1.boxes, (0, drizzle_orm_1.eq)(schema_js_1.usuariosTaller.boxId, schema_js_1.boxes.id))
                .orderBy(schema_js_1.usuariosTaller.nombreUsuario),
            index_js_1.db
                .select({
                id: schema_js_1.userCoordinacion.id,
                nombre_usuario: schema_js_1.userCoordinacion.nombreUsuario,
                box_id: schema_js_1.userCoordinacion.boxId,
                box_name: schema_js_1.boxes.boxName,
                zone_id: (0, drizzle_orm_1.sql) `COALESCE(${schema_js_1.userCoordinacion.zoneId}, ${schema_js_1.boxes.zoneId})`,
            })
                .from(schema_js_1.userCoordinacion)
                .leftJoin(schema_js_1.boxes, (0, drizzle_orm_1.eq)(schema_js_1.userCoordinacion.boxId, schema_js_1.boxes.id))
                .orderBy(schema_js_1.userCoordinacion.createdAt),
        ]);
        const [tractoresRows, semisRows, unitsRows, estacionamientosRows] = await Promise.all([
            index_js_1.db.select({ id: schema_js_1.tractores.id, dominio: schema_js_1.tractores.dominio }).from(schema_js_1.tractores),
            index_js_1.db.select({ id: schema_js_1.semis.id, dominio: schema_js_1.semis.dominio }).from(schema_js_1.semis),
            index_js_1.db
                .select({
                unidad_id: schema_js_1.unidades.id,
                n_ute: schema_js_1.unidades.nUte,
                tractor_id: schema_js_1.unidades.tractorId,
                semi_id: schema_js_1.unidades.semiId,
            })
                .from(schema_js_1.unidades)
                .orderBy(schema_js_1.unidades.nUte),
            index_js_1.db
                .select({
                id: schema_js_1.estacionamientos.id,
                nombre: schema_js_1.estacionamientos.nombre,
                orden: schema_js_1.estacionamientos.orden,
            })
                .from(schema_js_1.estacionamientos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.estacionamientos.activo, true))
                .orderBy((0, drizzle_orm_1.asc)(schema_js_1.estacionamientos.orden), (0, drizzle_orm_1.asc)(schema_js_1.estacionamientos.nombre)),
        ]);
        this.lastCatalogRefresh = Date.now();
        const trMap = new Map(tractoresRows.map((t) => [t.id, t.dominio || '']));
        const smMap = new Map(semisRows.map((s) => [s.id, s.dominio || '']));
        const catalog = {
            zones: zonesRows.map((z) => ({ id: z.id, zone_name: z.zoneName })),
            estacionamientos: estacionamientosRows.map((e) => ({
                id: e.id,
                nombre: e.nombre,
                orden: Number(e.orden ?? 100),
            })),
            boxes: boxesRows,
            usuarios: [
                ...tallerUsersRows.map((u) => ({
                    id: u.id,
                    nombre_usuario: u.nombre_usuario,
                    rol: (u.rol === 'encargado_zona' ? 'encargado_zona' : 'operario'),
                    box_id: u.box_id,
                    box_ids: Array.isArray(u.box_ids) && u.box_ids.length > 0 ? u.box_ids : u.box_id ? [u.box_id] : [],
                    box_name: u.box_name,
                    zone_id: u.zone_id,
                })),
                ...coordUsersRows.map((c) => ({
                    id: c.id,
                    nombre_usuario: c.nombre_usuario,
                    rol: 'coordinacion',
                    box_id: c.box_id,
                    box_name: c.box_name,
                    zone_id: c.zone_id,
                })),
            ],
            unidades: unitsRows.map((u) => ({
                unidad_id: u.unidad_id,
                n_ute: u.n_ute || '',
                tractor_id: u.tractor_id,
                tractor_plate: u.tractor_id ? trMap.get(u.tractor_id) || '' : '',
                semi_id: u.semi_id,
                semi_plate: u.semi_id ? smMap.get(u.semi_id) || '' : '',
            })),
        };
        const index = this.buildRuntimeIndex(catalog, tractoresRows, semisRows, coordUsersRows.map((c) => ({ id: c.id, nombre_usuario: c.nombre_usuario })), tallerUsersRows.map((u) => ({
            id: u.id,
            auth_user_id: u.auth_user_id,
            rol: u.rol,
            zone_id: u.zone_id,
            box_id: u.box_id,
            box_ids: Array.isArray(u.box_ids) && u.box_ids.length > 0 ? u.box_ids : u.box_id ? [u.box_id] : [],
        })));
        return { catalog, index };
    }
    async ensureRuntimeIndex(force = false) {
        if (!force && this.isCatalogFresh()) {
            return { catalog: this.cachedCatalog, index: this.runtimeIndex };
        }
        if (this.catalogRefreshingPromise) {
            return this.catalogRefreshingPromise;
        }
        const pending = this.fetchCatalogAndIndex()
            .then((fresh) => {
            this.cachedCatalog = fresh.catalog;
            this.runtimeIndex = fresh.index;
            return fresh;
        })
            .finally(() => {
            if (this.catalogRefreshingPromise === pending) {
                this.catalogRefreshingPromise = null;
            }
        });
        this.catalogRefreshingPromise = pending;
        return pending;
    }
    mergeCircuitoNotes(circuitoId, parentCircuitoId, notesByCircuito) {
        const ownNotes = notesByCircuito.get(circuitoId) || [];
        if (!parentCircuitoId)
            return ownNotes;
        const parentNotes = notesByCircuito.get(parentCircuitoId) || [];
        if (parentNotes.length === 0)
            return ownNotes;
        if (ownNotes.length === 0)
            return parentNotes;
        return [...parentNotes, ...ownNotes].sort((a, b) => {
            const timeCmp = a.timestamp.localeCompare(b.timestamp);
            if (timeCmp !== 0)
                return timeCmp;
            return a.id.localeCompare(b.id);
        });
    }
    resolveCircuitoRenderMeta(index, c, parent, alcance = 'CONJUNTO') {
        const effAlcance = normalizeProcesoAlcance(alcance);
        const fullTractorPlate = c.tractorId ? index.tractoresMap.get(c.tractorId) || '' : '';
        const fullSemiPlate = c.semiId ? index.semisMap.get(c.semiId) || '' : '';
        const effectiveTractorId = effAlcance === 'SEMI' ? null : c.tractorId;
        const effectiveSemiId = effAlcance === 'TRACTOR' ? null : c.semiId;
        const tractorPlate = effectiveTractorId ? fullTractorPlate : '';
        const semiPlate = effectiveSemiId ? fullSemiPlate : '';
        const virtualUnit = this.resolveVirtualUnit(index, c.tractorId, c.semiId);
        const esDesunido = Boolean(c.parentCircuitoId || c.desenganchado || effAlcance !== 'CONJUNTO');
        let patenteCruzada = null;
        if (effAlcance === 'TRACTOR') {
            patenteCruzada = fullSemiPlate || null;
        }
        else if (effAlcance === 'SEMI') {
            patenteCruzada = fullTractorPlate || null;
        }
        else if (c.parentCircuitoId && parent) {
            if (c.tractorId && !c.semiId) {
                patenteCruzada = parent.semiId ? index.semisMap.get(parent.semiId) || null : null;
            }
            else if (c.semiId && !c.tractorId) {
                patenteCruzada = parent.tractorId ? index.tractoresMap.get(parent.tractorId) || null : null;
            }
        }
        const grupoRender = c.parentCircuitoId || virtualUnit.unidad_id || c.id;
        return {
            tractorId: effectiveTractorId,
            semiId: effectiveSemiId,
            tractorPlate,
            semiPlate,
            virtualUnit,
            esDesunido,
            patenteCruzada,
            grupoRender,
            modalidadTracking: this.resolveModalidad(effectiveTractorId, effectiveSemiId),
        };
    }
    /**
     * Hidratación Hot RAM C1 V4:
     * 1 único RTT paralelo sobre base.circuitos + base.ubicacion + base.circuitos_intervenciones + base.procesos_notas.
     * - Ubicación física irrepetible en Kanban: toma la fila más reciente de base.ubicacion por (circuito_id, alcance).
     * - Preasignaciones de Coordinación y Checkboxes: provienen 100% de base.circuitos_intervenciones (máx. 1 card por zona).
     */
    async hydrateBoard(forceCatalog = false) {
        if (this.refreshingPromise &&
            this.refreshingVersion === this.cacheVersion &&
            (!forceCatalog || this.refreshingForceCatalog)) {
            return this.refreshingPromise;
        }
        const targetVersion = this.cacheVersion;
        let run = null;
        run = (async () => {
            try {
                const shouldRefreshCatalog = forceCatalog || !this.isCatalogFresh();
                const catalogBundle = shouldRefreshCatalog
                    ? await this.ensureRuntimeIndex(forceCatalog)
                    : { catalog: this.cachedCatalog, index: this.runtimeIndex };
                // En warm hydrate: 1 único roundtrip paralelo (4 queries: circuitos + ubicacion + intervenciones + notas)
                const [circuitoRows, openRows, openIntervencionesRows, openNotesRows] = await Promise.all([
                    index_js_1.db
                        .select({
                        id: schema_js_1.circuitos.id,
                        parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                        tractorId: schema_js_1.circuitos.tractorId,
                        semiId: schema_js_1.circuitos.semiId,
                        tractorN: schema_js_1.circuitos.tractorN,
                        semiN: schema_js_1.circuitos.semiN,
                        ingresoAt: schema_js_1.circuitos.ingresoAt,
                        desenganchado: schema_js_1.circuitos.desenganchado,
                        desunionAt: schema_js_1.circuitos.desunionAt,
                        reengancheAt: schema_js_1.circuitos.reengancheAt,
                        egresoAt: schema_js_1.circuitos.egresoAt,
                        cierreMotivo: schema_js_1.circuitos.cierreMotivo,
                        archivedAt: schema_js_1.circuitos.archivedAt,
                        altaCoordId: schema_js_1.circuitos.altaCoordId,
                        altaEncargadoId: schema_js_1.circuitos.altaEncargadoId,
                        bajaCoordId: schema_js_1.circuitos.bajaCoordId,
                    })
                        .from(schema_js_1.circuitos)
                        .where((0, drizzle_orm_1.sql) `${schema_js_1.circuitos.egresoAt} IS NULL
                  OR (${schema_js_1.circuitos.egresoAt} IS NOT NULL AND ${schema_js_1.circuitos.archivedAt} IS NULL)
                  OR ${schema_js_1.circuitos.id} IN (
                    SELECT DISTINCT parent_circuito_id
                    FROM base.circuitos
                    WHERE archived_at IS NULL
                      AND parent_circuito_id IS NOT NULL
                  )`),
                    index_js_1.db
                        .select({
                        id: schema_js_1.ubicacion.id,
                        circuitoId: schema_js_1.ubicacion.circuitoId,
                        alcance: schema_js_1.ubicacion.alcance,
                        zoneId: schema_js_1.ubicacion.zoneId,
                        estacionamientoId: schema_js_1.ubicacion.estacionamientoId,
                        llegadaZonaAt: schema_js_1.ubicacion.llegadaZonaAt,
                        llegadaPorId: schema_js_1.ubicacion.llegadaPorId,
                        boxId: schema_js_1.ubicacion.boxId,
                        estado: schema_js_1.ubicacion.estado,
                        ingresoBoxAt: schema_js_1.ubicacion.ingresoBoxAt,
                        ingresoBoxPorId: schema_js_1.ubicacion.ingresoBoxPorId,
                        usuariosIds: schema_js_1.ubicacion.usuariosIds,
                        salidaAt: schema_js_1.ubicacion.salidaAt,
                        salidaPorId: schema_js_1.ubicacion.salidaPorId,
                        vistaPendienteTaller: schema_js_1.ubicacion.vistaPendienteTaller,
                        entregadoAt: schema_js_1.ubicacion.entregadoAt,
                        entregadoPorId: schema_js_1.ubicacion.entregadoPorId,
                        entregadoDestinoZoneId: schema_js_1.ubicacion.entregadoDestinoZoneId,
                        anuladoAt: schema_js_1.ubicacion.anuladoAt,
                        anuladoOrigen: schema_js_1.ubicacion.anuladoOrigen,
                        anuladoPorId: schema_js_1.ubicacion.anuladoPorId,
                        ultimoUsuarioId: schema_js_1.ubicacion.ultimoUsuarioId,
                        ultimoUsuarioOrigen: schema_js_1.ubicacion.ultimoUsuarioOrigen,
                        ultimaInteraccionAt: schema_js_1.ubicacion.ultimaInteraccionAt,
                        updatedAt: schema_js_1.ubicacion.updatedAt,
                    })
                        .from(schema_js_1.ubicacion)
                        .where((0, drizzle_orm_1.sql) `${schema_js_1.ubicacion.circuitoId} IN (SELECT id FROM base.circuitos WHERE egreso_at IS NULL)`)
                        .orderBy((0, drizzle_orm_1.desc)(schema_js_1.ubicacion.llegadaZonaAt), (0, drizzle_orm_1.desc)(schema_js_1.ubicacion.updatedAt)),
                    index_js_1.db
                        .select({
                        id: schema_js_1.circuitosIntervenciones.id,
                        circuitoId: schema_js_1.circuitosIntervenciones.circuitoId,
                        alcance: schema_js_1.circuitosIntervenciones.alcance,
                        zoneId: schema_js_1.circuitosIntervenciones.zoneId,
                        encargadoId: schema_js_1.circuitosIntervenciones.encargadoId,
                        orden: schema_js_1.circuitosIntervenciones.orden,
                        empezoAt: schema_js_1.circuitosIntervenciones.empezoAt,
                        terminoAt: schema_js_1.circuitosIntervenciones.terminoAt,
                        completadoPorId: schema_js_1.circuitosIntervenciones.completadoPorId,
                        asignadoAt: schema_js_1.circuitosIntervenciones.asignadoAt,
                        updatedAt: schema_js_1.circuitosIntervenciones.updatedAt,
                    })
                        .from(schema_js_1.circuitosIntervenciones)
                        .where((0, drizzle_orm_1.sql) `${schema_js_1.circuitosIntervenciones.anuladoAt} IS NULL AND ${schema_js_1.circuitosIntervenciones.circuitoId} IN (SELECT id FROM base.circuitos WHERE egreso_at IS NULL)`)
                        .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.circuitosIntervenciones.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.asignadoAt), (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.id)),
                    index_js_1.db
                        .select({
                        id: schema_js_1.procesosNotas.id,
                        circuitoId: schema_js_1.procesosNotas.circuitoId,
                        procesoId: schema_js_1.procesosNotas.procesoId,
                        alcance: schema_js_1.procesosNotas.alcance,
                        enDesunion: schema_js_1.procesosNotas.enDesunion,
                        usuarioId: schema_js_1.procesosNotas.usuarioId,
                        location: schema_js_1.procesosNotas.location,
                        texto: schema_js_1.procesosNotas.texto,
                        createdAt: schema_js_1.procesosNotas.createdAt,
                        editedAt: schema_js_1.procesosNotas.editedAt,
                    })
                        .from(schema_js_1.procesosNotas)
                        .where((0, drizzle_orm_1.sql) `${schema_js_1.procesosNotas.circuitoId} IN (
                SELECT id FROM base.circuitos WHERE egreso_at IS NULL
                UNION
                SELECT parent_circuito_id FROM base.circuitos WHERE egreso_at IS NULL AND parent_circuito_id IS NOT NULL
              )`)
                        .orderBy((0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.createdAt), (0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.id)),
                ]);
                const { catalog, index } = catalogBundle;
                this.cachedCatalog = catalog;
                this.runtimeIndex = index;
                const circuitoById = new Map(circuitoRows.map((c) => [c.id, c]));
                const openCircuitos = circuitoRows.filter((c) => isCircuitoAbierto(c));
                // Agrupar intervenciones relacionales:
                // 1) intervencionesByScopeZone (solo encargados reales != null para renderizar checkboxes)
                // 2) openIntervGroupsByScopeZone (grupos abiertos termino_at IS NULL por (circuito_id, alcance, zone_id))
                // 3) allIntervGroupsByScopeZone (para detectar zonas 100% terminadas en otra zona sin paso físico en base.ubicacion)
                const intervencionesByScopeZone = new Map();
                const openIntervGroupsByScopeZone = new Map();
                const allIntervGroupsByScopeZone = new Map();
                for (const iv of openIntervencionesRows) {
                    const circ = circuitoById.get(iv.circuitoId);
                    if (!circ)
                        continue;
                    const ivAlcance = normalizeProcesoAlcance(iv.alcance);
                    const scopeZoneKey = `${iv.circuitoId}:${ivAlcance}:${iv.zoneId}`;
                    let summaryGrp = allIntervGroupsByScopeZone.get(scopeZoneKey);
                    if (!summaryGrp) {
                        summaryGrp = {
                            primaryId: iv.id,
                            circuitoId: iv.circuitoId,
                            circ,
                            alcance: ivAlcance,
                            scopeKey: `${iv.circuitoId}:${ivAlcance}`,
                            scopeZoneKey,
                            zoneId: iv.zoneId,
                            orden: iv.orden ?? null,
                            firstAsignadoAt: iv.asignadoAt,
                            latestTerminoAt: iv.terminoAt || null,
                            hasOpen: false,
                            doneCount: 0,
                            responsables: new Set(),
                        };
                        allIntervGroupsByScopeZone.set(scopeZoneKey, summaryGrp);
                    }
                    else {
                        if (iv.orden !== null && iv.orden !== undefined && (summaryGrp.orden === null || iv.orden < summaryGrp.orden)) {
                            summaryGrp.orden = iv.orden;
                        }
                        if (iv.asignadoAt.getTime() < summaryGrp.firstAsignadoAt.getTime()) {
                            summaryGrp.firstAsignadoAt = iv.asignadoAt;
                        }
                    }
                    if (iv.terminoAt) {
                        summaryGrp.doneCount += 1;
                        if (!summaryGrp.latestTerminoAt || iv.terminoAt.getTime() > summaryGrp.latestTerminoAt.getTime()) {
                            summaryGrp.latestTerminoAt = iv.terminoAt;
                        }
                        const actorId = iv.completadoPorId || iv.encargadoId || null;
                        const actorName = actorId ? index.usersMap.get(actorId) || null : null;
                        if (actorName) {
                            summaryGrp.responsables.add(actorName);
                        }
                    }
                    else {
                        summaryGrp.hasOpen = true;
                    }
                    if (iv.encargadoId) {
                        const item = {
                            intervencion_id: iv.id,
                            proceso_id: iv.id,
                            encargado_id: iv.encargadoId,
                            encargado_nombre: index.usersMap.get(iv.encargadoId) || null,
                            estado: iv.terminoAt ? 'TERMINADO' : 'PENDIENTE',
                            es_titular_box: false,
                            pendiente_at: iv.asignadoAt.toISOString(),
                            empezo_at: iv.empezoAt ? iv.empezoAt.toISOString() : null,
                            termino_at: iv.terminoAt ? iv.terminoAt.toISOString() : null,
                            llegada_at: null,
                            inicio_at: iv.empezoAt ? iv.empezoAt.toISOString() : null,
                            salida_at: iv.terminoAt ? iv.terminoAt.toISOString() : null,
                            encargado_confirmado_at: null,
                        };
                        const list = intervencionesByScopeZone.get(scopeZoneKey);
                        if (list)
                            list.push(item);
                        else
                            intervencionesByScopeZone.set(scopeZoneKey, [item]);
                    }
                    if (!iv.terminoAt) {
                        const assignedUserName = iv.encargadoId ? index.usersMap.get(iv.encargadoId) || null : null;
                        const existingGroup = openIntervGroupsByScopeZone.get(scopeZoneKey);
                        if (!existingGroup) {
                            const responsables = new Set();
                            if (assignedUserName)
                                responsables.add(assignedUserName);
                            openIntervGroupsByScopeZone.set(scopeZoneKey, {
                                primaryId: iv.id,
                                circuitoId: iv.circuitoId,
                                circ,
                                alcance: ivAlcance,
                                scopeKey: `${iv.circuitoId}:${ivAlcance}`,
                                scopeZoneKey,
                                zoneId: iv.zoneId,
                                orden: iv.orden ?? null,
                                firstAsignadoAt: iv.asignadoAt,
                                latestUpdatedAt: iv.updatedAt,
                                responsables,
                            });
                        }
                        else {
                            if (assignedUserName)
                                existingGroup.responsables.add(assignedUserName);
                            if (iv.orden !== null && iv.orden !== undefined && (existingGroup.orden === null || iv.orden < existingGroup.orden)) {
                                existingGroup.orden = iv.orden;
                            }
                            if (iv.asignadoAt.getTime() < existingGroup.firstAsignadoAt.getTime()) {
                                existingGroup.firstAsignadoAt = iv.asignadoAt;
                            }
                            if (iv.updatedAt.getTime() > existingGroup.latestUpdatedAt.getTime()) {
                                existingGroup.latestUpdatedAt = iv.updatedAt;
                            }
                        }
                    }
                }
                // Agrupar notas compartidas por circuito_id
                const notesByCircuito = new Map();
                for (const n of openNotesRows) {
                    const dto = this.mapNotaRow(n, index.usersMap);
                    const list = notesByCircuito.get(n.circuitoId);
                    if (list)
                        list.push(dto);
                    else
                        notesByCircuito.set(n.circuitoId, [dto]);
                }
                const activeUnfinalizedByAsset = new Map();
                const latestClosedByCircuito = new Map();
                const circuitosConPasoAbierto = new Set();
                const assetsConPasoAbierto = new Set();
                const latestClosedIdByCircuito = new Map();
                const latestClosedIdByAsset = new Map();
                const pasosCountByCircuito = new Map();
                const pasoActivoIdByCircuito = new Map();
                const pasoActivoIdByScope = new Map();
                const openUbicacionScopeZoneSet = new Set();
                const physicalUbicacionScopeZoneSet = new Set();
                const pasosConjuntoPausadosByCircuito = new Map();
                const latestClosedByScope = new Map();
                const latestClosedIdByScope = new Map();
                const circuitosConPasoAbiertoByScope = new Set();
                const rawTimelineByCircuito = new Map();
                // Mapas para seleccionar exactamente la estadía física más reciente de base.ubicacion por (circuito_id, alcance)
                const latestPhysicalByScope = new Map();
                const activeParkingByScope = new Map();
                const activeParkingByCircuito = new Map();
                for (const r of openRows) {
                    const circ = circuitoById.get(r.circuitoId);
                    if (!circ)
                        continue;
                    const rowAlcance = normalizeProcesoAlcance(r.alcance);
                    const scopeKey = `${r.circuitoId}:${rowAlcance}`;
                    const isEstacionamiento = Boolean(r.estacionamientoId && !r.zoneId);
                    if (isEstacionamiento) {
                        const isPausedParking = Boolean(circ.desenganchado && rowAlcance === 'CONJUNTO' && !r.salidaAt && !r.anuladoAt);
                        if (!isPausedParking && !r.salidaAt && !r.anuladoAt) {
                            const estNombre = index.estacionamientosMap.get(r.estacionamientoId) || 'Estacionamiento';
                            const estResponsable = r.llegadaPorId ? index.usersMap.get(r.llegadaPorId) || null : null;
                            const parkingEntry = {
                                proceso_id: r.id,
                                estacionamiento_id: r.estacionamientoId,
                                estacionamiento_nombre: estNombre,
                                llegada_at: r.llegadaZonaAt.toISOString(),
                                llegada_ms: r.llegadaZonaAt.getTime(),
                                responsable: estResponsable,
                            };
                            const prevScope = activeParkingByScope.get(scopeKey);
                            if (!prevScope || parkingEntry.llegada_ms >= prevScope.llegada_ms) {
                                activeParkingByScope.set(scopeKey, parkingEntry);
                            }
                            const prevCirc = activeParkingByCircuito.get(r.circuitoId);
                            if (!prevCirc || parkingEntry.llegada_ms >= prevCirc.llegada_ms) {
                                activeParkingByCircuito.set(r.circuitoId, parkingEntry);
                            }
                        }
                        continue;
                    }
                    const scopeZoneKey = `${scopeKey}:${r.zoneId}`;
                    const isPausedConjunto = Boolean(circ.desenganchado && rowAlcance === 'CONJUNTO' && !r.salidaAt && !r.anuladoAt);
                    if (isPausedConjunto) {
                        pasosConjuntoPausadosByCircuito.set(r.circuitoId, (pasosConjuntoPausadosByCircuito.get(r.circuitoId) || 0) + 1);
                        continue;
                    }
                    const isPhysicalInterrupted = Boolean(r.anuladoAt);
                    if (!r.anuladoAt) {
                        physicalUbicacionScopeZoneSet.add(scopeZoneKey);
                        pasosCountByCircuito.set(r.circuitoId, (pasosCountByCircuito.get(r.circuitoId) || 0) + 1);
                        const recencyMs = (r.salidaAt || r.ingresoBoxAt || r.llegadaZonaAt).getTime();
                        const updatedMs = r.updatedAt.getTime();
                        const prevBest = latestPhysicalByScope.get(scopeKey);
                        if (!prevBest ||
                            (!r.salidaAt && prevBest.r.salidaAt) ||
                            (Boolean(r.salidaAt) === Boolean(prevBest.r.salidaAt) &&
                                (recencyMs > prevBest.recencyMs ||
                                    (recencyMs === prevBest.recencyMs &&
                                        (updatedMs > prevBest.updatedMs || (updatedMs === prevBest.updatedMs && r.id > prevBest.r.id)))))) {
                            latestPhysicalByScope.set(scopeKey, { r, circ, rowAlcance, scopeKey, scopeZoneKey, recencyMs, updatedMs });
                        }
                    }
                    const boxInfo = r.boxId ? index.boxesMap.get(r.boxId) : null;
                    const zoneName = boxInfo?.zone_name || index.zonesMap.get(r.zoneId) || '';
                    const boxName = boxInfo?.box_name || '';
                    const llegadaActorMeta = r.llegadaPorId ? index.tallerUsersMetaMap.get(r.llegadaPorId) || null : null;
                    const llegadaActorZoneId = llegadaActorMeta?.zone_id || r.zoneId || null;
                    const acercandoseZoneName = !r.ingresoBoxAt && !r.salidaAt
                        ? (llegadaActorZoneId ? index.zonesMap.get(llegadaActorZoneId) || zoneName : zoneName) || null
                        : null;
                    const llegadaPorNombre = r.llegadaPorId ? index.usersMap.get(r.llegadaPorId) || null : null;
                    const usuariosNombresList = Array.isArray(r.usuariosIds)
                        ? r.usuariosIds.map((uid) => index.usersMap.get(uid)).filter((n) => Boolean(n))
                        : [];
                    const responsableNombre = this.resolveResponsableLabel(null, usuariosNombresList) ||
                        (!r.ingresoBoxAt && !r.salidaAt ? llegadaPorNombre : null);
                    const timelineStatus = r.salidaAt
                        ? 'TERMINADO'
                        : isPhysicalInterrupted
                            ? 'INTERRUMPIDO'
                            : 'EN_CURSO';
                    // Orden cronológico estable por llegada física a la zona (evita que un paso terminado en otra zona
                    // intercambie posición cuando la zona física actual pasa de EN_CURSO a TERMINADO).
                    const timelineSortTimeMs = r.llegadaZonaAt.getTime();
                    const timelineList = rawTimelineByCircuito.get(r.circuitoId);
                    const timelineEntry = {
                        proceso_id: r.id,
                        alcance: rowAlcance,
                        zone_id: r.zoneId,
                        zone_name: zoneName,
                        status: timelineStatus,
                        orden: null,
                        pendiente_at: r.llegadaZonaAt.toISOString(),
                        sortTimeMs: timelineSortTimeMs,
                        ...(isPhysicalInterrupted
                            ? {
                                box_name: boxName || null,
                                encargado_nombre: responsableNombre,
                                cerrado_por_coordinacion: r.anuladoOrigen === 'coordinacion',
                                anulado_at: r.anuladoAt ? r.anuladoAt.toISOString() : null,
                            }
                            : {}),
                    };
                    if (timelineList)
                        timelineList.push(timelineEntry);
                    else
                        rawTimelineByCircuito.set(r.circuitoId, [timelineEntry]);
                    const affectsTractor = Boolean(circ.tractorId && rowAlcance !== 'SEMI');
                    const affectsSemi = Boolean(circ.semiId && rowAlcance !== 'TRACTOR');
                    if (!r.salidaAt && !isPhysicalInterrupted) {
                        circuitosConPasoAbierto.add(r.circuitoId);
                        circuitosConPasoAbiertoByScope.add(scopeKey);
                        openUbicacionScopeZoneSet.add(scopeZoneKey);
                        if (affectsTractor)
                            assetsConPasoAbierto.add(`t_${circ.tractorId}`);
                        if (affectsSemi)
                            assetsConPasoAbierto.add(`s_${circ.semiId}`);
                        pasoActivoIdByCircuito.set(r.circuitoId, r.id);
                        pasoActivoIdByScope.set(scopeKey, r.id);
                        const activeData = {
                            box_name: r.ingresoBoxAt ? (boxName || 'Sin Box') : '',
                            zone_name: acercandoseZoneName || zoneName,
                            acercandose_zone_name: acercandoseZoneName,
                            llegada_at: r.llegadaZonaAt.toISOString(),
                            inicio_at: r.ingresoBoxAt ? r.ingresoBoxAt.toISOString() : null,
                            circuito_id: r.circuitoId,
                            alcance: rowAlcance,
                            responsable: responsableNombre,
                        };
                        if (affectsTractor)
                            activeUnfinalizedByAsset.set(`t_${circ.tractorId}`, activeData);
                        if (affectsSemi)
                            activeUnfinalizedByAsset.set(`s_${circ.semiId}`, activeData);
                    }
                    else {
                        const closedDate = (r.salidaAt || r.anuladoAt);
                        const closedMs = closedDate.getTime();
                        const entregadoPorNombre = !isPhysicalInterrupted && r.entregadoPorId
                            ? index.usersMap.get(r.entregadoPorId) || null
                            : null;
                        const entregadoDestinoZoneName = !isPhysicalInterrupted && r.entregadoDestinoZoneId
                            ? index.zonesMap.get(r.entregadoDestinoZoneId) || null
                            : null;
                        const closedEntry = {
                            salida_at: closedDate.toISOString(),
                            salida_ms: closedMs,
                            box_name: boxName || (isPhysicalInterrupted ? '' : 'Box previo'),
                            zone_id: r.zoneId,
                            zone_name: zoneName,
                            row_id: r.id,
                            alcance: rowAlcance,
                            responsable: responsableNombre,
                            interrumpido: isPhysicalInterrupted,
                            cerrado_por_coordinacion: isPhysicalInterrupted && r.anuladoOrigen === 'coordinacion',
                            entregado_at: !isPhysicalInterrupted && r.entregadoAt ? r.entregadoAt.toISOString() : null,
                            entregado_por_nombre: entregadoPorNombre,
                            entregado_destino_zone_id: !isPhysicalInterrupted && r.entregadoDestinoZoneId
                                ? r.entregadoDestinoZoneId
                                : null,
                            entregado_destino_zone_name: entregadoDestinoZoneName,
                        };
                        const prevBest = latestClosedIdByCircuito.get(r.circuitoId);
                        if (!prevBest || closedMs > prevBest.salidaMs) {
                            latestClosedIdByCircuito.set(r.circuitoId, { id: r.id, salidaMs: closedMs });
                            latestClosedByCircuito.set(r.circuitoId, closedEntry);
                        }
                        const prevScopeBest = latestClosedIdByScope.get(scopeKey);
                        if (!prevScopeBest || closedMs > prevScopeBest.salidaMs) {
                            latestClosedIdByScope.set(scopeKey, { id: r.id, salidaMs: closedMs });
                            latestClosedByScope.set(scopeKey, closedEntry);
                        }
                        if (affectsTractor) {
                            const prevAsset = latestClosedIdByAsset.get(`t_${circ.tractorId}`);
                            if (!prevAsset || closedMs > prevAsset.salidaMs) {
                                latestClosedIdByAsset.set(`t_${circ.tractorId}`, { id: r.id, salidaMs: closedMs });
                            }
                        }
                        if (affectsSemi) {
                            const prevAsset = latestClosedIdByAsset.get(`s_${circ.semiId}`);
                            if (!prevAsset || closedMs > prevAsset.salidaMs) {
                                latestClosedIdByAsset.set(`s_${circ.semiId}`, { id: r.id, salidaMs: closedMs });
                            }
                        }
                    }
                }
                // Agregar grupos abiertos de circuitos_intervenciones al conteo y al timeline (PREASIGNADO)
                const pendingHoldGroups = [];
                for (const grp of openIntervGroupsByScopeZone.values()) {
                    const isPausedConjunto = Boolean(grp.circ.desenganchado && grp.alcance === 'CONJUNTO');
                    if (isPausedConjunto) {
                        pasosConjuntoPausadosByCircuito.set(grp.circuitoId, (pasosConjuntoPausadosByCircuito.get(grp.circuitoId) || 0) + 1);
                        continue;
                    }
                    pasosCountByCircuito.set(grp.circuitoId, (pasosCountByCircuito.get(grp.circuitoId) || 0) + 1);
                    if (!openUbicacionScopeZoneSet.has(grp.scopeZoneKey)) {
                        const zName = index.zonesMap.get(grp.zoneId) || '';
                        const preResponsableLabel = grp.responsables && grp.responsables.size > 0
                            ? Array.from(grp.responsables).join(', ')
                            : null;
                        const timelineList = rawTimelineByCircuito.get(grp.circuitoId);
                        const preEntry = {
                            proceso_id: grp.primaryId,
                            alcance: grp.alcance,
                            zone_id: grp.zoneId,
                            zone_name: zName,
                            status: 'PREASIGNADO',
                            orden: grp.orden,
                            pendiente_at: grp.firstAsignadoAt.toISOString(),
                            ...(preResponsableLabel ? { encargado_nombre: preResponsableLabel } : {}),
                            sortTimeMs: grp.firstAsignadoAt.getTime(),
                        };
                        if (timelineList)
                            timelineList.push(preEntry);
                        else
                            rawTimelineByCircuito.set(grp.circuitoId, [preEntry]);
                    }
                    pendingHoldGroups.push(grp);
                }
                // Registrar en timeline las intervenciones 100% completadas sin paso físico por esa zona ("TERMINADO_OTRA_ZONA")
                for (const grp of allIntervGroupsByScopeZone.values()) {
                    if (grp.hasOpen || grp.doneCount === 0 || !grp.latestTerminoAt)
                        continue;
                    const isPausedConjunto = Boolean(grp.circ.desenganchado && grp.alcance === 'CONJUNTO');
                    if (isPausedConjunto) {
                        pasosConjuntoPausadosByCircuito.set(grp.circuitoId, (pasosConjuntoPausadosByCircuito.get(grp.circuitoId) || 0) + 1);
                        continue;
                    }
                    if (physicalUbicacionScopeZoneSet.has(grp.scopeZoneKey))
                        continue;
                    pasosCountByCircuito.set(grp.circuitoId, (pasosCountByCircuito.get(grp.circuitoId) || 0) + 1);
                    const zName = index.zonesMap.get(grp.zoneId) || '';
                    const responsableLabel = grp.responsables.size > 0
                        ? Array.from(grp.responsables).join(', ')
                        : null;
                    const timelineList = rawTimelineByCircuito.get(grp.circuitoId);
                    const remoteDoneEntry = {
                        proceso_id: grp.primaryId,
                        alcance: grp.alcance,
                        zone_id: grp.zoneId,
                        zone_name: zName,
                        status: 'TERMINADO_OTRA_ZONA',
                        orden: grp.orden,
                        pendiente_at: grp.firstAsignadoAt.toISOString(),
                        termino_at: grp.latestTerminoAt.toISOString(),
                        ...(responsableLabel ? { encargado_nombre: responsableLabel } : {}),
                        sortTimeMs: grp.latestTerminoAt.getTime(),
                    };
                    if (timelineList)
                        timelineList.push(remoteDoneEntry);
                    else
                        rawTimelineByCircuito.set(grp.circuitoId, [remoteDoneEntry]);
                }
                const tieStatusRank = {
                    TERMINADO: 0,
                    INTERRUMPIDO: 0,
                    TERMINADO_OTRA_ZONA: 1,
                    EN_CURSO: 2,
                    PREASIGNADO: 3,
                };
                const circuitos_timelines = {};
                const nextPreasignadoByCircuito = new Map();
                for (const [circId, steps] of rawTimelineByCircuito.entries()) {
                    steps.sort((a, b) => {
                        const isPreA = a.status === 'PREASIGNADO';
                        const isPreB = b.status === 'PREASIGNADO';
                        if (isPreA !== isPreB)
                            return isPreA ? 1 : -1;
                        if (isPreA) {
                            const ordA = a.orden ?? Number.MAX_SAFE_INTEGER;
                            const ordB = b.orden ?? Number.MAX_SAFE_INTEGER;
                            if (ordA !== ordB)
                                return ordA - ordB;
                        }
                        if (a.sortTimeMs !== b.sortTimeMs)
                            return a.sortTimeMs - b.sortTimeMs;
                        const rankDiff = (tieStatusRank[a.status] ?? 9) - (tieStatusRank[b.status] ?? 9);
                        if (rankDiff !== 0)
                            return rankDiff;
                        return a.proceso_id.localeCompare(b.proceso_id);
                    });
                    const collapsedSteps = this.collapseContiguousZoneTimeline(steps);
                    const cleanSteps = collapsedSteps.map(({ sortTimeMs: _drop, ...step }) => step);
                    circuitos_timelines[circId] = cleanSteps;
                    const firstPre = cleanSteps.find((s) => s.status === 'PREASIGNADO');
                    if (firstPre) {
                        nextPreasignadoByCircuito.set(circId, {
                            proceso_id: firstPre.proceso_id,
                            zone_id: firstPre.zone_id,
                            zone_name: firstPre.zone_name,
                            orden: firstPre.orden,
                            encargado_nombre: firstPre.encargado_nombre ?? null,
                        });
                    }
                }
                const activos = [];
                const visibleActivosScopeZoneSet = new Set();
                for (const { r, circ, rowAlcance, scopeKey, scopeZoneKey } of latestPhysicalByScope.values()) {
                    const affectsTractor = Boolean(circ.tractorId && rowAlcance !== 'SEMI');
                    const affectsSemi = Boolean(circ.semiId && rowAlcance !== 'TRACTOR');
                    if (r.salidaAt) {
                        if (pasoActivoIdByScope.has(scopeKey))
                            continue;
                        if (affectsTractor && activeUnfinalizedByAsset.has(`t_${circ.tractorId}`))
                            continue;
                        if (affectsSemi && activeUnfinalizedByAsset.has(`s_${circ.semiId}`))
                            continue;
                        if (affectsTractor && latestClosedIdByAsset.get(`t_${circ.tractorId}`)?.id !== r.id)
                            continue;
                        if (affectsSemi && latestClosedIdByAsset.get(`s_${circ.semiId}`)?.id !== r.id)
                            continue;
                    }
                    const zoneIntervenciones = intervencionesByScopeZone.get(scopeZoneKey) || [];
                    const parentCirc = circ.parentCircuitoId ? circuitoById.get(circ.parentCircuitoId) || null : null;
                    const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc, rowAlcance);
                    const boxInfo = r.boxId ? index.boxesMap.get(r.boxId) : null;
                    const zoneName = boxInfo?.zone_name || index.zonesMap.get(r.zoneId) || '';
                    const boxName = boxInfo?.box_name || '';
                    const llegadaActorMeta = r.llegadaPorId ? index.tallerUsersMetaMap.get(r.llegadaPorId) || null : null;
                    const llegadaActorZoneId = llegadaActorMeta?.zone_id || r.zoneId || null;
                    const acercandoseZoneName = !r.ingresoBoxAt && !r.salidaAt
                        ? (llegadaActorZoneId ? index.zonesMap.get(llegadaActorZoneId) || zoneName : zoneName) || null
                        : null;
                    const llegadaPorNombre = r.llegadaPorId ? index.usersMap.get(r.llegadaPorId) || null : null;
                    const usuariosIds = Array.isArray(r.usuariosIds) ? r.usuariosIds : [];
                    const usuariosNombres = usuariosIds.map((uid) => index.usersMap.get(uid) || 'Operario');
                    const responsableNombre = this.resolveResponsableLabel(null, usuariosNombres) ||
                        (!r.ingresoBoxAt && !r.salidaAt ? llegadaPorNombre : null);
                    const circuitNotes = this.mergeCircuitoNotes(r.circuitoId, circ.parentCircuitoId, notesByCircuito);
                    const lastNote = circuitNotes.length > 0 ? circuitNotes[circuitNotes.length - 1] : null;
                    const prevClosed = latestClosedByScope.get(scopeKey) || latestClosedByCircuito.get(r.circuitoId) || null;
                    let pendienteHandoff = false;
                    let siguienteDestino = null;
                    let entregadoPorNombre = null;
                    let entregadoDestinoZoneName = null;
                    const timelineStepsForActivo = circuitos_timelines[r.circuitoId] || [];
                    if (r.salidaAt) {
                        pendienteHandoff =
                            circuitosConPasoAbiertoByScope.has(scopeKey) ||
                                (affectsTractor ? assetsConPasoAbierto.has(`t_${circ.tractorId}`) : false) ||
                                (affectsSemi ? assetsConPasoAbierto.has(`s_${circ.semiId}`) : false);
                        entregadoPorNombre = r.entregadoPorId ? index.usersMap.get(r.entregadoPorId) || null : null;
                        entregadoDestinoZoneName = r.entregadoDestinoZoneId
                            ? index.zonesMap.get(r.entregadoDestinoZoneId) || null
                            : null;
                    }
                    if (r.salidaAt && r.entregadoDestinoZoneId) {
                        const matchedStep = timelineStepsForActivo.find((s) => s.status === 'PREASIGNADO' && s.zone_id === r.entregadoDestinoZoneId && normalizeProcesoAlcance(s.alcance) === rowAlcance);
                        siguienteDestino = {
                            proceso_id: matchedStep?.proceso_id || '',
                            zone_id: r.entregadoDestinoZoneId,
                            zone_name: entregadoDestinoZoneName || matchedStep?.zone_name || '',
                            orden: matchedStep?.orden ?? null,
                            encargado_nombre: matchedStep?.encargado_nombre ?? null,
                        };
                    }
                    else {
                        const firstPreForScope = timelineStepsForActivo.find((s) => s.status === 'PREASIGNADO' &&
                            normalizeProcesoAlcance(s.alcance) === rowAlcance &&
                            s.zone_id !== r.zoneId);
                        const fallbackOtherZone = !circ.desenganchado
                            ? nextPreasignadoByCircuito.get(r.circuitoId)
                            : null;
                        siguienteDestino = firstPreForScope
                            ? {
                                proceso_id: firstPreForScope.proceso_id,
                                zone_id: firstPreForScope.zone_id,
                                zone_name: firstPreForScope.zone_name,
                                orden: firstPreForScope.orden,
                                encargado_nombre: firstPreForScope.encargado_nombre ?? null,
                            }
                            : fallbackOtherZone && fallbackOtherZone.zone_id !== r.zoneId
                                ? fallbackOtherZone
                                : null;
                    }
                    const activeParkingForClosed = r.salidaAt
                        ? activeParkingByScope.get(scopeKey) ||
                            (!circ.desenganchado ? activeParkingByCircuito.get(r.circuitoId) : null) ||
                            null
                        : null;
                    visibleActivosScopeZoneSet.add(scopeZoneKey);
                    activos.push({
                        proceso_id: r.id,
                        circuito_id: r.circuitoId,
                        alcance: rowAlcance,
                        parent_circuito_id: circ.parentCircuitoId,
                        desenganchado: Boolean(circ.desenganchado),
                        es_desunido: renderMeta.esDesunido,
                        patente_cruzada: renderMeta.patenteCruzada,
                        grupo_render: renderMeta.grupoRender,
                        ingreso_at: circ.ingresoAt.toISOString(),
                        desunion_at: circ.desunionAt ? circ.desunionAt.toISOString() : null,
                        reenganche_at: circ.reengancheAt ? circ.reengancheAt.toISOString() : null,
                        egreso_at: circ.egresoAt ? circ.egresoAt.toISOString() : null,
                        cierre_motivo: circ.cierreMotivo ?? null,
                        incompleto: false,
                        unidad_id: renderMeta.virtualUnit.unidad_id,
                        n_ute: renderMeta.virtualUnit.n_ute,
                        tractor_id: renderMeta.tractorId,
                        tractor_plate: renderMeta.tractorPlate,
                        semi_id: renderMeta.semiId,
                        semi_plate: renderMeta.semiPlate,
                        tractor_n: circ.tractorN,
                        semi_n: circ.semiN,
                        modalidad_tracking: renderMeta.modalidadTracking,
                        box_id: r.boxId || '',
                        box_name: boxName,
                        estado: this.normalizeBoxEstado(r.estado),
                        zone_id: r.zoneId,
                        zone_name: zoneName,
                        estado_proceso: this.resolveEstado(r.llegadaZonaAt, r.ingresoBoxAt, r.salidaAt),
                        etapa_ciclo: 'ACTIVO_HOT',
                        pendiente_at: r.llegadaZonaAt.toISOString(),
                        llegada_at: r.llegadaZonaAt.toISOString(),
                        inicio_at: r.ingresoBoxAt ? r.ingresoBoxAt.toISOString() : null,
                        salida_at: r.salidaAt ? r.salidaAt.toISOString() : null,
                        vista_pendiente_taller: Boolean(r.vistaPendienteTaller),
                        entregado_at: r.entregadoAt ? r.entregadoAt.toISOString() : null,
                        entregado_por_nombre: entregadoPorNombre,
                        entregado_destino_zone_id: r.entregadoDestinoZoneId || null,
                        entregado_destino_zone_name: entregadoDestinoZoneName,
                        siguiente_destino: siguienteDestino,
                        pendiente_handoff: pendienteHandoff,
                        circuito_cerrado_at: null,
                        usuarios_ids: usuariosIds,
                        usuarios_nombres: usuariosNombres,
                        encargado_id: null,
                        encargado_nombre: null,
                        encargado_at: null,
                        encargado_confirmado_at: null,
                        notes: circuitNotes,
                        notes_count: circuitNotes.length,
                        salida_previa_at: prevClosed && prevClosed.row_id !== r.id ? prevClosed.salida_at : null,
                        salida_origen_box: prevClosed && prevClosed.row_id !== r.id ? prevClosed.box_name : null,
                        salida_origen_zone: prevClosed && prevClosed.row_id !== r.id ? prevClosed.zone_name : null,
                        salida_origen_responsable: prevClosed && prevClosed.row_id !== r.id ? prevClosed.responsable : null,
                        acercandose_zone_name: acercandoseZoneName,
                        ubicacion_responsable: responsableNombre,
                        ultima_tarea: lastNote?.texto || null,
                        ultima_tarea_usuario: lastNote?.usuario || null,
                        ultima_tarea_at: lastNote?.timestamp || null,
                        ultimo_usuario_id: r.ultimoUsuarioId || r.salidaPorId || r.ingresoBoxPorId || r.llegadaPorId || r.entregadoPorId || usuariosIds[0] || null,
                        ultimo_usuario_nombre: (() => {
                            const uid = r.ultimoUsuarioId || r.salidaPorId || r.ingresoBoxPorId || r.llegadaPorId || r.entregadoPorId || usuariosIds[0] || null;
                            if (!uid)
                                return r.ultimoUsuarioOrigen === 'coordinacion' ? 'Coordinación' : null;
                            return index.usersMap.get(uid) || (r.ultimoUsuarioOrigen === 'coordinacion' ? 'Coordinación' : null);
                        })(),
                        ultimo_usuario_rol: (() => {
                            const uid = r.ultimoUsuarioId || r.salidaPorId || r.ingresoBoxPorId || r.llegadaPorId || r.entregadoPorId || usuariosIds[0] || null;
                            if (r.ultimoUsuarioOrigen === 'coordinacion' || (uid && index.coordUserIds.has(uid)))
                                return 'coordinacion';
                            const meta = uid ? index.tallerUsersMetaMap.get(uid) : null;
                            return meta?.rol || null;
                        })(),
                        ultima_interaccion_at: (r.ultimaInteraccionAt || r.updatedAt || r.llegadaZonaAt).toISOString(),
                        ...(activeParkingForClosed
                            ? {
                                estacionamiento_id: activeParkingForClosed.estacionamiento_id,
                                estacionamiento_nombre: activeParkingForClosed.estacionamiento_nombre,
                                estacionado_at: activeParkingForClosed.llegada_at,
                                estacionado_por_nombre: activeParkingForClosed.responsable || null,
                                ubicacion_actual_estado: 'ESTACIONADO',
                                ubicacion_actual_zone: activeParkingForClosed.estacionamiento_nombre,
                                ubicacion_actual_at: activeParkingForClosed.llegada_at,
                            }
                            : {}),
                        ...(zoneIntervenciones.length > 0 ? { asignaciones_zona: zoneIntervenciones } : {}),
                    });
                }
                // Filas PREASIGNADO -> holds[] desde base.circuitos_intervenciones (no se repite si ya existe card activa/TERMINADO visible en esa zona)
                const holds = [];
                for (const grp of pendingHoldGroups) {
                    if (visibleActivosScopeZoneSet.has(grp.scopeZoneKey)) {
                        continue;
                    }
                    const circ = grp.circ;
                    const rowAlcance = grp.alcance;
                    const scopeKey = grp.scopeKey;
                    const zoneIntervenciones = intervencionesByScopeZone.get(grp.scopeZoneKey) || [];
                    const parentCirc = circ.parentCircuitoId ? circuitoById.get(circ.parentCircuitoId) || null : null;
                    const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc, rowAlcance);
                    const zoneName = index.zonesMap.get(grp.zoneId) || '';
                    const circuitNotes = this.mergeCircuitoNotes(grp.circuitoId, circ.parentCircuitoId, notesByCircuito);
                    const lastNote = circuitNotes.length > 0 ? circuitNotes[circuitNotes.length - 1] : null;
                    const prevClosed = latestClosedByScope.get(scopeKey) || latestClosedByCircuito.get(grp.circuitoId) || null;
                    const affectsTractor = Boolean(circ.tractorId && rowAlcance !== 'SEMI');
                    const affectsSemi = Boolean(circ.semiId && rowAlcance !== 'TRACTOR');
                    const activeUnfinalized = (affectsTractor && activeUnfinalizedByAsset.get(`t_${circ.tractorId}`)) ||
                        (affectsSemi && activeUnfinalizedByAsset.get(`s_${circ.semiId}`)) ||
                        null;
                    const activeParking = !activeUnfinalized
                        ? activeParkingByScope.get(scopeKey) || activeParkingByCircuito.get(grp.circuitoId) || null
                        : null;
                    const ubicacionBox = activeUnfinalized
                        ? activeUnfinalized.box_name
                        : activeParking
                            ? null
                            : prevClosed?.box_name || null;
                    const ubicacionZone = activeUnfinalized
                        ? activeUnfinalized.zone_name
                        : activeParking
                            ? activeParking.estacionamiento_nombre
                            : prevClosed?.zone_name || null;
                    const ubicacionAt = activeUnfinalized
                        ? activeUnfinalized.inicio_at || activeUnfinalized.llegada_at
                        : activeParking
                            ? activeParking.llegada_at
                            : prevClosed?.salida_at || null;
                    const ubicacionEstado = activeUnfinalized
                        ? activeUnfinalized.inicio_at
                            ? 'TRABAJANDO'
                            : 'RESERVADO'
                        : activeParking
                            ? 'ESTACIONADO'
                            : prevClosed
                                ? prevClosed.interrumpido
                                    ? 'INTERRUMPIDO'
                                    : 'FINALIZADO'
                                : null;
                    const hasActiveProceso = Boolean(activeUnfinalized) || pasoActivoIdByScope.has(scopeKey);
                    const liberadoCircuito = !hasActiveProceso && Boolean(prevClosed || activeParking);
                    const nextStep = nextPreasignadoByCircuito.get(grp.circuitoId) || null;
                    const esSiguienteEnTimeline = nextStep?.proceso_id === grp.primaryId;
                    const entregaEnCamino = !hasActiveProceso &&
                        Boolean(prevClosed?.entregado_at) &&
                        (prevClosed?.entregado_destino_zone_id
                            ? prevClosed.entregado_destino_zone_id === grp.zoneId
                            : esSiguienteEnTimeline);
                    holds.push({
                        hold_id: grp.primaryId,
                        circuito_id: grp.circuitoId,
                        alcance: rowAlcance,
                        parent_circuito_id: circ.parentCircuitoId,
                        desenganchado: Boolean(circ.desenganchado),
                        desunion_at: circ.desunionAt ? circ.desunionAt.toISOString() : null,
                        reenganche_at: circ.reengancheAt ? circ.reengancheAt.toISOString() : null,
                        es_desunido: renderMeta.esDesunido,
                        patente_cruzada: renderMeta.patenteCruzada,
                        grupo_render: renderMeta.grupoRender,
                        ingreso_at: circ.ingresoAt.toISOString(),
                        unidad_id: renderMeta.virtualUnit.unidad_id,
                        n_ute: renderMeta.virtualUnit.n_ute,
                        tractor_id: renderMeta.tractorId,
                        tractor_plate: renderMeta.tractorPlate,
                        semi_id: renderMeta.semiId,
                        semi_plate: renderMeta.semiPlate,
                        tractor_n: circ.tractorN,
                        semi_n: circ.semiN,
                        modalidad_tracking: renderMeta.modalidadTracking,
                        zone_id: grp.zoneId,
                        zone_name: zoneName,
                        box_id: null,
                        box_name: '',
                        estado: null,
                        orden: grp.orden ?? 1,
                        usuarios_ids: [],
                        usuarios_nombres: [],
                        encargado_id: null,
                        encargado_nombre: null,
                        encargado_at: null,
                        encargado_confirmado_at: null,
                        nota_planificacion: lastNote?.texto || null,
                        notes: circuitNotes,
                        notes_count: circuitNotes.length,
                        proceso_origen_id: null,
                        created_at: grp.firstAsignadoAt.toISOString(),
                        updated_at: grp.latestUpdatedAt.toISOString(),
                        salida_previa_at: prevClosed?.salida_at || null,
                        salida_origen_box: ubicacionBox,
                        salida_origen_zone: ubicacionZone,
                        ultima_tarea: lastNote?.texto || null,
                        ultima_tarea_usuario: lastNote?.usuario || null,
                        ultima_tarea_at: lastNote?.timestamp || null,
                        en_proceso_activo: hasActiveProceso,
                        liberado_circuito: liberadoCircuito,
                        ubicacion_actual_box: ubicacionBox,
                        ubicacion_actual_zone: ubicacionZone,
                        acercandose_zone_name: activeUnfinalized && !activeUnfinalized.inicio_at
                            ? activeUnfinalized.acercandose_zone_name || activeUnfinalized.zone_name || null
                            : null,
                        ubicacion_actual_at: ubicacionAt,
                        ubicacion_actual_estado: ubicacionEstado,
                        ubicacion_responsable: activeUnfinalized
                            ? activeUnfinalized.responsable || null
                            : activeParking
                                ? activeParking.responsable || null
                                : !hasActiveProceso
                                    ? prevClosed?.responsable || null
                                    : null,
                        estacionamiento_id: activeParking?.estacionamiento_id || null,
                        estacionamiento_nombre: activeParking?.estacionamiento_nombre || null,
                        estacionado_at: activeParking?.llegada_at || null,
                        estacionado_por_nombre: activeParking?.responsable || null,
                        ubicacion_interrumpida: !hasActiveProceso && !activeParking && Boolean(prevClosed?.interrumpido),
                        cerrado_por_coordinacion: !hasActiveProceso && Boolean(prevClosed?.cerrado_por_coordinacion),
                        entrega_en_camino: entregaEnCamino,
                        entregado_at: entregaEnCamino ? prevClosed.entregado_at : null,
                        entregado_por_nombre: entregaEnCamino ? prevClosed.entregado_por_nombre : null,
                        entregado_desde_zone_name: entregaEnCamino ? prevClosed.zone_name : null,
                        es_siguiente_en_timeline: esSiguienteEnTimeline,
                        ...(zoneIntervenciones.length > 0 ? { asignaciones_zona: zoneIntervenciones } : {}),
                    });
                }
                const circuitos_abiertos = openCircuitos.map((circ) => {
                    const parentCirc = circ.parentCircuitoId ? circuitoById.get(circ.parentCircuitoId) || null : null;
                    const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc);
                    const circuitNotes = this.mergeCircuitoNotes(circ.id, circ.parentCircuitoId, notesByCircuito);
                    const lastLoc = latestClosedByCircuito.get(circ.id) || null;
                    const activeParking = activeParkingByCircuito.get(circ.id) || null;
                    return {
                        circuito_id: circ.id,
                        parent_circuito_id: circ.parentCircuitoId,
                        unidad_id: renderMeta.virtualUnit.unidad_id,
                        n_ute: renderMeta.virtualUnit.n_ute,
                        tractor_id: circ.tractorId,
                        tractor_plate: renderMeta.tractorPlate,
                        semi_id: circ.semiId,
                        semi_plate: renderMeta.semiPlate,
                        tractor_n: circ.tractorN,
                        semi_n: circ.semiN,
                        modalidad_tracking: this.resolveModalidad(circ.tractorId, circ.semiId),
                        desenganchado: Boolean(circ.desenganchado),
                        desunion_at: circ.desunionAt ? circ.desunionAt.toISOString() : null,
                        reenganche_at: circ.reengancheAt ? circ.reengancheAt.toISOString() : null,
                        pasos_conjunto_pausados: pasosConjuntoPausadosByCircuito.get(circ.id) || 0,
                        es_desunido: renderMeta.esDesunido,
                        patente_cruzada: renderMeta.patenteCruzada,
                        grupo_render: renderMeta.grupoRender,
                        ingreso_at: circ.ingresoAt.toISOString(),
                        alta_coord_id: circ.altaCoordId,
                        alta_encargado_id: circ.altaEncargadoId,
                        alta_actor_nombre: circ.altaCoordId
                            ? index.usersMap.get(circ.altaCoordId) || null
                            : circ.altaEncargadoId
                                ? index.usersMap.get(circ.altaEncargadoId) || null
                                : null,
                        pasos_count: pasosCountByCircuito.get(circ.id) || 0,
                        paso_activo_id: pasoActivoIdByCircuito.get(circ.id) || null,
                        estacionamiento_id: activeParking?.estacionamiento_id || null,
                        estacionamiento_nombre: activeParking?.estacionamiento_nombre || null,
                        estacionado_at: activeParking?.llegada_at || null,
                        estacionado_por_nombre: activeParking?.responsable || null,
                        ubicacion_actual_estado: activeParking ? 'ESTACIONADO' : null,
                        ultima_ubicacion_zone_id: activeParking ? null : lastLoc?.zone_id || null,
                        ultima_ubicacion_zone: activeParking?.estacionamiento_nombre || lastLoc?.zone_name || null,
                        ultima_ubicacion_box: activeParking ? null : lastLoc?.box_name || null,
                        ultima_ubicacion_responsable: activeParking?.responsable || lastLoc?.responsable || null,
                        ultima_ubicacion_at: activeParking?.llegada_at || lastLoc?.salida_at || null,
                        ultimo_proceso_interrumpido: activeParking ? false : Boolean(lastLoc?.interrumpido),
                        cerrado_por_coordinacion: activeParking ? false : Boolean(lastLoc?.cerrado_por_coordinacion),
                        notes: circuitNotes,
                        notes_count: circuitNotes.length,
                    };
                });
                const circuitos_terminados = circuitoRows
                    .filter((c) => Boolean(c.egresoAt) && !c.archivedAt)
                    .sort((a, b) => (b.egresoAt?.getTime() || 0) - (a.egresoAt?.getTime() || 0))
                    .map((circ) => {
                    const parentCirc = circ.parentCircuitoId ? circuitoById.get(circ.parentCircuitoId) || null : null;
                    const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc);
                    return {
                        circuito_id: circ.id,
                        parent_circuito_id: circ.parentCircuitoId,
                        unidad_id: renderMeta.virtualUnit.unidad_id,
                        n_ute: renderMeta.virtualUnit.n_ute,
                        tractor_id: circ.tractorId,
                        tractor_plate: renderMeta.tractorPlate,
                        semi_id: circ.semiId,
                        semi_plate: renderMeta.semiPlate,
                        tractor_n: circ.tractorN,
                        semi_n: circ.semiN,
                        modalidad_tracking: this.resolveModalidad(circ.tractorId, circ.semiId),
                        desenganchado: Boolean(circ.desenganchado),
                        desunion_at: circ.desunionAt ? circ.desunionAt.toISOString() : null,
                        reenganche_at: circ.reengancheAt ? circ.reengancheAt.toISOString() : null,
                        cierre_motivo: circ.cierreMotivo ?? null,
                        es_desunido: renderMeta.esDesunido,
                        patente_cruzada: renderMeta.patenteCruzada,
                        ingreso_at: circ.ingresoAt.toISOString(),
                        egreso_at: circ.egresoAt.toISOString(),
                        baja_coord_nombre: circ.bajaCoordId ? index.usersMap.get(circ.bajaCoordId) || null : null,
                    };
                });
                const tallerZoneMaps = this.buildTallerZoneMaps(catalog, activos);
                const etag = this.computeBoardEtag(activos, holds, circuitos_abiertos, catalog, circuitos_timelines);
                const coordEtag = this.computeEtag({ base: etag, circuitos_terminados });
                const nextCache = {
                    activos,
                    holds,
                    circuitos_abiertos,
                    circuitos_terminados,
                    circuitos_timelines,
                    catalog,
                    tallerZoneMaps,
                    liteCache: new Map(),
                    etag,
                    coordEtag,
                    updatedAt: Date.now(),
                };
                if (this.cacheVersion !== targetVersion) {
                    if (this.refreshingPromise === run) {
                        this.refreshingPromise = null;
                        this.refreshingVersion = -1;
                        this.refreshingForceCatalog = false;
                    }
                    return this.hydrateBoard(forceCatalog);
                }
                this.cache = nextCache;
                return nextCache;
            }
            finally {
                if (this.refreshingPromise === run) {
                    this.refreshingPromise = null;
                    this.refreshingVersion = -1;
                    this.refreshingForceCatalog = false;
                }
            }
        })();
        this.refreshingPromise = run;
        this.refreshingVersion = targetVersion;
        this.refreshingForceCatalog = forceCatalog;
        return run;
    }
    async getBoardSnapshot() {
        if (!this.cache) {
            return this.hydrateBoard();
        }
        return this.cache;
    }
    async getTallerZoneMap(zoneId) {
        const snapshot = await this.getBoardSnapshot();
        const zoneMap = snapshot.tallerZoneMaps.get(zoneId) || null;
        return {
            zoneMap,
            etag: `${snapshot.etag.slice(0, -1)}-zonemap-${zoneId}"`,
            updatedAt: snapshot.updatedAt,
        };
    }
    trimNotesPreview(notes) {
        const list = notes || [];
        return {
            notes: list.length > 0 ? [list[list.length - 1]] : [],
            notes_count: list.length,
        };
    }
    /**
     * Proyección G1 Lite para /taller (/db-render-arch):
     * - Filtra activos y holds exclusivamente al zoneId del usuario.
     * - Envía solo la última nota como preview + notes_count (el historial completo pasa a C2 On-Demand).
     * - Conserva `llegada_at` en `activos` para RESERVADO, cálculo de duración en SALIDA y rollback optimista INICIO -> LLEGADA,
     *   pero omite `encargado_at` (G3 histórico/trayectoria) y los campos duplicados `ultima_tarea*` en `activos`.
     * - Conserva `ultima_tarea*` en `holds` (usado por `stageTz` en PENDIENTE), omitiendo `encargado_at`.
     * - Evita doble serialización de cards dentro de taller_zone_map (solo estructura de boxes y labels).
     * - Omite catalog (zonas/unidades/usuarios), ya que /taller lee los boxes desde taller_zone_map y no usa filtros ni botón Asignar.
     */
    buildLiteTallerBoardPayload(snapshot, zoneId, includeTimelines = true) {
        const cacheKey = `${zoneId}:${includeTimelines ? '1' : '0'}`;
        if (snapshot.liteCache && snapshot.liteCache.has(cacheKey)) {
            return snapshot.liteCache.get(cacheKey);
        }
        const activos = [];
        const localPendingHolds = [];
        for (const c of snapshot.activos) {
            if (c.zone_id !== zoneId)
                continue;
            const trimmed = this.trimNotesPreview(c.notes);
            const isLocalPending = !c.inicio_at && !c.salida_at;
            if (isLocalPending) {
                const resolvedApproachZone = c.acercandose_zone_name || c.zone_name || null;
                localPendingHolds.push({
                    hold_id: c.proceso_id,
                    circuito_id: c.circuito_id,
                    alcance: c.alcance,
                    parent_circuito_id: c.parent_circuito_id,
                    desenganchado: c.desenganchado,
                    desunion_at: c.desunion_at,
                    reenganche_at: c.reenganche_at,
                    es_desunido: c.es_desunido,
                    patente_cruzada: c.patente_cruzada,
                    grupo_render: c.grupo_render,
                    ingreso_at: c.ingreso_at,
                    unidad_id: c.unidad_id,
                    n_ute: c.n_ute,
                    tractor_id: c.tractor_id,
                    tractor_plate: c.tractor_plate,
                    semi_id: c.semi_id,
                    semi_plate: c.semi_plate,
                    tractor_n: c.tractor_n,
                    semi_n: c.semi_n,
                    modalidad_tracking: c.modalidad_tracking,
                    zone_id: c.zone_id,
                    zone_name: c.zone_name,
                    box_id: null,
                    box_name: '',
                    estado: null,
                    orden: 1,
                    usuarios_ids: c.usuarios_ids,
                    usuarios_nombres: c.usuarios_nombres,
                    encargado_id: null,
                    encargado_nombre: null,
                    encargado_confirmado_at: null,
                    nota_planificacion: trimmed.notes[0]?.texto || null,
                    notes: trimmed.notes,
                    notes_count: c.notes_count ?? trimmed.notes_count,
                    proceso_origen_id: null,
                    created_at: c.llegada_at || c.pendiente_at,
                    updated_at: c.llegada_at || c.pendiente_at,
                    salida_previa_at: c.salida_previa_at ?? null,
                    salida_origen_box: c.salida_origen_box ?? null,
                    salida_origen_zone: c.salida_origen_zone ?? null,
                    en_proceso_activo: false,
                    liberado_circuito: Boolean(c.salida_previa_at),
                    acercandose_zone_name: resolvedApproachZone,
                    ubicacion_actual_box: null,
                    ubicacion_actual_zone: resolvedApproachZone,
                    ubicacion_actual_at: c.llegada_at,
                    ubicacion_actual_estado: 'RESERVADO',
                    ubicacion_responsable: c.ubicacion_responsable ?? c.salida_origen_responsable ?? null,
                    vista_pendiente_taller: Boolean(c.vista_pendiente_taller),
                    ...(c.asignaciones_zona ? { asignaciones_zona: c.asignaciones_zona } : {}),
                });
                continue;
            }
            if (!c.salida_at) {
                const lite = {
                    ...c,
                    notes: trimmed.notes,
                    notes_count: c.notes_count ?? trimmed.notes_count,
                };
                delete lite.encargado_at;
                delete lite.ultima_tarea;
                delete lite.ultima_tarea_usuario;
                delete lite.ultima_tarea_at;
                activos.push(lite);
            }
        }
        localPendingHolds.sort((a, b) => new Date(a.ubicacion_actual_at || a.created_at).getTime() -
            new Date(b.ubicacion_actual_at || b.created_at).getTime());
        const holds = [
            ...localPendingHolds,
            ...snapshot.holds
                .filter((h) => h.zone_id === zoneId)
                .map((h) => {
                const trimmed = this.trimNotesPreview(h.notes);
                const lite = {
                    ...h,
                    notes: trimmed.notes,
                    notes_count: h.notes_count ?? trimmed.notes_count,
                };
                delete lite.encargado_at;
                delete lite.ultima_tarea;
                delete lite.ultima_tarea_usuario;
                delete lite.ultima_tarea_at;
                return lite;
            }),
        ];
        // Pool global de TERMINADO: expone todas las unidades en TERMINADO de cualquier zona
        // que no tengan ya 1 card propia visible en PENDIENTE de esta zona (1 única card por zona).
        const holdScopesInZone = new Set(holds.map((h) => `${h.circuito_id}:${h.alcance || 'CONJUNTO'}`));
        for (const c of snapshot.activos) {
            if (!c.salida_at)
                continue;
            const scopeKey = `${c.circuito_id}:${c.alcance || 'CONJUNTO'}`;
            if (holdScopesInZone.has(scopeKey))
                continue;
            const trimmed = this.trimNotesPreview(c.notes);
            const lite = {
                ...c,
                notes: trimmed.notes,
                notes_count: c.notes_count ?? trimmed.notes_count,
            };
            delete lite.encargado_at;
            delete lite.ultima_tarea;
            delete lite.ultima_tarea_usuario;
            delete lite.ultima_tarea_at;
            delete lite.ultimo_usuario_id;
            delete lite.ultimo_usuario_nombre;
            delete lite.ultimo_usuario_rol;
            delete lite.ultima_interaccion_at;
            activos.push(lite);
        }
        const rawZoneMap = snapshot.tallerZoneMaps.get(zoneId) ?? null;
        const taller_zone_map = rawZoneMap
            ? {
                zone_id: rawZoneMap.zone_id,
                zone_name: rawZoneMap.zone_name,
                etapa_labels: rawZoneMap.etapa_labels,
                boxes: rawZoneMap.boxes.map((b) => ({
                    box_id: b.box_id,
                    box_name: b.box_name,
                    permite_adentro: b.permite_adentro,
                    permite_afuera: b.permite_afuera,
                    max_por_estado: b.max_por_estado ?? boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO,
                    adentro_ocupados: b.adentro_ocupados ?? b.adentro.length,
                    afuera_ocupados: b.afuera_ocupados ?? b.afuera.length,
                    adentro_disponible: b.adentro_disponible ?? (b.permite_adentro !== false && b.adentro.length < boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO),
                    afuera_disponible: b.afuera_disponible ?? (b.permite_afuera !== false && b.afuera.length < boxCapacityConfig_js_1.MAX_ACTIVE_PER_BOX_ESTADO),
                    adentro: [],
                    afuera: [],
                })),
                sin_box: {
                    adentro: [],
                    afuera: [],
                },
            }
            : null;
        const circuitos_timelines = {};
        if (includeTimelines) {
            const visibleCircIds = new Set();
            for (const a of activos) {
                if (a.circuito_id)
                    visibleCircIds.add(a.circuito_id);
            }
            for (const h of holds) {
                if (h.circuito_id)
                    visibleCircIds.add(h.circuito_id);
            }
            for (const cid of visibleCircIds) {
                const steps = snapshot.circuitos_timelines[cid];
                if (steps && steps.length > 0) {
                    circuitos_timelines[cid] = steps;
                }
            }
        }
        const zonas_destino = snapshot.catalog.zones.filter((z) => z.id !== zoneId);
        const estacionamientos = snapshot.catalog.estacionamientos || [];
        const etag = this.computeEtag(includeTimelines
            ? { activos, holds, taller_zone_map, circuitos_timelines, zonas_destino, estacionamientos }
            : { activos, holds, taller_zone_map, zonas_destino, estacionamientos });
        const result = { activos, holds, taller_zone_map, circuitos_timelines, zonas_destino, estacionamientos, etag };
        if (snapshot.liteCache) {
            snapshot.liteCache.set(cacheKey, result);
        }
        return result;
    }
    /**
     * Proyección optimizada C1 para /coordinacion (/db-render-arch):
     * - Recorta `notes` de activos, holds y circuitos_abiertos a únicamente la última nota + `notes_count`
     *   (la cola completa se consulta On-Demand vía GET /api/planeacion/procesos/:id/notas).
     * - Omite `catalog.usuarios` (Coordinación no asigna operarios), conservando `zones`, `boxes` y `unidades`.
     * - Paridad 1:1 con /taller: conserva tarjetas `pendiente_handoff` en FINALIZÓ hasta que la zona destino confirme recepción (llegada_zona_at).
     */
    buildCoordinacionBoardPayload(snapshot) {
        const activos = snapshot.activos.map((c) => {
            const trimmed = this.trimNotesPreview(c.notes);
            const slim = {
                ...c,
                notes: trimmed.notes,
                notes_count: c.notes_count ?? trimmed.notes_count,
            };
            delete slim.encargado_at;
            delete slim.vista_pendiente_taller;
            delete slim.ultima_tarea;
            delete slim.ultima_tarea_usuario;
            delete slim.ultima_tarea_at;
            return slim;
        });
        const holds = snapshot.holds.map((h) => {
            const trimmed = this.trimNotesPreview(h.notes);
            const slim = {
                ...h,
                notes: trimmed.notes,
                notes_count: h.notes_count ?? trimmed.notes_count,
            };
            delete slim.encargado_at;
            delete slim.ultima_tarea;
            delete slim.ultima_tarea_usuario;
            delete slim.ultima_tarea_at;
            return slim;
        });
        const circuitos_abiertos = snapshot.circuitos_abiertos.map((circ) => {
            const trimmed = this.trimNotesPreview(circ.notes);
            return {
                ...circ,
                notes: trimmed.notes,
                notes_count: circ.notes_count ?? trimmed.notes_count,
            };
        });
        const catalog = {
            zones: snapshot.catalog.zones,
            estacionamientos: snapshot.catalog.estacionamientos || [],
            boxes: snapshot.catalog.boxes,
            usuarios: snapshot.catalog.usuarios.filter((u) => u.rol === 'encargado_zona'),
            unidades: snapshot.catalog.unidades,
        };
        return {
            activos,
            holds,
            circuitos_abiertos,
            circuitos_terminados: snapshot.circuitos_terminados,
            circuitos_timelines: snapshot.circuitos_timelines,
            catalog,
        };
    }
    /**
     * Consulta C2 On-Demand de todas las notas de un proceso/hold/circuito (con fast-path C1 Hot RAM).
     */
    async getNotasProceso(procesoOrHoldOrCircuitoId) {
        if (this.cache) {
            const cachedActivo = this.cache.activos.find((a) => a.proceso_id === procesoOrHoldOrCircuitoId);
            if (cachedActivo)
                return cachedActivo.notes || [];
            const cachedHold = this.cache.holds.find((h) => h.hold_id === procesoOrHoldOrCircuitoId);
            if (cachedHold)
                return cachedHold.notes || [];
            const cachedCirc = this.cache.circuitos_abiertos.find((c) => c.circuito_id === procesoOrHoldOrCircuitoId);
            if (cachedCirc)
                return cachedCirc.notes || [];
        }
        const { index } = await this.ensureRuntimeIndex();
        const [hotRow] = await index_js_1.db
            .select({ circuitoId: schema_js_1.ubicacion.circuitoId })
            .from(schema_js_1.ubicacion)
            .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, procesoOrHoldOrCircuitoId))
            .limit(1);
        let circuitoId = hotRow?.circuitoId || null;
        if (!circuitoId) {
            const [ivRow] = await index_js_1.db
                .select({ circuitoId: schema_js_1.circuitosIntervenciones.circuitoId })
                .from(schema_js_1.circuitosIntervenciones)
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.id, procesoOrHoldOrCircuitoId))
                .limit(1);
            circuitoId = ivRow?.circuitoId || null;
        }
        if (!circuitoId) {
            const [directCirc] = await index_js_1.db
                .select({ id: schema_js_1.circuitos.id })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, procesoOrHoldOrCircuitoId))
                .limit(1);
            circuitoId = directCirc?.id || null;
        }
        if (!circuitoId) {
            throw new NotFoundError(`Proceso o circuito (${procesoOrHoldOrCircuitoId}) no encontrado.`);
        }
        const [circMeta] = await index_js_1.db
            .select({ parentCircuitoId: schema_js_1.circuitos.parentCircuitoId })
            .from(schema_js_1.circuitos)
            .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, circuitoId))
            .limit(1);
        const idsToFetch = circMeta?.parentCircuitoId
            ? [circuitoId, circMeta.parentCircuitoId]
            : [circuitoId];
        const notesMap = await this.fetchNotesMapByCircuitos(idsToFetch, index.usersMap);
        return this.mergeCircuitoNotes(circuitoId, circMeta?.parentCircuitoId, notesMap);
    }
    invalidate(forceCatalog = false) {
        this.cacheVersion += 1;
        if (forceCatalog) {
            this.lastCatalogRefresh = 0;
            this.cachedCatalog = null;
            this.runtimeIndex = null;
        }
        this.cache = null;
    }
    /**
     * Sincronización bidireccional en tiempo real entre instancias (Render <-> Localhost)
     * mediante PostgreSQL LISTEN/NOTIFY sobre el canal `base_board_changed` (puerto 5432).
     * Cero polling periódico y cero egress en reposo.
     */
    startCrossInstanceSync(onRemoteChange) {
        if (this.crossSyncStarted)
            return;
        if (String(process.env.ENABLE_CROSS_INSTANCE_SYNC || 'true').toLowerCase() === 'false') {
            return;
        }
        const raw = process.env.DATABASE_LISTEN_URL ||
            process.env.DIRECT_URL ||
            process.env.DATABASE_URL ||
            process.env.SUPABASE_DB_URL ||
            '';
        const listenUrl = raw
            .trim()
            .replace(/([?&])sslmode=[^&]+(&|$)/, '$1')
            .replace(/[?&]$/, '')
            .replace(/\.pooler\.supabase\.com:6543\b/, '.pooler.supabase.com:5432');
        if (!listenUrl)
            return;
        this.crossSyncStarted = true;
        const isLocal = listenUrl.includes('localhost') || listenUrl.includes('127.0.0.1');
        const catalogTables = new Set([
            'zones',
            'estacionamientos',
            'boxes',
            'usuarios_taller',
            'user_coordinacion',
            'unidades',
            'tractores',
            'semis',
        ]);
        const scheduleReconnect = (failedClient) => {
            if (failedClient && this.crossSyncClient === failedClient) {
                this.crossSyncClient = null;
            }
            if (failedClient) {
                try {
                    failedClient.removeAllListeners();
                    void failedClient.end().catch(() => { });
                }
                catch {
                    // noop
                }
            }
            if (this.crossSyncReconnectTimer)
                return;
            const delay = this.crossSyncRetryDelayMs;
            this.crossSyncRetryDelayMs = Math.min(this.crossSyncRetryDelayMs * 2, 30_000);
            this.crossSyncReconnectTimer = setTimeout(() => {
                this.crossSyncReconnectTimer = null;
                void connectListener();
            }, delay);
            this.crossSyncReconnectTimer.unref();
        };
        const connectListener = async () => {
            const client = new pg_1.Client({
                connectionString: listenUrl,
                ssl: !isLocal || process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
                keepAlive: true,
            });
            this.crossSyncClient = client;
            client.on('notification', (msg) => {
                if (msg.channel !== 'base_board_changed')
                    return;
                const payload = msg.payload || '';
                const parts = payload.split(':');
                const tableName = parts[0] || '';
                const originInstanceId = parts[2] || '';
                // Ignorar exclusivamente notificaciones emitidas por esta misma instancia Node.
                // Cualquier mutación de otra instancia o externa (Supabase Studio) siempre re-hidrata.
                if (originInstanceId && originInstanceId === this.instanceId) {
                    return;
                }
                if (catalogTables.has(tableName)) {
                    this.crossSyncNeedsCatalog = true;
                }
                if (this.crossSyncDebounceTimer) {
                    clearTimeout(this.crossSyncDebounceTimer);
                }
                this.crossSyncDebounceTimer = setTimeout(async () => {
                    this.crossSyncDebounceTimer = null;
                    const forceCatalog = this.crossSyncNeedsCatalog;
                    this.crossSyncNeedsCatalog = false;
                    try {
                        this.invalidate(forceCatalog);
                        const snap = await this.hydrateBoard(forceCatalog);
                        onRemoteChange?.({ updatedAt: snap.updatedAt, payload });
                    }
                    catch (err) {
                        console.warn('[CrossSync] Error re-hidratando Hot RAM tras NOTIFY:', err instanceof Error ? err.message : String(err));
                    }
                }, 180);
                this.crossSyncDebounceTimer.unref();
            });
            client.on('error', (err) => {
                console.warn('[CrossSync] Conexión LISTEN interrumpida:', err.message);
                scheduleReconnect(client);
            });
            client.on('end', () => {
                scheduleReconnect(client);
            });
            try {
                await client.connect();
                await client.query('LISTEN base_board_changed');
                this.crossSyncRetryDelayMs = 2000;
                console.log('[CrossSync] Escuchando canal base_board_changed en PostgreSQL (Render <-> Localhost).');
            }
            catch (err) {
                console.warn('[CrossSync] No se pudo iniciar LISTEN base_board_changed:', err instanceof Error ? err.message : String(err));
                scheduleReconnect(client);
            }
        };
        void connectListener();
    }
    async fetchNotesMapByCircuitos(circuitoIds, usersMap) {
        const map = new Map();
        if (circuitoIds.length === 0)
            return map;
        const uniqueIds = Array.from(new Set(circuitoIds));
        const rows = await index_js_1.db
            .select({
            id: schema_js_1.procesosNotas.id,
            circuitoId: schema_js_1.procesosNotas.circuitoId,
            alcance: schema_js_1.procesosNotas.alcance,
            enDesunion: schema_js_1.procesosNotas.enDesunion,
            usuarioId: schema_js_1.procesosNotas.usuarioId,
            location: schema_js_1.procesosNotas.location,
            texto: schema_js_1.procesosNotas.texto,
            createdAt: schema_js_1.procesosNotas.createdAt,
            editedAt: schema_js_1.procesosNotas.editedAt,
        })
            .from(schema_js_1.procesosNotas)
            .where((0, drizzle_orm_1.inArray)(schema_js_1.procesosNotas.circuitoId, uniqueIds))
            .orderBy((0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.createdAt), (0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.id));
        for (const r of rows) {
            const dto = this.mapNotaRow(r, usersMap);
            const list = map.get(r.circuitoId);
            if (list)
                list.push(dto);
            else
                map.set(r.circuitoId, [dto]);
        }
        return map;
    }
    /**
     * Consulta C2 On-Demand paginada de estadías físicas finalizadas en base.ubicacion.
     */
    async getFinalizados(limit = 50, offset = 0) {
        const { index } = await this.ensureRuntimeIndex();
        const res = await index_js_1.pool.query(`
      SELECT
        u.id, u.circuito_id, u.alcance, c.parent_circuito_id, c.tractor_id, c.semi_id, c.tractor_n, c.semi_n,
        c.ingreso_at, c.desenganchado, c.desunion_at, c.reenganche_at, c.egreso_at, c.cierre_motivo,
        u.zone_id, u.llegada_zona_at, u.box_id, u.estado, u.ingreso_box_at,
        u.usuarios_ids, u.salida_at,
        'ACTIVO_HOT'::text AS etapa_origen
      FROM base.ubicacion u
      INNER JOIN base.circuitos c ON c.id = u.circuito_id
      WHERE u.salida_at IS NOT NULL
      ORDER BY u.salida_at DESC
      LIMIT $1 OFFSET $2;
      `, [limit, offset]);
        const circuitoIds = new Set();
        const parentIds = new Set();
        for (const r of res.rows) {
            circuitoIds.add(String(r.circuito_id));
            if (r.parent_circuito_id)
                parentIds.add(String(r.parent_circuito_id));
        }
        const allNoteCircIds = Array.from(new Set([...circuitoIds, ...parentIds]));
        const [notesMap, parentRows] = await Promise.all([
            this.fetchNotesMapByCircuitos(allNoteCircIds, index.usersMap),
            parentIds.size > 0
                ? index_js_1.db
                    .select({
                    id: schema_js_1.circuitos.id,
                    tractorId: schema_js_1.circuitos.tractorId,
                    semiId: schema_js_1.circuitos.semiId,
                })
                    .from(schema_js_1.circuitos)
                    .where((0, drizzle_orm_1.inArray)(schema_js_1.circuitos.id, Array.from(parentIds)))
                : Promise.resolve([]),
        ]);
        const parentMap = new Map(parentRows.map((p) => [p.id, p]));
        return res.rows.map((r) => {
            const boxInfo = r.box_id ? index.boxesMap.get(String(r.box_id)) : null;
            const zoneId = r.zone_id ? String(r.zone_id) : boxInfo?.zone_id || '';
            const zoneName = boxInfo?.zone_name || (zoneId ? index.zonesMap.get(zoneId) || '' : '');
            const tractorId = r.tractor_id ? String(r.tractor_id) : null;
            const semiId = r.semi_id ? String(r.semi_id) : null;
            const parentId = r.parent_circuito_id ? String(r.parent_circuito_id) : null;
            const parentCirc = parentId ? parentMap.get(parentId) || null : null;
            const circId = String(r.circuito_id);
            const rowAlcance = normalizeProcesoAlcance(r.alcance);
            const renderMeta = this.resolveCircuitoRenderMeta(index, { id: circId, parentCircuitoId: parentId, tractorId, semiId, desenganchado: Boolean(r.desenganchado) }, parentCirc, rowAlcance);
            const usuariosIds = Array.isArray(r.usuarios_ids) ? r.usuarios_ids : [];
            const usuariosNombres = usuariosIds.map((uid) => index.usersMap.get(uid) || 'Operario');
            const notes = this.mergeCircuitoNotes(circId, parentId, notesMap);
            return {
                proceso_id: String(r.id),
                circuito_id: circId,
                alcance: rowAlcance,
                parent_circuito_id: parentId,
                desenganchado: Boolean(r.desenganchado),
                es_desunido: renderMeta.esDesunido,
                patente_cruzada: renderMeta.patenteCruzada,
                grupo_render: renderMeta.grupoRender,
                ingreso_at: new Date(String(r.ingreso_at)).toISOString(),
                desunion_at: r.desunion_at ? new Date(String(r.desunion_at)).toISOString() : null,
                reenganche_at: r.reenganche_at ? new Date(String(r.reenganche_at)).toISOString() : null,
                egreso_at: r.egreso_at ? new Date(String(r.egreso_at)).toISOString() : null,
                cierre_motivo: r.cierre_motivo ? String(r.cierre_motivo) : null,
                incompleto: false,
                unidad_id: renderMeta.virtualUnit.unidad_id,
                n_ute: renderMeta.virtualUnit.n_ute,
                tractor_id: renderMeta.tractorId,
                tractor_plate: renderMeta.tractorPlate,
                semi_id: renderMeta.semiId,
                semi_plate: renderMeta.semiPlate,
                tractor_n: r.tractor_n ? String(r.tractor_n) : null,
                semi_n: r.semi_n ? String(r.semi_n) : null,
                modalidad_tracking: renderMeta.modalidadTracking,
                box_id: r.box_id ? String(r.box_id) : '',
                box_name: boxInfo?.box_name || '',
                estado: this.normalizeBoxEstado(r.estado),
                zone_id: zoneId,
                zone_name: zoneName,
                estado_proceso: 'FINALIZADO',
                etapa_ciclo: 'ACTIVO_HOT',
                pendiente_at: new Date(String(r.llegada_zona_at)).toISOString(),
                llegada_at: new Date(String(r.llegada_zona_at)).toISOString(),
                inicio_at: r.ingreso_box_at ? new Date(String(r.ingreso_box_at)).toISOString() : null,
                salida_at: r.salida_at ? new Date(String(r.salida_at)).toISOString() : null,
                circuito_cerrado_at: r.egreso_at ? new Date(String(r.egreso_at)).toISOString() : null,
                usuarios_ids: usuariosIds,
                usuarios_nombres: usuariosNombres,
                encargado_id: null,
                encargado_nombre: null,
                encargado_at: null,
                encargado_confirmado_at: null,
                ubicacion_responsable: this.resolveResponsableLabel(null, usuariosNombres),
                notes,
            };
        });
    }
    /**
     * Reconstruye la trayectoria cronológica completa (C2 On-Demand) de un tractor/semi/unidad virtual.
     * Incluye circuitos padre/hijos de desunión y pasos incompletos tras Baja.
     * Cumple /db-clean-views: `timeline` expone 0 UUIDs sustitutos (solo datos naturales de negocio).
     */
    async getTrayectoriaUnidad(params) {
        const startedAt = node_perf_hooks_1.performance.now();
        const { index } = await this.ensureRuntimeIndex();
        let tId = params.tractorId || null;
        let sId = params.semiId || null;
        if (!tId && !sId && params.unidadId) {
            const u = index.unidadById.get(params.unidadId);
            if (u) {
                tId = u.tractor_id;
                sId = u.semi_id;
            }
        }
        if (!tId && !sId) {
            return {
                historial: [],
                ubicacion_actual: [],
                recorrido_programado: [],
                timeline: [],
                eventos: [],
                queryMs: 0,
            };
        }
        const circConds = [];
        if (tId)
            circConds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.tractorId, tId));
        if (sId)
            circConds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.semiId, sId));
        const filterCirc = circConds.length === 1 ? circConds[0] : (0, drizzle_orm_1.or)(...circConds);
        const [matchedCircuitos, coldCircuitos] = await Promise.all([
            index_js_1.db
                .select({
                id: schema_js_1.circuitos.id,
                parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                tractorId: schema_js_1.circuitos.tractorId,
                semiId: schema_js_1.circuitos.semiId,
                tractorN: schema_js_1.circuitos.tractorN,
                semiN: schema_js_1.circuitos.semiN,
                ingresoAt: schema_js_1.circuitos.ingresoAt,
                desenganchado: schema_js_1.circuitos.desenganchado,
                desunionAt: schema_js_1.circuitos.desunionAt,
                reengancheAt: schema_js_1.circuitos.reengancheAt,
                egresoAt: schema_js_1.circuitos.egresoAt,
                cierreMotivo: schema_js_1.circuitos.cierreMotivo,
                archivedAt: schema_js_1.circuitos.archivedAt,
            })
                .from(schema_js_1.circuitos)
                .where(filterCirc)
                .orderBy((0, drizzle_orm_1.asc)(schema_js_1.circuitos.ingresoAt)),
            terminadosColdService
                .obtenerCircuitosColdPorActivos({ tractorId: tId, semiId: sId })
                .catch(() => []),
        ]);
        const coldHistorialCards = (coldCircuitos || []).flatMap((cc) => {
            const snaps = Array.isArray(cc.ubicacionesSnapshot) ? cc.ubicacionesSnapshot : [];
            const ccNotes = (Array.isArray(cc.notasSnapshot) ? cc.notasSnapshot : []).map((n, nIdx) => ({
                id: `cold-note-${cc.id}-${nIdx}`,
                circuito_id: String(cc.id),
                proceso_id: null,
                alcance: n.alcance || 'CONJUNTO',
                en_desunion: Boolean(n.en_desunion),
                usuario_id: null,
                usuario_nombre: n.autor || 'Sistema',
                location: n.location || 'Coordinación',
                texto: n.texto || '',
                created_at: n.created_at ? new Date(n.created_at).toISOString() : new Date(cc.ingresoAt).toISOString(),
                edited_at: n.edited_at ? new Date(n.edited_at).toISOString() : null,
            }));
            return snaps.map((u, uIdx) => ({
                proceso_id: `cold-${cc.id}-${uIdx}`,
                circuito_id: String(cc.id),
                alcance: normalizeProcesoAlcance(u.alcance),
                parent_circuito_id: cc.parentCircuitoId ? String(cc.parentCircuitoId) : null,
                desenganchado: Boolean(cc.desenganchado),
                es_desunido: Boolean(cc.parentCircuitoId || cc.desenganchado),
                patente_cruzada: null,
                grupo_render: 'CONJUNTO',
                ingreso_at: new Date(cc.ingresoAt).toISOString(),
                desunion_at: cc.desunionAt ? new Date(cc.desunionAt).toISOString() : null,
                reenganche_at: cc.reengancheAt ? new Date(cc.reengancheAt).toISOString() : null,
                egreso_at: new Date(cc.egresoAt).toISOString(),
                cierre_motivo: cc.cierreMotivo ?? null,
                incompleto: Boolean(u.anulado_at || !u.salida_at),
                unidad_id: cc.unidadId ? String(cc.unidadId) : '',
                n_ute: cc.nUte || '',
                tractor_id: cc.tractorId ? String(cc.tractorId) : null,
                tractor_plate: cc.tractorPatente || '',
                semi_id: cc.semiId ? String(cc.semiId) : null,
                semi_plate: cc.semiPatente || '',
                tractor_n: cc.tractorN ?? null,
                semi_n: cc.semiN ?? null,
                modalidad_tracking: cc.modalidadTracking || 'CONJUNTO',
                box_id: '',
                box_name: u.box || '',
                estado: this.normalizeBoxEstado(u.estado),
                zone_id: '',
                zone_name: u.estacionamiento ? `Estacionamiento · ${u.estacionamiento}` : u.zona || '',
                estacionamiento_id: null,
                estacionamiento_nombre: u.estacionamiento || null,
                es_estacionamiento: Boolean(u.estacionamiento),
                estado_proceso: u.salida_at ? 'FINALIZADO' : u.inicio_at ? 'EN_PROCESO' : 'RESERVADO',
                etapa_ciclo: 'HISTORICO_COLD',
                pendiente_at: u.llegada_at ? new Date(u.llegada_at).toISOString() : new Date(cc.ingresoAt).toISOString(),
                llegada_at: u.llegada_at ? new Date(u.llegada_at).toISOString() : new Date(cc.ingresoAt).toISOString(),
                inicio_at: u.inicio_at ? new Date(u.inicio_at).toISOString() : null,
                salida_at: u.salida_at ? new Date(u.salida_at).toISOString() : null,
                anulado_at: u.anulado_at ? new Date(u.anulado_at).toISOString() : null,
                anulado_origen: u.anulado_origen ?? null,
                cerrado_por_coordinacion: Boolean(u.anulado_at && u.anulado_origen === 'coordinacion'),
                circuito_cerrado_at: new Date(cc.egresoAt).toISOString(),
                usuarios_ids: [],
                usuarios_nombres: Array.isArray(u.operarios) ? u.operarios : [],
                encargado_id: null,
                encargado_nombre: null,
                encargado_at: null,
                encargado_confirmado_at: null,
                ubicacion_responsable: this.resolveResponsableLabel(null, Array.isArray(u.operarios) ? u.operarios : []),
                notes: ccNotes,
            }));
        });
        if (matchedCircuitos.length === 0 && coldHistorialCards.length === 0) {
            const queryMs = Number((node_perf_hooks_1.performance.now() - startedAt).toFixed(2));
            return {
                historial: [],
                ubicacion_actual: [],
                recorrido_programado: [],
                timeline: [],
                eventos: [],
                queryMs,
            };
        }
        const circById = new Map(matchedCircuitos.map((c) => [c.id, c]));
        const missingParentIds = Array.from(new Set(matchedCircuitos
            .map((c) => c.parentCircuitoId)
            .filter((pid) => Boolean(pid && !circById.has(pid)))));
        if (missingParentIds.length > 0) {
            const extraParents = await index_js_1.db
                .select({
                id: schema_js_1.circuitos.id,
                parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                tractorId: schema_js_1.circuitos.tractorId,
                semiId: schema_js_1.circuitos.semiId,
                tractorN: schema_js_1.circuitos.tractorN,
                semiN: schema_js_1.circuitos.semiN,
                ingresoAt: schema_js_1.circuitos.ingresoAt,
                desenganchado: schema_js_1.circuitos.desenganchado,
                desunionAt: schema_js_1.circuitos.desunionAt,
                reengancheAt: schema_js_1.circuitos.reengancheAt,
                egresoAt: schema_js_1.circuitos.egresoAt,
                cierreMotivo: schema_js_1.circuitos.cierreMotivo,
                archivedAt: schema_js_1.circuitos.archivedAt,
            })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.inArray)(schema_js_1.circuitos.id, missingParentIds));
            for (const p of extraParents) {
                circById.set(p.id, p);
            }
        }
        const matchedIds = matchedCircuitos.map((c) => c.id);
        const allNoteIds = Array.from(circById.keys());
        const [hotRows, intervRows, notesMap] = matchedIds.length > 0
            ? await Promise.all([
                index_js_1.db
                    .select({
                    id: schema_js_1.ubicacion.id,
                    circuitoId: schema_js_1.ubicacion.circuitoId,
                    alcance: schema_js_1.ubicacion.alcance,
                    zoneId: schema_js_1.ubicacion.zoneId,
                    estacionamientoId: schema_js_1.ubicacion.estacionamientoId,
                    llegadaZonaAt: schema_js_1.ubicacion.llegadaZonaAt,
                    boxId: schema_js_1.ubicacion.boxId,
                    estado: schema_js_1.ubicacion.estado,
                    ingresoBoxAt: schema_js_1.ubicacion.ingresoBoxAt,
                    usuariosIds: schema_js_1.ubicacion.usuariosIds,
                    salidaAt: schema_js_1.ubicacion.salidaAt,
                    anuladoAt: schema_js_1.ubicacion.anuladoAt,
                    anuladoOrigen: schema_js_1.ubicacion.anuladoOrigen,
                    updatedAt: schema_js_1.ubicacion.updatedAt,
                })
                    .from(schema_js_1.ubicacion)
                    .where((0, drizzle_orm_1.inArray)(schema_js_1.ubicacion.circuitoId, matchedIds))
                    .orderBy((0, drizzle_orm_1.asc)(schema_js_1.ubicacion.llegadaZonaAt)),
                index_js_1.db
                    .select({
                    id: schema_js_1.circuitosIntervenciones.id,
                    circuitoId: schema_js_1.circuitosIntervenciones.circuitoId,
                    alcance: schema_js_1.circuitosIntervenciones.alcance,
                    zoneId: schema_js_1.circuitosIntervenciones.zoneId,
                    encargadoId: schema_js_1.circuitosIntervenciones.encargadoId,
                    orden: schema_js_1.circuitosIntervenciones.orden,
                    empezoAt: schema_js_1.circuitosIntervenciones.empezoAt,
                    terminoAt: schema_js_1.circuitosIntervenciones.terminoAt,
                    anuladoAt: schema_js_1.circuitosIntervenciones.anuladoAt,
                    asignadoAt: schema_js_1.circuitosIntervenciones.asignadoAt,
                    updatedAt: schema_js_1.circuitosIntervenciones.updatedAt,
                })
                    .from(schema_js_1.circuitosIntervenciones)
                    .where((0, drizzle_orm_1.inArray)(schema_js_1.circuitosIntervenciones.circuitoId, matchedIds))
                    .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.circuitosIntervenciones.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.asignadoAt), (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.id)),
                this.fetchNotesMapByCircuitos(allNoteIds, index.usersMap),
            ])
            : [[], [], new Map()];
        const mapToCard = (r, etapa) => {
            const circ = circById.get(r.circuitoId);
            const rowAlcance = normalizeProcesoAlcance(r.alcance);
            const parentCirc = circ.parentCircuitoId ? circById.get(circ.parentCircuitoId) || null : null;
            const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc, rowAlcance);
            const boxInfo = r.boxId ? index.boxesMap.get(r.boxId) : null;
            const isEstacionamiento = Boolean(r.estacionamientoId && !r.zoneId);
            const estNombre = isEstacionamiento
                ? index.estacionamientosMap.get(r.estacionamientoId) || 'Estacionamiento'
                : null;
            const zoneId = isEstacionamiento ? '' : r.zoneId || boxInfo?.zone_id || '';
            const zoneName = isEstacionamiento
                ? estNombre || 'Estacionamiento'
                : boxInfo?.zone_name || (zoneId ? index.zonesMap.get(zoneId) || '' : '');
            const uIds = Array.isArray(r.usuariosIds) ? r.usuariosIds : [];
            const uNames = uIds.map((uid) => index.usersMap.get(uid) || 'Operario');
            const notes = this.mergeCircuitoNotes(r.circuitoId, circ.parentCircuitoId, notesMap);
            const incompleto = Boolean(r.anuladoAt || (circ.egresoAt && !r.salidaAt));
            return {
                proceso_id: r.id,
                circuito_id: r.circuitoId,
                alcance: rowAlcance,
                parent_circuito_id: circ.parentCircuitoId,
                desenganchado: Boolean(circ.desenganchado),
                es_desunido: renderMeta.esDesunido,
                patente_cruzada: renderMeta.patenteCruzada,
                grupo_render: renderMeta.grupoRender,
                ingreso_at: circ.ingresoAt.toISOString(),
                desunion_at: circ.desunionAt ? circ.desunionAt.toISOString() : null,
                reenganche_at: circ.reengancheAt ? circ.reengancheAt.toISOString() : null,
                egreso_at: circ.egresoAt ? circ.egresoAt.toISOString() : null,
                cierre_motivo: circ.cierreMotivo ?? null,
                incompleto,
                unidad_id: renderMeta.virtualUnit.unidad_id,
                n_ute: renderMeta.virtualUnit.n_ute,
                tractor_id: renderMeta.tractorId,
                tractor_plate: renderMeta.tractorPlate,
                semi_id: renderMeta.semiId,
                semi_plate: renderMeta.semiPlate,
                tractor_n: circ.tractorN,
                semi_n: circ.semiN,
                modalidad_tracking: renderMeta.modalidadTracking,
                box_id: r.boxId || '',
                box_name: boxInfo?.box_name || '',
                estado: this.normalizeBoxEstado(r.estado),
                zone_id: zoneId,
                zone_name: zoneName,
                estacionamiento_id: r.estacionamientoId || null,
                estacionamiento_nombre: estNombre,
                es_estacionamiento: isEstacionamiento,
                estado_proceso: this.resolveEstado(r.llegadaZonaAt, r.ingresoBoxAt, r.salidaAt),
                etapa_ciclo: etapa,
                pendiente_at: r.llegadaZonaAt.toISOString(),
                llegada_at: r.llegadaZonaAt.toISOString(),
                inicio_at: r.ingresoBoxAt ? r.ingresoBoxAt.toISOString() : null,
                salida_at: r.salidaAt ? r.salidaAt.toISOString() : null,
                anulado_at: r.anuladoAt ? r.anuladoAt.toISOString() : null,
                anulado_origen: r.anuladoOrigen ?? null,
                cerrado_por_coordinacion: Boolean(r.anuladoAt && r.anuladoOrigen === 'coordinacion'),
                circuito_cerrado_at: circ.egresoAt ? circ.egresoAt.toISOString() : null,
                usuarios_ids: uIds,
                usuarios_nombres: uNames,
                encargado_id: null,
                encargado_nombre: null,
                encargado_at: null,
                encargado_confirmado_at: null,
                ubicacion_responsable: this.resolveResponsableLabel(null, uNames),
                notes,
            };
        };
        const isCircClosed = (circuitoId) => {
            const c = circById.get(circuitoId);
            return !isCircuitoAbierto(c);
        };
        const historial = [
            ...coldHistorialCards,
            ...hotRows
                .filter((r) => Boolean(r.salidaAt) || Boolean(r.anuladoAt) || isCircClosed(r.circuitoId))
                .map((r) => mapToCard(r, isCircClosed(r.circuitoId) ? 'HISTORICO_COLD' : 'ACTIVO_HOT')),
        ];
        const ubicacionActual = hotRows
            .filter((r) => !isCircClosed(r.circuitoId) && !r.salidaAt && !r.anuladoAt)
            .map((r) => mapToCard(r, 'ACTIVO_HOT'));
        const openIntervGroupMap = new Map();
        for (const iv of intervRows) {
            if (isCircClosed(iv.circuitoId) || iv.anuladoAt || iv.terminoAt)
                continue;
            const ivAlcance = normalizeProcesoAlcance(iv.alcance);
            const gKey = `${iv.circuitoId}:${ivAlcance}:${iv.zoneId}`;
            if (!openIntervGroupMap.has(gKey)) {
                openIntervGroupMap.set(gKey, {
                    id: iv.id,
                    circuitoId: iv.circuitoId,
                    alcance: ivAlcance,
                    zoneId: iv.zoneId,
                    orden: iv.orden ?? 1,
                    asignadoAt: iv.asignadoAt,
                    updatedAt: iv.updatedAt,
                });
            }
        }
        const recorridoProgramado = Array.from(openIntervGroupMap.values()).map((grp) => {
            const circ = circById.get(grp.circuitoId);
            const parentCirc = circ.parentCircuitoId ? circById.get(circ.parentCircuitoId) || null : null;
            const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc, grp.alcance);
            const notes = this.mergeCircuitoNotes(grp.circuitoId, circ.parentCircuitoId, notesMap);
            const lastNote = notes.length > 0 ? notes[notes.length - 1] : null;
            return {
                hold_id: grp.id,
                circuito_id: grp.circuitoId,
                parent_circuito_id: circ.parentCircuitoId,
                es_desunido: renderMeta.esDesunido,
                patente_cruzada: renderMeta.patenteCruzada,
                grupo_render: renderMeta.grupoRender,
                ingreso_at: circ.ingresoAt.toISOString(),
                unidad_id: renderMeta.virtualUnit.unidad_id,
                n_ute: renderMeta.virtualUnit.n_ute,
                tractor_id: renderMeta.tractorId,
                tractor_plate: renderMeta.tractorPlate,
                semi_id: renderMeta.semiId,
                semi_plate: renderMeta.semiPlate,
                modalidad_tracking: renderMeta.modalidadTracking,
                zone_id: grp.zoneId,
                zone_name: index.zonesMap.get(grp.zoneId) || '',
                box_id: null,
                box_name: '',
                orden: grp.orden,
                usuarios_ids: [],
                usuarios_nombres: [],
                encargado_id: null,
                encargado_nombre: null,
                encargado_at: null,
                nota_planificacion: lastNote?.texto || null,
                notes,
                created_at: grp.asignadoAt.toISOString(),
                updated_at: grp.updatedAt.toISOString(),
            };
        });
        const diffMin = (a, b) => {
            if (!a || !b)
                return null;
            const ms = new Date(b).getTime() - new Date(a).getTime();
            return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 60000) : null;
        };
        const toCleanStep = (c, etapa) => ({
            etapa_ciclo: etapa,
            estado_proceso: c.estado_proceso,
            estado_box: c.estado,
            box_name: c.box_name || 'Sin Box asignado',
            zone_name: c.zone_name,
            orden: null,
            ingreso_at: c.ingreso_at ?? null,
            desunion_at: c.desunion_at ?? null,
            egreso_at: c.egreso_at ?? null,
            es_desunido: Boolean(c.es_desunido),
            patente_cruzada: c.patente_cruzada ?? null,
            incompleto: Boolean(c.incompleto),
            llegada_at: c.llegada_at,
            inicio_at: c.inicio_at,
            salida_at: c.salida_at,
            anulado_at: c.anulado_at ?? null,
            duracion_espera_min: diffMin(c.llegada_at, c.inicio_at),
            duracion_trabajo_min: diffMin(c.inicio_at, c.salida_at),
            duracion_total_min: diffMin(c.llegada_at, c.salida_at),
            usuarios_nombres: c.usuarios_nombres,
            encargado_nombre: c.encargado_nombre ?? null,
            encargado_at: c.encargado_at ?? null,
            nota_planificacion: null,
            notes_count: c.notes.length,
            ultima_nota: c.notes.length > 0 ? c.notes[c.notes.length - 1].texto : null,
        });
        const timeline = [
            ...historial.map((c) => toCleanStep(c, c.etapa_ciclo === 'HISTORICO_COLD' ? 'HISTORICO_COLD' : 'ACTIVO_HOT')),
            ...ubicacionActual.map((c) => toCleanStep(c, 'ACTIVO_HOT')),
            ...recorridoProgramado.map((h) => ({
                etapa_ciclo: 'PLANIFICADO_HOLD',
                estado_proceso: 'PREASIGNADO',
                estado_box: h.estado ?? null,
                box_name: h.box_name || 'Sin Box asignado',
                zone_name: h.zone_name,
                orden: h.orden,
                ingreso_at: h.ingreso_at ?? null,
                desunion_at: null,
                egreso_at: null,
                es_desunido: Boolean(h.es_desunido),
                patente_cruzada: h.patente_cruzada ?? null,
                incompleto: false,
                llegada_at: null,
                inicio_at: null,
                salida_at: null,
                anulado_at: null,
                duracion_espera_min: null,
                duracion_trabajo_min: null,
                duracion_total_min: null,
                usuarios_nombres: h.usuarios_nombres,
                encargado_nombre: h.encargado_nombre ?? null,
                encargado_at: h.encargado_at ?? null,
                nota_planificacion: h.nota_planificacion,
                notes_count: h.notes ? h.notes.length : 0,
                ultima_nota: h.notes && h.notes.length > 0 ? h.notes[h.notes.length - 1].texto : null,
            })),
        ];
        const intervenciones = intervRows.map((iv) => ({
            circuito_ingreso_at: circById.get(iv.circuitoId)?.ingresoAt?.toISOString() ?? null,
            alcance: normalizeProcesoAlcance(iv.alcance),
            zone_name: index.zonesMap.get(iv.zoneId) || '',
            encargado_nombre: iv.encargadoId ? index.usersMap.get(iv.encargadoId) || '' : null,
            asignado_at: iv.asignadoAt.toISOString(),
            created_at: iv.asignadoAt.toISOString(),
            empezo_at: iv.empezoAt ? iv.empezoAt.toISOString() : null,
            termino_at: iv.terminoAt ? iv.terminoAt.toISOString() : null,
            anulado_at: iv.anuladoAt ? iv.anuladoAt.toISOString() : null,
        }));
        const queryMs = Number((node_perf_hooks_1.performance.now() - startedAt).toFixed(2));
        return {
            historial,
            ubicacion_actual: ubicacionActual,
            recorrido_programado: recorridoProgramado,
            timeline,
            intervenciones,
            eventos: [],
            queryMs,
        };
    }
    /**
     * Consulta C2 On-Demand de detalle enriquecido (vencimientos + marca/modelo) para vista Deployed.
     */
    async getUnidadDetalleDeployed(params) {
        const tr = (params.tractorPlate || '').trim();
        const sm = (params.semiPlate || '').trim();
        const ute = (params.nUte || '').trim();
        if (!tr && !sm && !ute)
            return null;
        const res = await index_js_1.pool.query(`
      SELECT
        COALESCE(u.n_ute, pu.n_ute, '') AS n_ute,
        COALESCE(bt.dominio, pt.patente, '') AS tractor,
        COALESCE(pt.marca, '') AS marca_tr,
        COALESCE(pt.modelo, '') AS modelo_tr,
        pt.vtv AS vtv_tr,
        pt.mas AS mas_tr,
        COALESCE(bs.dominio, ps.patente, '') AS semi,
        COALESCE(ps.marca, '') AS marca_semi,
        COALESCE(ps.cisternado, '') AS cisternado,
        ps.vtv AS vtv_semi,
        ps.mas AS mas_semi,
        COALESCE(ps.esp_es, '') AS esp_es,
        COALESCE(ps.vi, '') AS vi,
        COALESCE(ps.ve, '') AS ve,
        COALESCE(su.denominacion, 'GENERAL') AS servicio,
        COALESCE(pu.estado, 'disponible') AS estado_operativo
      FROM base.unidades u
      LEFT JOIN public.unidades pu ON pu.id = u.id
      LEFT JOIN base.tractores bt ON bt.id = u.tractor_id
      LEFT JOIN public.tractores pt ON pt.id = u.tractor_id
      LEFT JOIN base.semis bs ON bs.id = u.semi_id
      LEFT JOIN public.semis ps ON ps.id = u.semi_id
      LEFT JOIN public.servicios_unidades su ON su.id = pu.servicio_id
      WHERE ($1 <> '' AND COALESCE(bt.dominio, pt.patente, '') = $1)
         OR ($2 <> '' AND COALESCE(bs.dominio, ps.patente, '') = $2)
         OR ($3 <> '' AND COALESCE(u.n_ute, pu.n_ute, '') = $3)
      LIMIT 1;
      `, [tr, sm, ute]);
        return res.rows[0] || null;
    }
    async assertSinCircuitoAbiertoColision(tx, params) {
        const conds = [];
        if (params.tractorId)
            conds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.tractorId, params.tractorId));
        if (params.semiId)
            conds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.semiId, params.semiId));
        if (conds.length === 0)
            return;
        const existing = await tx
            .select({ id: schema_js_1.circuitos.id })
            .from(schema_js_1.circuitos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.isNull)(schema_js_1.circuitos.egresoAt), (0, drizzle_orm_1.ne)(schema_js_1.circuitos.id, params.excludeCircuitoId), conds.length === 1 ? conds[0] : (0, drizzle_orm_1.or)(...conds)))
            .limit(1);
        if (existing.length > 0) {
            throw new ConflictError('No se puede reabrir el circuito porque el tractor o semi ya ingresó en otro circuito abierto.');
        }
    }
    async assertSinProcesoActivoColision(tx, params) {
        const alcanceFilter = params.alcance
            ? [(0, drizzle_orm_1.eq)(schema_js_1.ubicacion.alcance, normalizeProcesoAlcance(params.alcance))]
            : [];
        const existing = await tx
            .select({ id: schema_js_1.ubicacion.id, zoneId: schema_js_1.ubicacion.zoneId, boxName: schema_js_1.boxes.boxName })
            .from(schema_js_1.ubicacion)
            .leftJoin(schema_js_1.boxes, (0, drizzle_orm_1.eq)(schema_js_1.ubicacion.boxId, schema_js_1.boxes.id))
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.circuitoId, params.circuitoId), ...alcanceFilter, (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.estacionamientoId), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.anuladoAt), (0, drizzle_orm_1.ne)(schema_js_1.ubicacion.id, params.excludeProcesoId)))
            .limit(1);
        if (existing.length > 0) {
            const boxName = existing[0].boxName || this.runtimeIndex?.zonesMap.get(existing[0].zoneId) || 'otra zona';
            throw new ConflictError(`La unidad continúa activa en ${boxName}; debe pasar a TERMINADO antes de tomarla.`);
        }
    }
    /**
     * Cierra automáticamente cualquier fila activa de estacionamiento (estacionamiento_id IS NOT NULL)
     * para el (circuitoId, alcance) al ingresar la unidad a una Zona/Box o egresar de planta.
     */
    async closeActiveEstacionamientoTx(tx, params) {
        const effAlcance = normalizeProcesoAlcance(params.alcance);
        const closedById = params.closedById || null;
        const closedByOrigen = params.closedByOrigen || null;
        const closedRes = await tx.execute((0, drizzle_orm_1.sql) `
          UPDATE base.ubicacion
          SET salida_at = GREATEST(clock_timestamp(), llegada_zona_at),
              salida_por_id = CASE WHEN ${closedByOrigen}::text = 'taller' THEN ${closedById}::uuid ELSE salida_por_id END,
              ultimo_usuario_id = COALESCE(${closedById}::uuid, ultimo_usuario_id),
              ultimo_usuario_origen = COALESCE(${closedByOrigen}::text, ultimo_usuario_origen),
              ultima_interaccion_at = now(),
              updated_at = now()
          WHERE circuito_id = ${params.circuitoId}::uuid
            AND alcance = ${effAlcance}::text
            AND estacionamiento_id IS NOT NULL
            AND salida_at IS NULL
            AND anulado_at IS NULL
          RETURNING id, estacionamiento_id, salida_at
        `);
        return closedRes.rows;
    }
    /**
     * Cierra cualquier estacionamiento abierto previo y abre una nueva fila activa de estacionamiento
     * en base.ubicacion (zone_id = NULL, estacionamiento_id != NULL) dentro de la misma TX ACID.
     */
    async insertEstacionamientoUbicacionTx(tx, index, params) {
        const cleanEstId = typeof params.estacionamientoId === 'string' ? params.estacionamientoId.trim() : '';
        if (!cleanEstId)
            return null;
        if (!index.estacionamientosMap.has(cleanEstId)) {
            throw new NotFoundError('La playa de estacionamiento seleccionada no existe o se encuentra inactiva.');
        }
        const effAlcance = normalizeProcesoAlcance(params.alcance);
        const actorOrigen = params.actorOrigen === 'coordinacion' ? 'coordinacion' : 'taller';
        const actorTallerId = actorOrigen === 'taller' ? (params.actorTallerId || null) : null;
        const actorId = actorTallerId || params.actorId || null;
        await this.closeActiveEstacionamientoTx(tx, {
            circuitoId: params.circuitoId,
            alcance: effAlcance,
            closedById: actorId,
            closedByOrigen: actorOrigen,
        });
        const arrivalExpr = params.minArrivalAt
            ? (0, drizzle_orm_1.sql) `GREATEST(clock_timestamp(), ${params.minArrivalAt}::timestamptz)`
            : (0, drizzle_orm_1.sql) `clock_timestamp()`;
        const [parkRow] = await tx
            .insert(schema_js_1.ubicacion)
            .values({
            circuitoId: params.circuitoId,
            alcance: effAlcance,
            zoneId: null,
            estacionamientoId: cleanEstId,
            llegadaZonaAt: arrivalExpr,
            llegadaPorId: actorTallerId,
            boxId: null,
            estado: null,
            ingresoBoxAt: null,
            salidaAt: null,
            vistaPendienteTaller: false,
            usuariosIds: [],
            ultimoUsuarioId: actorId,
            ultimoUsuarioOrigen: actorOrigen,
            ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
            updatedAt: (0, drizzle_orm_1.sql) `now()`,
        })
            .returning({
            id: schema_js_1.ubicacion.id,
            estacionamientoId: schema_js_1.ubicacion.estacionamientoId,
            llegadaZonaAt: schema_js_1.ubicacion.llegadaZonaAt,
        });
        return {
            proceso_id: parkRow.id,
            estacionamiento_id: cleanEstId,
            estacionamiento_nombre: index.estacionamientosMap.get(cleanEstId) || '',
            llegada_at: parkRow.llegadaZonaAt.toISOString(),
        };
    }
    /**
     * Bloqueo estricto inter-zona (FOR UPDATE sobre base.ubicacion):
     * impide que un encargado_zona (j2) u operario saque una unidad de otra zona mientras siga sin TERMINAR (salida_at IS NULL).
     * Las estadías de estacionamiento (estacionamiento_id IS NOT NULL) nunca bloquean.
     */
    isCardReadyForQrHandoff(card) {
        if (!card || !Array.isArray(card.asignaciones_zona)) {
            return false;
        }
        const assigned = card.asignaciones_zona.filter((a) => Boolean(a && a.encargado_id));
        if (assigned.length === 0) {
            return false;
        }
        return assigned.every((a) => a.estado === 'TERMINADO' || Boolean(a.termino_at));
    }
    async assertUnidadDisponibleParaZona(tx, params) {
        const res = await tx.execute((0, drizzle_orm_1.sql) `
          SELECT u.id, u.zone_id, b.box_name
          FROM base.ubicacion u
          LEFT JOIN base.boxes b ON b.id = u.box_id
          WHERE u.circuito_id = ${params.circuitoId}::uuid
            AND u.alcance = ${normalizeProcesoAlcance(params.alcance)}::text
            AND u.estacionamiento_id IS NULL
            AND u.zone_id IS NOT NULL
            AND u.salida_at IS NULL
            AND u.anulado_at IS NULL
            AND u.zone_id <> ${params.targetZoneId}::uuid
          LIMIT 1
          FOR UPDATE OF u
        `);
        if (res.rows.length > 0) {
            const r = res.rows[0];
            const otherZoneName = params.index?.zonesMap.get(String(r.zone_id)) || 'otra zona';
            const otherBoxName = r.box_name ? ` (${r.box_name})` : '';
            throw new ConflictError(`La unidad continúa activa en ${otherZoneName}${otherBoxName}; debe pasar a TERMINADO antes de tomarla.`);
        }
    }
    /**
     * Busca el circuito abierto del activo o crea uno nuevo en base.circuitos (retrocompatibilidad sin UI Alta/Baja).
     */
    async findOrCreateOpenCircuito(tx, input) {
        if (input.circuitoId) {
            const found = await tx
                .select({
                id: schema_js_1.circuitos.id,
                parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                tractorId: schema_js_1.circuitos.tractorId,
                semiId: schema_js_1.circuitos.semiId,
                tractorN: schema_js_1.circuitos.tractorN,
                semiN: schema_js_1.circuitos.semiN,
                ingresoAt: schema_js_1.circuitos.ingresoAt,
                desenganchado: schema_js_1.circuitos.desenganchado,
                desunionAt: schema_js_1.circuitos.desunionAt,
                egresoAt: schema_js_1.circuitos.egresoAt,
            })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, input.circuitoId))
                .limit(1);
            if (found.length === 0) {
                throw new NotFoundError(`Circuito (${input.circuitoId}) no encontrado en base.circuitos.`);
            }
            if (!isCircuitoAbierto(found[0])) {
                throw new ConflictError(`El circuito (${input.circuitoId}) ya se encuentra cerrado.`);
            }
            return found[0];
        }
        if (input.procesoOrigenId) {
            const origHot = await tx
                .select({ circuitoId: schema_js_1.ubicacion.circuitoId })
                .from(schema_js_1.ubicacion)
                .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, input.procesoOrigenId))
                .limit(1);
            let origCircId = origHot[0]?.circuitoId || null;
            if (!origCircId) {
                const origIv = await tx
                    .select({ circuitoId: schema_js_1.circuitosIntervenciones.circuitoId })
                    .from(schema_js_1.circuitosIntervenciones)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.id, input.procesoOrigenId))
                    .limit(1);
                origCircId = origIv[0]?.circuitoId || null;
            }
            if (origCircId) {
                const foundOrig = await tx
                    .select({
                    id: schema_js_1.circuitos.id,
                    parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                    tractorId: schema_js_1.circuitos.tractorId,
                    semiId: schema_js_1.circuitos.semiId,
                    tractorN: schema_js_1.circuitos.tractorN,
                    semiN: schema_js_1.circuitos.semiN,
                    ingresoAt: schema_js_1.circuitos.ingresoAt,
                    desenganchado: schema_js_1.circuitos.desenganchado,
                    desunionAt: schema_js_1.circuitos.desunionAt,
                    egresoAt: schema_js_1.circuitos.egresoAt,
                })
                    .from(schema_js_1.circuitos)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, origCircId))
                    .limit(1);
                if (foundOrig.length > 0 && isCircuitoAbierto(foundOrig[0])) {
                    return foundOrig[0];
                }
            }
        }
        const conds = [];
        if (input.tractorId)
            conds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.tractorId, input.tractorId));
        if (input.semiId)
            conds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.semiId, input.semiId));
        if (conds.length > 0) {
            const openMatches = await tx
                .select({
                id: schema_js_1.circuitos.id,
                parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                tractorId: schema_js_1.circuitos.tractorId,
                semiId: schema_js_1.circuitos.semiId,
                tractorN: schema_js_1.circuitos.tractorN,
                semiN: schema_js_1.circuitos.semiN,
                ingresoAt: schema_js_1.circuitos.ingresoAt,
                desenganchado: schema_js_1.circuitos.desenganchado,
            })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.isNull)(schema_js_1.circuitos.egresoAt), conds.length === 1 ? conds[0] : (0, drizzle_orm_1.or)(...conds)));
            if (openMatches.length > 1) {
                throw new ConflictError('El tractor y el semi poseen circuitos abiertos separados por desunión; especificá circuitoId.');
            }
            if (openMatches.length === 1) {
                const match = openMatches[0];
                if (match.parentCircuitoId &&
                    input.tractorId &&
                    input.semiId &&
                    (!match.tractorId || !match.semiId)) {
                    throw new ConflictError('Uno de los activos está en un circuito individual por desunión; especificá circuitoId.');
                }
                return match;
            }
        }
        const validCoordId = input.coordUserId && this.runtimeIndex?.coordUserIds.has(input.coordUserId)
            ? input.coordUserId
            : null;
        const [created] = await tx
            .insert(schema_js_1.circuitos)
            .values({
            tractorId: input.tractorId,
            semiId: input.semiId,
            tractorN: input.tractorN ?? null,
            semiN: input.semiN ?? null,
            altaCoordId: validCoordId,
        })
            .returning({
            id: schema_js_1.circuitos.id,
            parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
            tractorId: schema_js_1.circuitos.tractorId,
            semiId: schema_js_1.circuitos.semiId,
            tractorN: schema_js_1.circuitos.tractorN,
            semiN: schema_js_1.circuitos.semiN,
            ingresoAt: schema_js_1.circuitos.ingresoAt,
        });
        return created;
    }
    async bajaCircuitoTx(tx, circuitoId, coordUserId) {
        const locked = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, parent_circuito_id, ingreso_at, desenganchado, desunion_at, egreso_at FROM base.circuitos WHERE id = ${circuitoId}::uuid FOR UPDATE`);
        if (locked.rows.length === 0) {
            throw new NotFoundError(`Circuito (${circuitoId}) no encontrado en base.circuitos.`);
        }
        const circ = locked.rows[0];
        if (!isCircuitoAbierto(circ)) {
            return {
                circuito_id: circ.id,
                egreso_at: new Date(circ.egreso_at).toISOString(),
                already_closed: true,
                pasos_incompletos: 0,
            };
        }
        const validCoordId = coordUserId && this.runtimeIndex?.coordUserIds.has(coordUserId) ? coordUserId : null;
        // Cerrar cualquier estacionamiento activo al egresar de planta (no es paso operativo incompleto)
        await tx.execute((0, drizzle_orm_1.sql) `
          UPDATE base.ubicacion
          SET salida_at = GREATEST(now(), llegada_zona_at),
              ultimo_usuario_id = COALESCE(${validCoordId}::uuid, ultimo_usuario_id),
              ultimo_usuario_origen = CASE WHEN ${validCoordId}::uuid IS NOT NULL THEN 'coordinacion' ELSE ultimo_usuario_origen END,
              ultima_interaccion_at = now(),
              updated_at = now()
          WHERE circuito_id = ${circuitoId}::uuid
            AND estacionamiento_id IS NOT NULL
            AND salida_at IS NULL
            AND anulado_at IS NULL
        `);
        // La Baja NO cierra artificialmente pasos abiertos: pasan a Cold incompletos (salida_at IS NULL).
        const [closed] = await tx
            .update(schema_js_1.circuitos)
            .set({
            egresoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.circuitos.ingresoAt})`,
            cierreMotivo: 'EGRESO',
            bajaCoordId: validCoordId,
            updatedAt: (0, drizzle_orm_1.sql) `now()`,
        })
            .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, circuitoId))
            .returning({
            id: schema_js_1.circuitos.id,
            egresoAt: schema_js_1.circuitos.egresoAt,
            bajaCoordId: schema_js_1.circuitos.bajaCoordId,
        });
        const [incompleteUbicRes, incompleteIntervRes] = await Promise.all([
            tx
                .select({ id: schema_js_1.ubicacion.id })
                .from(schema_js_1.ubicacion)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.circuitoId, circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.anuladoAt))),
            tx
                .select({ id: schema_js_1.circuitosIntervenciones.id })
                .from(schema_js_1.circuitosIntervenciones)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.circuitoId, circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.terminoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.anuladoAt))),
        ]);
        return {
            circuito_id: closed.id,
            egreso_at: closed.egresoAt ? closed.egresoAt.toISOString() : new Date().toISOString(),
            baja_coord_id: closed.bajaCoordId,
            already_closed: false,
            pasos_incompletos: incompleteUbicRes.length + incompleteIntervRes.length,
        };
    }
    /**
     * Alta explícita de circuito en planta (Coordinación o QR con llegada atómica opcional).
     */
    async altaCircuito(input) {
        const { index } = await this.ensureRuntimeIndex();
        const cleanActorZoneId = (input.actorZoneId || '').trim();
        const cleanEstacionamientoId = (input.estacionamientoId || '').trim();
        if (input.registrarLlegadaZona && cleanEstacionamientoId) {
            throw new ConflictError('No se puede registrar llegada a zona y estacionamiento en simultáneo.');
        }
        if (input.registrarLlegadaZona) {
            if (!cleanActorZoneId || !index.zonesMap.has(cleanActorZoneId)) {
                throw new ForbiddenError('Tu usuario Encargado de Zona no tiene una zona válida asignada.');
            }
        }
        if (cleanEstacionamientoId && !index.estacionamientosMap.has(cleanEstacionamientoId)) {
            throw new NotFoundError('La zona de estacionamiento seleccionada no existe o está inactiva.');
        }
        const { created, llegadaProcesoId, estacionamientoRow } = await this.runWriteTx(async (tx) => {
            const { tractorId, semiId } = await this.resolvePhysicalAssets(tx, input);
            const conds = [];
            if (tractorId)
                conds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.tractorId, tractorId));
            if (semiId)
                conds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.semiId, semiId));
            if (conds.length > 0) {
                const existing = await tx
                    .select({ id: schema_js_1.circuitos.id })
                    .from(schema_js_1.circuitos)
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.isNull)(schema_js_1.circuitos.egresoAt), conds.length === 1 ? conds[0] : (0, drizzle_orm_1.or)(...conds)))
                    .limit(1);
                if (existing.length > 0) {
                    throw new ConflictError('El tractor o semi ya posee un circuito abierto en planta.');
                }
            }
            const validCoordId = input.coordUserId && index.coordUserIds.has(input.coordUserId) ? input.coordUserId : null;
            const validEncargadoId = !validCoordId &&
                input.encargadoUserId &&
                index.tallerUsersMetaMap.get(input.encargadoUserId)?.rol === 'encargado_zona'
                ? input.encargadoUserId
                : null;
            const cleanTractorN = tractorId
                ? normalizeCircuitoNumero(input.tractorN, 'tractor_n')
                : null;
            const cleanSemiN = semiId
                ? normalizeCircuitoNumero(input.semiN, 'semi_n')
                : null;
            const [row] = await tx
                .insert(schema_js_1.circuitos)
                .values({
                tractorId,
                semiId,
                tractorN: cleanTractorN,
                semiN: cleanSemiN,
                altaCoordId: validCoordId,
                altaEncargadoId: validEncargadoId,
            })
                .returning();
            if (input.notaTexto && input.notaTexto.trim()) {
                await tx.insert(schema_js_1.procesosNotas).values({
                    circuitoId: row.id,
                    procesoId: null,
                    usuarioId: null,
                    location: 'Coordinación',
                    texto: input.notaTexto.trim(),
                });
            }
            let createdProcesoId = null;
            let createdEstacionamiento = null;
            if (input.registrarLlegadaZona && cleanActorZoneId) {
                const now = new Date();
                const [proc] = await tx
                    .insert(schema_js_1.ubicacion)
                    .values({
                    circuitoId: row.id,
                    alcance: 'CONJUNTO',
                    zoneId: cleanActorZoneId,
                    estacionamientoId: null,
                    boxId: null,
                    estado: null,
                    llegadaZonaAt: now,
                    llegadaPorId: validEncargadoId,
                    ingresoBoxAt: null,
                    usuariosIds: [],
                    ultimoUsuarioId: validEncargadoId || validCoordId,
                    ultimoUsuarioOrigen: validEncargadoId ? 'taller' : validCoordId ? 'coordinacion' : null,
                    ultimaInteraccionAt: now,
                    updatedAt: now,
                })
                    .returning({ id: schema_js_1.ubicacion.id });
                createdProcesoId = proc.id;
                await this.upsertCircuitosIntervenciones(tx, {
                    circuitoId: row.id,
                    alcance: 'CONJUNTO',
                    zoneId: cleanActorZoneId,
                    encargadosIds: validEncargadoId ? [validEncargadoId] : [null],
                });
            }
            else if (cleanEstacionamientoId) {
                const now = new Date();
                const [park] = await tx
                    .insert(schema_js_1.ubicacion)
                    .values({
                    circuitoId: row.id,
                    alcance: 'CONJUNTO',
                    zoneId: null,
                    estacionamientoId: cleanEstacionamientoId,
                    boxId: null,
                    estado: null,
                    llegadaZonaAt: now,
                    llegadaPorId: validEncargadoId,
                    ingresoBoxAt: null,
                    salidaAt: null,
                    usuariosIds: [],
                    ultimoUsuarioId: validEncargadoId || validCoordId,
                    ultimoUsuarioOrigen: validEncargadoId ? 'taller' : validCoordId ? 'coordinacion' : null,
                    ultimaInteraccionAt: now,
                    updatedAt: now,
                })
                    .returning({
                    id: schema_js_1.ubicacion.id,
                    estacionamientoId: schema_js_1.ubicacion.estacionamientoId,
                    llegadaZonaAt: schema_js_1.ubicacion.llegadaZonaAt,
                });
                createdEstacionamiento = park;
            }
            return { created: row, llegadaProcesoId: createdProcesoId, estacionamientoRow: createdEstacionamiento };
        });
        this.invalidate();
        const snapshot = await this.hydrateBoard();
        const dto = snapshot.circuitos_abiertos.find((c) => c.circuito_id === created.id);
        const baseDto = dto || {
            circuito_id: created.id,
            parent_circuito_id: created.parentCircuitoId,
            tractor_id: created.tractorId,
            semi_id: created.semiId,
            tractor_n: created.tractorN,
            semi_n: created.semiN,
            ingreso_at: created.ingresoAt.toISOString(),
        };
        if (llegadaProcesoId && cleanActorZoneId) {
            return {
                ...baseDto,
                llegada_zona: {
                    proceso_id: llegadaProcesoId,
                    zone_id: cleanActorZoneId,
                    zone_name: index.zonesMap.get(cleanActorZoneId) || '',
                },
            };
        }
        if (estacionamientoRow && cleanEstacionamientoId) {
            return {
                ...baseDto,
                estacionamiento: {
                    proceso_id: estacionamientoRow.id,
                    estacionamiento_id: cleanEstacionamientoId,
                    estacionamiento_nombre: index.estacionamientosMap.get(cleanEstacionamientoId) || '',
                    llegada_at: estacionamientoRow.llegadaZonaAt.toISOString(),
                },
            };
        }
        return baseDto;
    }
    /**
     * Resolución C1 Hot RAM (0 DB I/O) para operación de campo QR del Encargado de Zona.
     * Compara dominioTractor contra base.tractores, deriva semi_id desde base.unidades
     * y proyecta el estado contextual del circuito dentro de la zona del encargado (`mi_zona`).
     */
    async resolveDominioTractorForQr(dominioRaw, actorZoneId, actorUserId) {
        const normalized = normalizeDominioKey(dominioRaw);
        if (!normalized) {
            return {
                found: false,
                dominio_normalizado: '',
                tractor_id: null,
                dominio_registrado: null,
                semi_id: null,
                semi_dominio: null,
                n_ute: null,
                tractor_n: null,
                semi_n: null,
                ya_en_circuito: false,
                semi_ya_en_circuito: false,
                circuito_abierto_id: null,
                ingreso_at: null,
                mi_zona: null,
            };
        }
        const [snapshot, { index }] = await Promise.all([
            this.getBoardSnapshot(),
            this.ensureRuntimeIndex(),
        ]);
        const tractorId = index.tractorIdByDominio.get(normalized) || null;
        if (!tractorId) {
            return {
                found: false,
                dominio_normalizado: normalized,
                tractor_id: null,
                dominio_registrado: null,
                semi_id: null,
                semi_dominio: null,
                n_ute: null,
                tractor_n: null,
                semi_n: null,
                ya_en_circuito: false,
                semi_ya_en_circuito: false,
                circuito_abierto_id: null,
                ingreso_at: null,
                mi_zona: null,
            };
        }
        const dominioRegistrado = index.tractoresMap.get(tractorId) || normalized;
        const unidad = index.unidadByTractor.get(tractorId) || null;
        const semiId = unidad?.semi_id ?? null;
        const semiDominio = semiId ? index.semisMap.get(semiId) || null : null;
        const nUte = unidad?.n_ute || null;
        const openByTractor = snapshot.circuitos_abiertos.find((c) => c.tractor_id === tractorId) || null;
        const openBySemi = semiId
            ? snapshot.circuitos_abiertos.find((c) => c.semi_id === semiId) || null
            : null;
        const openCircuito = openByTractor || openBySemi;
        let miZona = null;
        let entregaEntrante = null;
        const zonasDisponibles = actorZoneId
            ? snapshot.catalog.zones.filter((z) => z.id !== actorZoneId)
            : snapshot.catalog.zones;
        if (actorZoneId) {
            const zoneName = index.zonesMap.get(actorZoneId) || '';
            const circId = openByTractor?.circuito_id || null;
            const activeInOtherZone = circId
                ? snapshot.activos.find((a) => a.circuito_id === circId && a.zone_id !== actorZoneId && !a.salida_at) || null
                : null;
            const activeOtherZoneReadyForHandoff = Boolean(activeInOtherZone && this.isCardReadyForQrHandoff(activeInOtherZone));
            const blockingOtherZoneName = activeOtherZoneReadyForHandoff
                ? null
                : activeInOtherZone?.zone_name || null;
            if (circId) {
                const activeInMyZone = snapshot.activos.find((a) => a.circuito_id === circId && a.zone_id === actorZoneId && !a.salida_at) || null;
                const holdInMyZone = snapshot.holds.find((h) => h.circuito_id === circId && h.zone_id === actorZoneId) || null;
                const finishedInMyZone = snapshot.activos.find((a) => a.circuito_id === circId && a.zone_id === actorZoneId && Boolean(a.salida_at)) || null;
                const finishedInOtherZoneDelivered = !activeInOtherZone
                    ? snapshot.activos.find((a) => a.circuito_id === circId &&
                        a.zone_id !== actorZoneId &&
                        Boolean(a.salida_at) &&
                        Boolean(a.entregado_at)) || null
                    : null;
                if (finishedInOtherZoneDelivered && finishedInOtherZoneDelivered.entregado_at) {
                    entregaEntrante = {
                        desde_zone_id: finishedInOtherZoneDelivered.zone_id,
                        desde_zone_name: finishedInOtherZoneDelivered.zone_name,
                        entregado_at: finishedInOtherZoneDelivered.entregado_at,
                        entregado_por_nombre: finishedInOtherZoneDelivered.entregado_por_nombre ?? null,
                        destino_zone_id: finishedInOtherZoneDelivered.entregado_destino_zone_id ?? null,
                        destino_zone_name: finishedInOtherZoneDelivered.entregado_destino_zone_name ?? null,
                    };
                }
                if (activeInMyZone) {
                    const isLocalPending = !activeInMyZone.inicio_at && Boolean(activeInMyZone.vista_pendiente_taller);
                    miZona = {
                        zone_id: actorZoneId,
                        zone_name: zoneName,
                        estado_en_zona: activeInMyZone.inicio_at
                            ? 'TRABAJANDO'
                            : isLocalPending
                                ? 'PREASIGNADO'
                                : 'RESERVADO',
                        hold_id: isLocalPending ? activeInMyZone.proceso_id : null,
                        proceso_id: activeInMyZone.proceso_id,
                        box_id: activeInMyZone.box_id || null,
                        box_name: activeInMyZone.box_name || null,
                        estado_box: activeInMyZone.estado ?? null,
                        en_otra_zona: blockingOtherZoneName,
                        siguiente_destino: activeInMyZone.siguiente_destino ?? null,
                        asignaciones_zona: activeInMyZone.asignaciones_zona ?? [],
                    };
                }
                else if (finishedInMyZone) {
                    const timelinePreInMyZone = (snapshot.circuitos_timelines[circId] || []).find((s) => s.status === 'PREASIGNADO' && s.zone_id === actorZoneId) || null;
                    miZona = {
                        zone_id: actorZoneId,
                        zone_name: zoneName,
                        estado_en_zona: 'TERMINADO',
                        hold_id: null,
                        proceso_id: finishedInMyZone.proceso_id,
                        box_name: finishedInMyZone.box_name || null,
                        estado_box: finishedInMyZone.estado ?? null,
                        en_otra_zona: blockingOtherZoneName,
                        entregado_at: finishedInMyZone.entregado_at ?? null,
                        entregado_por_nombre: finishedInMyZone.entregado_por_nombre ?? null,
                        entregado_destino_zone_id: finishedInMyZone.entregado_destino_zone_id ?? null,
                        entregado_destino_zone_name: finishedInMyZone.entregado_destino_zone_name ?? null,
                        siguiente_destino: finishedInMyZone.siguiente_destino ?? null,
                        hold_pendiente_id: timelinePreInMyZone?.proceso_id ?? null,
                        asignaciones_zona: finishedInMyZone.asignaciones_zona ?? [],
                    };
                }
                else if (holdInMyZone) {
                    miZona = {
                        zone_id: actorZoneId,
                        zone_name: zoneName,
                        estado_en_zona: 'PREASIGNADO',
                        hold_id: holdInMyZone.hold_id,
                        proceso_id: null,
                        box_name: holdInMyZone.box_name || null,
                        estado_box: holdInMyZone.estado ?? null,
                        en_otra_zona: blockingOtherZoneName,
                        asignaciones_zona: holdInMyZone.asignaciones_zona ?? [],
                    };
                }
                else {
                    const remoteDoneInMyZone = (snapshot.circuitos_timelines[circId] || []).find((s) => s.status === 'TERMINADO_OTRA_ZONA' && s.zone_id === actorZoneId) || null;
                    if (remoteDoneInMyZone) {
                        miZona = {
                            zone_id: actorZoneId,
                            zone_name: zoneName,
                            estado_en_zona: 'TERMINADO_OTRA_ZONA',
                            hold_id: null,
                            proceso_id: remoteDoneInMyZone.proceso_id,
                            box_name: null,
                            estado_box: null,
                            en_otra_zona: blockingOtherZoneName,
                            termino_at: remoteDoneInMyZone.termino_at ?? null,
                            encargado_nombre: remoteDoneInMyZone.encargado_nombre ?? null,
                        };
                    }
                    else {
                        miZona = {
                            zone_id: actorZoneId,
                            zone_name: zoneName,
                            estado_en_zona: 'NINGUNO',
                            hold_id: null,
                            proceso_id: null,
                            box_name: null,
                            estado_box: null,
                            en_otra_zona: blockingOtherZoneName,
                        };
                    }
                }
            }
            else {
                miZona = {
                    zone_id: actorZoneId,
                    zone_name: zoneName,
                    estado_en_zona: 'NINGUNO',
                    hold_id: null,
                    proceso_id: null,
                    box_name: null,
                    estado_box: null,
                    en_otra_zona: null,
                };
            }
        }
        return {
            found: true,
            dominio_normalizado: normalized,
            tractor_id: tractorId,
            dominio_registrado: dominioRegistrado,
            semi_id: semiId,
            semi_dominio: semiDominio,
            n_ute: nUte,
            tractor_n: openCircuito?.tractor_n ?? null,
            semi_n: openCircuito?.semi_n ?? null,
            ya_en_circuito: Boolean(openByTractor),
            semi_ya_en_circuito: Boolean(openBySemi && openBySemi.circuito_id !== openByTractor?.circuito_id),
            circuito_abierto_id: openCircuito?.circuito_id ?? null,
            ingreso_at: openCircuito?.ingreso_at ?? null,
            mi_zona: miZona,
            entrega_entrante: entregaEntrante,
            zonas_disponibles: zonasDisponibles,
            estacionamientos_disponibles: snapshot.catalog.estacionamientos || [],
            estacionamiento_actual: openByTractor?.estacionamiento_id
                ? {
                    estacionamiento_id: openByTractor.estacionamiento_id,
                    estacionamiento_nombre: openByTractor.estacionamiento_nombre || '',
                    llegada_at: openByTractor.estacionado_at || openByTractor.ingreso_at,
                }
                : null,
        };
    }
    /**
     * Llegada / Reserva en Zona vía QR para Encargado de Zona:
     * - Exige circuito abierto en base.circuitos para el tractor.
     * - Bloquea 409 si la unidad sigue activa (salida_at IS NULL) en otra zona (debe pasar a TERMINADO primero).
     * - Si tiene preasignación en base.circuitos_intervenciones o vista_pendiente_taller en esta zona -> genera/promueve a RESERVADO.
     * - Si es alta directa en esta zona -> inserta fila en base.ubicacion y crea intervención abierta en base.circuitos_intervenciones.
     */
    async reservarEnZonaPorDominioQr(dominioRaw, actorZoneId, encargadoUserId) {
        const normalized = normalizeDominioKey(dominioRaw);
        if (!normalized) {
            throw new NotFoundError('Dominio de tractor vacío o inválido.');
        }
        const cleanZoneId = (actorZoneId || '').trim();
        const { index } = await this.ensureRuntimeIndex();
        if (!cleanZoneId || !index.zonesMap.has(cleanZoneId)) {
            throw new ForbiddenError('Tu usuario Encargado de Zona no tiene una zona válida asignada.');
        }
        const tractorId = index.tractorIdByDominio.get(normalized) || null;
        if (!tractorId) {
            throw new NotFoundError(`El dominio "${normalized}" no está registrado en el padrón de tractores (base.tractores).`);
        }
        const openCircs = await index_js_1.db
            .select({ id: schema_js_1.circuitos.id, desenganchado: schema_js_1.circuitos.desenganchado })
            .from(schema_js_1.circuitos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitos.tractorId, tractorId), (0, drizzle_orm_1.isNull)(schema_js_1.circuitos.egresoAt)))
            .limit(1);
        if (openCircs.length === 0) {
            throw new NotFoundError('La unidad aún no está ingresada en Base. Realizá primero el Ingreso a Base.');
        }
        const circuitoId = openCircs[0].id;
        const qrAlcance = openCircs[0].desenganchado ? 'TRACTOR' : 'CONJUNTO';
        const txResult = await this.runWriteTx(async (tx) => {
            await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.circuitos WHERE id = ${circuitoId}::uuid FOR UPDATE`);
            let autoClosedOriginZoneId = null;
            const otherActiveRes = await tx.execute((0, drizzle_orm_1.sql) `
              SELECT u.id, u.zone_id
              FROM base.ubicacion u
              WHERE u.circuito_id = ${circuitoId}::uuid
                AND u.alcance = ${normalizeProcesoAlcance(qrAlcance)}::text
                AND u.estacionamiento_id IS NULL
                AND u.zone_id IS NOT NULL
                AND u.salida_at IS NULL
                AND u.anulado_at IS NULL
                AND u.zone_id <> ${cleanZoneId}::uuid
              LIMIT 1
              FOR UPDATE OF u
            `);
            if (otherActiveRes.rows.length > 0) {
                const otherUbi = otherActiveRes.rows[0];
                const ivStatsRes = await tx.execute((0, drizzle_orm_1.sql) `
                  SELECT
                    COUNT(*) FILTER (WHERE encargado_id IS NOT NULL)::int AS assigned_count,
                    COUNT(*) FILTER (WHERE encargado_id IS NOT NULL AND termino_at IS NULL)::int AS open_count
                  FROM base.circuitos_intervenciones
                  WHERE circuito_id = ${circuitoId}::uuid
                    AND alcance = ${normalizeProcesoAlcance(qrAlcance)}::text
                    AND zone_id = ${otherUbi.zone_id}::uuid
                    AND anulado_at IS NULL
                `);
                const stats = ivStatsRes.rows[0] || {};
                if (Number(stats.assigned_count || 0) > 0 && Number(stats.open_count || 0) === 0) {
                    await tx.execute((0, drizzle_orm_1.sql) `
                      UPDATE base.ubicacion
                      SET salida_at = now(),
                          entregado_at = COALESCE(entregado_at, now()),
                          entregado_destino_zone_id = COALESCE(entregado_destino_zone_id, ${cleanZoneId}::uuid),
                          updated_at = now()
                      WHERE id = ${otherUbi.id}::uuid
                    `);
                    autoClosedOriginZoneId = String(otherUbi.zone_id);
                }
            }
            await this.assertUnidadDisponibleParaZona(tx, {
                circuitoId,
                alcance: qrAlcance,
                targetZoneId: cleanZoneId,
                index,
            });
            const activeSameZone = await tx
                .select({
                id: schema_js_1.ubicacion.id,
                ingresoBoxAt: schema_js_1.ubicacion.ingresoBoxAt,
                vistaPendienteTaller: schema_js_1.ubicacion.vistaPendienteTaller,
            })
                .from(schema_js_1.ubicacion)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.circuitoId, circuitoId), (0, drizzle_orm_1.eq)(schema_js_1.ubicacion.alcance, qrAlcance), (0, drizzle_orm_1.eq)(schema_js_1.ubicacion.zoneId, cleanZoneId), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.anuladoAt)))
                .limit(1);
            if (activeSameZone.length > 0) {
                if (!activeSameZone[0].ingresoBoxAt && activeSameZone[0].vistaPendienteTaller) {
                    const [unhidden] = await tx
                        .update(schema_js_1.ubicacion)
                        .set({
                        vistaPendienteTaller: false,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, activeSameZone[0].id))
                        .returning({ id: schema_js_1.ubicacion.id });
                    const coEncargadoMovedIds = await this.collectPendingCoEncargadosTx(tx, {
                        circuitoId,
                        alcance: qrAlcance,
                        zoneId: cleanZoneId,
                        excludeUserId: encargadoUserId || null,
                    });
                    return { mode: 'PROMOTED_HOLD', procesoId: unhidden.id, coEncargadoMovedIds, autoClosedOriginZoneId };
                }
                throw new ConflictError(activeSameZone[0].ingresoBoxAt
                    ? 'La unidad ya se encuentra trabajando en box dentro de esta zona.'
                    : 'La unidad ya se encuentra reservada (esperando box) en esta zona.');
            }
            const preInZoneRes = await tx.execute((0, drizzle_orm_1.sql) `
              SELECT id
              FROM base.circuitos_intervenciones
              WHERE circuito_id = ${circuitoId}::uuid
                AND alcance = ${qrAlcance}::text
                AND zone_id = ${cleanZoneId}::uuid
                AND termino_at IS NULL
                AND anulado_at IS NULL
              LIMIT 1
            `);
            const hadPreasignacion = preInZoneRes.rows.length > 0;
            await this.closeActiveEstacionamientoTx(tx, {
                circuitoId,
                alcance: qrAlcance,
                closedById: encargadoUserId || null,
                closedByOrigen: 'taller',
            });
            const now = new Date();
            const [inserted] = await tx
                .insert(schema_js_1.ubicacion)
                .values({
                circuitoId,
                alcance: qrAlcance,
                zoneId: cleanZoneId,
                boxId: null,
                estado: null,
                llegadaZonaAt: now,
                llegadaPorId: encargadoUserId || null,
                ingresoBoxAt: null,
                vistaPendienteTaller: false,
                usuariosIds: [],
                ultimoUsuarioId: encargadoUserId || null,
                ultimoUsuarioOrigen: encargadoUserId ? 'taller' : null,
                ultimaInteraccionAt: now,
                updatedAt: now,
            })
                .returning({ id: schema_js_1.ubicacion.id });
            if (!hadPreasignacion && encargadoUserId) {
                await this.upsertCircuitosIntervenciones(tx, {
                    circuitoId,
                    alcance: qrAlcance,
                    zoneId: cleanZoneId,
                    encargadosIds: [encargadoUserId],
                });
            }
            const coEncargadoMovedIds = hadPreasignacion
                ? await this.collectPendingCoEncargadosTx(tx, {
                    circuitoId,
                    alcance: qrAlcance,
                    zoneId: cleanZoneId,
                    excludeUserId: encargadoUserId || null,
                })
                : [];
            return {
                mode: hadPreasignacion ? 'PROMOTED_HOLD' : 'CREATED_RESERVADO',
                procesoId: inserted.id,
                coEncargadoMovedIds,
                autoClosedOriginZoneId,
            };
        });
        this.invalidate();
        const snap = await this.hydrateBoard();
        const coEncargadoMovedIds = Array.isArray(txResult.coEncargadoMovedIds)
            ? txResult.coEncargadoMovedIds
            : [];
        const movedNotificationContext = coEncargadoMovedIds.length > 0
            ? this.buildMovedNotificationContext(snap, {
                procesoId: txResult.procesoId,
                circuitoId,
                zoneId: cleanZoneId,
                boxId: null,
                boxName: '',
                estado: null,
                stage: 'LLEGADA',
            })
            : null;
        return {
            mode: txResult.mode,
            circuito_id: circuitoId,
            proceso_id: txResult.procesoId,
            alcance: qrAlcance,
            zone_id: cleanZoneId,
            zone_name: index.zonesMap.get(cleanZoneId) || '',
            ...(txResult.autoClosedOriginZoneId
                ? { autoClosedOriginZoneId: txResult.autoClosedOriginZoneId }
                : {}),
            ...(coEncargadoMovedIds.length > 0
                ? { coEncargadoMovedIds, movedNotificationContext }
                : {}),
        };
    }
    /**
     * Confirmación de entrega física de una unidad TERMINADA hacia la siguiente zona del circuito.
     */
    async confirmarEntregaProceso(procesoId, options) {
        const { index } = await this.ensureRuntimeIndex();
        const result = await this.runWriteTx(async (tx) => {
            const procRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, salida_at, anulado_at, entregado_at
            FROM base.ubicacion
            WHERE id = ${procesoId}::uuid
            FOR UPDATE`);
            if (procRes.rows.length === 0) {
                throw new NotFoundError('Ubicación no encontrada en base.ubicacion.');
            }
            const proc = procRes.rows[0];
            const procAlcance = normalizeProcesoAlcance(proc.alcance);
            if (proc.anulado_at) {
                throw new ConflictError('El proceso fue deshecho y no puede entregarse.');
            }
            if (!proc.salida_at) {
                throw new ConflictError('Solo se puede confirmar entrega de un proceso ya terminado.');
            }
            const circRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, egreso_at, desenganchado
            FROM base.circuitos
            WHERE id = ${proc.circuito_id}::uuid
            FOR UPDATE`);
            const circ = circRes.rows[0];
            if (!isCircuitoAbierto(circ)) {
                throw new ConflictError('El circuito está cerrado.');
            }
            let entregadoPorId = null;
            let entregadoPorNombre = null;
            if (options.origen === 'coordinacion') {
                const isCoord = await this.isCoordinacionUserAuthorized(options.actorUsuarioId);
                if (!isCoord) {
                    throw new ForbiddenError('Permiso denegado: sesión de Coordinación inválida.');
                }
                entregadoPorNombre = options.actorUsuarioId
                    ? index.usersMap.get(options.actorUsuarioId) || 'Coordinación'
                    : 'Coordinación';
            }
            else {
                const actorMeta = await this.resolveTallerActorMeta(options.actorUsuarioId, index);
                if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
                    throw new ForbiddenError('Permiso denegado: solo el Encargado de Zona o Coordinación pueden confirmar entrega.');
                }
                if (!actorMeta.zone_id || actorMeta.zone_id !== proc.zone_id) {
                    throw new ForbiddenError('Permiso denegado: solo el encargado de la zona saliente puede confirmar la entrega.');
                }
                entregadoPorId = actorMeta.id;
                entregadoPorNombre = index.usersMap.get(actorMeta.id) || null;
            }
            const activeOther = await tx
                .select({ id: schema_js_1.ubicacion.id, zoneId: schema_js_1.ubicacion.zoneId })
                .from(schema_js_1.ubicacion)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.circuitoId, proc.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.ubicacion.alcance, procAlcance), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.estacionamientoId), (0, drizzle_orm_1.isNotNull)(schema_js_1.ubicacion.zoneId), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.anuladoAt)))
                .limit(1);
            if (activeOther.length > 0) {
                const activeZoneName = index.zonesMap.get(activeOther[0].zoneId) || 'otra zona';
                throw new ConflictError(`La unidad ya fue recibida en ${activeZoneName} y no requiere confirmación de entrega.`);
            }
            let resolvedDestinoZoneId = options.destinoZoneId ? options.destinoZoneId.trim() : null;
            if (resolvedDestinoZoneId) {
                if (!index.zonesMap.has(resolvedDestinoZoneId)) {
                    throw new NotFoundError('La zona destino seleccionada no existe en base.zones.');
                }
                if (resolvedDestinoZoneId === proc.zone_id) {
                    throw new ConflictError('La zona destino debe ser distinta a la zona actual.');
                }
            }
            else {
                const nextPending = await tx
                    .select({ id: schema_js_1.circuitosIntervenciones.id, zoneId: schema_js_1.circuitosIntervenciones.zoneId })
                    .from(schema_js_1.circuitosIntervenciones)
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.circuitoId, proc.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.alcance, procAlcance), (0, drizzle_orm_1.ne)(schema_js_1.circuitosIntervenciones.zoneId, proc.zone_id), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.terminoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.anuladoAt)))
                    .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.circuitosIntervenciones.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.asignadoAt), (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.id))
                    .limit(1);
                if (nextPending.length === 0) {
                    throw new ConflictError('No hay una próxima zona preasignada en el timeline. Seleccioná la zona destino manualmente.');
                }
                resolvedDestinoZoneId = nextPending[0].zoneId;
            }
            const [updatedRow] = await tx
                .update(schema_js_1.ubicacion)
                .set({
                entregadoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.ubicacion.salidaAt})`,
                entregadoPorId,
                entregadoDestinoZoneId: resolvedDestinoZoneId,
                ultimoUsuarioId: entregadoPorId || options.actorUsuarioId || null,
                ultimoUsuarioOrigen: options.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, proc.id))
                .returning({
                id: schema_js_1.ubicacion.id,
                circuitoId: schema_js_1.ubicacion.circuitoId,
                zoneId: schema_js_1.ubicacion.zoneId,
                entregadoAt: schema_js_1.ubicacion.entregadoAt,
                entregadoDestinoZoneId: schema_js_1.ubicacion.entregadoDestinoZoneId,
            });
            const destinoZoneName = index.zonesMap.get(resolvedDestinoZoneId) || '';
            const zoneName = index.zonesMap.get(proc.zone_id) || '';
            return {
                proceso_id: updatedRow.id,
                circuito_id: updatedRow.circuitoId,
                zone_id: updatedRow.zoneId,
                zone_name: zoneName,
                destino_zone_id: resolvedDestinoZoneId,
                destino_zone_name: destinoZoneName,
                entregado_at: updatedRow.entregadoAt
                    ? updatedRow.entregadoAt.toISOString()
                    : new Date().toISOString(),
                entregado_por_nombre: entregadoPorNombre,
            };
        });
        this.invalidate(false);
        await this.hydrateBoard(false);
        return result;
    }
    /**
     * Confirmación de entrega vía QR por dominioTractor (Encargado de la zona saliente).
     */
    async confirmarEntregaPorDominioQr(dominioRaw, actorZoneId, encargadoUserId, destinoZoneId) {
        const normalized = normalizeDominioKey(dominioRaw);
        if (!normalized) {
            throw new NotFoundError('Dominio de tractor vacío o inválido.');
        }
        const cleanZoneId = (actorZoneId || '').trim();
        const { index } = await this.ensureRuntimeIndex();
        if (!cleanZoneId || !index.zonesMap.has(cleanZoneId)) {
            throw new ForbiddenError('Tu usuario Encargado de Zona no tiene una zona válida asignada.');
        }
        const tractorId = index.tractorIdByDominio.get(normalized) || null;
        if (!tractorId) {
            throw new NotFoundError(`El dominio "${normalized}" no está registrado en el padrón de tractores (base.tractores).`);
        }
        const openCircs = await index_js_1.db
            .select({ id: schema_js_1.circuitos.id, desenganchado: schema_js_1.circuitos.desenganchado })
            .from(schema_js_1.circuitos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitos.tractorId, tractorId), (0, drizzle_orm_1.isNull)(schema_js_1.circuitos.egresoAt)))
            .limit(1);
        if (openCircs.length === 0) {
            throw new NotFoundError('La unidad no posee un circuito abierto en Base.');
        }
        const circuitoId = openCircs[0].id;
        const qrAlcance = openCircs[0].desenganchado ? 'TRACTOR' : 'CONJUNTO';
        const finishedRows = await index_js_1.db
            .select({ id: schema_js_1.ubicacion.id })
            .from(schema_js_1.ubicacion)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.circuitoId, circuitoId), (0, drizzle_orm_1.eq)(schema_js_1.ubicacion.alcance, qrAlcance), (0, drizzle_orm_1.eq)(schema_js_1.ubicacion.zoneId, cleanZoneId), (0, drizzle_orm_1.isNotNull)(schema_js_1.ubicacion.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.anuladoAt)))
            .orderBy((0, drizzle_orm_1.desc)(schema_js_1.ubicacion.salidaAt))
            .limit(1);
        if (finishedRows.length === 0) {
            throw new NotFoundError(`La unidad no tiene un proceso terminado en ${index.zonesMap.get(cleanZoneId) || 'tu zona'} para confirmar entrega.`);
        }
        return this.confirmarEntregaProceso(finishedRows[0].id, {
            actorUsuarioId: encargadoUserId,
            origen: 'taller',
            destinoZoneId: destinoZoneId ?? null,
        });
    }
    /**
     * Alta de circuito desde QR (encargado_zona).
     * Valida dominioTractor en base.tractores, resuelve semi_id desde el índice base.unidades,
     * estampa alta_encargado_id y delega en altaCircuito ACID (bloqueo 409 si tractor o semi ya están abiertos).
     */
    async altaCircuitoPorDominioTractor(dominioRaw, encargadoUserId, options) {
        const normalized = normalizeDominioKey(dominioRaw);
        if (!normalized) {
            throw new NotFoundError('Dominio de tractor vacío o inválido.');
        }
        const { index } = await this.ensureRuntimeIndex();
        const tractorId = index.tractorIdByDominio.get(normalized) || null;
        if (!tractorId) {
            throw new NotFoundError(`El dominio "${normalized}" no está registrado en el padrón de tractores (base.tractores).`);
        }
        let semiId = index.unidadByTractor.get(tractorId)?.semi_id ?? null;
        if (!semiId) {
            const unitRow = await index_js_1.db
                .select({ semiId: schema_js_1.unidades.semiId })
                .from(schema_js_1.unidades)
                .where((0, drizzle_orm_1.eq)(schema_js_1.unidades.tractorId, tractorId))
                .limit(1);
            if (unitRow.length > 0 && unitRow[0].semiId) {
                semiId = unitRow[0].semiId;
            }
        }
        return this.altaCircuito({
            tractorId,
            semiId,
            tractorN: options?.tractorN ?? null,
            semiN: semiId ? options?.semiN ?? null : null,
            coordUserId: null,
            encargadoUserId: encargadoUserId ?? null,
            registrarLlegadaZona: Boolean(options?.registrarLlegadaZona),
            actorZoneId: options?.actorZoneId ?? null,
            estacionamientoId: options?.estacionamientoId ?? null,
        });
    }
    /**
     * Actualización ACID de tractor_n y/o semi_n en base.circuitos (exclusivo Coordinación).
     * Soporta primer input, modificación y limpieza (null) sobre circuitos abiertos.
     */
    async actualizarNumerosCircuito(circuitoId, input) {
        const hasTractorField = Object.prototype.hasOwnProperty.call(input, 'tractorN');
        const hasSemiField = Object.prototype.hasOwnProperty.call(input, 'semiN');
        if (!hasTractorField && !hasSemiField) {
            throw new ConflictError('Debe enviar al menos tractorN o semiN para actualizar.');
        }
        const nextTractorN = hasTractorField
            ? normalizeCircuitoNumero(input.tractorN, 'tractor_n')
            : undefined;
        const nextSemiN = hasSemiField
            ? normalizeCircuitoNumero(input.semiN, 'semi_n')
            : undefined;
        const updated = await this.runWriteTx(async (tx) => {
            const locked = await tx.execute((0, drizzle_orm_1.sql) `
        SELECT id, tractor_id, semi_id, tractor_n, semi_n, egreso_at
        FROM base.circuitos
        WHERE id = ${circuitoId}::uuid
        FOR UPDATE
      `);
            const row = locked.rows[0];
            if (!row) {
                throw new NotFoundError('Circuito no encontrado en base.circuitos.');
            }
            if (!isCircuitoAbierto(row)) {
                throw new ConflictError('No se pueden modificar tractor_n / semi_n en un circuito ya cerrado.');
            }
            const finalTractorN = nextTractorN !== undefined
                ? row.tractor_id
                    ? nextTractorN
                    : null
                : row.tractor_n;
            const finalSemiN = nextSemiN !== undefined
                ? row.semi_id
                    ? nextSemiN
                    : null
                : row.semi_n;
            const [saved] = await tx
                .update(schema_js_1.circuitos)
                .set({
                tractorN: finalTractorN,
                semiN: finalSemiN,
                updatedAt: new Date(),
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, circuitoId))
                .returning({
                id: schema_js_1.circuitos.id,
                tractorN: schema_js_1.circuitos.tractorN,
                semiN: schema_js_1.circuitos.semiN,
            });
            return saved;
        });
        this.invalidate();
        await this.hydrateBoard();
        return {
            circuito_id: updated.id,
            tractor_n: updated.tractorN,
            semi_n: updated.semiN,
        };
    }
    /**
     * Baja explícita de circuito en cualquier instancia (pasos abiertos quedan incompletos).
     */
    async bajaCircuito(circuitoId, coordUserId) {
        await this.ensureRuntimeIndex();
        const res = await this.runWriteTx(async (tx) => this.bajaCircuitoTx(tx, circuitoId, coordUserId));
        this.invalidate();
        await this.hydrateBoard();
        return res;
    }
    /**
     * Desenganche sin split: marca desenganchado=true, pausa pasos CONJUNTO y habilita pasos TRACTOR / SEMI.
     */
    async desengancharCircuito(circuitoId, coordUserId) {
        const { index } = await this.ensureRuntimeIndex();
        const validCoordId = coordUserId && index.coordUserIds.has(coordUserId) ? coordUserId : null;
        let res;
        try {
            res = await this.runWriteTx((tx) => tx.execute((0, drizzle_orm_1.sql) `SELECT circuito_id, desenganchado, desunion_at, pasos_conjunto_pausados
              FROM base.fn_desenganchar_circuito(${circuitoId}::uuid, ${validCoordId}::uuid);`));
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes('NOT_FOUND:')) {
                throw new NotFoundError(msg.replace(/^.*NOT_FOUND:\s*/i, ''));
            }
            if (msg.includes('CONFLICT:')) {
                throw new ConflictError(msg.replace(/^.*CONFLICT:\s*/i, ''));
            }
            throw err;
        }
        const row = res.rows[0];
        this.invalidate();
        await this.hydrateBoard();
        return {
            circuito_id: String(row.circuito_id),
            desenganchado: Boolean(row.desenganchado),
            desunion_at: row.desunion_at ? new Date(String(row.desunion_at)).toISOString() : null,
            pasos_conjunto_pausados: Number(row.pasos_conjunto_pausados || 0),
        };
    }
    /**
     * Re-enganche del mismo par (exige 0 pasos TRACTOR / SEMI abiertos y reactiva pasos CONJUNTO pausados).
     */
    async reengancharCircuito(circuitoId, coordUserId) {
        const { index } = await this.ensureRuntimeIndex();
        const validCoordId = coordUserId && index.coordUserIds.has(coordUserId) ? coordUserId : null;
        let res;
        try {
            res = await this.runWriteTx((tx) => tx.execute((0, drizzle_orm_1.sql) `SELECT circuito_id, desenganchado, reenganche_at, pasos_conjunto_reactivados
              FROM base.fn_reenganchar_circuito(${circuitoId}::uuid, ${validCoordId}::uuid);`));
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes('NOT_FOUND:')) {
                throw new NotFoundError(msg.replace(/^.*NOT_FOUND:\s*/i, ''));
            }
            if (msg.includes('CONFLICT:')) {
                throw new ConflictError(msg.replace(/^.*CONFLICT:\s*/i, ''));
            }
            throw err;
        }
        const row = res.rows[0];
        this.invalidate();
        await this.hydrateBoard();
        return {
            circuito_id: String(row.circuito_id),
            desenganchado: Boolean(row.desenganchado),
            reenganche_at: row.reenganche_at ? new Date(String(row.reenganche_at)).toISOString() : null,
            pasos_conjunto_reactivados: Number(row.pasos_conjunto_reactivados || 0),
        };
    }
    /**
     * Cierre directo a base.procesos_cold (por NUEVO_ENGANCHE o EGRESO inmediato).
     */
    async cerrarCircuitoDirectoCold(circuitoId, coordUserId, motivo = 'NUEVO_ENGANCHE') {
        const { index } = await this.ensureRuntimeIndex();
        const validCoordId = coordUserId && index.coordUserIds.has(coordUserId) ? coordUserId : null;
        const cleanMotivo = String(motivo || 'NUEVO_ENGANCHE').trim().toUpperCase() === 'EGRESO'
            ? 'EGRESO'
            : 'NUEVO_ENGANCHE';
        let res;
        try {
            res = await this.runWriteTx((tx) => tx.execute((0, drizzle_orm_1.sql) `SELECT circuito_id, egreso_at, archived_at, archived_rows
              FROM base.fn_cerrar_circuito_directo_cold(${circuitoId}::uuid, ${validCoordId}::uuid, ${cleanMotivo}::text);`));
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes('NOT_FOUND:')) {
                throw new NotFoundError(msg.replace(/^.*NOT_FOUND:\s*/i, ''));
            }
            if (msg.includes('CONFLICT:')) {
                throw new ConflictError(msg.replace(/^.*CONFLICT:\s*/i, ''));
            }
            throw err;
        }
        const row = res.rows[0];
        this.invalidate();
        await this.hydrateBoard();
        return {
            circuito_id: String(row.circuito_id),
            egreso_at: row.egreso_at ? new Date(String(row.egreso_at)).toISOString() : null,
            archived_at: row.archived_at ? new Date(String(row.archived_at)).toISOString() : null,
            archived_rows: Number(row.archived_rows || 0),
            cierre_motivo: cleanMotivo,
        };
    }
    /**
     * Salida explícita de la columna TERMINADOS en Base (/coordinacion):
     * Marca archived_at = now() en base.circuitos (egreso_at IS NOT NULL) sacándolo de Hot RAM C1
     * y desactivando el badge TERMINADO en EOR (Flota / Asignar Unidad) sin eliminar filas calientes
     * hasta que corra el archivador de Cold Storage (Fase 2).
     */
    async salidaCircuitoTerminado(circuitoId, coordUserId = null) {
        const res = await this.runWriteTx(async (tx) => {
            const locked = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, egreso_at, archived_at
              FROM base.circuitos
              WHERE id = ${circuitoId}::uuid
              FOR UPDATE`);
            if (locked.rows.length === 0) {
                throw new NotFoundError(`Circuito (${circuitoId}) no encontrado en base.circuitos.`);
            }
            const circ = locked.rows[0];
            if (!circ.egreso_at) {
                throw new ConflictError('El circuito aún está abierto; debe finalizarse antes de darle salida de TERMINADOS.');
            }
            if (circ.archived_at) {
                return {
                    circuito_id: String(circ.id),
                    egreso_at: new Date(String(circ.egreso_at)).toISOString(),
                    archived_at: new Date(String(circ.archived_at)).toISOString(),
                    already_retired: true,
                };
            }
            const validCoordId = coordUserId && this.runtimeIndex?.coordUserIds?.has(coordUserId) ? coordUserId : null;
            const [updated] = await tx
                .update(schema_js_1.circuitos)
                .set({
                archivedAt: (0, drizzle_orm_1.sql) `now()`,
                ...(validCoordId ? { bajaCoordId: (0, drizzle_orm_1.sql) `COALESCE(${schema_js_1.circuitos.bajaCoordId}, ${validCoordId}::uuid)` } : {}),
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, circuitoId))
                .returning({
                id: schema_js_1.circuitos.id,
                egresoAt: schema_js_1.circuitos.egresoAt,
                archivedAt: schema_js_1.circuitos.archivedAt,
            });
            return {
                circuito_id: String(updated.id),
                egreso_at: updated.egresoAt ? updated.egresoAt.toISOString() : new Date(String(circ.egreso_at)).toISOString(),
                archived_at: updated.archivedAt ? updated.archivedAt.toISOString() : new Date().toISOString(),
                already_retired: false,
            };
        });
        if (!res.already_retired) {
            this.invalidate();
            await this.hydrateBoard();
        }
        return res;
    }
    /**
     * Salida automática de TERMINADOS disparada al asignar una unidad a chofer en EOR:
     * Marca archived_at = now() sobre circuitos egresados vigentes (egreso_at IS NOT NULL AND archived_at IS NULL)
     * asociados al tractor_id o semi_id de la unidad asignada.
     */
    async salidaTerminadosPorActivos({ tractorId = null, semiId = null } = {}) {
        const cleanTractorId = typeof tractorId === 'string' && tractorId.trim() ? tractorId.trim() : null;
        const cleanSemiId = typeof semiId === 'string' && semiId.trim() ? semiId.trim() : null;
        if (!index_js_1.db || (!cleanTractorId && !cleanSemiId)) {
            return { retiredCount: 0, circuitoIds: [] };
        }
        const assetConds = [];
        if (cleanTractorId)
            assetConds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.tractorId, cleanTractorId));
        if (cleanSemiId)
            assetConds.push((0, drizzle_orm_1.eq)(schema_js_1.circuitos.semiId, cleanSemiId));
        const retiredRows = await this.runWriteTx(async (tx) => {
            return tx
                .update(schema_js_1.circuitos)
                .set({
                archivedAt: (0, drizzle_orm_1.sql) `now()`,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.isNotNull)(schema_js_1.circuitos.egresoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitos.archivedAt), assetConds.length === 1 ? assetConds[0] : (0, drizzle_orm_1.or)(...assetConds)))
                .returning({ id: schema_js_1.circuitos.id });
        });
        const circuitoIds = (retiredRows || []).map((r) => String(r.id));
        if (circuitoIds.length > 0) {
            this.invalidate();
            await this.hydrateBoard();
        }
        return {
            retiredCount: circuitoIds.length,
            circuitoIds,
        };
    }
    /**
     * Alias retrocompatible hacia desengancharCircuito (reemplaza el RPC legado fn_desunir_circuito).
     */
    async desunirCircuito(circuitoId, _mantenerEn = 'TRACTOR', coordUserId) {
        return this.desengancharCircuito(circuitoId, coordUserId);
    }
    /**
     * Registra llegada directa a un Box (llegada_zona_at = now(), box_id = p_box_id en base.ubicacion).
     * Bloquea 409 si la unidad sigue activa en otra zona.
     */
    async registrarLlegadaBox(input) {
        const { index } = await this.ensureRuntimeIndex();
        const res = await this.runWriteTx(async (tx) => {
            const { tractorId, semiId } = await this.resolvePhysicalAssets(tx, input);
            const boxRow = await tx
                .select({ id: schema_js_1.boxes.id, zoneId: schema_js_1.boxes.zoneId, boxName: schema_js_1.boxes.boxName })
                .from(schema_js_1.boxes)
                .where((0, drizzle_orm_1.eq)(schema_js_1.boxes.id, input.boxId))
                .limit(1);
            if (boxRow.length === 0) {
                throw new NotFoundError(`El box (${input.boxId}) no existe en base.boxes`);
            }
            const circ = await this.findOrCreateOpenCircuito(tx, {
                circuitoId: input.circuitoId,
                tractorId,
                semiId,
                coordUserId: input.origen === 'coordinacion' ? input.actorUsuarioId : null,
            });
            const rowAlcance = resolveEffectiveAlcance(circ, input.alcance, { tractorId, semiId });
            await this.assertUnidadDisponibleParaZona(tx, {
                circuitoId: circ.id,
                alcance: rowAlcance,
                targetZoneId: boxRow[0].zoneId,
                index,
            });
            await this.assertSinProcesoActivoColision(tx, {
                excludeProcesoId: '00000000-0000-0000-0000-000000000000',
                circuitoId: circ.id,
                alcance: rowAlcance,
            });
            await this.closeActiveEstacionamientoTx(tx, {
                circuitoId: circ.id,
                alcance: rowAlcance,
                closedById: input.actorUsuarioId || null,
                closedByOrigen: input.origen === 'coordinacion' ? 'coordinacion' : 'taller',
            });
            const now = new Date();
            const [created] = await tx
                .insert(schema_js_1.ubicacion)
                .values({
                circuitoId: circ.id,
                alcance: rowAlcance,
                zoneId: boxRow[0].zoneId,
                boxId: input.boxId,
                llegadaZonaAt: now,
                usuariosIds: input.usuariosIds || [],
            })
                .returning();
            if (input.notaTexto && input.notaTexto.trim()) {
                const resolvedTallerUserId = input.origen === 'taller'
                    ? input.notaUsuarioId || input.actorUsuarioId || null
                    : input.notaUsuarioId || null;
                const isCoord = input.origen === 'coordinacion' || !resolvedTallerUserId;
                await tx.insert(schema_js_1.procesosNotas).values({
                    circuitoId: circ.id,
                    procesoId: created.id,
                    alcance: rowAlcance,
                    usuarioId: isCoord ? null : resolvedTallerUserId,
                    location: isCoord ? 'Coordinación' : boxRow[0].boxName,
                    texto: input.notaTexto.trim(),
                });
            }
            const virtualUnit = this.resolveVirtualUnit(index, circ.tractorId, circ.semiId);
            return {
                ...created,
                proceso_id: created.id,
                unidad_id: virtualUnit.unidad_id,
                tractor_id: circ.tractorId,
                semi_id: circ.semiId,
                box_id: created.boxId,
                llegada_at: created.llegadaZonaAt.toISOString(),
                inicio_at: created.ingresoBoxAt ? created.ingresoBoxAt.toISOString() : null,
                salida_at: created.salidaAt ? created.salidaAt.toISOString() : null,
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return res;
    }
    /**
     * Actualiza estado en base.ubicacion o acciones sobre preasignaciones en base.circuitos_intervenciones.
     */
    async actualizarProceso(procesoId, patch) {
        const { index } = await this.ensureRuntimeIndex();
        const updated = await this.runWriteTx(async (tx) => {
            const lockedRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT
              id, circuito_id, alcance, zone_id, box_id, estado,
              llegada_zona_at, llegada_por_id, ingreso_box_at, salida_at, vista_pendiente_taller, anulado_at,
              usuarios_ids
            FROM base.ubicacion
            WHERE id = ${procesoId}::uuid
            FOR UPDATE`);
            if (lockedRes.rows.length === 0) {
                // Fallback: la card puede provenir de base.circuitos_intervenciones (hold_id de PREASIGNADO en Coordinación o 1·PENDIENTE en Taller)
                const ivRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, encargado_id, termino_at, anulado_at, asignado_at
                  FROM base.circuitos_intervenciones
                  WHERE id = ${procesoId}::uuid
                  FOR UPDATE`);
                if (ivRes.rows.length === 0) {
                    throw new NotFoundError('Ubicación o intervención no encontrada.');
                }
                const iv = ivRes.rows[0];
                const ivAlcance = normalizeProcesoAlcance(iv.alcance);
                if (patch.action === 'ARCHIVAR') {
                    const bajaRes = await this.bajaCircuitoTx(tx, iv.circuito_id, patch.origen === 'coordinacion' ? patch.actorUsuarioId : null);
                    return { archivedToCold: iv, ...bajaRes };
                }
                if (patch.action === 'DESHACER') {
                    if (patch.origen === 'coordinacion') {
                        const isCoordOk = await this.isCoordinacionUserAuthorized(patch.actorUsuarioId);
                        if (!isCoordOk) {
                            throw new ForbiddenError('Permiso denegado: solo Coordinación o encargados de zona pueden deshacer una card.');
                        }
                    }
                    else if (patch.origen === 'taller') {
                        const actorMeta = await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx);
                        if (!actorMeta || actorMeta.rol !== 'encargado_zona' || actorMeta.zone_id !== iv.zone_id) {
                            throw new ForbiddenError('Permiso denegado: solo el encargado de esta zona puede deshacer esta preasignación.');
                        }
                    }
                    else {
                        throw new ForbiddenError('Permiso denegado.');
                    }
                    await tx
                        .update(schema_js_1.circuitosIntervenciones)
                        .set({
                        anuladoAt: (0, drizzle_orm_1.sql) `now()`,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.circuitoId, iv.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.alcance, ivAlcance), (0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.zoneId, iv.zone_id), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.terminoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.anuladoAt)));
                    return {
                        undoneProceso: iv,
                        proceso_id: iv.id,
                        circuito_id: iv.circuito_id,
                        anulado_at: new Date().toISOString(),
                        anulado_origen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                        cerrado_por_coordinacion: patch.origen === 'coordinacion',
                        had_physical_presence: false,
                        zone_id: iv.zone_id,
                        zone_name: index.zonesMap.get(iv.zone_id) || '',
                        box_name: null,
                    };
                }
                if (patch.action === 'MOVER_A_PENDIENTE_TALLER' || patch.action === 'REVERTIR_A_HOLD') {
                    return { revertedToHold: iv, hold_id: iv.id, proceso_id: iv.id };
                }
                if (patch.action === 'REINTEGRAR_A_PREASIGNADO') {
                    let targetZoneId = patch.zoneId || null;
                    if (!targetZoneId && patch.boxId) {
                        targetZoneId = index.boxesMap.get(patch.boxId)?.zone_id || null;
                    }
                    if (!targetZoneId)
                        targetZoneId = iv.zone_id;
                    const encargadosIds = await this.resolveIntervencionesEncargados(patch.encargadosIds, patch.encargadoId, targetZoneId, index, tx);
                    const primaryIv = await this.upsertCircuitosIntervenciones(tx, {
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        zoneId: targetZoneId,
                        encargadosIds,
                    });
                    return {
                        movedToHold: primaryIv,
                        hold_id: primaryIv?.id || iv.id,
                        proceso_id: primaryIv?.id || iv.id,
                        zone_id: targetZoneId,
                        archived_from_finalizado: false,
                    };
                }
                if (patch.action === 'FINALIZAR') {
                    const actorMeta = patch.origen === 'taller'
                        ? await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx)
                        : null;
                    if (patch.origen === 'taller' && (!actorMeta || actorMeta.zone_id !== iv.zone_id)) {
                        throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de esta zona pueden pasar la unidad a Terminado.');
                    }
                    await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.circuitos WHERE id = ${iv.circuito_id}::uuid FOR UPDATE`);
                    await this.assertUnidadDisponibleParaZona(tx, {
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        targetZoneId: iv.zone_id,
                        index,
                    });
                    await this.closeActiveEstacionamientoTx(tx, {
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        closedById: actorMeta?.id || patch.actorUsuarioId || null,
                        closedByOrigen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                    });
                    const nowTs = new Date();
                    const [finRow] = await tx
                        .insert(schema_js_1.ubicacion)
                        .values({
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        zoneId: iv.zone_id,
                        boxId: null,
                        estado: null,
                        llegadaZonaAt: nowTs,
                        ingresoBoxAt: null,
                        salidaAt: nowTs,
                        vistaPendienteTaller: false,
                        usuariosIds: [],
                        updatedAt: nowTs,
                    })
                        .returning();
                    const finInterv = await this.consolidateFinalizarIntervencionesTx(tx, {
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        zoneId: iv.zone_id,
                        actorMeta,
                        completarMiTarea: Boolean(patch.completarMiTarea),
                    });
                    const estacionamiento = patch.estacionamientoId
                        ? await this.insertEstacionamientoUbicacionTx(tx, index, {
                            circuitoId: iv.circuito_id,
                            alcance: ivAlcance,
                            estacionamientoId: patch.estacionamientoId,
                            actorTallerId: actorMeta?.id || null,
                            actorId: patch.actorUsuarioId || null,
                            actorOrigen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                            minArrivalAt: (finRow.salidaAt || nowTs).toISOString(),
                        })
                        : null;
                    return {
                        ...finRow,
                        proceso_id: finRow.id,
                        circuito_id: iv.circuito_id,
                        zone_id: iv.zone_id,
                        box_name: '',
                        estado: null,
                        encargado_id: null,
                        encargado_nombre: null,
                        encargado_at: null,
                        llegada_at: finRow.llegadaZonaAt.toISOString(),
                        inicio_at: null,
                        salida_at: finRow.salidaAt ? finRow.salidaAt.toISOString() : nowTs.toISOString(),
                        ultima_tarea: null,
                        pending_hold: null,
                        ...(estacionamiento ? { estacionamiento } : {}),
                        mi_tarea_completada: Boolean(finInterv.completedOwnIntervencionId),
                        completedOwnIntervencionId: finInterv.completedOwnIntervencionId,
                        notifyEncargadoIds: finInterv.notifyEncargadoIds,
                        pendingTasksByEncargado: finInterv.pendingTasksByEncargado,
                        _finActorNombre: actorMeta?.nombre_usuario || null,
                    };
                }
                throw new NotFoundError('Ubicación no encontrada en base.ubicacion.');
            }
            const current = lockedRes.rows[0];
            const currentAlcance = normalizeProcesoAlcance(current.alcance);
            const circRows = await tx
                .select({
                id: schema_js_1.circuitos.id,
                tractorId: schema_js_1.circuitos.tractorId,
                semiId: schema_js_1.circuitos.semiId,
                desenganchado: schema_js_1.circuitos.desenganchado,
                desunionAt: schema_js_1.circuitos.desunionAt,
                egresoAt: schema_js_1.circuitos.egresoAt,
            })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, current.circuito_id))
                .limit(1);
            const currentCirc = circRows[0];
            // 1. EGRESO PLANTA / BAJA (ARCHIVAR)
            if (patch.action === 'ARCHIVAR') {
                const bajaRes = await this.bajaCircuitoTx(tx, current.circuito_id, patch.origen === 'coordinacion' ? patch.actorUsuarioId : null);
                return {
                    archivedToCold: current,
                    ...bajaRes,
                };
            }
            // 1b. DESHACER CARD (top-right X)
            if (patch.action === 'DESHACER') {
                if (patch.origen === 'coordinacion') {
                    const isCoordOk = await this.isCoordinacionUserAuthorized(patch.actorUsuarioId);
                    if (!isCoordOk) {
                        throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de Coordinación o encargados de zona pueden deshacer una card.');
                    }
                }
                else if (patch.origen === 'taller') {
                    const actorMeta = await this.resolveTallerActorMeta(patch.actorUsuarioId, index);
                    if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
                        throw new ForbiddenError('Permiso denegado: solo usuarios de Coordinación o encargados de zona pueden deshacer una card.');
                    }
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede deshacer cards dentro de su zona asignada.');
                    }
                }
                else {
                    throw new ForbiddenError('Permiso denegado: solo usuarios de Coordinación o encargados de zona pueden deshacer una card.');
                }
                if (current.anulado_at) {
                    throw new ConflictError('Esta card ya fue deshecha.');
                }
                if (current.salida_at) {
                    throw new ConflictError('No se puede deshacer una card ya finalizada.');
                }
                const anuladoOrigen = patch.origen === 'coordinacion' ? 'coordinacion' : 'taller';
                const boxInfo = current.box_id ? index.boxesMap.get(current.box_id) : null;
                const zoneName = boxInfo?.zone_name || index.zonesMap.get(current.zone_id) || '';
                const [undone] = await tx
                    .update(schema_js_1.ubicacion)
                    .set({
                    anuladoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.ubicacion.ingresoBoxAt}, ${schema_js_1.ubicacion.llegadaZonaAt}))`,
                    anuladoOrigen,
                    anuladoPorId: patch.actorUsuarioId || null,
                    vistaPendienteTaller: false,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id))
                    .returning();
                // Anular únicamente las intervenciones aún pendientes (termino_at IS NULL) de esa zona; preserva terminadas
                await tx
                    .update(schema_js_1.circuitosIntervenciones)
                    .set({
                    anuladoAt: (0, drizzle_orm_1.sql) `now()`,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.circuitoId, current.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.alcance, currentAlcance), (0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.zoneId, current.zone_id), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.terminoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.anuladoAt)));
                return {
                    undoneProceso: undone,
                    proceso_id: undone.id,
                    circuito_id: undone.circuitoId,
                    anulado_at: undone.anuladoAt ? undone.anuladoAt.toISOString() : new Date().toISOString(),
                    anulado_origen: undone.anuladoOrigen ?? anuladoOrigen,
                    cerrado_por_coordinacion: anuladoOrigen === 'coordinacion',
                    had_physical_presence: true,
                    zone_id: undone.zoneId,
                    zone_name: zoneName,
                    box_name: boxInfo?.box_name || null,
                };
            }
            if (current.anulado_at) {
                throw new ConflictError('El proceso fue deshecho y no puede modificarse.');
            }
            // 2. MOVER A PENDIENTE (Taller / QR: vista_pendiente_taller o toma desde pool global TERMINADO) o REVERTIR_A_HOLD (Coordinación)
            if (patch.action === 'MOVER_A_PENDIENTE_TALLER' || patch.action === 'REVERTIR_A_HOLD') {
                if (!isCircuitoAbierto(currentCirc)) {
                    throw new ConflictError('No se puede mover una card de un circuito cerrado.');
                }
                if (patch.origen === 'taller' || patch.action === 'MOVER_A_PENDIENTE_TALLER') {
                    let targetZoneId = current.zone_id;
                    let actorMeta = null;
                    if (patch.origen === 'taller') {
                        actorMeta = await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx);
                        if (!actorMeta || !actorMeta.zone_id) {
                            throw new ForbiddenError('Permiso denegado: tu usuario no tiene una zona válida asignada.');
                        }
                        if (actorMeta.rol !== 'encargado_zona') {
                            throw new ForbiddenError('Permiso denegado: solo el Encargado de Zona (j2) puede mover la card libremente a Pendiente.');
                        }
                        if (!current.salida_at && actorMeta.zone_id !== current.zone_id) {
                            throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de esta zona pueden mover la card a Pendiente.');
                        }
                        targetZoneId = current.salida_at ? actorMeta.zone_id : current.zone_id;
                    }
                    // Caso B: Estaba en RESERVADO en misma zona -> flip vista_pendiente_taller = true (0 alteración de tz)
                    if (!current.ingreso_box_at && !current.salida_at) {
                        const [flipped] = await tx
                            .update(schema_js_1.ubicacion)
                            .set({
                            vistaPendienteTaller: true,
                            updatedAt: (0, drizzle_orm_1.sql) `now()`,
                        })
                            .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id))
                            .returning();
                        return { revertedToHold: flipped, hold_id: flipped.id, proceso_id: flipped.id, vista_pendiente_taller: true };
                    }
                    // Caso C: Estaba en Box -> cierra salida del Box y abre fila en espera con vista_pendiente_taller = true preservando llegada_zona_at
                    if (current.ingreso_box_at && !current.salida_at) {
                        const [closedRow] = await tx
                            .update(schema_js_1.ubicacion)
                            .set({
                            salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.ubicacion.ingresoBoxAt}, ${schema_js_1.ubicacion.llegadaZonaAt}))`,
                            vistaPendienteTaller: false,
                            updatedAt: (0, drizzle_orm_1.sql) `now()`,
                        })
                            .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id))
                            .returning({ salidaAt: schema_js_1.ubicacion.salidaAt });
                        const originalArrival = this.toDateOrNull(current.llegada_zona_at) || new Date();
                        const newRowTs = new Date(Math.max(Date.now(), closedRow?.salidaAt ? closedRow.salidaAt.getTime() : 0));
                        const [newRow] = await tx
                            .insert(schema_js_1.ubicacion)
                            .values({
                            circuitoId: current.circuito_id,
                            alcance: currentAlcance,
                            zoneId: current.zone_id,
                            boxId: null,
                            estado: null,
                            llegadaZonaAt: originalArrival,
                            llegadaPorId: current.llegada_por_id || actorMeta?.id || null,
                            ingresoBoxAt: null,
                            salidaAt: null,
                            vistaPendienteTaller: true,
                            usuariosIds: [],
                            ultimoUsuarioId: actorMeta?.id || patch.actorUsuarioId || null,
                            ultimoUsuarioOrigen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                            ultimaInteraccionAt: newRowTs,
                            updatedAt: newRowTs,
                        })
                            .returning();
                        return {
                            revertedToHold: newRow,
                            hold_id: newRow.id,
                            proceso_id: newRow.id,
                            closed_proceso_id: current.id,
                            vista_pendiente_taller: true,
                        };
                    }
                    // Caso D: Estaba en TERMINADO -> toma la unidad hacia targetZoneId (propia o reabierta) sin borrar salida_at previo
                    await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.circuitos WHERE id = ${current.circuito_id}::uuid FOR UPDATE`);
                    await this.assertSinProcesoActivoColision(tx, {
                        excludeProcesoId: '00000000-0000-0000-0000-000000000000',
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                    });
                    await this.closeActiveEstacionamientoTx(tx, {
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                        closedById: actorMeta?.id || patch.actorUsuarioId || null,
                        closedByOrigen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                    });
                    const nowTs = new Date();
                    const [newRow] = await tx
                        .insert(schema_js_1.ubicacion)
                        .values({
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                        zoneId: targetZoneId,
                        boxId: null,
                        estado: null,
                        llegadaZonaAt: nowTs,
                        llegadaPorId: actorMeta?.id || null,
                        ingresoBoxAt: null,
                        salidaAt: null,
                        vistaPendienteTaller: true,
                        usuariosIds: [],
                        ultimoUsuarioId: actorMeta?.id || patch.actorUsuarioId || null,
                        ultimoUsuarioOrigen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                        ultimaInteraccionAt: nowTs,
                        updatedAt: nowTs,
                    })
                        .returning();
                    const existingIv = await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.circuitos_intervenciones
                        WHERE circuito_id = ${current.circuito_id}::uuid
                          AND alcance = ${currentAlcance}::text
                          AND zone_id = ${targetZoneId}::uuid
                          AND termino_at IS NULL
                          AND anulado_at IS NULL
                        LIMIT 1`);
                    if (existingIv.rows.length === 0) {
                        const encIds = actorMeta?.id
                            ? [actorMeta.id]
                            : await this.resolveIntervencionesEncargados(undefined, undefined, targetZoneId, index, tx);
                        await this.upsertCircuitosIntervenciones(tx, {
                            circuitoId: current.circuito_id,
                            alcance: currentAlcance,
                            zoneId: targetZoneId,
                            encargadosIds: encIds,
                        });
                    }
                    return { revertedToHold: newRow, hold_id: newRow.id, proceso_id: newRow.id, vista_pendiente_taller: true };
                }
                // Coordinación: REVERTIR_A_HOLD sobre ubicación activa -> anula ubicación y asegura intervención en circuitos_intervenciones
                if (current.salida_at) {
                    throw new ConflictError('No se puede revertir a pendiente un proceso ya finalizado.');
                }
                const targetZoneId = patch.zoneId || current.zone_id;
                await tx
                    .update(schema_js_1.ubicacion)
                    .set({
                    anuladoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.ubicacion.ingresoBoxAt}, ${schema_js_1.ubicacion.llegadaZonaAt}))`,
                    anuladoOrigen: 'coordinacion',
                    anuladoPorId: patch.actorUsuarioId || null,
                    vistaPendienteTaller: false,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id));
                const encIds = await this.resolveIntervencionesEncargados(patch.encargadosIds, patch.encargadoId, targetZoneId, index, tx);
                const holdIv = await this.upsertCircuitosIntervenciones(tx, {
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: targetZoneId,
                    encargadosIds: encIds,
                });
                return { revertedToHold: holdIv, hold_id: holdIv?.id || current.id };
            }
            // 2b. SALIDA DE BOX -> RESERVADO (cierra Box actual preservando entrada/salida tz y abre RESERVADO con llegada_zona_at original)
            if (patch.action === 'VOLVER_A_RESERVADO') {
                if (current.salida_at) {
                    throw new ConflictError('No se puede devolver a Reservado un proceso ya finalizado.');
                }
                if (!isCircuitoAbierto(currentCirc)) {
                    throw new ConflictError('No se puede mover una card de un circuito cerrado.');
                }
                if (patch.origen === 'taller') {
                    const actorMeta = await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx);
                    if (!actorMeta || !actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de esta zona pueden devolver la unidad a Reservado.');
                    }
                }
                if (!current.ingreso_box_at && current.llegada_zona_at) {
                    const [unhidden] = await tx
                        .update(schema_js_1.ubicacion)
                        .set({
                        vistaPendienteTaller: false,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id))
                        .returning();
                    const vu = this.resolveVirtualUnit(index, currentCirc?.tractorId ?? null, currentCirc?.semiId ?? null);
                    return {
                        ...unhidden,
                        proceso_id: unhidden.id,
                        unidad_id: vu.unidad_id,
                        tractor_id: currentCirc?.tractorId ?? null,
                        semi_id: currentCirc?.semiId ?? null,
                        box_id: null,
                        box_name: '',
                        estado: null,
                        encargado_id: null,
                        encargado_nombre: null,
                        encargado_at: null,
                        encargado_confirmado_at: null,
                        llegada_at: unhidden.llegadaZonaAt.toISOString(),
                        inicio_at: null,
                        salida_at: null,
                        ultima_tarea: null,
                        pending_hold: null,
                    };
                }
                if (!current.ingreso_box_at) {
                    throw new ConflictError('La unidad no se encuentra dentro del contenedor zona.');
                }
                const [closedRow] = await tx
                    .update(schema_js_1.ubicacion)
                    .set({
                    salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.ubicacion.ingresoBoxAt}, ${schema_js_1.ubicacion.llegadaZonaAt}))`,
                    vistaPendienteTaller: false,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id))
                    .returning({ salidaAt: schema_js_1.ubicacion.salidaAt });
                const originalArrival = this.toDateOrNull(current.llegada_zona_at) || new Date();
                const newRowTs = new Date(Math.max(Date.now(), closedRow?.salidaAt ? closedRow.salidaAt.getTime() : 0));
                const [newRow] = await tx
                    .insert(schema_js_1.ubicacion)
                    .values({
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: current.zone_id,
                    boxId: null,
                    estado: null,
                    llegadaZonaAt: originalArrival,
                    ingresoBoxAt: null,
                    salidaAt: null,
                    vistaPendienteTaller: false,
                    usuariosIds: [],
                    updatedAt: newRowTs,
                })
                    .returning();
                const vu = this.resolveVirtualUnit(index, currentCirc?.tractorId ?? null, currentCirc?.semiId ?? null);
                return {
                    ...newRow,
                    proceso_id: newRow.id,
                    closed_proceso_id: current.id,
                    reopened_in_reservado: true,
                    unidad_id: vu.unidad_id,
                    tractor_id: currentCirc?.tractorId ?? null,
                    semi_id: currentCirc?.semiId ?? null,
                    box_id: null,
                    box_name: '',
                    estado: null,
                    encargado_id: null,
                    encargado_nombre: null,
                    encargado_at: null,
                    encargado_confirmado_at: null,
                    llegada_at: newRow.llegadaZonaAt.toISOString(),
                    inicio_at: null,
                    salida_at: null,
                    ultima_tarea: null,
                    pending_hold: null,
                };
            }
            // 3. DESPRENDER PREASIGNADO EN NUEVA ZONA (solo base.circuitos_intervenciones, 0 filas en base.ubicacion)
            if (patch.action === 'REINTEGRAR_A_PREASIGNADO') {
                if (currentCirc?.egresoAt) {
                    await this.assertSinCircuitoAbiertoColision(tx, {
                        excludeCircuitoId: current.circuito_id,
                        tractorId: currentCirc.tractorId,
                        semiId: currentCirc.semiId,
                    });
                    await tx
                        .update(schema_js_1.circuitos)
                        .set({
                        egresoAt: null,
                        cierreMotivo: null,
                        bajaCoordId: null,
                        archivedAt: null,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, current.circuito_id));
                }
                let targetZoneId = patch.zoneId || null;
                if (!targetZoneId && patch.boxId) {
                    targetZoneId = index.boxesMap.get(patch.boxId)?.zone_id || null;
                }
                if (!targetZoneId)
                    targetZoneId = current.zone_id;
                const encargadosIds = await this.resolveIntervencionesEncargados(patch.encargadosIds, patch.encargadoId, targetZoneId, index, tx);
                const primaryIv = await this.upsertCircuitosIntervenciones(tx, {
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: targetZoneId,
                    encargadosIds,
                });
                return {
                    movedToHold: primaryIv,
                    hold_id: primaryIv?.id || current.id,
                    proceso_id: primaryIv?.id || current.id,
                    zone_id: targetZoneId,
                    archived_from_finalizado: Boolean(current.salida_at),
                };
            }
            // 4. Transiciones estándar y movimientos de Box (cierra Box A -> abre Box B preservando entrada/salida tz)
            const updates = {
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            };
            const actorMetaForTaller = patch.origen === 'taller'
                ? await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx)
                : null;
            if (patch.origen === 'taller') {
                const actorMeta = actorMetaForTaller;
                if (patch.zoneId !== undefined && patch.zoneId !== current.zone_id) {
                    throw new ForbiddenError('Permiso denegado: usuarios de taller no pueden reasignar zone_id entre zonas.');
                }
                const currentUsers = Array.isArray(current.usuarios_ids) ? current.usuarios_ids : [];
                const currentUsersSet = new Set(currentUsers);
                const patchUsersArr = patch.usuariosIds ?? [];
                const selfId = actorMeta?.id || patch.actorUsuarioId || null;
                const isSameUsersList = patch.usuariosIds !== undefined &&
                    new Set(patchUsersArr).size === currentUsersSet.size &&
                    patchUsersArr.every((uid) => currentUsersSet.has(uid));
                const isSelfStartAdd = patch.action === 'INICIAR' &&
                    currentUsers.every((uid) => patchUsersArr.includes(uid)) &&
                    patchUsersArr.every((uid) => currentUsersSet.has(uid) || (selfId !== null && uid === selfId));
                const isEditingUsuarios = patch.usuariosIds !== undefined && !isSameUsersList && !isSelfStartAdd;
                // J2 (encargado_zona) y J3 (operario) operan cualquier box perteneciente a su zone_id sin asignación fija de operarios
                const isTallerBoxStartOrReopen = Boolean(actorMeta &&
                    actorMeta.zone_id &&
                    actorMeta.zone_id === current.zone_id &&
                    (patch.action === 'INICIAR' || patch.action === 'REABRIR'));
                if (actorMeta?.rol === 'operario' && (patch.action === 'INICIAR' || patch.action === 'REABRIR')) {
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo podés operar procesos dentro de tu zona asignada.');
                    }
                    if (patch.boxId) {
                        const targetBoxInfo = index.boxesMap.get(patch.boxId);
                        if (!targetBoxInfo || targetBoxInfo.zone_id !== actorMeta.zone_id) {
                            throw new ForbiddenError('Permiso denegado: el box destino no pertenece a tu zona.');
                        }
                    }
                }
                const isEditingBox = patch.boxId !== undefined &&
                    patch.boxId !== current.box_id &&
                    !isTallerBoxStartOrReopen;
                // Cambio de Box físico (Box A -> Box B) para CUALQUIER rol de taller (encargado_zona u operario):
                // siempre cierra salida_at del Box A e inserta fila en Box B preservando entrada/salida tz de cada Box.
                const isBoxToBoxTransfer = !patch.action &&
                    Boolean(current.ingreso_box_at) &&
                    !current.salida_at &&
                    patch.boxId !== undefined &&
                    patch.boxId !== current.box_id;
                if (isBoxToBoxTransfer) {
                    if (!actorMeta || !actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo podés mover cards dentro de tu zona asignada.');
                    }
                    if (isEditingUsuarios && actorMeta.rol !== 'encargado_zona') {
                        throw new ForbiddenError('Permiso denegado: solo el rol encargado_zona puede editar usuarios_ids.');
                    }
                    const targetBoxInfo = index.boxesMap.get(patch.boxId);
                    if (!targetBoxInfo || targetBoxInfo.zone_id !== actorMeta.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el box destino no pertenece a tu zona.');
                    }
                    if (!isCircuitoAbierto(currentCirc)) {
                        throw new ConflictError('No se puede mover una card de un circuito cerrado.');
                    }
                    const nextEstado = (patch.estado !== undefined
                        ? patch.estado
                        : this.normalizeBoxEstado(current.estado)) ?? 'adentro';
                    await this.assertBoxSlotCapacityTx(tx, index, patch.boxId, nextEstado, current.id);
                    // 1. Cerrar Box A (registra salida_at exacto y libera uq_ubicacion_activa)
                    const [closedRow] = await tx
                        .update(schema_js_1.ubicacion)
                        .set({
                        salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.ubicacion.ingresoBoxAt}, ${schema_js_1.ubicacion.llegadaZonaAt}))`,
                        salidaPorId: actorMeta?.id || null,
                        ultimoUsuarioId: actorMeta?.id || patch.actorUsuarioId || null,
                        ultimoUsuarioOrigen: 'taller',
                        ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
                        vistaPendienteTaller: false,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id))
                        .returning({ salidaAt: schema_js_1.ubicacion.salidaAt });
                    // 2. Insertar fila nueva para Box B preservando llegada_zona_at original de la visita
                    const nextUsuarios = patch.usuariosIds !== undefined
                        ? await this.sanitizeAndValidateUsuariosIds(patch.usuariosIds, targetBoxInfo.zone_id, true, index, tx)
                        : [];
                    const originalArrival = this.toDateOrNull(current.llegada_zona_at) || new Date();
                    const newRowTs = new Date(Math.max(Date.now(), closedRow?.salidaAt ? closedRow.salidaAt.getTime() : 0));
                    const [newRow] = await tx
                        .insert(schema_js_1.ubicacion)
                        .values({
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                        zoneId: targetBoxInfo.zone_id,
                        boxId: patch.boxId,
                        estado: nextEstado,
                        llegadaZonaAt: originalArrival,
                        llegadaPorId: actorMeta?.id || null,
                        ingresoBoxAt: newRowTs,
                        ingresoBoxPorId: actorMeta?.id || null,
                        salidaAt: null,
                        vistaPendienteTaller: false,
                        usuariosIds: nextUsuarios,
                        ultimoUsuarioId: actorMeta?.id || patch.actorUsuarioId || null,
                        ultimoUsuarioOrigen: 'taller',
                        ultimaInteraccionAt: newRowTs,
                        updatedAt: newRowTs,
                    })
                        .returning();
                    const vu = this.resolveVirtualUnit(index, currentCirc?.tractorId ?? null, currentCirc?.semiId ?? null);
                    return {
                        ...newRow,
                        proceso_id: newRow.id,
                        closed_proceso_id: current.id,
                        reassigned_new_row: true,
                        unidad_id: vu.unidad_id,
                        tractor_id: currentCirc?.tractorId ?? null,
                        semi_id: currentCirc?.semiId ?? null,
                        box_name: targetBoxInfo.box_name,
                        estado: this.normalizeBoxEstado(newRow.estado),
                        encargado_id: null,
                        encargado_nombre: null,
                        encargado_at: null,
                        llegada_at: newRow.llegadaZonaAt.toISOString(),
                        inicio_at: newRow.ingresoBoxAt ? newRow.ingresoBoxAt.toISOString() : null,
                        salida_at: null,
                        ultima_tarea: null,
                        pending_hold: null,
                    };
                }
                if (isEditingUsuarios) {
                    if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
                        throw new ForbiddenError('Permiso denegado: solo el rol encargado_zona puede editar usuarios_ids.');
                    }
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede editar procesos dentro de su zona asignada.');
                    }
                }
                if (isEditingBox) {
                    if (!actorMeta || !actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo podés editar procesos dentro de tu zona asignada.');
                    }
                    if (patch.boxId) {
                        const targetBoxInfo = index.boxesMap.get(patch.boxId);
                        if (!targetBoxInfo || targetBoxInfo.zone_id !== actorMeta.zone_id) {
                            throw new ForbiddenError('Permiso denegado: el box destino no pertenece a tu zona.');
                        }
                    }
                }
                // Inicio/Reapertura en Box desde /taller (J2 o J3): validar zona y dejar usuariosIds vacío (sin asignación J3)
                const isTallerDropInBox = Boolean(actorMeta) &&
                    (patch.action === 'INICIAR' ||
                        (patch.action === 'REABRIR' && patch.targetEstado === 'INICIO'));
                if (isTallerDropInBox) {
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo podés asignar boxes dentro de tu zona.');
                    }
                    if (patch.usuariosIds === undefined) {
                        updates.usuariosIds = [];
                    }
                }
                // Cambio de subestado (adentro <-> afuera) en el mismo box preserva ingreso_box_at in-place (J2 y J3)
                if (actorMeta &&
                    !patch.action &&
                    Boolean(current.ingreso_box_at) &&
                    !current.salida_at &&
                    patch.estado !== undefined &&
                    patch.estado !== current.estado) {
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo podés editar procesos dentro de tu zona asignada.');
                    }
                }
            }
            // Cambio de Box desde Coordinación también cierra Box A y abre Box B preservando entrada/salida tz
            if (patch.origen === 'coordinacion' &&
                !patch.action &&
                Boolean(current.ingreso_box_at) &&
                !current.salida_at &&
                patch.boxId !== undefined &&
                patch.boxId !== current.box_id) {
                const targetBoxInfo = index.boxesMap.get(patch.boxId);
                if (!targetBoxInfo) {
                    throw new NotFoundError(`El box (${patch.boxId}) no existe en base.boxes.`);
                }
                const nextEstado = (patch.estado !== undefined
                    ? patch.estado
                    : this.normalizeBoxEstado(current.estado)) ?? 'adentro';
                await this.assertBoxSlotCapacityTx(tx, index, patch.boxId, nextEstado, current.id);
                const [closedRow] = await tx
                    .update(schema_js_1.ubicacion)
                    .set({
                    salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.ubicacion.ingresoBoxAt}, ${schema_js_1.ubicacion.llegadaZonaAt}))`,
                    ultimoUsuarioId: patch.actorUsuarioId || null,
                    ultimoUsuarioOrigen: 'coordinacion',
                    ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
                    vistaPendienteTaller: false,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, current.id))
                    .returning({ salidaAt: schema_js_1.ubicacion.salidaAt });
                const originalArrival = this.toDateOrNull(current.llegada_zona_at) || new Date();
                const newRowTs = new Date(Math.max(Date.now(), closedRow?.salidaAt ? closedRow.salidaAt.getTime() : 0));
                const [newRow] = await tx
                    .insert(schema_js_1.ubicacion)
                    .values({
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: targetBoxInfo.zone_id,
                    boxId: patch.boxId,
                    estado: nextEstado,
                    llegadaZonaAt: originalArrival,
                    ingresoBoxAt: newRowTs,
                    salidaAt: null,
                    vistaPendienteTaller: false,
                    usuariosIds: patch.usuariosIds ?? [],
                    ultimoUsuarioId: patch.actorUsuarioId || null,
                    ultimoUsuarioOrigen: 'coordinacion',
                    ultimaInteraccionAt: newRowTs,
                    updatedAt: newRowTs,
                })
                    .returning();
                const vu = this.resolveVirtualUnit(index, currentCirc?.tractorId ?? null, currentCirc?.semiId ?? null);
                return {
                    ...newRow,
                    proceso_id: newRow.id,
                    closed_proceso_id: current.id,
                    reassigned_new_row: true,
                    unidad_id: vu.unidad_id,
                    tractor_id: currentCirc?.tractorId ?? null,
                    semi_id: currentCirc?.semiId ?? null,
                    box_name: targetBoxInfo.box_name,
                    estado: this.normalizeBoxEstado(newRow.estado),
                    encargado_id: null,
                    encargado_nombre: null,
                    encargado_at: null,
                    llegada_at: newRow.llegadaZonaAt.toISOString(),
                    inicio_at: newRow.ingresoBoxAt ? newRow.ingresoBoxAt.toISOString() : null,
                    salida_at: null,
                    ultima_tarea: null,
                    pending_hold: null,
                };
            }
            if (patch.boxId && !updates.boxId) {
                const bInfo = index.boxesMap.get(patch.boxId);
                updates.boxId = patch.boxId;
                if (bInfo)
                    updates.zoneId = bInfo.zone_id;
            }
            else if (patch.zoneId && !updates.zoneId) {
                updates.zoneId = patch.zoneId;
            }
            if (patch.usuariosIds !== undefined) {
                const effectiveZoneId = updates.zoneId || current.zone_id;
                updates.usuariosIds = await this.sanitizeAndValidateUsuariosIds(patch.usuariosIds, effectiveZoneId, patch.origen === 'taller', index, tx);
            }
            if (patch.estado !== undefined) {
                updates.estado = patch.estado;
            }
            let pendingHold = null;
            let lastNoteText = null;
            let finIntervSummary = null;
            let skipStandardUpdateRow = null;
            if (patch.action === 'REABRIR') {
                let targetZoneId = current.zone_id;
                if (patch.origen === 'taller') {
                    if (!actorMetaForTaller || !actorMetaForTaller.zone_id) {
                        throw new ForbiddenError('Permiso denegado: tu usuario no tiene una zona válida asignada.');
                    }
                    if (!current.salida_at && actorMetaForTaller.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de esta zona pueden retomar la unidad.');
                    }
                    targetZoneId = current.salida_at ? actorMetaForTaller.zone_id : current.zone_id;
                }
                else if (current.salida_at) {
                    targetZoneId =
                        (patch.boxId && index.boxesMap.get(patch.boxId)?.zone_id) ||
                            patch.zoneId ||
                            current.zone_id;
                }
                const targetEstado = patch.targetEstado || (current.ingreso_box_at ? 'INICIO' : 'LLEGADA');
                const sameZoneAsSource = targetZoneId === current.zone_id;
                const resolvedBoxId = targetEstado === 'INICIO'
                    ? updates.boxId ||
                        patch.boxId ||
                        (sameZoneAsSource ? current.box_id : actorMetaForTaller?.box_id) ||
                        null
                    : null;
                const resolvedEstado = targetEstado === 'INICIO'
                    ? (patch.estado !== undefined
                        ? patch.estado
                        : this.normalizeBoxEstado(current.estado) ?? 'adentro')
                    : null;
                if (targetEstado === 'INICIO' && !resolvedBoxId) {
                    throw new ConflictError('Debe asignarse un Box antes de retomar en TRABAJANDO.');
                }
                if (resolvedBoxId) {
                    const boxMeta = index.boxesMap.get(resolvedBoxId);
                    if (!boxMeta) {
                        throw new NotFoundError(`El box (${resolvedBoxId}) no existe en base.boxes.`);
                    }
                    if (boxMeta.zone_id !== targetZoneId) {
                        throw new ForbiddenError('Permiso denegado: el box seleccionado no pertenece a tu zona.');
                    }
                    if (resolvedEstado) {
                        this.assertBoxAllowsEstado(index, resolvedBoxId, resolvedEstado);
                    }
                }
                if (currentCirc?.egresoAt) {
                    await this.assertSinCircuitoAbiertoColision(tx, {
                        excludeCircuitoId: current.circuito_id,
                        tractorId: currentCirc.tractorId,
                        semiId: currentCirc.semiId,
                    });
                    await tx
                        .update(schema_js_1.circuitos)
                        .set({
                        egresoAt: null,
                        cierreMotivo: null,
                        bajaCoordId: null,
                        archivedAt: null,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, current.circuito_id));
                }
                const boxOps = [];
                if (current.salida_at) {
                    // Toma desde 4·TERMINADO (misma zona u otra zona del pool global): jamás revertir salida_at previo; insertar nueva fila en base.ubicacion
                    await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.circuitos WHERE id = ${current.circuito_id}::uuid FOR UPDATE`);
                    await this.assertSinProcesoActivoColision(tx, {
                        excludeProcesoId: '00000000-0000-0000-0000-000000000000',
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                    });
                    await this.closeActiveEstacionamientoTx(tx, {
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                        closedById: actorMetaForTaller?.id || patch.actorUsuarioId || null,
                        closedByOrigen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                    });
                    const nowTs = new Date();
                    const [spawnedRow] = await tx
                        .insert(schema_js_1.ubicacion)
                        .values({
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                        zoneId: targetZoneId,
                        boxId: targetEstado === 'INICIO' ? resolvedBoxId : null,
                        estado: resolvedEstado,
                        llegadaZonaAt: nowTs,
                        ingresoBoxAt: targetEstado === 'INICIO' ? nowTs : null,
                        salidaAt: null,
                        vistaPendienteTaller: targetEstado === 'PENDIENTE',
                        usuariosIds: targetEstado === 'INICIO' ? (updates.usuariosIds ?? boxOps) : [],
                        updatedAt: nowTs,
                    })
                        .returning();
                    const existingOpenIv = await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.circuitos_intervenciones
                        WHERE circuito_id = ${current.circuito_id}::uuid
                          AND alcance = ${currentAlcance}::text
                          AND zone_id = ${targetZoneId}::uuid
                          AND termino_at IS NULL
                          AND anulado_at IS NULL
                        LIMIT 1`);
                    if (existingOpenIv.rows.length === 0) {
                        const encIds = actorMetaForTaller?.rol === 'encargado_zona'
                            ? [actorMetaForTaller.id]
                            : await this.resolveIntervencionesEncargados(undefined, undefined, targetZoneId, index, tx);
                        await this.upsertCircuitosIntervenciones(tx, {
                            circuitoId: current.circuito_id,
                            alcance: currentAlcance,
                            zoneId: targetZoneId,
                            encargadosIds: encIds,
                        });
                    }
                    skipStandardUpdateRow = spawnedRow;
                }
                else {
                    updates.vistaPendienteTaller = targetEstado === 'PENDIENTE';
                    if (targetEstado === 'LLEGADA' || targetEstado === 'PENDIENTE') {
                        updates.ingresoBoxAt = null;
                        updates.estado = null;
                    }
                    else {
                        if (!current.ingreso_box_at) {
                            updates.ingresoBoxAt = (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.ubicacion.llegadaZonaAt})`;
                        }
                        updates.estado = resolvedEstado;
                    }
                }
            }
            else if (patch.action === 'INICIAR') {
                if (current.salida_at) {
                    throw new ConflictError('No se puede iniciar directamente un proceso ya terminado; reabrilo primero desde Terminado.');
                }
                if (!current.box_id && !patch.boxId && !updates.boxId) {
                    throw new ConflictError('Debe asignarse un Box antes de confirmar ingreso_box_at (TRABAJANDO).');
                }
                if (!current.ingreso_box_at) {
                    updates.ingresoBoxAt = (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.ubicacion.llegadaZonaAt})`;
                }
                updates.vistaPendienteTaller = false;
                updates.estado =
                    patch.estado !== undefined
                        ? patch.estado
                        : this.normalizeBoxEstado(current.estado) ?? 'adentro';
            }
            else if (patch.action === 'DESHACER_INICIO') {
                updates.ingresoBoxAt = null;
                updates.salidaAt = null;
                updates.estado = null;
                updates.vistaPendienteTaller = false;
            }
            else if (patch.action === 'FINALIZAR') {
                if (patch.origen === 'taller') {
                    if (!actorMetaForTaller || !actorMetaForTaller.zone_id || actorMetaForTaller.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de esta zona pueden pasar la unidad a Terminado.');
                    }
                }
                if (patch.estacionamientoId) {
                    const cleanEstCheck = String(patch.estacionamientoId).trim();
                    if (!index.estacionamientosMap.has(cleanEstCheck)) {
                        throw new NotFoundError('La playa de estacionamiento seleccionada no existe o se encuentra inactiva.');
                    }
                    await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.circuitos WHERE id = ${current.circuito_id}::uuid FOR UPDATE`);
                }
                if (!current.salida_at) {
                    updates.salidaAt = (0, drizzle_orm_1.sql) `GREATEST(clock_timestamp(), COALESCE(${schema_js_1.ubicacion.ingresoBoxAt}, ${schema_js_1.ubicacion.llegadaZonaAt}))`;
                }
                updates.vistaPendienteTaller = false;
                finIntervSummary = await this.consolidateFinalizarIntervencionesTx(tx, {
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: current.zone_id,
                    actorMeta: actorMetaForTaller,
                    completarMiTarea: Boolean(patch.completarMiTarea),
                });
                const [holdRows, noteRows] = await Promise.all([
                    tx
                        .select({
                        id: schema_js_1.circuitosIntervenciones.id,
                        zoneId: schema_js_1.circuitosIntervenciones.zoneId,
                        orden: schema_js_1.circuitosIntervenciones.orden,
                    })
                        .from(schema_js_1.circuitosIntervenciones)
                        .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.circuitoId, current.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.alcance, currentAlcance), (0, drizzle_orm_1.ne)(schema_js_1.circuitosIntervenciones.zoneId, current.zone_id), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.terminoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.anuladoAt)))
                        .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.circuitosIntervenciones.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.asignadoAt))
                        .limit(1),
                    tx
                        .select({ texto: schema_js_1.procesosNotas.texto })
                        .from(schema_js_1.procesosNotas)
                        .where((0, drizzle_orm_1.eq)(schema_js_1.procesosNotas.circuitoId, current.circuito_id))
                        .orderBy((0, drizzle_orm_1.desc)(schema_js_1.procesosNotas.createdAt), (0, drizzle_orm_1.desc)(schema_js_1.procesosNotas.id))
                        .limit(1),
                ]);
                if (noteRows.length > 0) {
                    lastNoteText = noteRows[0].texto.trim();
                }
                if (holdRows.length > 0) {
                    const hr = holdRows[0];
                    pendingHold = {
                        id: hr.id,
                        zone_id: hr.zoneId,
                        zone_name: index.zonesMap.get(hr.zoneId) || '',
                        box_id: null,
                        box_name: '',
                        orden: hr.orden ?? 1,
                        usuarios_ids: [],
                    };
                }
            }
            const effectiveBoxId = updates.boxId !== undefined ? updates.boxId : current.box_id;
            const effectiveEstado = updates.estado !== undefined
                ? updates.estado
                : this.normalizeBoxEstado(current.estado);
            const effectiveClosed = updates.salidaAt !== undefined
                ? Boolean(updates.salidaAt)
                : Boolean(current.salida_at);
            if (!skipStandardUpdateRow && effectiveBoxId && effectiveEstado && !effectiveClosed && !current.anulado_at) {
                await this.assertBoxSlotCapacityTx(tx, index, effectiveBoxId, effectiveEstado, procesoId);
            }
            if (!skipStandardUpdateRow) {
                const resolvedActorOrigen = patch.origen === 'coordinacion' ? 'coordinacion' : 'taller';
                const resolvedTallerActorId = resolvedActorOrigen === 'taller' ? (actorMetaForTaller?.id || null) : null;
                updates.ultimoUsuarioId = resolvedTallerActorId || patch.actorUsuarioId || null;
                updates.ultimoUsuarioOrigen = resolvedActorOrigen;
                updates.ultimaInteraccionAt = (0, drizzle_orm_1.sql) `now()`;
                if (patch.action === 'INICIAR' && resolvedTallerActorId) {
                    updates.ingresoBoxPorId = resolvedTallerActorId;
                }
                if (patch.action === 'FINALIZAR' && resolvedTallerActorId) {
                    updates.salidaPorId = resolvedTallerActorId;
                }
            }
            const row = skipStandardUpdateRow || (await tx
                .update(schema_js_1.ubicacion)
                .set(updates)
                .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, procesoId))
                .returning())[0];
            const estacionamiento = patch.action === 'FINALIZAR' && patch.estacionamientoId
                ? await this.insertEstacionamientoUbicacionTx(tx, index, {
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    estacionamientoId: patch.estacionamientoId,
                    actorTallerId: actorMetaForTaller?.id || null,
                    actorId: patch.actorUsuarioId || null,
                    actorOrigen: patch.origen === 'coordinacion' ? 'coordinacion' : 'taller',
                    minArrivalAt: row.salidaAt ? row.salidaAt.toISOString() : null,
                })
                : null;
            const vu = this.resolveVirtualUnit(index, currentCirc?.tractorId ?? null, currentCirc?.semiId ?? null);
            const boxInfo = row.boxId ? index.boxesMap.get(row.boxId) : null;
            const enteredBoxOrMovedBox = !effectiveClosed &&
                !current.anulado_at &&
                Boolean(row.ingresoBoxAt) &&
                Boolean(row.boxId) &&
                (!current.ingreso_box_at || row.boxId !== current.box_id);
            const coEncargadoMovedIds = enteredBoxOrMovedBox
                ? await this.collectPendingCoEncargadosTx(tx, {
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: row.zoneId || current.zone_id,
                    excludeUserId: patch.actorUsuarioId || null,
                })
                : [];
            return {
                ...row,
                proceso_id: row.id,
                unidad_id: vu.unidad_id,
                tractor_id: currentCirc?.tractorId ?? null,
                semi_id: currentCirc?.semiId ?? null,
                box_name: boxInfo?.box_name || '',
                estado: this.normalizeBoxEstado(row.estado),
                encargado_id: null,
                encargado_nombre: null,
                encargado_at: null,
                llegada_at: row.llegadaZonaAt.toISOString(),
                inicio_at: row.ingresoBoxAt ? row.ingresoBoxAt.toISOString() : null,
                salida_at: row.salidaAt ? row.salidaAt.toISOString() : null,
                ultima_tarea: lastNoteText,
                pending_hold: pendingHold,
                circuito_id: current.circuito_id,
                zone_id: row.zoneId || current.zone_id,
                ...(estacionamiento ? { estacionamiento } : {}),
                ...(coEncargadoMovedIds.length > 0 ? { coEncargadoMovedIds } : {}),
                ...(finIntervSummary
                    ? {
                        mi_tarea_completada: Boolean(finIntervSummary.completedOwnIntervencionId),
                        completedOwnIntervencionId: finIntervSummary.completedOwnIntervencionId,
                        notifyEncargadoIds: finIntervSummary.notifyEncargadoIds,
                        pendingTasksByEncargado: finIntervSummary.pendingTasksByEncargado,
                        _finActorNombre: actorMetaForTaller?.nombre_usuario || null,
                    }
                    : {}),
            };
        });
        this.invalidate();
        const snap = await this.hydrateBoard();
        if (Array.isArray(updated?.coEncargadoMovedIds) && updated.coEncargadoMovedIds.length > 0) {
            updated.movedNotificationContext = this.buildMovedNotificationContext(snap, {
                procesoId: updated.proceso_id || procesoId,
                circuitoId: updated.circuito_id || updated.circuitoId || null,
                zoneId: updated.zone_id || updated.zoneId || null,
                boxId: updated.boxId || updated.box_id || null,
                boxName: updated.box_name || '',
                estado: updated.estado || null,
                stage: 'INICIO',
            });
        }
        if (patch.action === 'FINALIZAR' && Array.isArray(updated?.notifyEncargadoIds) && updated.notifyEncargadoIds.length > 0) {
            updated.terminadoNotificationContext = this.buildTerminadoNotificationContext(snap, {
                procesoId: updated.proceso_id || procesoId,
                circuitoId: updated.circuito_id || updated.circuitoId || null,
                zoneId: updated.zone_id || updated.zoneId || null,
                boxName: updated.box_name || '',
                actorNombre: updated._finActorNombre || null,
            });
        }
        if (updated && '_finActorNombre' in updated) {
            delete updated._finActorNombre;
        }
        return updated;
    }
    /**
     * Gestión de Notas Normalizadas por Circuito (base.procesos_notas - Opción C).
     * Acepta procesoId, holdId o circuitoId directo; incluye notas heredadas del padre en hijos desunidos.
     */
    async agregarNota(procesoOrCircuitoId, usuarioId, texto, location, alcance) {
        const cleanText = texto.trim();
        if (!cleanText)
            throw new ConflictError('El texto de la nota no puede estar vacío.');
        const { index } = await this.ensureRuntimeIndex();
        const res = await this.runWriteTx(async (tx) => {
            const ubiRows = await tx
                .select({ id: schema_js_1.ubicacion.id, circuitoId: schema_js_1.ubicacion.circuitoId, boxId: schema_js_1.ubicacion.boxId, alcance: schema_js_1.ubicacion.alcance })
                .from(schema_js_1.ubicacion)
                .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, procesoOrCircuitoId))
                .limit(1);
            let circuitoId = ubiRows.length > 0 ? ubiRows[0].circuitoId : null;
            let boxId = ubiRows.length > 0 ? ubiRows[0].boxId : null;
            let linkedProcesoId = ubiRows.length > 0 ? ubiRows[0].id : null;
            let resolvedAlcance = ubiRows.length > 0 ? normalizeProcesoAlcance(ubiRows[0].alcance) : null;
            if (!circuitoId) {
                const ivRows = await tx
                    .select({ circuitoId: schema_js_1.circuitosIntervenciones.circuitoId, alcance: schema_js_1.circuitosIntervenciones.alcance })
                    .from(schema_js_1.circuitosIntervenciones)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.id, procesoOrCircuitoId))
                    .limit(1);
                if (ivRows.length > 0) {
                    circuitoId = ivRows[0].circuitoId;
                    linkedProcesoId = null;
                    resolvedAlcance = normalizeProcesoAlcance(ivRows[0].alcance);
                }
            }
            if (!circuitoId) {
                const directCirc = await tx
                    .select({ id: schema_js_1.circuitos.id })
                    .from(schema_js_1.circuitos)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, procesoOrCircuitoId))
                    .limit(1);
                if (directCirc.length > 0) {
                    circuitoId = directCirc[0].id;
                    linkedProcesoId = null;
                }
            }
            if (!circuitoId) {
                throw new NotFoundError(`Proceso o circuito ${procesoOrCircuitoId} no encontrado.`);
            }
            const isCoord = !usuarioId || location === 'Coordinación';
            const resolvedLocation = isCoord
                ? 'Coordinación'
                : location || (boxId ? index.boxesMap.get(boxId)?.box_name : null) || 'Box';
            await tx.insert(schema_js_1.procesosNotas).values({
                circuitoId,
                procesoId: linkedProcesoId,
                alcance: alcance ? normalizeProcesoAlcance(alcance) : (resolvedAlcance || 'CONJUNTO'),
                usuarioId: isCoord ? null : usuarioId,
                location: resolvedLocation,
                texto: cleanText,
            });
            const [circMeta] = await tx
                .select({ parentCircuitoId: schema_js_1.circuitos.parentCircuitoId })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, circuitoId))
                .limit(1);
            const idsToFetch = circMeta?.parentCircuitoId
                ? [circuitoId, circMeta.parentCircuitoId]
                : [circuitoId];
            const allNotes = await tx
                .select({
                id: schema_js_1.procesosNotas.id,
                circuitoId: schema_js_1.procesosNotas.circuitoId,
                alcance: schema_js_1.procesosNotas.alcance,
                enDesunion: schema_js_1.procesosNotas.enDesunion,
                usuarioId: schema_js_1.procesosNotas.usuarioId,
                location: schema_js_1.procesosNotas.location,
                texto: schema_js_1.procesosNotas.texto,
                createdAt: schema_js_1.procesosNotas.createdAt,
                editedAt: schema_js_1.procesosNotas.editedAt,
            })
                .from(schema_js_1.procesosNotas)
                .where((0, drizzle_orm_1.inArray)(schema_js_1.procesosNotas.circuitoId, idsToFetch))
                .orderBy((0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.createdAt), (0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.id));
            return {
                procesoId: procesoOrCircuitoId,
                circuitoId,
                notes: allNotes.map((n) => this.mapNotaRow(n, index.usersMap)),
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return res;
    }
    async editarNota(procesoId, noteId, _usuarioId, nuevoTexto) {
        const cleanText = nuevoTexto.trim();
        if (!cleanText)
            throw new ConflictError('El texto editado no puede estar vacío.');
        const { index } = await this.ensureRuntimeIndex();
        const res = await this.runWriteTx(async (tx) => {
            const [updatedNote] = await tx
                .update(schema_js_1.procesosNotas)
                .set({
                texto: cleanText,
                editedAt: new Date(),
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesosNotas.id, noteId))
                .returning();
            if (!updatedNote) {
                throw new NotFoundError(`Nota ${noteId} no encontrada.`);
            }
            const [circMeta] = await tx
                .select({ parentCircuitoId: schema_js_1.circuitos.parentCircuitoId })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, updatedNote.circuitoId))
                .limit(1);
            const idsToFetch = circMeta?.parentCircuitoId
                ? [updatedNote.circuitoId, circMeta.parentCircuitoId]
                : [updatedNote.circuitoId];
            const allNotes = await tx
                .select({
                id: schema_js_1.procesosNotas.id,
                circuitoId: schema_js_1.procesosNotas.circuitoId,
                alcance: schema_js_1.procesosNotas.alcance,
                enDesunion: schema_js_1.procesosNotas.enDesunion,
                usuarioId: schema_js_1.procesosNotas.usuarioId,
                location: schema_js_1.procesosNotas.location,
                texto: schema_js_1.procesosNotas.texto,
                createdAt: schema_js_1.procesosNotas.createdAt,
                editedAt: schema_js_1.procesosNotas.editedAt,
            })
                .from(schema_js_1.procesosNotas)
                .where((0, drizzle_orm_1.inArray)(schema_js_1.procesosNotas.circuitoId, idsToFetch))
                .orderBy((0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.createdAt), (0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.id));
            return {
                procesoId,
                circuitoId: updatedNote.circuitoId,
                notes: allNotes.map((n) => this.mapNotaRow(n, index.usersMap)),
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return res;
    }
    async eliminarNota(procesoId, noteId) {
        const { index } = await this.ensureRuntimeIndex();
        const res = await this.runWriteTx(async (tx) => {
            const [deletedNote] = await tx
                .delete(schema_js_1.procesosNotas)
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesosNotas.id, noteId))
                .returning();
            if (!deletedNote) {
                throw new NotFoundError(`Nota ${noteId} no encontrada.`);
            }
            const [circMeta] = await tx
                .select({ parentCircuitoId: schema_js_1.circuitos.parentCircuitoId })
                .from(schema_js_1.circuitos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, deletedNote.circuitoId))
                .limit(1);
            const idsToFetch = circMeta?.parentCircuitoId
                ? [deletedNote.circuitoId, circMeta.parentCircuitoId]
                : [deletedNote.circuitoId];
            const allNotes = await tx
                .select({
                id: schema_js_1.procesosNotas.id,
                circuitoId: schema_js_1.procesosNotas.circuitoId,
                alcance: schema_js_1.procesosNotas.alcance,
                enDesunion: schema_js_1.procesosNotas.enDesunion,
                usuarioId: schema_js_1.procesosNotas.usuarioId,
                location: schema_js_1.procesosNotas.location,
                texto: schema_js_1.procesosNotas.texto,
                createdAt: schema_js_1.procesosNotas.createdAt,
                editedAt: schema_js_1.procesosNotas.editedAt,
            })
                .from(schema_js_1.procesosNotas)
                .where((0, drizzle_orm_1.inArray)(schema_js_1.procesosNotas.circuitoId, idsToFetch))
                .orderBy((0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.createdAt), (0, drizzle_orm_1.asc)(schema_js_1.procesosNotas.id));
            return {
                procesoId,
                circuitoId: deletedNote.circuitoId,
                notes: allNotes.map((n) => this.mapNotaRow(n, index.usersMap)),
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return res;
    }
    /**
     * Normaliza un valor timestamp recibido desde SQL crudo (Date | string | null) a Date | null
     * para evitar TypeError: value.toISOString is not a function en Drizzle PgTimestamp.
     */
    toDateOrNull(val) {
        if (!val)
            return null;
        return val instanceof Date ? val : new Date(String(val));
    }
    /**
     * Valida que encargadoId (si se envía) corresponda a un usuario con rol 'encargado_zona' de la zona destino.
     */
    async resolveValidEncargadoId(encargadoId, zoneId, index, tx = null) {
        if (encargadoId === undefined)
            return undefined;
        if (encargadoId === null)
            return null;
        const meta = await this.resolveTallerActorMeta(encargadoId, index, tx);
        if (!meta || meta.rol !== 'encargado_zona') {
            throw new ForbiddenError('El usuario seleccionado no posee rol encargado_zona.');
        }
        if (meta.zone_id && meta.zone_id !== zoneId) {
            throw new ConflictError('El encargado seleccionado no pertenece a la zona destino.');
        }
        return meta.id;
    }
    /**
     * Gestión estandarizada de PREASIGNADO 100% sobre base.circuitos_intervenciones (0 filas en base.ubicacion).
     * 0 reglas exclusivas por nombre de zona; admite encargado_id NULL para zonas sin encargado_zona.
     */
    async crearHold(input) {
        const { index } = await this.ensureRuntimeIndex();
        const result = await this.runWriteTx(async (tx) => {
            const { tractorId, semiId } = await this.resolvePhysicalAssets(tx, input);
            let targetZoneId = input.zoneId;
            if (input.boxId) {
                const bInfo = index.boxesMap.get(input.boxId);
                if (bInfo)
                    targetZoneId = bInfo.zone_id;
            }
            const circ = await this.findOrCreateOpenCircuito(tx, {
                circuitoId: input.circuitoId,
                procesoOrigenId: input.procesoOrigenId,
                tractorId,
                semiId,
            });
            const holdAlcance = resolveEffectiveAlcance(circ, input.alcance, { tractorId, semiId });
            const encargadosIds = await this.resolveIntervencionesEncargados(input.encargadosIds, input.encargadoId, targetZoneId, index, tx);
            const primaryIv = await this.upsertCircuitosIntervenciones(tx, {
                circuitoId: circ.id,
                alcance: holdAlcance,
                zoneId: targetZoneId,
                encargadosIds,
                orden: input.orden,
            });
            if (!primaryIv) {
                throw new ConflictError('No se pudo registrar la preasignación en base.circuitos_intervenciones.');
            }
            if (input.notaPlanificacion && input.notaPlanificacion.trim()) {
                await tx.insert(schema_js_1.procesosNotas).values({
                    circuitoId: circ.id,
                    procesoId: null,
                    alcance: holdAlcance,
                    usuarioId: null,
                    location: 'Coordinación',
                    texto: input.notaPlanificacion.trim(),
                });
            }
            return {
                id: primaryIv.id,
                hold_id: primaryIv.id,
                circuitoId: circ.id,
                alcance: holdAlcance,
                zoneId: targetZoneId,
                orden: primaryIv.orden,
                encargadoId: null,
                asignadoAt: primaryIv.asignadoAt,
                newlyAssignedEncargadoIds: primaryIv.newlyAssignedEncargadoIds || [],
            };
        });
        this.invalidate();
        const snap = await this.hydrateBoard();
        if (result.newlyAssignedEncargadoIds.length > 0) {
            result.notificationContext = this.buildHoldNotificationContext(snap, {
                holdId: result.hold_id,
                circuitoId: result.circuitoId,
                zoneId: result.zoneId,
                notaPlanificacion: input.notaPlanificacion,
            });
        }
        return result;
    }
    buildHoldNotificationContext(snapshot, { holdId, circuitoId, zoneId, notaPlanificacion }) {
        const holds = snapshot?.holds || [];
        const activos = snapshot?.activos || [];
        const matchedHold = holds.find((h) => h.hold_id === holdId)
            || holds.find((h) => h.circuito_id === circuitoId && h.zone_id === zoneId)
            || null;
        const fallbackActivo = matchedHold
            ? null
            : activos.find((a) => a.circuito_id === circuitoId && a.zone_id === zoneId)
                || activos.find((a) => a.circuito_id === circuitoId)
                || null;
        const src = matchedHold || fallbackActivo || {};
        return {
            holdId,
            circuitoId,
            zoneId,
            tractorPlate: src.tractor_plate || null,
            semiPlate: src.semi_plate || null,
            nUte: src.n_ute || null,
            enProcesoActivo: Boolean(matchedHold?.en_proceso_activo),
            ubicacionActualZone: matchedHold?.ubicacion_actual_zone || null,
            ubicacionActualBox: matchedHold?.ubicacion_actual_box || null,
            salidaOrigenZone: src.salida_origen_zone || null,
            salidaOrigenBox: src.salida_origen_box || null,
            salidaPreviaAt: src.salida_previa_at || null,
            salidaOrigenResponsable: matchedHold?.ubicacion_responsable || src.salida_origen_responsable || null,
            notaPlanificacion: notaPlanificacion ? String(notaPlanificacion).trim() : null,
        };
    }
    async collectPendingCoEncargadosTx(tx, { circuitoId, alcance, zoneId, excludeUserId }) {
        const res = await tx.execute((0, drizzle_orm_1.sql) `SELECT DISTINCT encargado_id
            FROM base.circuitos_intervenciones
            WHERE circuito_id = ${circuitoId}::uuid
              AND alcance = ${alcance}::text
              AND zone_id = ${zoneId}::uuid
              AND encargado_id IS NOT NULL
              AND termino_at IS NULL
              AND anulado_at IS NULL`);
        const excludeStr = excludeUserId ? String(excludeUserId) : null;
        const out = [];
        for (const r of res.rows || []) {
            const encId = r.encargado_id ? String(r.encargado_id) : null;
            if (!encId || encId === excludeStr)
                continue;
            out.push(encId);
        }
        return out;
    }
    buildMovedNotificationContext(snapshot, { procesoId, circuitoId, zoneId, boxId, boxName, estado, stage }) {
        const activos = snapshot?.activos || [];
        const matchedActivo = activos.find((a) => a.proceso_id === procesoId)
            || activos.find((a) => a.circuito_id === circuitoId && a.zone_id === zoneId)
            || activos.find((a) => a.circuito_id === circuitoId)
            || null;
        const fallbackCirc = matchedActivo
            ? null
            : (snapshot?.circuitos_abiertos || []).find((c) => c.circuito_id === circuitoId) || null;
        const src = matchedActivo || fallbackCirc || {};
        const resolvedZoneName = matchedActivo?.zone_name
            || (zoneId ? snapshot?.catalog?.zones?.find((z) => z.id === zoneId)?.zone_name : '')
            || '';
        const resolvedBoxId = boxId || matchedActivo?.box_id || '';
        const resolvedBoxName = boxName || matchedActivo?.box_name || '';
        return {
            procesoId: procesoId || matchedActivo?.proceso_id || '',
            circuitoId: circuitoId || src.circuito_id || '',
            zoneName: resolvedZoneName,
            boxId: resolvedBoxId,
            boxName: resolvedBoxName,
            estado: estado || matchedActivo?.estado || null,
            stage: stage || (resolvedBoxId ? 'INICIO' : 'LLEGADA'),
            tractorPlate: src.tractor_plate || '',
            semiPlate: src.semi_plate || '',
            nUte: src.n_ute || '',
        };
    }
    async consolidateFinalizarIntervencionesTx(tx, { circuitoId, alcance, zoneId, actorMeta, completarMiTarea }) {
        let completedOwnIntervencionId = null;
        if (completarMiTarea && actorMeta?.rol === 'encargado_zona' && actorMeta.id) {
            const ownRes = await tx.execute((0, drizzle_orm_1.sql) `UPDATE base.circuitos_intervenciones
                SET termino_at = now(), completado_por_id = ${actorMeta.id}::uuid, updated_at = now()
                WHERE circuito_id = ${circuitoId}::uuid
                  AND alcance = ${alcance}::text
                  AND zone_id = ${zoneId}::uuid
                  AND encargado_id = ${actorMeta.id}::uuid
                  AND termino_at IS NULL
                  AND anulado_at IS NULL
                RETURNING id`);
            if (ownRes.rows.length > 0 && ownRes.rows[0]?.id) {
                completedOwnIntervencionId = String(ownRes.rows[0].id);
            }
        }
        // Cerrar intervenciones genéricas sin encargado asignado (zonas de 0 encargados)
        await tx.execute((0, drizzle_orm_1.sql) `UPDATE base.circuitos_intervenciones
            SET termino_at = now(), updated_at = now()
            WHERE circuito_id = ${circuitoId}::uuid
              AND alcance = ${alcance}::text
              AND zone_id = ${zoneId}::uuid
              AND encargado_id IS NULL
              AND termino_at IS NULL
              AND anulado_at IS NULL`);
        // Evaluar intervenciones aún abiertas (termino_at IS NULL) en esta zona tras aplicar completarMiTarea
        const openIntervRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, encargado_id
            FROM base.circuitos_intervenciones
            WHERE circuito_id = ${circuitoId}::uuid
              AND alcance = ${alcance}::text
              AND zone_id = ${zoneId}::uuid
              AND termino_at IS NULL
              AND anulado_at IS NULL
            ORDER BY asignado_at ASC, id ASC`);
        const openRows = openIntervRes.rows || [];
        if (openRows.length > 0) {
            const maxOrdRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT COALESCE(MAX(COALESCE(orden, 0)), 0)::int AS max_ord
                FROM base.circuitos_intervenciones
                WHERE circuito_id = ${circuitoId}::uuid
                  AND termino_at IS NULL
                  AND anulado_at IS NULL`);
            const nextOrden = Math.max(1, Number(maxOrdRes.rows[0]?.max_ord || 0) + 1);
            await tx.execute((0, drizzle_orm_1.sql) `UPDATE base.circuitos_intervenciones
                SET orden = ${nextOrden}::smallint,
                    updated_at = now()
                WHERE circuito_id = ${circuitoId}::uuid
                  AND alcance = ${alcance}::text
                  AND zone_id = ${zoneId}::uuid
                  AND termino_at IS NULL
                  AND anulado_at IS NULL`);
        }
        const pendingTasksByEncargado = {};
        const actorId = actorMeta?.id ? String(actorMeta.id) : null;
        for (const r of openRows) {
            const encId = r.encargado_id ? String(r.encargado_id) : null;
            if (!encId || encId === actorId)
                continue;
            if (!pendingTasksByEncargado[encId]) {
                pendingTasksByEncargado[encId] = String(r.id);
            }
        }
        return {
            completedOwnIntervencionId,
            pendingTasksByEncargado,
            notifyEncargadoIds: Object.keys(pendingTasksByEncargado),
        };
    }
    buildTerminadoNotificationContext(snapshot, { procesoId, circuitoId, zoneId, boxName, actorNombre }) {
        const activos = snapshot?.activos || [];
        const matchedActivo = activos.find((a) => a.proceso_id === procesoId)
            || activos.find((a) => a.circuito_id === circuitoId && a.zone_id === zoneId)
            || activos.find((a) => a.circuito_id === circuitoId)
            || null;
        const fallbackCirc = matchedActivo
            ? null
            : (snapshot?.circuitos_abiertos || []).find((c) => c.circuito_id === circuitoId) || null;
        const src = matchedActivo || fallbackCirc || {};
        const zoneName = matchedActivo?.zone_name
            || (zoneId && this.runtimeIndex?.zonesMap?.get(zoneId))
            || '';
        return {
            procesoId,
            circuitoId,
            zoneId,
            zoneName,
            boxName: boxName || matchedActivo?.box_name || '',
            actorNombre: actorNombre || null,
            tractorPlate: src.tractor_plate || null,
            semiPlate: src.semi_plate || null,
            nUte: src.n_ute || null,
        };
    }
    async actualizarHold(holdId, patch) {
        const { index } = await this.ensureRuntimeIndex();
        const updated = await this.runWriteTx(async (tx) => {
            const lockedRes = await tx.execute((0, drizzle_orm_1.sql) `
              SELECT id, circuito_id, alcance, zone_id, encargado_id, orden, termino_at, anulado_at, asignado_at
              FROM base.circuitos_intervenciones
              WHERE id = ${holdId}::uuid
              FOR UPDATE
            `);
            if (lockedRes.rows.length === 0) {
                throw new NotFoundError(`Preasignación ${holdId} no encontrada en base.circuitos_intervenciones.`);
            }
            const current = lockedRes.rows[0];
            if (current.anulado_at) {
                throw new ConflictError('No se puede editar una preasignación deshecha.');
            }
            const currentAlcance = normalizeProcesoAlcance(current.alcance);
            const actorMetaForTaller = patch.origen === 'taller'
                ? await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx)
                : null;
            if (patch.origen === 'taller') {
                if (patch.zoneId !== undefined && patch.zoneId !== current.zone_id) {
                    throw new ForbiddenError('Permiso denegado: usuarios de taller no pueden reasignar zone_id entre zonas.');
                }
                if (patch.boxId !== undefined || patch.usuariosIds !== undefined) {
                    if (!actorMetaForTaller || actorMetaForTaller.rol !== 'encargado_zona') {
                        throw new ForbiddenError('Permiso denegado: solo el rol encargado_zona puede editar preasignaciones.');
                    }
                    if (!actorMetaForTaller.zone_id || actorMetaForTaller.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede editar preasignaciones dentro de su zona asignada.');
                    }
                }
            }
            let targetZoneId = patch.zoneId || current.zone_id;
            if (patch.boxId) {
                const bInfo = index.boxesMap.get(patch.boxId);
                if (bInfo)
                    targetZoneId = bInfo.zone_id;
            }
            let resultIv = {
                id: String(current.id),
                circuitoId: String(current.circuito_id),
                alcance: currentAlcance,
                zoneId: targetZoneId,
                encargadoId: current.encargado_id ? String(current.encargado_id) : null,
                orden: current.orden !== null && current.orden !== undefined ? Number(current.orden) : 1,
                asignadoAt: this.toDateOrNull(current.asignado_at) || new Date(),
            };
            const hasEncargadosPatch = patch.origen !== 'taller' && (patch.encargadosIds !== undefined || patch.encargadoId !== undefined);
            if (targetZoneId !== current.zone_id) {
                await tx.execute((0, drizzle_orm_1.sql) `
                  UPDATE base.circuitos_intervenciones
                  SET anulado_at = now(), updated_at = now()
                  WHERE circuito_id = ${current.circuito_id}::uuid
                    AND alcance = ${currentAlcance}::text
                    AND zone_id = ${current.zone_id}::uuid
                    AND termino_at IS NULL
                    AND anulado_at IS NULL
                `);
                const nextEncargados = await this.resolveIntervencionesEncargados(patch.encargadosIds, patch.encargadoId, targetZoneId, index, tx);
                const moved = await this.upsertCircuitosIntervenciones(tx, {
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: targetZoneId,
                    encargadosIds: nextEncargados,
                    orden: patch.orden ?? resultIv.orden,
                });
                if (moved)
                    resultIv = moved;
            }
            else if (hasEncargadosPatch) {
                const nextEncargados = await this.resolveIntervencionesEncargados(patch.encargadosIds, patch.encargadoId, targetZoneId, index, tx);
                const upserted = await this.upsertCircuitosIntervenciones(tx, {
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: targetZoneId,
                    encargadosIds: nextEncargados,
                    orden: patch.orden ?? resultIv.orden,
                });
                if (upserted)
                    resultIv = upserted;
            }
            else if (typeof patch.orden === 'number' && Number.isFinite(patch.orden) && patch.orden >= 1) {
                const nextOrden = Math.trunc(patch.orden);
                await tx.execute((0, drizzle_orm_1.sql) `
                  UPDATE base.circuitos_intervenciones
                  SET orden = ${nextOrden}::smallint, updated_at = now()
                  WHERE circuito_id = ${current.circuito_id}::uuid
                    AND alcance = ${currentAlcance}::text
                    AND zone_id = ${targetZoneId}::uuid
                    AND termino_at IS NULL
                    AND anulado_at IS NULL
                `);
                resultIv.orden = nextOrden;
            }
            if (patch.notaPlanificacion && patch.notaPlanificacion.trim()) {
                const isTallerOrigen = patch.origen === 'taller' && Boolean(patch.actorUsuarioId);
                let notaUsuarioId = null;
                let notaLocation = 'Coordinación';
                if (isTallerOrigen) {
                    const actorMeta = actorMetaForTaller || (await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx));
                    notaUsuarioId = actorMeta?.id || patch.actorUsuarioId || null;
                    const boxName = actorMeta?.box_id ? index.boxesMap.get(actorMeta.box_id)?.box_name : null;
                    notaLocation = boxName || index.zonesMap.get(targetZoneId) || 'Box';
                }
                await tx.insert(schema_js_1.procesosNotas).values({
                    circuitoId: current.circuito_id,
                    procesoId: null,
                    alcance: currentAlcance,
                    usuarioId: notaUsuarioId,
                    location: notaLocation,
                    texto: patch.notaPlanificacion.trim(),
                });
            }
            return {
                ...resultIv,
                hold_id: resultIv.id,
                previousZoneId: String(current.zone_id),
                newlyAssignedEncargadoIds: Array.isArray(resultIv.newlyAssignedEncargadoIds)
                    ? resultIv.newlyAssignedEncargadoIds
                    : [],
            };
        });
        this.invalidate();
        const snap = await this.hydrateBoard();
        if (updated.newlyAssignedEncargadoIds.length > 0) {
            updated.notificationContext = this.buildHoldNotificationContext(snap, {
                holdId: updated.hold_id,
                circuitoId: updated.circuitoId,
                zoneId: updated.zoneId,
                notaPlanificacion: patch.notaPlanificacion,
            });
        }
        return updated;
    }
    async eliminarHold(holdId) {
        const deleted = await this.runWriteTx(async (tx) => {
            const targetRes = await tx.execute((0, drizzle_orm_1.sql) `
              SELECT id, circuito_id, alcance, zone_id
              FROM base.circuitos_intervenciones
              WHERE id = ${holdId}::uuid
              LIMIT 1
              FOR UPDATE
            `);
            if (targetRes.rows.length === 0)
                return null;
            const target = targetRes.rows[0];
            const targetAlcance = normalizeProcesoAlcance(target.alcance);
            await tx.execute((0, drizzle_orm_1.sql) `
              UPDATE base.circuitos_intervenciones
              SET anulado_at = now(), updated_at = now()
              WHERE circuito_id = ${target.circuito_id}::uuid
                AND alcance = ${targetAlcance}::text
                AND zone_id = ${target.zone_id}::uuid
                AND termino_at IS NULL
                AND anulado_at IS NULL
            `);
            // Si el circuito quedó sin ubicaciones abiertas ni intervenciones pendientes, cerrar el circuito en base.circuitos
            const remainingUbi = await tx
                .select({ id: schema_js_1.ubicacion.id })
                .from(schema_js_1.ubicacion)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.circuitoId, target.circuito_id), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.anuladoAt)))
                .limit(1);
            const remainingIv = await tx
                .select({ id: schema_js_1.circuitosIntervenciones.id })
                .from(schema_js_1.circuitosIntervenciones)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.circuitoId, target.circuito_id), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.terminoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.anuladoAt)))
                .limit(1);
            if (remainingUbi.length === 0 && remainingIv.length === 0) {
                await tx
                    .update(schema_js_1.circuitos)
                    .set({
                    egresoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.circuitos.ingresoAt})`,
                    cierreMotivo: 'EGRESO',
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, target.circuito_id), (0, drizzle_orm_1.isNull)(schema_js_1.circuitos.egresoAt)));
            }
            return {
                holdId,
                circuitoId: String(target.circuito_id),
                zoneId: String(target.zone_id),
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return deleted;
    }
    /**
     * Completa la intervención individual de un encargado en base.circuitos_intervenciones (Checkbox propio).
     * 100% desacoplado de la ubicación física en base.procesos: funciona incluso si es el único o último pendiente.
     */
    async completarAsignacionZona(intervencionOrProcesoId, actorUsuarioId) {
        const { index } = await this.ensureRuntimeIndex();
        const actorMeta = actorUsuarioId
            ? await this.resolveTallerActorMeta(actorUsuarioId, index)
            : null;
        if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
            throw new ForbiddenError('Solo un Encargado de Zona autenticado puede completar su intervención mediante checkbox.');
        }
        const result = await this.runWriteTx(async (tx) => {
            let targetRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, encargado_id, empezo_at, termino_at, anulado_at
            FROM base.circuitos_intervenciones
            WHERE id = ${intervencionOrProcesoId}::uuid
            FOR UPDATE`);
            // Fallback por proceso_id si el cliente envió el id de la card física en lugar del id de la intervención
            if (targetRes.rows.length === 0) {
                const procRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT circuito_id, alcance, zone_id
                FROM base.ubicacion
                WHERE id = ${intervencionOrProcesoId}::uuid
                LIMIT 1`);
                if (procRes.rows.length > 0) {
                    const pr = procRes.rows[0];
                    targetRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, encargado_id, empezo_at, termino_at, anulado_at
                    FROM base.circuitos_intervenciones
                    WHERE circuito_id = ${pr.circuito_id}::uuid
                      AND alcance = ${normalizeProcesoAlcance(pr.alcance)}::text
                      AND zone_id = ${pr.zone_id}::uuid
                      AND encargado_id = ${actorMeta.id}::uuid
                      AND anulado_at IS NULL
                    LIMIT 1
                    FOR UPDATE`);
                }
            }
            if (targetRes.rows.length === 0) {
                throw new NotFoundError(`Intervención (${intervencionOrProcesoId}) no encontrada.`);
            }
            const target = targetRes.rows[0];
            if (target.anulado_at) {
                throw new ConflictError('La intervención fue anulada.');
            }
            if (target.termino_at) {
                throw new ConflictError('Esta intervención ya fue marcada como terminada.');
            }
            if (!actorMeta.zone_id || actorMeta.zone_id !== target.zone_id) {
                throw new ForbiddenError('No pertenecés a la zona de esta intervención.');
            }
            if (target.encargado_id !== actorMeta.id) {
                throw new ForbiddenError('Solo podés marcar como terminada tu propia intervención.');
            }
            const [updatedIv] = await tx
                .update(schema_js_1.circuitosIntervenciones)
                .set({
                terminoAt: (0, drizzle_orm_1.sql) `now()`,
                completadoPorId: actorMeta.id,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.id, target.id))
                .returning();
            return {
                completedIntervencionId: updatedIv.id,
                completedProcesoId: updatedIv.id,
                zoneId: String(target.zone_id),
                termino_at: updatedIv.terminoAt ? updatedIv.terminoAt.toISOString() : new Date().toISOString(),
                delegatedTo: null,
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return result;
    }
    /**
     * Activa una tarjeta PENDIENTE -> RESERVADO (llegada_zona_at) o TRABAJANDO (ingreso_box_at) en base.ubicacion.
     * - Si holdId está en base.ubicacion (vista_pendiente_taller = true dentro de la misma zona), conserva llegada_zona_at original.
     * - Si holdId está en base.circuitos_intervenciones, valida bloqueo estricto inter-zona (409 si está activa en otra zona) e inserta la fila en base.ubicacion.
     */
    async activarHold(holdId, boxId, iniciarInmediato = false, actorUsuarioId, estado) {
        const { index } = await this.ensureRuntimeIndex();
        const actorMeta = actorUsuarioId
            ? await this.resolveTallerActorMeta(actorUsuarioId, index)
            : null;
        const res = await this.runWriteTx(async (tx) => {
            const resolveBoxPlacement = (targetZoneId, fallbackBoxId = null) => {
                if (actorMeta && (!actorMeta.zone_id || actorMeta.zone_id !== targetZoneId)) {
                    throw new ForbiddenError('Permiso denegado: solo podés operar boxes dentro de tu zona asignada.');
                }
                let targetBoxId = boxId || fallbackBoxId || null;
                if (!targetBoxId) {
                    const firstZoneBox = Array.from(index.boxesMap.entries()).find(([, b]) => b.zone_id === targetZoneId);
                    if (firstZoneBox)
                        targetBoxId = firstZoneBox[0];
                }
                if (!targetBoxId) {
                    throw new ConflictError('Debe seleccionar un Box válido para confirmar el ingreso desde PREASIGNADO.');
                }
                const boxInfo = index.boxesMap.get(targetBoxId);
                if (!boxInfo) {
                    throw new NotFoundError(`El Box indicado (${targetBoxId}) no existe en base.boxes.`);
                }
                if (actorMeta && boxInfo.zone_id !== targetZoneId) {
                    throw new ForbiddenError('Permiso denegado: el box destino no pertenece a la zona asignada.');
                }
                const resolvedEstado = estado ?? 'adentro';
                this.assertBoxAllowsEstado(index, targetBoxId, resolvedEstado);
                return { targetBoxId, boxInfo, resolvedEstado, usuariosIds: [] };
            };
            const existingUbiRes = await tx.execute((0, drizzle_orm_1.sql) `
              SELECT id, circuito_id, alcance, zone_id, box_id, estado, usuarios_ids,
                     llegada_zona_at, ingreso_box_at, salida_at, vista_pendiente_taller, anulado_at
              FROM base.ubicacion
              WHERE id = ${holdId}::uuid
              FOR UPDATE
            `);
            let activated = null;
            let circ = null;
            if (existingUbiRes.rows.length > 0) {
                const ubi = existingUbiRes.rows[0];
                if (ubi.anulado_at || ubi.salida_at) {
                    throw new ConflictError('No se puede activar una estadía finalizada o anulada.');
                }
                const ubiAlcance = normalizeProcesoAlcance(ubi.alcance);
                const [foundCirc] = await tx
                    .select({
                    id: schema_js_1.circuitos.id,
                    parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                    tractorId: schema_js_1.circuitos.tractorId,
                    semiId: schema_js_1.circuitos.semiId,
                    desenganchado: schema_js_1.circuitos.desenganchado,
                    desunionAt: schema_js_1.circuitos.desunionAt,
                    egresoAt: schema_js_1.circuitos.egresoAt,
                })
                    .from(schema_js_1.circuitos)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, ubi.circuito_id))
                    .limit(1);
                if (!isCircuitoAbierto(foundCirc)) {
                    throw new ConflictError('No se puede activar una preasignación cuyo circuito está cerrado.');
                }
                circ = foundCirc;
                if (actorMeta && (!actorMeta.zone_id || actorMeta.zone_id !== ubi.zone_id)) {
                    throw new ForbiddenError('Permiso denegado: solo usuarios de esta zona pueden mover unidades desde Pendiente.');
                }
                await this.assertSinProcesoActivoColision(tx, {
                    circuitoId: ubi.circuito_id,
                    alcance: ubiAlcance,
                    excludeProcesoId: ubi.id,
                });
                if (!iniciarInmediato) {
                    const [reserved] = await tx
                        .update(schema_js_1.ubicacion)
                        .set({
                        zoneId: ubi.zone_id,
                        boxId: null,
                        estado: null,
                        usuariosIds: [],
                        vistaPendienteTaller: false,
                        ingresoBoxAt: null,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, ubi.id))
                        .returning();
                    activated = reserved;
                }
                else {
                    const placement = resolveBoxPlacement(ubi.zone_id, ubi.box_id);
                    await this.assertBoxSlotCapacityTx(tx, index, placement.targetBoxId, placement.resolvedEstado, ubi.id);
                    const mergedUsers = placement.usuariosIds;
                    const [started] = await tx
                        .update(schema_js_1.ubicacion)
                        .set({
                        zoneId: placement.boxInfo.zone_id,
                        boxId: placement.targetBoxId,
                        estado: placement.resolvedEstado,
                        usuariosIds: mergedUsers,
                        vistaPendienteTaller: false,
                        ingresoBoxAt: (0, drizzle_orm_1.sql) `GREATEST(clock_timestamp(), ${schema_js_1.ubicacion.llegadaZonaAt})`,
                        ingresoBoxPorId: actorMeta?.id || null,
                        ultimoUsuarioId: actorMeta?.id || actorUsuarioId || null,
                        ultimoUsuarioOrigen: actorMeta ? 'taller' : 'coordinacion',
                        ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, ubi.id))
                        .returning();
                    activated = started;
                }
            }
            else {
                const ivLocked = await tx.execute((0, drizzle_orm_1.sql) `
                  SELECT id, circuito_id, alcance, zone_id, anulado_at, asignado_at
                  FROM base.circuitos_intervenciones
                  WHERE id = ${holdId}::uuid
                  FOR UPDATE
                `);
                if (ivLocked.rows.length === 0) {
                    throw new NotFoundError(`Preasignación (${holdId}) no encontrada en base.circuitos_intervenciones.`);
                }
                const iv = ivLocked.rows[0];
                const ivAlcance = normalizeProcesoAlcance(iv.alcance);
                if (iv.anulado_at) {
                    throw new ConflictError('No se puede activar una preasignación deshecha.');
                }
                const [foundCirc] = await tx
                    .select({
                    id: schema_js_1.circuitos.id,
                    parentCircuitoId: schema_js_1.circuitos.parentCircuitoId,
                    tractorId: schema_js_1.circuitos.tractorId,
                    semiId: schema_js_1.circuitos.semiId,
                    desenganchado: schema_js_1.circuitos.desenganchado,
                    desunionAt: schema_js_1.circuitos.desunionAt,
                    egresoAt: schema_js_1.circuitos.egresoAt,
                })
                    .from(schema_js_1.circuitos)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, iv.circuito_id))
                    .limit(1)
                    .for('update');
                if (!isCircuitoAbierto(foundCirc)) {
                    throw new ConflictError('No se puede activar una preasignación cuyo circuito está cerrado.');
                }
                circ = foundCirc;
                if (actorMeta && (!actorMeta.zone_id || actorMeta.zone_id !== iv.zone_id)) {
                    throw new ForbiddenError('Permiso denegado: solo usuarios de esta zona pueden mover unidades desde Pendiente.');
                }
                // Bloqueo estricto inter-zona: no puede sacarse una unidad activa de otra zona
                await this.assertUnidadDisponibleParaZona(tx, {
                    circuitoId: iv.circuito_id,
                    alcance: ivAlcance,
                    targetZoneId: iv.zone_id,
                    index,
                });
                const sameZoneOpenRes = await tx.execute((0, drizzle_orm_1.sql) `
                  SELECT id, zone_id, box_id, usuarios_ids, ingreso_box_at, vista_pendiente_taller, llegada_zona_at
                  FROM base.ubicacion
                  WHERE circuito_id = ${iv.circuito_id}::uuid
                    AND alcance = ${ivAlcance}::text
                    AND zone_id = ${iv.zone_id}::uuid
                    AND salida_at IS NULL
                    AND anulado_at IS NULL
                  LIMIT 1
                  FOR UPDATE
                `);
                if (sameZoneOpenRes.rows.length > 0) {
                    const openUbi = sameZoneOpenRes.rows[0];
                    if (!openUbi.ingreso_box_at && openUbi.vista_pendiente_taller) {
                        if (!iniciarInmediato) {
                            const [unhid] = await tx
                                .update(schema_js_1.ubicacion)
                                .set({ vistaPendienteTaller: false, updatedAt: (0, drizzle_orm_1.sql) `now()` })
                                .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, openUbi.id))
                                .returning();
                            activated = unhid;
                        }
                        else {
                            const placement = resolveBoxPlacement(iv.zone_id, openUbi.box_id);
                            await this.assertBoxSlotCapacityTx(tx, index, placement.targetBoxId, placement.resolvedEstado, openUbi.id);
                            const [started] = await tx
                                .update(schema_js_1.ubicacion)
                                .set({
                                boxId: placement.targetBoxId,
                                estado: placement.resolvedEstado,
                                usuariosIds: placement.usuariosIds,
                                vistaPendienteTaller: false,
                                ingresoBoxAt: (0, drizzle_orm_1.sql) `GREATEST(clock_timestamp(), ${schema_js_1.ubicacion.llegadaZonaAt})`,
                                ingresoBoxPorId: actorMeta?.id || null,
                                ultimoUsuarioId: actorMeta?.id || actorUsuarioId || null,
                                ultimoUsuarioOrigen: actorMeta ? 'taller' : 'coordinacion',
                                ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
                                updatedAt: (0, drizzle_orm_1.sql) `now()`,
                            })
                                .where((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.id, openUbi.id))
                                .returning();
                            activated = started;
                        }
                    }
                    else {
                        throw new ConflictError('La unidad ya posee una estadía física activa en esta zona.');
                    }
                }
                else if (!iniciarInmediato) {
                    await this.closeActiveEstacionamientoTx(tx, {
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        closedById: actorMeta?.id || actorUsuarioId || null,
                        closedByOrigen: actorMeta ? 'taller' : 'coordinacion',
                    });
                    const [inserted] = await tx
                        .insert(schema_js_1.ubicacion)
                        .values({
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        zoneId: iv.zone_id,
                        boxId: null,
                        estado: null,
                        usuariosIds: [],
                        vistaPendienteTaller: false,
                        llegadaZonaAt: (0, drizzle_orm_1.sql) `clock_timestamp()`,
                        llegadaPorId: actorMeta?.id || null,
                        ingresoBoxAt: null,
                        ultimoUsuarioId: actorMeta?.id || actorUsuarioId || null,
                        ultimoUsuarioOrigen: actorMeta ? 'taller' : 'coordinacion',
                        ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .returning();
                    activated = inserted;
                }
                else {
                    const placement = resolveBoxPlacement(iv.zone_id, null);
                    await this.assertBoxSlotCapacityTx(tx, index, placement.targetBoxId, placement.resolvedEstado, null);
                    await this.closeActiveEstacionamientoTx(tx, {
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        closedById: actorMeta?.id || actorUsuarioId || null,
                        closedByOrigen: actorMeta ? 'taller' : 'coordinacion',
                    });
                    const [inserted] = await tx
                        .insert(schema_js_1.ubicacion)
                        .values({
                        circuitoId: iv.circuito_id,
                        alcance: ivAlcance,
                        zoneId: placement.boxInfo.zone_id,
                        boxId: placement.targetBoxId,
                        estado: placement.resolvedEstado,
                        usuariosIds: placement.usuariosIds,
                        vistaPendienteTaller: false,
                        llegadaZonaAt: (0, drizzle_orm_1.sql) `clock_timestamp()`,
                        llegadaPorId: actorMeta?.id || null,
                        ingresoBoxAt: (0, drizzle_orm_1.sql) `clock_timestamp()`,
                        ingresoBoxPorId: actorMeta?.id || null,
                        ultimoUsuarioId: actorMeta?.id || actorUsuarioId || null,
                        ultimoUsuarioOrigen: actorMeta ? 'taller' : 'coordinacion',
                        ultimaInteraccionAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .returning();
                    activated = inserted;
                }
            }
            const vu = this.resolveVirtualUnit(index, circ.tractorId, circ.semiId);
            const idsToFetch = circ.parentCircuitoId
                ? [activated.circuitoId, circ.parentCircuitoId]
                : [activated.circuitoId];
            const notesMap = await this.fetchNotesMapByCircuitos(idsToFetch, index.usersMap);
            const mergedNotes = this.mergeCircuitoNotes(activated.circuitoId, circ.parentCircuitoId, notesMap);
            const coEncargadoMovedIds = await this.collectPendingCoEncargadosTx(tx, {
                circuitoId: activated.circuitoId,
                alcance: normalizeProcesoAlcance(activated.alcance),
                zoneId: activated.zoneId,
                excludeUserId: actorUsuarioId || null,
            });
            const activatedBoxInfo = activated.boxId ? index.boxesMap.get(activated.boxId) : null;
            return {
                ...activated,
                id: activated.id,
                proceso_id: activated.id,
                circuito_id: activated.circuitoId,
                zone_id: activated.zoneId,
                unidad_id: vu.unidad_id,
                tractor_id: circ.tractorId,
                semi_id: circ.semiId,
                box_id: activated.boxId,
                box_name: activatedBoxInfo?.box_name || '',
                estado: this.normalizeBoxEstado(activated.estado),
                encargado_id: null,
                encargado_nombre: null,
                llegada_at: activated.llegadaZonaAt.toISOString(),
                inicio_at: activated.ingresoBoxAt ? activated.ingresoBoxAt.toISOString() : null,
                salida_at: activated.salidaAt ? activated.salidaAt.toISOString() : null,
                notes: mergedNotes,
                ...(coEncargadoMovedIds.length > 0 ? { coEncargadoMovedIds } : {}),
            };
        });
        this.invalidate();
        const snap = await this.hydrateBoard();
        if (Array.isArray(res?.coEncargadoMovedIds) && res.coEncargadoMovedIds.length > 0) {
            res.movedNotificationContext = this.buildMovedNotificationContext(snap, {
                procesoId: res.proceso_id,
                circuitoId: res.circuito_id,
                zoneId: res.zone_id,
                boxId: res.box_id || null,
                boxName: res.box_name || '',
                estado: res.estado || null,
                stage: res.inicio_at ? 'INICIO' : 'LLEGADA',
            });
        }
        return res;
    }
    /**
     * Autenticación delegada a planeacionAuthService.js.
     */
    loginUsuarioTaller(nombreUsuario, password) {
        return (0, planeacionAuthService_js_1.loginUsuarioTaller)(nombreUsuario, password);
    }
    verificarAccesoTaller(userId, bypassCache = false) {
        return (0, planeacionAuthService_js_1.verificarAccesoTaller)(userId, bypassCache || !this.isCatalogFresh() ? null : this.runtimeIndex);
    }
    loginUserCoordinacion(nombreUsuario, password) {
        return (0, planeacionAuthService_js_1.loginUserCoordinacion)(nombreUsuario, password);
    }
    verificarAccesoCoordinacion(userId, bypassCache = false) {
        return (0, planeacionAuthService_js_1.verificarAccesoCoordinacion)(userId, bypassCache || !this.isCatalogFresh() ? null : this.runtimeIndex);
    }
    /**
     * Reordena atómicamente los procesos PREASIGNADO de un circuito abierto (exclusivo user_coordinacion).
     * Usa bloqueo FOR UPDATE sobre base.circuitos y 1 único UPDATE ... FROM unnest() WITH ORDINALITY.
     */
    async reordenarProcesosCircuito(circuitoId, procesoIds) {
        const uniqueRequestedIds = [];
        const seenIds = new Set();
        for (const rawId of procesoIds) {
            const id = String(rawId || '').trim();
            if (id && !seenIds.has(id)) {
                seenIds.add(id);
                uniqueRequestedIds.push(id);
            }
        }
        if (uniqueRequestedIds.length === 0) {
            throw new ConflictError('Se requiere al menos un procesoId preasignado para reordenar.');
        }
        await this.runWriteTx(async (tx) => {
            const lockRes = await tx.execute((0, drizzle_orm_1.sql) `
        SELECT id, egreso_at
        FROM base.circuitos
        WHERE id = ${circuitoId}::uuid
        FOR UPDATE
      `);
            const circRow = (lockRes.rows?.[0] || null);
            if (!circRow) {
                throw new NotFoundError(`Circuito (${circuitoId}) no encontrado.`);
            }
            if (!isCircuitoAbierto(circRow)) {
                throw new ConflictError('No se puede reordenar un circuito cerrado.');
            }
            const activeOrDoneRes = await tx
                .select({ id: schema_js_1.ubicacion.id })
                .from(schema_js_1.ubicacion)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.ubicacion.circuitoId, circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.ubicacion.anuladoAt), (0, drizzle_orm_1.inArray)(schema_js_1.ubicacion.id, uniqueRequestedIds)))
                .limit(1);
            if (activeOrDoneRes.length > 0) {
                throw new ConflictError('Solo los procesos PREASIGNADO pueden reordenarse; los procesos en curso o terminados son inmutables.');
            }
            const openIvs = await tx
                .select({
                id: schema_js_1.circuitosIntervenciones.id,
                alcance: schema_js_1.circuitosIntervenciones.alcance,
                zoneId: schema_js_1.circuitosIntervenciones.zoneId,
                orden: schema_js_1.circuitosIntervenciones.orden,
                asignadoAt: schema_js_1.circuitosIntervenciones.asignadoAt,
            })
                .from(schema_js_1.circuitosIntervenciones)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitosIntervenciones.circuitoId, circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.terminoAt), (0, drizzle_orm_1.isNull)(schema_js_1.circuitosIntervenciones.anuladoAt)))
                .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.circuitosIntervenciones.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.asignadoAt), (0, drizzle_orm_1.asc)(schema_js_1.circuitosIntervenciones.id));
            const ivIdsByGroup = new Map();
            const groupKeyByIvId = new Map();
            for (const iv of openIvs) {
                const gk = `${normalizeProcesoAlcance(iv.alcance)}:${iv.zoneId}`;
                const list = ivIdsByGroup.get(gk) || [];
                list.push(iv.id);
                ivIdsByGroup.set(gk, list);
                groupKeyByIvId.set(iv.id, gk);
            }
            const orderedGroupKeys = [];
            const seenGroups = new Set();
            for (const reqId of uniqueRequestedIds) {
                const gk = groupKeyByIvId.get(reqId);
                if (!gk) {
                    throw new NotFoundError(`El proceso (${reqId}) no pertenece al circuito (${circuitoId}) o fue anulado.`);
                }
                if (!seenGroups.has(gk)) {
                    seenGroups.add(gk);
                    orderedGroupKeys.push(gk);
                }
            }
            for (const gk of ivIdsByGroup.keys()) {
                if (!seenGroups.has(gk)) {
                    seenGroups.add(gk);
                    orderedGroupKeys.push(gk);
                }
            }
            const flatIds = [];
            const flatOrds = [];
            orderedGroupKeys.forEach((gk, idx) => {
                const ord = idx + 1;
                const rowIds = ivIdsByGroup.get(gk) || [];
                for (const id of rowIds) {
                    flatIds.push(id);
                    flatOrds.push(ord);
                }
            });
            if (flatIds.length > 0) {
                const pgIdsLiteral = `{${flatIds.join(',')}}`;
                const pgOrdsLiteral = `{${flatOrds.join(',')}}`;
                await tx.execute((0, drizzle_orm_1.sql) `
                  UPDATE base.circuitos_intervenciones ci
                  SET orden = u.ord::smallint,
                      updated_at = now()
                  FROM unnest(${pgIdsLiteral}::uuid[], ${pgOrdsLiteral}::smallint[]) AS u(id, ord)
                  WHERE ci.id = u.id
                    AND ci.circuito_id = ${circuitoId}::uuid
                    AND ci.termino_at IS NULL
                    AND ci.anulado_at IS NULL
                `);
            }
        });
        this.invalidate(false);
        const snapshot = await this.hydrateBoard(false);
        return {
            circuitoId,
            timeline: snapshot.circuitos_timelines[circuitoId] || [],
        };
    }
    resolveSeguimientoWindowStart(periodo) {
        const clean = String(periodo || 'semana').trim().toLowerCase();
        const now = new Date();
        if (clean === 'dia') {
            const start = new Date(now);
            start.setHours(0, 0, 0, 0);
            return { periodo: 'dia', since: start };
        }
        if (clean === 'mes') {
            return { periodo: 'mes', since: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) };
        }
        return { periodo: 'semana', since: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) };
    }
    /**
     * Ruta oculta de Seguimiento & Ranking (100% Read-Only · Supervisión / Coordinación):
     * - Circuitos activos ("Colgados") desde Hot RAM C1 con circuito, zona, box, tiempo y último usuario.
     * - Ranking gamificado de asignaciones y cumplimientos por user UUID (C2 On-Demand, sin porcentajes).
     */
    async getSeguimientoOverview({ periodo = 'semana', zoneId = null } = {}) {
        const snapshot = await this.getBoardSnapshot();
        const { index } = await this.ensureRuntimeIndex();
        const { periodo: normPeriodo, since } = this.resolveSeguimientoWindowStart(periodo);
        const cleanZoneId = zoneId && typeof zoneId === 'string' && zoneId.trim() ? zoneId.trim() : null;
        const sinceIso = since.toISOString();

        // 1. Circuitos activos desde Hot RAM C1 ("Colgados": circuito activo + zona + box + tiempo + último user)
        const circuitosById = new Map();
        for (const c of snapshot.circuitos_abiertos || []) {
            circuitosById.set(c.circuito_id, c);
        }
        const activosByCircuito = new Set();
        const circuitosActivos = [];

        for (const a of snapshot.activos || []) {
            if (cleanZoneId && a.zone_id !== cleanZoneId)
                continue;
            activosByCircuito.add(a.circuito_id);
            const circ = circuitosById.get(a.circuito_id);
            let estadoUbicacion = 'EN_ZONA';
            if (a.estado_proceso === 'EN_PROCESO') {
                estadoUbicacion = a.estado === 'afuera' ? 'AFUERA' : 'ADENTRO';
            }
            else if (a.estado_proceso === 'FINALIZADO') {
                estadoUbicacion = a.entregado_at ? 'ENTREGADO' : 'TERMINADO_SIN_ENTREGA';
            }
            const desdeAt = a.estado_proceso === 'FINALIZADO'
                ? (a.salida_at || a.inicio_at || a.llegada_at)
                : a.estado_proceso === 'EN_PROCESO'
                    ? (a.inicio_at || a.llegada_at)
                    : a.llegada_at;
            const ultimaInteraccionAt = a.ultima_interaccion_at || desdeAt || circ?.ingreso_at || new Date().toISOString();
            const fallbackUserId = a.ultimo_usuario_id || a.usuarios_ids?.[0] || circ?.alta_encargado_id || circ?.alta_coord_id || null;
            const ultimoUsuarioNombre = a.ultimo_usuario_nombre ||
                (fallbackUserId ? index.usersMap.get(fallbackUserId) || null : null) ||
                a.ubicacion_responsable ||
                circ?.alta_actor_nombre ||
                'Sin registro';
            const ultimoUsuarioRol = a.ultimo_usuario_rol ||
                (fallbackUserId && index.coordUserIds.has(fallbackUserId)
                    ? 'coordinacion'
                    : fallbackUserId
                        ? index.tallerUsersMetaMap.get(fallbackUserId)?.rol || null
                        : null);
            circuitosActivos.push({
                circuito_id: a.circuito_id,
                proceso_id: a.proceso_id,
                alcance: a.alcance || 'CONJUNTO',
                tractor_plate: a.tractor_plate || '',
                semi_plate: a.semi_plate || '',
                tractor_n: a.tractor_n ?? null,
                semi_n: a.semi_n ?? null,
                zone_id: a.zone_id,
                zone_name: a.zone_name || 'Sin Zona',
                box_id: a.box_id || null,
                box_name: a.box_name || null,
                estado_ubicacion: estadoUbicacion,
                desde_at: desdeAt || ultimaInteraccionAt,
                ingreso_circuito_at: circ?.ingreso_at || desdeAt || ultimaInteraccionAt,
                ultima_interaccion_at: ultimaInteraccionAt,
                ultimo_usuario_id: fallbackUserId,
                ultimo_usuario_nombre: ultimoUsuarioNombre,
                ultimo_usuario_rol: ultimoUsuarioRol,
                notes: Array.isArray(a.notes) ? a.notes : [],
                notes_count: a.notes_count ?? (Array.isArray(a.notes) ? a.notes.length : 0),
            });
        }

        // Incluir circuitos abiertos sin estadía física actual (en planta / solo preasignados) si no se filtra por zona física
        if (!cleanZoneId) {
            for (const circ of snapshot.circuitos_abiertos || []) {
                if (activosByCircuito.has(circ.circuito_id))
                    continue;
                const actorId = circ.alta_encargado_id || circ.alta_coord_id || null;
                const actorRol = circ.alta_coord_id
                    ? 'coordinacion'
                    : circ.alta_encargado_id
                        ? index.tallerUsersMetaMap.get(circ.alta_encargado_id)?.rol || 'encargado_zona'
                        : null;
                const pendingHolds = (snapshot.holds || []).filter((h) => h.circuito_id === circ.circuito_id);
                const firstHold = pendingHolds[0] || null;
                const isEstacionado = Boolean(circ.estacionamiento_nombre);
                const parkLabel = isEstacionado ? `Estacionado · ${circ.estacionamiento_nombre}` : null;
                circuitosActivos.push({
                    circuito_id: circ.circuito_id,
                    proceso_id: firstHold?.hold_id || circ.circuito_id,
                    alcance: 'CONJUNTO',
                    tractor_plate: circ.tractor_plate || '',
                    semi_plate: circ.semi_plate || '',
                    tractor_n: circ.tractor_n ?? null,
                    semi_n: circ.semi_n ?? null,
                    zone_id: firstHold?.zone_id || null,
                    zone_name: firstHold?.zone_name
                        ? isEstacionado
                            ? `${firstHold.zone_name} (Preasignado · ${parkLabel})`
                            : `${firstHold.zone_name} (Preasignado)`
                        : parkLabel || 'En Planta (Sin ubicación)',
                    box_id: null,
                    box_name: null,
                    estado_ubicacion: isEstacionado ? 'ESTACIONADO' : 'SIN_UBICACION',
                    desde_at: circ.estacionado_at || circ.ingreso_at,
                    ingreso_circuito_at: circ.ingreso_at,
                    ultima_interaccion_at: circ.estacionado_at || circ.ingreso_at,
                    ultimo_usuario_id: actorId,
                    ultimo_usuario_nombre: circ.estacionado_por_nombre || circ.alta_actor_nombre || (actorId ? index.usersMap.get(actorId) || 'Sin registro' : 'Sin registro'),
                    ultimo_usuario_rol: actorRol,
                    notes: Array.isArray(circ.notes) ? circ.notes : [],
                    notes_count: circ.notes_count ?? (Array.isArray(circ.notes) ? circ.notes.length : 0),
                });
            }
        }

        // Ordenar por mayor tiempo sin movimiento (más antiguo arriba para detectar colgados)
        circuitosActivos.sort((a, b) => new Date(a.ultima_interaccion_at).getTime() - new Date(b.ultima_interaccion_at).getTime());

        // 2. Ranking de asignaciones y cumplimientos por user UUID (C2 On-Demand indexado, cero porcentajes)
        const [ubiDoneRes, ivDoneRes, ubiActiveRes, ivActiveRes, entregasRes] = await Promise.all([
            index_js_1.pool.query(
                `SELECT
                   u.id,
                   u.zone_id,
                   u.ingreso_box_at,
                   u.llegada_zona_at,
                   u.salida_at,
                   u.salida_por_id,
                   u.usuarios_ids
                 FROM base.ubicacion u
                 WHERE u.salida_at IS NOT NULL
                   AND u.anulado_at IS NULL
                   AND u.estacionamiento_id IS NULL
                   AND u.salida_at >= $1::timestamptz
                   AND ($2::uuid IS NULL OR u.zone_id = $2::uuid)
                 ORDER BY u.salida_at DESC`,
                [sinceIso, cleanZoneId]
            ),
            index_js_1.pool.query(
                `SELECT
                   ci.id,
                   ci.zone_id,
                   ci.encargado_id,
                   ci.completado_por_id,
                   ci.asignado_at,
                   ci.termino_at
                 FROM base.circuitos_intervenciones ci
                 WHERE ci.termino_at IS NOT NULL
                   AND ci.anulado_at IS NULL
                   AND ci.termino_at >= $1::timestamptz
                   AND ($2::uuid IS NULL OR ci.zone_id = $2::uuid)
                 ORDER BY ci.termino_at DESC`,
                [sinceIso, cleanZoneId]
            ),
            index_js_1.pool.query(
                `SELECT u.usuarios_ids, u.zone_id
                 FROM base.ubicacion u
                 JOIN base.circuitos c ON c.id = u.circuito_id
                 WHERE c.egreso_at IS NULL
                   AND u.salida_at IS NULL
                   AND u.anulado_at IS NULL
                   AND u.estacionamiento_id IS NULL
                   AND ($1::uuid IS NULL OR u.zone_id = $1::uuid)`,
                [cleanZoneId]
            ),
            index_js_1.pool.query(
                `SELECT ci.encargado_id, ci.zone_id
                 FROM base.circuitos_intervenciones ci
                 JOIN base.circuitos c ON c.id = ci.circuito_id
                 WHERE c.egreso_at IS NULL
                   AND ci.termino_at IS NULL
                   AND ci.anulado_at IS NULL
                   AND ci.encargado_id IS NOT NULL
                   AND ($1::uuid IS NULL OR ci.zone_id = $1::uuid)`,
                [cleanZoneId]
            ),
            index_js_1.pool.query(
                `SELECT u.entregado_por_id AS user_id, COUNT(*)::int AS cnt
                 FROM base.ubicacion u
                 WHERE u.entregado_at IS NOT NULL
                   AND u.anulado_at IS NULL
                   AND u.entregado_por_id IS NOT NULL
                   AND u.entregado_at >= $1::timestamptz
                   AND ($2::uuid IS NULL OR u.zone_id = $2::uuid)
                 GROUP BY u.entregado_por_id`,
                [sinceIso, cleanZoneId]
            ),
        ]);

        const statsByUser = new Map();
        const ensureUserStat = (u) => {
            let entry = statsByUser.get(u.id);
            if (!entry) {
                const boxMeta = u.box_id ? index.boxesMap.get(u.box_id) : null;
                const zId = u.zone_id || boxMeta?.zone_id || null;
                entry = {
                    user_id: u.id,
                    nombre_usuario: u.nombre_usuario,
                    rol: u.rol === 'encargado_zona' ? 'encargado_zona' : 'operario',
                    zone_id: zId,
                    zone_name: zId ? index.zonesMap.get(zId) || '' : '',
                    box_id: u.box_id || null,
                    box_name: boxMeta?.box_name || null,
                    completadas: 0,
                    asignadas_activas: 0,
                    entregas_confirmadas: 0,
                    racha_dias: 0,
                    tiempo_medio_min: null,
                    _durations: [],
                    _activeDays: new Set(),
                };
                statsByUser.set(u.id, entry);
            }
            return entry;
        };

        for (const u of snapshot.catalog.usuarios || []) {
            if (cleanZoneId && u.zone_id !== cleanZoneId)
                continue;
            ensureUserStat(u);
        }

        const recordCompletion = (uid, durMin, finishedAt) => {
            const st = statsByUser.get(uid);
            if (!st)
                return;
            st.completadas += 1;
            if (Number.isFinite(durMin) && durMin >= 0) {
                st._durations.push(durMin);
            }
            if (finishedAt) {
                const dayKey = new Date(finishedAt).toISOString().slice(0, 10);
                st._activeDays.add(dayKey);
            }
        };

        for (const row of ubiDoneRes.rows || []) {
            const startTs = row.ingreso_box_at || row.llegada_zona_at;
            const durMin = startTs && row.salida_at
                ? Math.max(0, Math.round((new Date(row.salida_at).getTime() - new Date(startTs).getTime()) / 60000))
                : null;
            const participants = new Set();
            if (Array.isArray(row.usuarios_ids)) {
                for (const uid of row.usuarios_ids) {
                    if (uid)
                        participants.add(String(uid));
                }
            }
            if (row.salida_por_id) {
                participants.add(String(row.salida_por_id));
            }
            for (const uid of participants) {
                recordCompletion(uid, durMin, row.salida_at);
            }
        }

        for (const row of ivDoneRes.rows || []) {
            const uid = row.completado_por_id || row.encargado_id;
            if (!uid)
                continue;
            const durMin = row.asignado_at && row.termino_at
                ? Math.max(0, Math.round((new Date(row.termino_at).getTime() - new Date(row.asignado_at).getTime()) / 60000))
                : null;
            recordCompletion(String(uid), durMin, row.termino_at);
        }

        for (const row of ubiActiveRes.rows || []) {
            if (!Array.isArray(row.usuarios_ids))
                continue;
            for (const uid of row.usuarios_ids) {
                const st = statsByUser.get(String(uid));
                if (st)
                    st.asignadas_activas += 1;
            }
        }

        for (const row of ivActiveRes.rows || []) {
            if (!row.encargado_id)
                continue;
            const st = statsByUser.get(String(row.encargado_id));
            if (st)
                st.asignadas_activas += 1;
        }

        for (const row of entregasRes.rows || []) {
            const st = statsByUser.get(String(row.user_id));
            if (st)
                st.entregas_confirmadas = Number(row.cnt || 0);
        }

        const ranking = Array.from(statsByUser.values())
            .map((st) => {
                const avgMin = st._durations.length > 0
                    ? Math.round(st._durations.reduce((acc, v) => acc + v, 0) / st._durations.length)
                    : null;
                return {
                    user_id: st.user_id,
                    nombre_usuario: st.nombre_usuario,
                    rol: st.rol,
                    zone_id: st.zone_id,
                    zone_name: st.zone_name,
                    box_id: st.box_id,
                    box_name: st.box_name,
                    completadas: st.completadas,
                    asignadas_activas: st.asignadas_activas,
                    entregas_confirmadas: st.entregas_confirmadas,
                    racha_dias: st._activeDays.size,
                    tiempo_medio_min: avgMin,
                };
            })
            .sort((a, b) => {
                if (b.completadas !== a.completadas)
                    return b.completadas - a.completadas;
                if (b.entregas_confirmadas !== a.entregas_confirmadas)
                    return b.entregas_confirmadas - a.entregas_confirmadas;
                if (b.racha_dias !== a.racha_dias)
                    return b.racha_dias - a.racha_dias;
                return a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' });
            });

        return {
            periodo: normPeriodo,
            desde_at: sinceIso,
            generated_at: new Date().toISOString(),
            zones: snapshot.catalog.zones,
            circuitos_activos: circuitosActivos,
            ranking,
        };
    }
    /**
     * Historial detallado C2 On-Demand por user UUID (asignaciones activas y procesos cumplidos).
     */
    async getSeguimientoHistorialUsuario(userId, { periodo = 'mes', limit = 40, offset = 0 } = {}) {
        const { index } = await this.ensureRuntimeIndex();
        const snapshot = await this.getBoardSnapshot();
        const userCatalog = (snapshot.catalog.usuarios || []).find((u) => u.id === userId) || null;
        if (!userCatalog) {
            throw new NotFoundError(`Usuario de taller (${userId}) no encontrado.`);
        }
        const { periodo: normPeriodo, since } = this.resolveSeguimientoWindowStart(periodo);
        const sinceIso = since.toISOString();
        const safeLimit = Math.max(1, Math.min(100, Number(limit) || 40));
        const safeOffset = Math.max(0, Number(offset) || 0);

        const histRes = await index_js_1.pool.query(
            `WITH items AS (
               SELECT
                 u.id AS item_id,
                 u.circuito_id,
                 'UBICACION'::text AS tipo,
                 u.zone_id,
                 u.box_id,
                 u.estado AS box_estado,
                 COALESCE(u.ingreso_box_at, u.llegada_zona_at) AS inicio_at,
                 u.salida_at AS fin_at,
                 CASE WHEN u.salida_at IS NOT NULL THEN 'CUMPLIDO' ELSE 'EN_CURSO' END AS estado_cumplimiento,
                 COALESCE(u.salida_at, u.ingreso_box_at, u.llegada_zona_at) AS sort_at
               FROM base.ubicacion u
               WHERE u.anulado_at IS NULL
                 AND u.estacionamiento_id IS NULL
                 AND (
                   $1::uuid = ANY(u.usuarios_ids)
                   OR u.salida_por_id = $1::uuid
                   OR u.ingreso_box_por_id = $1::uuid
                   OR u.llegada_por_id = $1::uuid
                   OR u.entregado_por_id = $1::uuid
                 )
                 AND COALESCE(u.salida_at, u.llegada_zona_at) >= $2::timestamptz
               UNION ALL
               SELECT
                 ci.id AS item_id,
                 ci.circuito_id,
                 'INTERVENCION'::text AS tipo,
                 ci.zone_id,
                 NULL::uuid AS box_id,
                 NULL::text AS box_estado,
                 ci.asignado_at AS inicio_at,
                 ci.termino_at AS fin_at,
                 CASE WHEN ci.termino_at IS NOT NULL THEN 'CUMPLIDO' ELSE 'EN_CURSO' END AS estado_cumplimiento,
                 COALESCE(ci.termino_at, ci.asignado_at) AS sort_at
               FROM base.circuitos_intervenciones ci
               WHERE ci.anulado_at IS NULL
                 AND (ci.encargado_id = $1::uuid OR ci.completado_por_id = $1::uuid)
                 AND COALESCE(ci.termino_at, ci.asignado_at) >= $2::timestamptz
             )
             SELECT
               i.item_id,
               i.circuito_id,
               i.tipo,
               i.zone_id,
               i.box_id,
               i.box_estado,
               i.inicio_at,
               i.fin_at,
               i.estado_cumplimiento,
               c.tractor_n,
               c.semi_n,
               t.dominio AS tractor_plate,
               s.dominio AS semi_plate
             FROM items i
             JOIN base.circuitos c ON c.id = i.circuito_id
             LEFT JOIN base.tractores t ON t.id = c.tractor_id
             LEFT JOIN base.semis s ON s.id = c.semi_id
             ORDER BY i.sort_at DESC, i.item_id DESC
             LIMIT $3 OFFSET $4`,
            [userId, sinceIso, safeLimit, safeOffset]
        );

        const boxMeta = userCatalog.box_id ? index.boxesMap.get(userCatalog.box_id) : null;
        const resolvedZoneId = userCatalog.zone_id || boxMeta?.zone_id || null;

        const items = (histRes.rows || []).map((r) => {
            const inicioIso = r.inicio_at ? new Date(r.inicio_at).toISOString() : null;
            const finIso = r.fin_at ? new Date(r.fin_at).toISOString() : null;
            const durMin = inicioIso && finIso
                ? Math.max(0, Math.round((new Date(finIso).getTime() - new Date(inicioIso).getTime()) / 60000))
                : null;
            const bInfo = r.box_id ? index.boxesMap.get(r.box_id) : null;
            return {
                item_id: String(r.item_id),
                circuito_id: String(r.circuito_id),
                tipo: r.tipo,
                tractor_plate: r.tractor_plate || '',
                semi_plate: r.semi_plate || '',
                tractor_n: r.tractor_n ?? null,
                semi_n: r.semi_n ?? null,
                zone_name: r.zone_id ? index.zonesMap.get(r.zone_id) || '' : '',
                box_name: bInfo?.box_name || null,
                box_estado: r.box_estado || null,
                inicio_at: inicioIso,
                fin_at: finIso,
                duracion_min: durMin,
                estado_cumplimiento: r.estado_cumplimiento,
            };
        });

        return {
            periodo: normPeriodo,
            usuario: {
                user_id: userCatalog.id,
                nombre_usuario: userCatalog.nombre_usuario,
                rol: userCatalog.rol === 'encargado_zona' ? 'encargado_zona' : 'operario',
                zone_id: resolvedZoneId,
                zone_name: resolvedZoneId ? index.zonesMap.get(resolvedZoneId) || '' : '',
                box_id: userCatalog.box_id || null,
                box_name: boxMeta?.box_name || null,
            },
            items,
            limit: safeLimit,
            offset: safeOffset,
        };
    }
}
exports.hotRamBaseService = new HotRamBaseService();
