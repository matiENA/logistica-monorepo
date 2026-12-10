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
const WEEKLY_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000; // Chequeo diario (archiva circuitos > 7 días)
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
    sweepTimer = null;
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
            operarios: catalog.usuarios
                .filter((u) => u.rol === 'operario')
                .map((u) => ({ id: u.id, box_id: u.box_id, zone_id: u.zone_id })),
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
        const operariosByBox = new Map();
        const unassignedOperariosByZone = new Map();
        for (const u of catalog.usuarios) {
            if (u.rol !== 'operario')
                continue;
            const entry = { id: u.id, nombre_usuario: u.nombre_usuario };
            const assignedBoxes = u.box_ids && u.box_ids.length > 0 ? u.box_ids : u.box_id ? [u.box_id] : [];
            if (assignedBoxes.length > 0) {
                for (const bid of assignedBoxes) {
                    const list = operariosByBox.get(bid);
                    if (list) {
                        if (!list.some((item) => item.id === entry.id))
                            list.push(entry);
                    }
                    else {
                        operariosByBox.set(bid, [entry]);
                    }
                }
            }
            else if (u.zone_id) {
                const list = unassignedOperariosByZone.get(u.zone_id);
                if (list)
                    list.push(entry);
                else
                    unassignedOperariosByZone.set(u.zone_id, [entry]);
            }
        }
        for (const list of operariosByBox.values()) {
            list.sort((a, b) => a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' }));
        }
        for (const list of unassignedOperariosByZone.values()) {
            list.sort((a, b) => a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' }));
        }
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
                    operarios: operariosByBox.get(b.id) || [],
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
                    operarios: unassignedOperariosByZone.get(z.id) || [],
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
    groupZoneVisits(rows) {
        const sorted = [...rows].sort((a, b) => {
            const aSalida = a.salidaAt ?? a.salida_at;
            const bSalida = b.salidaAt ?? b.salida_at;
            const stageRank = (row) => (row.salidaAt ?? row.salida_at) ? 0 : !this.isRowPendingAny(row) ? 1 : 2;
            const rDiff = stageRank(a) - stageRank(b);
            if (rDiff !== 0)
                return rDiff;
            if (stageRank(a) === 2) {
                const oA = a.orden ?? Number.MAX_SAFE_INTEGER;
                const oB = b.orden ?? Number.MAX_SAFE_INTEGER;
                if (oA !== oB)
                    return oA - oB;
            }
            const tA = new Date(aSalida || a.ingresoBoxAt || a.ingreso_box_at || a.llegadaZonaAt || a.llegada_zona_at || a.pendienteAt || a.pendiente_at).getTime();
            const tB = new Date(bSalida || b.ingresoBoxAt || b.ingreso_box_at || b.llegadaZonaAt || b.llegada_zona_at || b.pendienteAt || b.pendiente_at).getTime();
            if (tA !== tB)
                return tA - tB;
            return String(a.id).localeCompare(String(b.id));
        });
        const visits = [];
        for (const row of sorted) {
            const prevVisit = visits[visits.length - 1];
            const rowZoneId = row.zoneId ?? row.zone_id;
            const prevZoneId = prevVisit ? (prevVisit[0].zoneId ?? prevVisit[0].zone_id) : null;
            const prevHasPending = prevVisit ? prevVisit.some((r) => this.isRowPendingAny(r)) : false;
            const prevHasActive = prevVisit ? prevVisit.some((r) => !(r.salidaAt ?? r.salida_at) && !this.isRowPendingAny(r)) : false;
            const prevEndedPartial = prevVisit ? prevVisit.some((r) => Boolean((r.salidaAt ?? r.salida_at) && (r.salioConPendientes ?? r.salio_con_pendientes))) : false;
            const rowIsPending = this.isRowPendingAny(row);
            const shouldSplit = !prevVisit ||
                prevZoneId !== rowZoneId ||
                prevEndedPartial ||
                (!prevHasActive && !prevHasPending && rowIsPending);
            if (!shouldSplit) {
                prevVisit.push(row);
            }
            else {
                visits.push([row]);
            }
        }
        return visits;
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
    buildRuntimeIndex(catalog, tractoresRows, semisRows, coordUsersRows, tallerUsersMetaRows) {
        const zonesMap = new Map();
        for (const z of catalog.zones)
            zonesMap.set(z.id, z.zone_name);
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
        const operariosByBoxMap = new Map();
        for (const u of catalog.usuarios) {
            if (u.rol !== 'operario')
                continue;
            const assigned = u.box_ids && u.box_ids.length > 0 ? u.box_ids : u.box_id ? [u.box_id] : [];
            const entry = { id: u.id, nombre_usuario: u.nombre_usuario };
            for (const bid of assigned) {
                const list = operariosByBoxMap.get(bid);
                if (list) {
                    if (!list.some((item) => item.id === entry.id))
                        list.push(entry);
                }
                else {
                    operariosByBoxMap.set(bid, [entry]);
                }
            }
        }
        for (const list of operariosByBoxMap.values()) {
            list.sort((a, b) => a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' }));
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
            boxesMap,
            usersMap,
            tallerUsersMetaMap,
            coordUsersMetaMap,
            operariosByBoxMap,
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
        const [tractoresRows, semisRows, unitsRows] = await Promise.all([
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
        ]);
        this.lastCatalogRefresh = Date.now();
        const trMap = new Map(tractoresRows.map((t) => [t.id, t.dominio || '']));
        const smMap = new Map(semisRows.map((s) => [s.id, s.dominio || '']));
        const catalog = {
            zones: zonesRows.map((z) => ({ id: z.id, zone_name: z.zoneName })),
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
     * Hidratación Hot RAM C1 V3:
     * 1 único RTT paralelo sobre base.circuitos (abiertos + padres de desunión) + base.procesos + base.procesos_notas.
     * 0 SQL JOINs repetitivos y 0 queries a catálogos o procesos_cold en warm hydrate.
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
                // Resolver catálogo primero (lotes <= 4) para no apilar 10 queries sobre un pool max=5
                const catalogBundle = shouldRefreshCatalog
                    ? await this.ensureRuntimeIndex(forceCatalog)
                    : { catalog: this.cachedCatalog, index: this.runtimeIndex };
                // En warm hydrate: 1 único roundtrip paralelo (3 queries: circuitos + procesos + notas)
                const [circuitoRows, openRows, openNotesRows] = await Promise.all([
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
                        id: schema_js_1.procesos.id,
                        circuitoId: schema_js_1.procesos.circuitoId,
                        alcance: schema_js_1.procesos.alcance,
                        zoneId: schema_js_1.procesos.zoneId,
                        orden: schema_js_1.procesos.orden,
                        pendienteAt: schema_js_1.procesos.pendienteAt,
                        llegadaZonaAt: schema_js_1.procesos.llegadaZonaAt,
                        boxId: schema_js_1.procesos.boxId,
                        estado: schema_js_1.procesos.estado,
                        ingresoBoxAt: schema_js_1.procesos.ingresoBoxAt,
                        usuariosIds: schema_js_1.procesos.usuariosIds,
                        encargadoId: schema_js_1.procesos.encargadoId,
                        encargadoAt: schema_js_1.procesos.encargadoAt,
                        encargadoConfirmadoAt: schema_js_1.procesos.encargadoConfirmadoAt,
                        salidaAt: schema_js_1.procesos.salidaAt,
                        salioConPendientes: schema_js_1.procesos.salioConPendientes,
                        entregadoAt: schema_js_1.procesos.entregadoAt,
                        entregadoPorId: schema_js_1.procesos.entregadoPorId,
                        entregadoDestinoZoneId: schema_js_1.procesos.entregadoDestinoZoneId,
                        anuladoAt: schema_js_1.procesos.anuladoAt,
                        anuladoOrigen: schema_js_1.procesos.anuladoOrigen,
                        anuladoPorId: schema_js_1.procesos.anuladoPorId,
                        updatedAt: schema_js_1.procesos.updatedAt,
                    })
                        .from(schema_js_1.procesos)
                        .where((0, drizzle_orm_1.sql) `${schema_js_1.procesos.circuitoId} IN (SELECT id FROM base.circuitos WHERE egreso_at IS NULL)`)
                        .orderBy((0, drizzle_orm_1.desc)(schema_js_1.procesos.pendienteAt)),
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
                // Agrupar notas compartidas por circuito_id (disponibles en todas las cards del circuito, incl. Doble Carta y padres)
                const notesByCircuito = new Map();
                for (const n of openNotesRows) {
                    const dto = this.mapNotaRow(n, index.usersMap);
                    const list = notesByCircuito.get(n.circuitoId);
                    if (list)
                        list.push(dto);
                    else
                        notesByCircuito.set(n.circuitoId, [dto]);
                }
                // Mapas en O(1) para Doble Carta (activos no finalizados) y Última Ubicación cerrada del circuito
                const activeUnfinalizedByAsset = new Map();
                const latestClosedByCircuito = new Map();
                const circuitosConPasoAbierto = new Set();
                const assetsConPasoAbierto = new Set();
                const latestClosedIdByCircuito = new Map();
                const latestClosedIdByAsset = new Map();
                const pasosCountByCircuito = new Map();
                const pasoActivoIdByCircuito = new Map();
                const pasoActivoIdByScope = new Map();
                const pasosConjuntoPausadosByCircuito = new Map();
                const latestClosedByScope = new Map();
                const latestClosedIdByScope = new Map();
                const circuitosConPasoAbiertoByScope = new Set();
                const pendingCountByScopeZone = new Map();
                const hasPartialExitByScopeZone = new Set();
                const rawTimelineByCircuito = new Map();
                for (const r of openRows) {
                    const circ = circuitoById.get(r.circuitoId);
                    if (!circ)
                        continue;
                    const rowAlcance = normalizeProcesoAlcance(r.alcance);
                    const scopeKey = `${r.circuitoId}:${rowAlcance}`;
                    const isPausedConjunto = Boolean(circ.desenganchado && rowAlcance === 'CONJUNTO' && !r.salidaAt && !r.anuladoAt);
                    if (isPausedConjunto) {
                        pasosConjuntoPausadosByCircuito.set(r.circuitoId, (pasosConjuntoPausadosByCircuito.get(r.circuitoId) || 0) + 1);
                        continue;
                    }
                    const isPhysicalInterrupted = Boolean(r.anuladoAt && (r.llegadaZonaAt || r.ingresoBoxAt || r.encargadoId));
                    // Un PREASIGNADO sin encargado asignado anulado nunca tuvo presencia física ni pedido asignado
                    if (r.anuladoAt && !isPhysicalInterrupted)
                        continue;
                    if (!r.anuladoAt) {
                        pasosCountByCircuito.set(r.circuitoId, (pasosCountByCircuito.get(r.circuitoId) || 0) + 1);
                    }
                    const boxInfo = r.boxId ? index.boxesMap.get(r.boxId) : null;
                    const zoneName = boxInfo?.zone_name || index.zonesMap.get(r.zoneId) || '';
                    const boxName = boxInfo?.box_name || '';
                    const encargadoNombre = r.encargadoId ? index.usersMap.get(r.encargadoId) || null : null;
                    const usuariosNombresList = Array.isArray(r.usuariosIds)
                        ? r.usuariosIds.map((uid) => index.usersMap.get(uid)).filter((n) => Boolean(n))
                        : [];
                    const responsableNombre = this.resolveResponsableLabel(encargadoNombre, usuariosNombresList);
                    const timelineStatus = r.salidaAt
                        ? (r.salioConPendientes ? 'SALIDA_CON_PENDIENTES' : 'TERMINADO')
                        : isPhysicalInterrupted
                            ? 'INTERRUMPIDO'
                            : this.isPendingRow(r)
                                ? 'PREASIGNADO'
                                : 'EN_CURSO';
                    const timelineSortTimeMs = r.salidaAt
                        ? r.salidaAt.getTime()
                        : isPhysicalInterrupted
                            ? r.anuladoAt.getTime()
                            : timelineStatus === 'EN_CURSO'
                                ? (r.ingresoBoxAt || r.llegadaZonaAt || r.pendienteAt).getTime()
                                : r.pendienteAt.getTime();
                    const timelineList = rawTimelineByCircuito.get(r.circuitoId);
                    const timelineEntry = {
                        proceso_id: r.id,
                        alcance: rowAlcance,
                        zone_id: r.zoneId,
                        zone_name: zoneName,
                        status: timelineStatus,
                        orden: r.orden ?? null,
                        pendiente_at: r.pendienteAt.toISOString(),
                        sortTimeMs: timelineSortTimeMs,
                        ...(encargadoNombre ? { encargado_nombre: encargadoNombre } : {}),
                        ...(r.encargadoConfirmadoAt
                            ? { encargado_confirmado_at: r.encargadoConfirmadoAt.toISOString() }
                            : {}),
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
                        if (affectsTractor)
                            assetsConPasoAbierto.add(`t_${circ.tractorId}`);
                        if (affectsSemi)
                            assetsConPasoAbierto.add(`s_${circ.semiId}`);
                        if (this.isPendingRow(r)) {
                            const scopeZoneKey = `${scopeKey}:${r.zoneId}`;
                            pendingCountByScopeZone.set(scopeZoneKey, (pendingCountByScopeZone.get(scopeZoneKey) || 0) + 1);
                        }
                        if (!this.isPendingRow(r)) {
                            pasoActivoIdByCircuito.set(r.circuitoId, r.id);
                            pasoActivoIdByScope.set(scopeKey, r.id);
                            const activeData = {
                                box_name: boxName || 'Sin Box',
                                zone_name: zoneName,
                                llegada_at: (r.llegadaZonaAt || r.pendienteAt).toISOString(),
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
                    }
                    else {
                        if (r.salidaAt && r.salioConPendientes) {
                            hasPartialExitByScopeZone.add(`${scopeKey}:${r.zoneId}`);
                        }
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
                const statusRank = {
                    TERMINADO: 0,
                    SALIDA_CON_PENDIENTES: 0,
                    INTERRUMPIDO: 0,
                    EN_CURSO: 1,
                    PREASIGNADO: 2,
                };
                const circuitos_timelines = {};
                const nextPreasignadoByCircuito = new Map();
                for (const [circId, steps] of rawTimelineByCircuito.entries()) {
                    steps.sort((a, b) => {
                        const rankDiff = statusRank[a.status] - statusRank[b.status];
                        if (rankDiff !== 0)
                            return rankDiff;
                        if (a.status === 'PREASIGNADO') {
                            const ordA = a.orden ?? Number.MAX_SAFE_INTEGER;
                            const ordB = b.orden ?? Number.MAX_SAFE_INTEGER;
                            if (ordA !== ordB)
                                return ordA - ordB;
                        }
                        if (a.sortTimeMs !== b.sortTimeMs)
                            return a.sortTimeMs - b.sortTimeMs;
                        return a.proceso_id.localeCompare(b.proceso_id);
                    });
                    const cleanSteps = steps.map(({ sortTimeMs: _drop, ...step }) => step);
                    circuitos_timelines[circId] = cleanSteps;
                    const firstPre = cleanSteps.find((s) => s.status === 'PREASIGNADO');
                    if (firstPre) {
                        nextPreasignadoByCircuito.set(circId, {
                            proceso_id: firstPre.proceso_id,
                            zone_id: firstPre.zone_id,
                            zone_name: firstPre.zone_name,
                            orden: firstPre.orden,
                        });
                    }
                }
                // Merge de cards por visita contigua (circuito_id, alcance, zone_id) en Hot RAM C1 (0 DDL)
                const skipMergedRowIds = new Set();
                const mergedAsignacionesByCanonicalId = new Map();
                const openRowsByScope = new Map();
                for (const r of openRows) {
                    if (r.anuladoAt)
                        continue;
                    const circ = circuitoById.get(r.circuitoId);
                    const rowAlcance = normalizeProcesoAlcance(r.alcance);
                    if (circ?.desenganchado && rowAlcance === 'CONJUNTO' && !r.salidaAt)
                        continue;
                    const scopeKey = `${r.circuitoId}:${rowAlcance}`;
                    const list = openRowsByScope.get(scopeKey);
                    if (list)
                        list.push(r);
                    else
                        openRowsByScope.set(scopeKey, [r]);
                }
                for (const rowsOfCirc of openRowsByScope.values()) {
                    if (rowsOfCirc.length <= 1)
                        continue;
                    const visits = this.groupZoneVisits(rowsOfCirc);
                    for (const visitRows of visits) {
                        if (visitRows.length <= 1)
                            continue;
                        const activeRow = visitRows.find((vr) => !vr.salidaAt && !this.isPendingRow(vr)) || null;
                        const pendingRows = visitRows.filter((vr) => this.isPendingRow(vr));
                        const closedRows = visitRows.filter((vr) => Boolean(vr.salidaAt));
                        let canonicalRow = activeRow;
                        if (!canonicalRow && pendingRows.length > 0) {
                            canonicalRow = [...pendingRows].sort((a, b) => {
                                const oA = a.orden ?? Number.MAX_SAFE_INTEGER;
                                const oB = b.orden ?? Number.MAX_SAFE_INTEGER;
                                if (oA !== oB)
                                    return oA - oB;
                                const pDiff = a.pendienteAt.getTime() - b.pendienteAt.getTime();
                                if (pDiff !== 0)
                                    return pDiff;
                                return a.id.localeCompare(b.id);
                            })[0];
                        }
                        if (!canonicalRow && closedRows.length > 0) {
                            canonicalRow = [...closedRows].sort((a, b) => (b.salidaAt?.getTime() || 0) - (a.salidaAt?.getTime() || 0))[0];
                        }
                        if (!canonicalRow)
                            continue;
                        const asignaciones = visitRows.map((vr) => ({
                            proceso_id: vr.id,
                            encargado_id: vr.encargadoId || null,
                            encargado_nombre: vr.encargadoId ? index.usersMap.get(vr.encargadoId) || null : null,
                            estado: vr.salidaAt
                                ? 'TERMINADO'
                                : !this.isPendingRow(vr)
                                    ? 'ACTIVO'
                                    : 'PENDIENTE',
                            es_titular_box: Boolean(activeRow && vr.id === activeRow.id),
                            pendiente_at: vr.pendienteAt.toISOString(),
                            llegada_at: vr.llegadaZonaAt ? vr.llegadaZonaAt.toISOString() : null,
                            inicio_at: vr.ingresoBoxAt ? vr.ingresoBoxAt.toISOString() : null,
                            salida_at: vr.salidaAt ? vr.salidaAt.toISOString() : null,
                            encargado_confirmado_at: vr.encargadoConfirmadoAt
                                ? vr.encargadoConfirmadoAt.toISOString()
                                : null,
                        }));
                        mergedAsignacionesByCanonicalId.set(canonicalRow.id, asignaciones);
                        for (const vr of visitRows) {
                            if (vr.id !== canonicalRow.id) {
                                skipMergedRowIds.add(vr.id);
                            }
                        }
                    }
                }
                const activos = [];
                const holds = [];
                for (const r of openRows) {
                    if (r.anuladoAt)
                        continue;
                    if (skipMergedRowIds.has(r.id))
                        continue;
                    const circ = circuitoById.get(r.circuitoId);
                    if (!circ)
                        continue;
                    const rowAlcance = normalizeProcesoAlcance(r.alcance);
                    if (circ.desenganchado && rowAlcance === 'CONJUNTO' && !r.salidaAt)
                        continue;
                    const scopeKey = `${r.circuitoId}:${rowAlcance}`;
                    const parentCirc = circ.parentCircuitoId ? circuitoById.get(circ.parentCircuitoId) || null : null;
                    const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc, rowAlcance);
                    const boxInfo = r.boxId ? index.boxesMap.get(r.boxId) : null;
                    const zoneName = boxInfo?.zone_name || index.zonesMap.get(r.zoneId) || '';
                    const boxName = boxInfo?.box_name || '';
                    const usuariosIds = Array.isArray(r.usuariosIds) ? r.usuariosIds : [];
                    const usuariosNombres = usuariosIds.map((uid) => index.usersMap.get(uid) || 'Operario');
                    const encargadoId = r.encargadoId || null;
                    const encargadoNombre = encargadoId ? index.usersMap.get(encargadoId) || null : null;
                    const encargadoAt = r.encargadoAt ? r.encargadoAt.toISOString() : null;
                    const responsableNombre = this.resolveResponsableLabel(encargadoNombre, usuariosNombres);
                    const circuitNotes = this.mergeCircuitoNotes(r.circuitoId, circ.parentCircuitoId, notesByCircuito);
                    const lastNote = circuitNotes.length > 0 ? circuitNotes[circuitNotes.length - 1] : null;
                    const prevClosed = latestClosedByScope.get(scopeKey) || latestClosedByCircuito.get(r.circuitoId) || null;
                    const affectsTractor = Boolean(circ.tractorId && rowAlcance !== 'SEMI');
                    const affectsSemi = Boolean(circ.semiId && rowAlcance !== 'TRACTOR');
                    // 1. Filas PREASIGNADO (pendiente_at solamente) -> proyectadas en holds[]
                    if (this.isPendingRow(r)) {
                        const activeUnfinalized = (affectsTractor && activeUnfinalizedByAsset.get(`t_${circ.tractorId}`)) ||
                            (affectsSemi && activeUnfinalizedByAsset.get(`s_${circ.semiId}`)) ||
                            null;
                        const ubicacionBox = activeUnfinalized?.box_name || prevClosed?.box_name || null;
                        const ubicacionZone = activeUnfinalized?.zone_name || prevClosed?.zone_name || null;
                        const ubicacionAt = activeUnfinalized
                            ? activeUnfinalized.inicio_at || activeUnfinalized.llegada_at
                            : prevClosed?.salida_at || null;
                        const ubicacionEstado = activeUnfinalized
                            ? activeUnfinalized.inicio_at
                                ? 'TRABAJANDO'
                                : 'RESERVADO'
                            : prevClosed
                                ? prevClosed.interrumpido
                                    ? 'INTERRUMPIDO'
                                    : 'FINALIZADO'
                                : null;
                        const hasActiveProceso = Boolean(activeUnfinalized) || pasoActivoIdByScope.has(scopeKey);
                        // Condición en circuito_id actual (0 tablas extra): aplica a holds previos y nuevos
                        // creados dentro del mismo circuito tras haber finalizado al menos un proceso.
                        const liberadoCircuito = !hasActiveProceso && Boolean(prevClosed);
                        const nextStep = nextPreasignadoByCircuito.get(r.circuitoId) || null;
                        const esSiguienteEnTimeline = nextStep?.proceso_id === r.id;
                        const entregaEnCamino = !hasActiveProceso &&
                            Boolean(prevClosed?.entregado_at) &&
                            (prevClosed?.entregado_destino_zone_id
                                ? prevClosed.entregado_destino_zone_id === r.zoneId
                                : esSiguienteEnTimeline);
                        const scopeZoneKey = `${scopeKey}:${r.zoneId}`;
                        const esReingresoPendientes = hasPartialExitByScopeZone.has(scopeZoneKey);
                        const tareasPendientesCount = pendingCountByScopeZone.get(scopeZoneKey) || 1;
                        holds.push({
                            hold_id: r.id,
                            circuito_id: r.circuitoId,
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
                            zone_id: r.zoneId,
                            zone_name: zoneName,
                            box_id: r.boxId,
                            box_name: boxName,
                            estado: this.normalizeBoxEstado(r.estado),
                            orden: r.orden ?? 1,
                            usuarios_ids: usuariosIds,
                            usuarios_nombres: usuariosNombres,
                            encargado_id: encargadoId,
                            encargado_nombre: encargadoNombre,
                            encargado_at: encargadoAt,
                            encargado_confirmado_at: r.encargadoConfirmadoAt
                                ? r.encargadoConfirmadoAt.toISOString()
                                : null,
                            nota_planificacion: lastNote?.texto || null,
                            notes: circuitNotes,
                            notes_count: circuitNotes.length,
                            proceso_origen_id: null,
                            created_at: r.pendienteAt.toISOString(),
                            updated_at: r.updatedAt.toISOString(),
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
                            ubicacion_actual_at: ubicacionAt,
                            ubicacion_actual_estado: ubicacionEstado,
                            ubicacion_responsable: activeUnfinalized
                                ? activeUnfinalized.responsable || null
                                : !hasActiveProceso
                                    ? prevClosed?.responsable || null
                                    : null,
                            ubicacion_interrumpida: !hasActiveProceso && Boolean(prevClosed?.interrumpido),
                            cerrado_por_coordinacion: !hasActiveProceso && Boolean(prevClosed?.cerrado_por_coordinacion),
                            entrega_en_camino: entregaEnCamino,
                            entregado_at: entregaEnCamino ? prevClosed.entregado_at : null,
                            entregado_por_nombre: entregaEnCamino ? prevClosed.entregado_por_nombre : null,
                            entregado_desde_zone_name: entregaEnCamino ? prevClosed.zone_name : null,
                            es_siguiente_en_timeline: esSiguienteEnTimeline,
                            es_reingreso_pendientes: esReingresoPendientes,
                            tareas_pendientes_count: esReingresoPendientes ? tareasPendientesCount : 0,
                            ...(mergedAsignacionesByCanonicalId.has(r.id)
                                ? { asignaciones_zona: mergedAsignacionesByCanonicalId.get(r.id) }
                                : {}),
                        });
                        continue;
                    }
                    // 2. Filas FINALIZÓ / TERMINADO (salida_at IS NOT NULL):
                    // Permanece visible en la zona saliente mientras NO exista estadía física activa
                    // (RESERVADO o TRABAJANDO) en ninguna zona, permitiendo visualizar el próximo destino
                    // y el QR de traspaso hasta que la zona destino confirme "Recibido" (llegada_zona_at).
                    let pendienteHandoff = false;
                    let siguienteDestino = null;
                    let entregadoPorNombre = null;
                    let entregadoDestinoZoneName = null;
                    if (r.salidaAt) {
                        if (pasoActivoIdByScope.has(scopeKey)) {
                            continue;
                        }
                        if (affectsTractor && activeUnfinalizedByAsset.has(`t_${circ.tractorId}`)) {
                            continue;
                        }
                        if (affectsSemi && activeUnfinalizedByAsset.has(`s_${circ.semiId}`)) {
                            continue;
                        }
                        const bestClosed = latestClosedIdByScope.get(scopeKey);
                        if (bestClosed && bestClosed.id !== r.id) {
                            continue;
                        }
                        if (affectsTractor && latestClosedIdByAsset.get(`t_${circ.tractorId}`)?.id !== r.id) {
                            continue;
                        }
                        if (affectsSemi && latestClosedIdByAsset.get(`s_${circ.semiId}`)?.id !== r.id) {
                            continue;
                        }
                        pendienteHandoff =
                            circuitosConPasoAbiertoByScope.has(scopeKey) ||
                                (affectsTractor ? assetsConPasoAbierto.has(`t_${circ.tractorId}`) : false) ||
                                (affectsSemi ? assetsConPasoAbierto.has(`s_${circ.semiId}`) : false);
                        entregadoPorNombre = r.entregadoPorId ? index.usersMap.get(r.entregadoPorId) || null : null;
                        entregadoDestinoZoneName = r.entregadoDestinoZoneId
                            ? index.zonesMap.get(r.entregadoDestinoZoneId) || null
                            : null;
                        const timelineSteps = circuitos_timelines[r.circuitoId] || [];
                        if (r.entregadoDestinoZoneId) {
                            const matchedStep = timelineSteps.find((s) => s.status === 'PREASIGNADO' && s.zone_id === r.entregadoDestinoZoneId && normalizeProcesoAlcance(s.alcance) === rowAlcance);
                            siguienteDestino = {
                                proceso_id: matchedStep?.proceso_id || '',
                                zone_id: r.entregadoDestinoZoneId,
                                zone_name: entregadoDestinoZoneName || matchedStep?.zone_name || '',
                                orden: matchedStep?.orden ?? null,
                            };
                        }
                        else {
                            const firstPreForScope = timelineSteps.find((s) => s.status === 'PREASIGNADO' &&
                                normalizeProcesoAlcance(s.alcance) === rowAlcance &&
                                s.zone_id !== r.zoneId);
                            const fallbackOtherZone = nextPreasignadoByCircuito.get(r.circuitoId);
                            siguienteDestino = firstPreForScope
                                ? {
                                    proceso_id: firstPreForScope.proceso_id,
                                    zone_id: firstPreForScope.zone_id,
                                    zone_name: firstPreForScope.zone_name,
                                    orden: firstPreForScope.orden,
                                }
                                : fallbackOtherZone && fallbackOtherZone.zone_id !== r.zoneId
                                    ? fallbackOtherZone
                                    : null;
                        }
                    }
                    const salidaScopeZoneKey = `${scopeKey}:${r.zoneId}`;
                    const salioConPendientes = Boolean(r.salioConPendientes);
                    const salidaPendientesCount = r.salidaAt && salioConPendientes
                        ? pendingCountByScopeZone.get(salidaScopeZoneKey) || 0
                        : 0;
                    // 3. Filas operativas visibles (ESPERANDO A SER INGRESADO A BOX / TRABAJANDO / FINALIZÓ) -> activos[]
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
                        pendiente_at: r.pendienteAt.toISOString(),
                        llegada_at: (r.llegadaZonaAt || r.pendienteAt).toISOString(),
                        inicio_at: r.ingresoBoxAt ? r.ingresoBoxAt.toISOString() : null,
                        salida_at: r.salidaAt ? r.salidaAt.toISOString() : null,
                        salio_con_pendientes: salioConPendientes,
                        tareas_pendientes_count: salidaPendientesCount,
                        entregado_at: r.entregadoAt ? r.entregadoAt.toISOString() : null,
                        entregado_por_nombre: entregadoPorNombre,
                        entregado_destino_zone_id: r.entregadoDestinoZoneId || null,
                        entregado_destino_zone_name: entregadoDestinoZoneName,
                        siguiente_destino: siguienteDestino,
                        pendiente_handoff: pendienteHandoff,
                        circuito_cerrado_at: null,
                        usuarios_ids: usuariosIds,
                        usuarios_nombres: usuariosNombres,
                        encargado_id: encargadoId,
                        encargado_nombre: encargadoNombre,
                        encargado_at: encargadoAt,
                        encargado_confirmado_at: r.encargadoConfirmadoAt
                            ? r.encargadoConfirmadoAt.toISOString()
                            : null,
                        notes: circuitNotes,
                        notes_count: circuitNotes.length,
                        salida_previa_at: prevClosed && prevClosed.row_id !== r.id ? prevClosed.salida_at : null,
                        salida_origen_box: prevClosed && prevClosed.row_id !== r.id ? prevClosed.box_name : null,
                        salida_origen_zone: prevClosed && prevClosed.row_id !== r.id ? prevClosed.zone_name : null,
                        salida_origen_responsable: prevClosed && prevClosed.row_id !== r.id ? prevClosed.responsable : null,
                        ubicacion_responsable: responsableNombre,
                        ultima_tarea: lastNote?.texto || null,
                        ultima_tarea_usuario: lastNote?.usuario || null,
                        ultima_tarea_at: lastNote?.timestamp || null,
                        ...(mergedAsignacionesByCanonicalId.has(r.id)
                            ? { asignaciones_zona: mergedAsignacionesByCanonicalId.get(r.id) }
                            : {}),
                    });
                }
                const circuitos_abiertos = openCircuitos.map((circ) => {
                    const parentCirc = circ.parentCircuitoId ? circuitoById.get(circ.parentCircuitoId) || null : null;
                    const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc);
                    const circuitNotes = this.mergeCircuitoNotes(circ.id, circ.parentCircuitoId, notesByCircuito);
                    const lastLoc = latestClosedByCircuito.get(circ.id) || null;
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
                        ultima_ubicacion_zone_id: lastLoc?.zone_id || null,
                        ultima_ubicacion_zone: lastLoc?.zone_name || null,
                        ultima_ubicacion_box: lastLoc?.box_name || null,
                        ultima_ubicacion_responsable: lastLoc?.responsable || null,
                        ultima_ubicacion_at: lastLoc?.salida_at || null,
                        ultimo_proceso_interrumpido: Boolean(lastLoc?.interrumpido),
                        cerrado_por_coordinacion: Boolean(lastLoc?.cerrado_por_coordinacion),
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
                    etag,
                    coordEtag,
                    updatedAt: Date.now(),
                };
                if (this.cacheVersion !== targetVersion) {
                    // Otra mutación invalidó Hot RAM mientras esta consulta estaba en vuelo:
                    // jamás escribir un snapshot viejo en this.cache; re-hidratar con la versión actual.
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
            return this.hydrateBoard(true);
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
        const activos = snapshot.activos
            .filter((c) => c.zone_id === zoneId)
            .map((c) => {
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
            return lite;
        });
        const holds = snapshot.holds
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
        });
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
                    operarios: b.operarios,
                    adentro: [],
                    afuera: [],
                })),
                sin_box: {
                    operarios: rawZoneMap.sin_box.operarios || [],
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
        return { activos, holds, taller_zone_map, circuitos_timelines, zonas_destino };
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
            .select({ circuitoId: schema_js_1.procesos.circuitoId })
            .from(schema_js_1.procesos)
            .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, procesoOrHoldOrCircuitoId))
            .limit(1);
        let circuitoId = hotRow?.circuitoId || null;
        if (!circuitoId) {
            const [coldRow] = await index_js_1.db
                .select({ circuitoId: schema_js_1.procesosCold.circuitoId })
                .from(schema_js_1.procesosCold)
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesosCold.id, procesoOrHoldOrCircuitoId))
                .limit(1);
            circuitoId = coldRow?.circuitoId || null;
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
     * Sweep semanal hacia base.procesos_cold (circuitos con circuito_cerrado_at <= now() - retencion).
     */
    async ejecutarSweepSemanalCold(retencion = '7 days') {
        const res = await this.runWriteTx((tx) => tx.execute((0, drizzle_orm_1.sql) `SELECT archived_rows, archived_circuits FROM base.fn_archivar_circuitos_semanal(${retencion}::interval);`));
        const row = res.rows[0];
        return {
            archivedRows: Number(row?.archived_rows || 0),
            archivedCircuits: Number(row?.archived_circuits || 0),
        };
    }
    /**
     * Inicia el job ligero de barrido semanal automático (al arranque + chequeo diario con advisory lock).
     * Cuando archiva circuitos (> 7 días), invalida Hot RAM y notifica por callback para vaciar TERMINADOS en vivo.
     */
    startWeeklyColdSweepScheduler(onArchived) {
        if (this.sweepTimer)
            return;
        const runSafe = async () => {
            try {
                const res = await this.ejecutarSweepSemanalCold('7 days');
                if (res.archivedRows > 0 || res.archivedCircuits > 0) {
                    this.invalidate();
                    const snap = await this.hydrateBoard();
                    console.log(`[Sweep Semanal Cold] Archivadas ${res.archivedRows} filas (${res.archivedCircuits} circuitos > 7 días) hacia base.procesos_cold.`);
                    onArchived?.({
                        archivedRows: res.archivedRows,
                        archivedCircuits: res.archivedCircuits,
                        updatedAt: snap.updatedAt,
                    });
                }
            }
            catch (err) {
                console.warn('[Sweep Semanal Cold] Advertencia en barrido programado:', err instanceof Error ? err.message : String(err));
            }
        };
        // Primer chequeo no bloqueante a los 15s del arranque + cada 24 hs
        setTimeout(() => void runSafe(), 15_000).unref();
        this.sweepTimer = setInterval(() => void runSafe(), WEEKLY_SWEEP_INTERVAL_MS);
        this.sweepTimer.unref();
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
     * Consulta C2 On-Demand paginada de estadías finalizadas (une ventana reciente en base.procesos + store semanal base.procesos_cold).
     */
    async getFinalizados(limit = 50, offset = 0) {
        const { index } = await this.ensureRuntimeIndex();
        const res = await index_js_1.pool.query(`
      SELECT
        p.id, p.circuito_id, p.alcance, c.parent_circuito_id, c.tractor_id, c.semi_id, c.tractor_n, c.semi_n,
        c.ingreso_at, c.desenganchado, c.desunion_at, c.reenganche_at, c.egreso_at, c.cierre_motivo,
        p.zone_id, p.pendiente_at, p.llegada_zona_at, p.box_id, p.estado, p.ingreso_box_at,
        p.usuarios_ids, p.encargado_id, p.encargado_at, p.encargado_confirmado_at, p.salida_at,
        COALESCE(p.salio_con_pendientes, false) AS salio_con_pendientes,
        'ACTIVO_HOT'::text AS etapa_origen
      FROM base.procesos p
      INNER JOIN base.circuitos c ON c.id = p.circuito_id
      WHERE p.salida_at IS NOT NULL
      UNION ALL
      SELECT
        p.id, p.circuito_id, p.alcance, c.parent_circuito_id, c.tractor_id, c.semi_id, c.tractor_n, c.semi_n,
        c.ingreso_at, c.desenganchado, c.desunion_at, c.reenganche_at, c.egreso_at, c.cierre_motivo,
        p.zone_id, p.pendiente_at, p.llegada_zona_at, p.box_id, p.estado, p.ingreso_box_at,
        p.usuarios_ids, p.encargado_id, p.encargado_at, p.encargado_confirmado_at, p.salida_at,
        COALESCE(p.salio_con_pendientes, false) AS salio_con_pendientes,
        'HISTORICO_COLD'::text AS etapa_origen
      FROM base.procesos_cold p
      INNER JOIN base.circuitos c ON c.id = p.circuito_id
      WHERE p.salida_at IS NOT NULL
      ORDER BY salida_at DESC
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
            const encargadoId = r.encargado_id ? String(r.encargado_id) : null;
            const encargadoNombre = encargadoId ? index.usersMap.get(encargadoId) || null : null;
            const encargadoAt = r.encargado_at ? new Date(String(r.encargado_at)).toISOString() : null;
            const encargadoConfirmadoAt = r.encargado_confirmado_at
                ? new Date(String(r.encargado_confirmado_at)).toISOString()
                : null;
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
                etapa_ciclo: r.etapa_origen === 'HISTORICO_COLD' ? 'HISTORICO_COLD' : 'ACTIVO_HOT',
                pendiente_at: new Date(String(r.pendiente_at)).toISOString(),
                llegada_at: new Date(String(r.llegada_zona_at || r.pendiente_at)).toISOString(),
                inicio_at: r.ingreso_box_at ? new Date(String(r.ingreso_box_at)).toISOString() : null,
                salida_at: r.salida_at ? new Date(String(r.salida_at)).toISOString() : null,
                salio_con_pendientes: Boolean(r.salio_con_pendientes),
                circuito_cerrado_at: r.egreso_at ? new Date(String(r.egreso_at)).toISOString() : null,
                usuarios_ids: usuariosIds,
                usuarios_nombres: usuariosNombres,
                encargado_id: encargadoId,
                encargado_nombre: encargadoNombre,
                encargado_at: encargadoAt,
                encargado_confirmado_at: encargadoConfirmadoAt,
                ubicacion_responsable: this.resolveResponsableLabel(encargadoNombre, usuariosNombres),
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
        const matchedCircuitos = await index_js_1.db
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
            .orderBy((0, drizzle_orm_1.asc)(schema_js_1.circuitos.ingresoAt));
        if (matchedCircuitos.length === 0) {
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
        const [coldRows, hotRows, notesMap] = await Promise.all([
            index_js_1.db
                .select({
                id: schema_js_1.procesosCold.id,
                circuitoId: schema_js_1.procesosCold.circuitoId,
                alcance: schema_js_1.procesosCold.alcance,
                zoneId: schema_js_1.procesosCold.zoneId,
                pendienteAt: schema_js_1.procesosCold.pendienteAt,
                llegadaZonaAt: schema_js_1.procesosCold.llegadaZonaAt,
                boxId: schema_js_1.procesosCold.boxId,
                estado: schema_js_1.procesosCold.estado,
                ingresoBoxAt: schema_js_1.procesosCold.ingresoBoxAt,
                usuariosIds: schema_js_1.procesosCold.usuariosIds,
                encargadoId: schema_js_1.procesosCold.encargadoId,
                encargadoAt: schema_js_1.procesosCold.encargadoAt,
                encargadoConfirmadoAt: schema_js_1.procesosCold.encargadoConfirmadoAt,
                salidaAt: schema_js_1.procesosCold.salidaAt,
                salioConPendientes: schema_js_1.procesosCold.salioConPendientes,
                anuladoAt: schema_js_1.procesosCold.anuladoAt,
                anuladoOrigen: schema_js_1.procesosCold.anuladoOrigen,
            })
                .from(schema_js_1.procesosCold)
                .where((0, drizzle_orm_1.inArray)(schema_js_1.procesosCold.circuitoId, matchedIds))
                .orderBy((0, drizzle_orm_1.asc)(schema_js_1.procesosCold.pendienteAt)),
            index_js_1.db
                .select({
                id: schema_js_1.procesos.id,
                circuitoId: schema_js_1.procesos.circuitoId,
                alcance: schema_js_1.procesos.alcance,
                zoneId: schema_js_1.procesos.zoneId,
                pendienteAt: schema_js_1.procesos.pendienteAt,
                llegadaZonaAt: schema_js_1.procesos.llegadaZonaAt,
                boxId: schema_js_1.procesos.boxId,
                estado: schema_js_1.procesos.estado,
                ingresoBoxAt: schema_js_1.procesos.ingresoBoxAt,
                usuariosIds: schema_js_1.procesos.usuariosIds,
                encargadoId: schema_js_1.procesos.encargadoId,
                encargadoAt: schema_js_1.procesos.encargadoAt,
                encargadoConfirmadoAt: schema_js_1.procesos.encargadoConfirmadoAt,
                salidaAt: schema_js_1.procesos.salidaAt,
                salioConPendientes: schema_js_1.procesos.salioConPendientes,
                anuladoAt: schema_js_1.procesos.anuladoAt,
                anuladoOrigen: schema_js_1.procesos.anuladoOrigen,
                updatedAt: schema_js_1.procesos.updatedAt,
            })
                .from(schema_js_1.procesos)
                .where((0, drizzle_orm_1.inArray)(schema_js_1.procesos.circuitoId, matchedIds))
                .orderBy((0, drizzle_orm_1.asc)(schema_js_1.procesos.pendienteAt)),
            this.fetchNotesMapByCircuitos(allNoteIds, index.usersMap),
        ]);
        const mapToCard = (r, etapa) => {
            const circ = circById.get(r.circuitoId);
            const rowAlcance = normalizeProcesoAlcance(r.alcance);
            const parentCirc = circ.parentCircuitoId ? circById.get(circ.parentCircuitoId) || null : null;
            const renderMeta = this.resolveCircuitoRenderMeta(index, circ, parentCirc, rowAlcance);
            const boxInfo = r.boxId ? index.boxesMap.get(r.boxId) : null;
            const zoneId = r.zoneId || boxInfo?.zone_id || '';
            const zoneName = boxInfo?.zone_name || (zoneId ? index.zonesMap.get(zoneId) || '' : '');
            const uIds = Array.isArray(r.usuariosIds) ? r.usuariosIds : [];
            const uNames = uIds.map((uid) => index.usersMap.get(uid) || 'Operario');
            const encargadoId = r.encargadoId || null;
            const encargadoNombre = encargadoId ? index.usersMap.get(encargadoId) || null : null;
            const encargadoAt = r.encargadoAt ? r.encargadoAt.toISOString() : null;
            const encargadoConfirmadoAt = r.encargadoConfirmadoAt
                ? r.encargadoConfirmadoAt.toISOString()
                : null;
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
                estado_proceso: this.resolveEstado(r.llegadaZonaAt, r.ingresoBoxAt, r.salidaAt),
                etapa_ciclo: etapa,
                pendiente_at: r.pendienteAt.toISOString(),
                llegada_at: (r.llegadaZonaAt || r.pendienteAt).toISOString(),
                inicio_at: r.ingresoBoxAt ? r.ingresoBoxAt.toISOString() : null,
                salida_at: r.salidaAt ? r.salidaAt.toISOString() : null,
                anulado_at: r.anuladoAt ? r.anuladoAt.toISOString() : null,
                anulado_origen: r.anuladoOrigen ?? null,
                cerrado_por_coordinacion: Boolean(r.anuladoAt && r.anuladoOrigen === 'coordinacion'),
                circuito_cerrado_at: circ.egresoAt ? circ.egresoAt.toISOString() : null,
                usuarios_ids: uIds,
                usuarios_nombres: uNames,
                encargado_id: encargadoId,
                encargado_nombre: encargadoNombre,
                encargado_at: encargadoAt,
                encargado_confirmado_at: encargadoConfirmadoAt,
                ubicacion_responsable: this.resolveResponsableLabel(encargadoNombre, uNames),
                notes,
            };
        };
        const isCircClosed = (circuitoId) => {
            const c = circById.get(circuitoId);
            return !isCircuitoAbierto(c);
        };
        const historial = [
            ...coldRows.map((r) => mapToCard(r, 'HISTORICO_COLD')),
            ...hotRows
                .filter((r) => Boolean(r.salidaAt) || Boolean(r.anuladoAt) || isCircClosed(r.circuitoId))
                .map((r) => mapToCard(r, isCircClosed(r.circuitoId) ? 'HISTORICO_COLD' : 'ACTIVO_HOT')),
        ];
        const ubicacionActual = hotRows
            .filter((r) => !isCircClosed(r.circuitoId) && !r.salidaAt && !r.anuladoAt && !this.isPendingRow(r))
            .map((r) => mapToCard(r, 'ACTIVO_HOT'));
        const pendingHotRows = hotRows.filter((r) => !isCircClosed(r.circuitoId) && !r.anuladoAt && this.isPendingRow(r));
        const recorridoProgramado = pendingHotRows.map((r) => {
            const card = mapToCard(r, 'PLANIFICADO_HOLD');
            const lastNote = card.notes.length > 0 ? card.notes[card.notes.length - 1] : null;
            return {
                hold_id: r.id,
                circuito_id: r.circuitoId,
                parent_circuito_id: card.parent_circuito_id,
                es_desunido: card.es_desunido,
                patente_cruzada: card.patente_cruzada,
                grupo_render: card.grupo_render,
                ingreso_at: card.ingreso_at,
                unidad_id: card.unidad_id,
                n_ute: card.n_ute,
                tractor_id: card.tractor_id,
                tractor_plate: card.tractor_plate,
                semi_id: card.semi_id,
                semi_plate: card.semi_plate,
                modalidad_tracking: card.modalidad_tracking,
                zone_id: card.zone_id,
                zone_name: card.zone_name,
                box_id: r.boxId,
                box_name: card.box_name,
                orden: 1,
                usuarios_ids: card.usuarios_ids,
                usuarios_nombres: card.usuarios_nombres,
                encargado_id: card.encargado_id ?? null,
                encargado_nombre: card.encargado_nombre ?? null,
                encargado_at: card.encargado_at ?? null,
                nota_planificacion: lastNote?.texto || null,
                notes: card.notes,
                created_at: r.pendienteAt.toISOString(),
                updated_at: r.updatedAt.toISOString(),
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
        const queryMs = Number((node_perf_hooks_1.performance.now() - startedAt).toFixed(2));
        return {
            historial,
            ubicacion_actual: ubicacionActual,
            recorrido_programado: recorridoProgramado,
            timeline,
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
            ? [(0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, normalizeProcesoAlcance(params.alcance))]
            : [];
        const existing = await tx
            .select({ id: schema_js_1.procesos.id, boxName: schema_js_1.boxes.boxName })
            .from(schema_js_1.procesos)
            .leftJoin(schema_js_1.boxes, (0, drizzle_orm_1.eq)(schema_js_1.procesos.boxId, schema_js_1.boxes.id))
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, params.circuitoId), ...alcanceFilter, (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt), (0, drizzle_orm_1.or)((0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.ingresoBoxAt)), (0, drizzle_orm_1.ne)(schema_js_1.procesos.id, params.excludeProcesoId)))
            .limit(1);
        if (existing.length > 0) {
            const boxName = existing[0].boxName || 'otro Box';
            throw new ConflictError(`No se puede reabrir el proceso porque el circuito ya tiene una estadía activa en ${boxName}.`);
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
                .select({ circuitoId: schema_js_1.procesos.circuitoId })
                .from(schema_js_1.procesos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, input.procesoOrigenId))
                .limit(1);
            let origCircId = origHot[0]?.circuitoId || null;
            if (!origCircId) {
                const origCold = await tx
                    .select({ circuitoId: schema_js_1.procesosCold.circuitoId })
                    .from(schema_js_1.procesosCold)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesosCold.id, input.procesoOrigenId))
                    .limit(1);
                origCircId = origCold[0]?.circuitoId || null;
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
        const incompleteCountRes = await tx
            .select({ id: schema_js_1.procesos.id })
            .from(schema_js_1.procesos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)));
        return {
            circuito_id: closed.id,
            egreso_at: closed.egresoAt ? closed.egresoAt.toISOString() : new Date().toISOString(),
            baja_coord_id: closed.bajaCoordId,
            already_closed: false,
            pasos_incompletos: incompleteCountRes.length,
        };
    }
    /**
     * Alta explícita de circuito en planta (Coordinación o QR con llegada atómica opcional).
     */
    async altaCircuito(input) {
        const { index } = await this.ensureRuntimeIndex();
        const cleanActorZoneId = (input.actorZoneId || '').trim();
        if (input.registrarLlegadaZona) {
            if (!cleanActorZoneId || !index.zonesMap.has(cleanActorZoneId)) {
                throw new ForbiddenError('Tu usuario Encargado de Zona no tiene una zona válida asignada.');
            }
        }
        const { created, llegadaProcesoId } = await this.runWriteTx(async (tx) => {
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
            if (input.registrarLlegadaZona && cleanActorZoneId) {
                const now = new Date();
                const [proc] = await tx
                    .insert(schema_js_1.procesos)
                    .values({
                    circuitoId: row.id,
                    zoneId: cleanActorZoneId,
                    boxId: null,
                    estado: null,
                    pendienteAt: now,
                    llegadaZonaAt: now,
                    ingresoBoxAt: null,
                    usuariosIds: [],
                    encargadoId: validEncargadoId,
                    encargadoAt: validEncargadoId ? now : null,
                    updatedAt: now,
                })
                    .returning({ id: schema_js_1.procesos.id });
                createdProcesoId = proc.id;
            }
            return { created: row, llegadaProcesoId: createdProcesoId };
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
            if (circId) {
                const activeInMyZone = snapshot.activos.find((a) => a.circuito_id === circId && a.zone_id === actorZoneId && !a.salida_at) || null;
                const holdInMyZone = (actorUserId
                    ? snapshot.holds.find((h) => h.circuito_id === circId &&
                        h.zone_id === actorZoneId &&
                        h.encargado_id === actorUserId)
                    : null) ||
                    snapshot.holds.find((h) => h.circuito_id === circId && h.zone_id === actorZoneId && !h.encargado_id) ||
                    snapshot.holds.find((h) => h.circuito_id === circId && h.zone_id === actorZoneId) ||
                    null;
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
                    miZona = {
                        zone_id: actorZoneId,
                        zone_name: zoneName,
                        estado_en_zona: activeInMyZone.inicio_at ? 'TRABAJANDO' : 'RESERVADO',
                        hold_id: null,
                        proceso_id: activeInMyZone.proceso_id,
                        box_name: activeInMyZone.box_name || null,
                        estado_box: activeInMyZone.estado ?? null,
                        en_otra_zona: activeInOtherZone?.zone_name || null,
                    };
                }
                else if (finishedInMyZone && (holdInMyZone || true)) {
                    miZona = {
                        zone_id: actorZoneId,
                        zone_name: zoneName,
                        estado_en_zona: 'TERMINADO',
                        hold_id: null,
                        proceso_id: finishedInMyZone.proceso_id,
                        box_name: finishedInMyZone.box_name || null,
                        estado_box: finishedInMyZone.estado ?? null,
                        en_otra_zona: activeInOtherZone?.zone_name || null,
                        entregado_at: finishedInMyZone.entregado_at ?? null,
                        entregado_por_nombre: finishedInMyZone.entregado_por_nombre ?? null,
                        entregado_destino_zone_id: finishedInMyZone.entregado_destino_zone_id ?? null,
                        entregado_destino_zone_name: finishedInMyZone.entregado_destino_zone_name ?? null,
                        siguiente_destino: finishedInMyZone.siguiente_destino ?? null,
                        salio_con_pendientes: Boolean(finishedInMyZone.salio_con_pendientes),
                        pendientes_en_zona_count: holdInMyZone
                            ? (holdInMyZone.tareas_pendientes_count || holdInMyZone.asignaciones_zona?.length || 1)
                            : (finishedInMyZone.tareas_pendientes_count ?? 0),
                        hold_pendiente_id: holdInMyZone?.hold_id ?? null,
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
                        en_otra_zona: activeInOtherZone?.zone_name || null,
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
                        en_otra_zona: activeInOtherZone?.zone_name || null,
                    };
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
        };
    }
    /**
     * Llegada / Reserva en Zona vía QR para Encargado de Zona:
     * - Exige circuito abierto en base.circuitos para el tractor.
     * - Si ya tiene PREASIGNADO en esta zona -> promueve PENDIENTE -> RESERVADO (activarHold).
     * - Si no tiene proceso en esta zona -> cierra estadía previa abierta en otra zona (Doble Carta)
     *   e inserta proceso RESERVADO (llegada_zona_at = now(), box_id = NULL) con stamp encargado_id.
     * - Si ya está RESERVADO o TRABAJANDO en esta zona -> 409 Conflict.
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
        // 1. Buscar primero PREASIGNADO asignado a este encargado (o sin encargado) en esta zona
        const pendingForActor = await index_js_1.db
            .select({ id: schema_js_1.procesos.id })
            .from(schema_js_1.procesos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circuitoId), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, qrAlcance), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, cleanZoneId), (0, drizzle_orm_1.or)((0, drizzle_orm_1.eq)(schema_js_1.procesos.encargadoId, encargadoUserId), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.encargadoId)), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.ingresoBoxAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
            .orderBy((0, drizzle_orm_1.sql) `CASE WHEN ${schema_js_1.procesos.encargadoId} = ${encargadoUserId}::uuid THEN 0 ELSE 1 END ASC`, (0, drizzle_orm_1.asc)(schema_js_1.procesos.pendienteAt))
            .limit(1);
        // 2. Verificar si ya está activa (RESERVADO o TRABAJANDO) en esta zona
        const activeSameZone = await index_js_1.db
            .select({
            id: schema_js_1.procesos.id,
            ingresoBoxAt: schema_js_1.procesos.ingresoBoxAt,
            encargadoId: schema_js_1.procesos.encargadoId,
        })
            .from(schema_js_1.procesos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circuitoId), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, qrAlcance), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, cleanZoneId), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
            .limit(1);
        // Si hay paso activo en la zona: solo permitir traspaso si es otro encargado y el actor tiene su propio PREASIGNADO
        if (activeSameZone.length > 0) {
            const canHandoffToOwnHold = pendingForActor.length > 0 &&
                activeSameZone[0].encargadoId &&
                activeSameZone[0].encargadoId !== encargadoUserId;
            if (!canHandoffToOwnHold) {
                throw new ConflictError(activeSameZone[0].ingresoBoxAt
                    ? 'La unidad ya se encuentra trabajando en box dentro de esta zona.'
                    : 'La unidad ya se encuentra reservada (esperando box) en esta zona.');
            }
        }
        if (pendingForActor.length > 0) {
            const activated = await this.activarHold(pendingForActor[0].id, null, false, encargadoUserId, null);
            return {
                mode: 'PROMOTED_HOLD',
                circuito_id: circuitoId,
                proceso_id: activated.proceso_id,
                alcance: qrAlcance,
                zone_id: cleanZoneId,
                zone_name: index.zonesMap.get(cleanZoneId) || '',
            };
        }
        // Alta directa en estado RESERVADO para la zona del encargado
        const createdId = await this.runWriteTx(async (tx) => {
            // Cerrar cualquier estadía activa previa no finalizada del mismo circuito y alcance en otra zona
            await tx
                .update(schema_js_1.procesos)
                .set({
                salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circuitoId), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, qrAlcance), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)));
            const now = new Date();
            const [inserted] = await tx
                .insert(schema_js_1.procesos)
                .values({
                circuitoId,
                alcance: qrAlcance,
                zoneId: cleanZoneId,
                boxId: null,
                estado: null,
                pendienteAt: now,
                llegadaZonaAt: now,
                ingresoBoxAt: null,
                usuariosIds: [],
                encargadoId: encargadoUserId,
                encargadoAt: now,
                encargadoConfirmadoAt: now,
                updatedAt: now,
            })
                .returning({ id: schema_js_1.procesos.id });
            return inserted.id;
        });
        this.invalidate();
        await this.hydrateBoard();
        return {
            mode: 'CREATED_RESERVADO',
            circuito_id: circuitoId,
            proceso_id: createdId,
            zone_id: cleanZoneId,
            zone_name: index.zonesMap.get(cleanZoneId) || '',
        };
    }
    /**
     * Salida de Zona (Terminado) vía QR para Encargado de Zona:
     * - Finaliza el proceso activo (TRABAJANDO o RESERVADO) dentro de la zona del encargado
     *   reutilizando actualizarProceso(..., action: 'FINALIZAR') con todas sus garantías ACID.
     */
    async finalizarEnZonaPorDominioQr(dominioRaw, actorZoneId, encargadoUserId) {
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
        const activeRows = await index_js_1.db
            .select({ id: schema_js_1.procesos.id, ingresoBoxAt: schema_js_1.procesos.ingresoBoxAt })
            .from(schema_js_1.procesos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circuitoId), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, qrAlcance), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, cleanZoneId), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
            .orderBy((0, drizzle_orm_1.desc)(schema_js_1.procesos.ingresoBoxAt), (0, drizzle_orm_1.desc)(schema_js_1.procesos.llegadaZonaAt))
            .limit(1);
        if (activeRows.length === 0) {
            throw new NotFoundError(`La unidad no tiene un proceso activo en ${index.zonesMap.get(cleanZoneId) || 'tu zona'} para registrar salida.`);
        }
        const updated = await this.actualizarProceso(activeRows[0].id, {
            action: 'FINALIZAR',
            actorUsuarioId: encargadoUserId,
            origen: 'taller',
        });
        return {
            proceso_id: activeRows[0].id,
            circuito_id: circuitoId,
            zone_id: cleanZoneId,
            zone_name: index.zonesMap.get(cleanZoneId) || '',
            updated,
        };
    }
    /**
     * Confirmación de entrega física de una unidad TERMINADA hacia la siguiente zona del circuito
     * (o hacia una zona destino seleccionada manualmente).
     * Registra `entregado_at`, `entregado_por_id` y `entregado_destino_zone_id` en `base.procesos`
     * para garantizar trazabilidad de responsabilidad entre zona saliente y receptora.
     */
    async confirmarEntregaProceso(procesoId, options) {
        const { index } = await this.ensureRuntimeIndex();
        const result = await this.runWriteTx(async (tx) => {
            const procRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, salida_at, anulado_at, entregado_at
            FROM base.procesos
            WHERE id = ${procesoId}::uuid
            FOR UPDATE`);
            if (procRes.rows.length === 0) {
                throw new NotFoundError('Proceso no encontrado en base.procesos.');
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
                .select({ id: schema_js_1.procesos.id, zoneId: schema_js_1.procesos.zoneId })
                .from(schema_js_1.procesos)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, proc.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, procAlcance), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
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
                    .select({ id: schema_js_1.procesos.id, zoneId: schema_js_1.procesos.zoneId })
                    .from(schema_js_1.procesos)
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, proc.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, procAlcance), (0, drizzle_orm_1.ne)(schema_js_1.procesos.zoneId, proc.zone_id), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.ingresoBoxAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                    .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.procesos.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.procesos.pendienteAt), (0, drizzle_orm_1.asc)(schema_js_1.procesos.id))
                    .limit(1);
                if (nextPending.length === 0) {
                    throw new ConflictError('No hay una próxima zona preasignada en el timeline. Seleccioná la zona destino manualmente.');
                }
                resolvedDestinoZoneId = nextPending[0].zoneId;
            }
            const [updatedRow] = await tx
                .update(schema_js_1.procesos)
                .set({
                entregadoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.procesos.salidaAt})`,
                entregadoPorId,
                entregadoDestinoZoneId: resolvedDestinoZoneId,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, proc.id))
                .returning({
                id: schema_js_1.procesos.id,
                circuitoId: schema_js_1.procesos.circuitoId,
                zoneId: schema_js_1.procesos.zoneId,
                entregadoAt: schema_js_1.procesos.entregadoAt,
                entregadoDestinoZoneId: schema_js_1.procesos.entregadoDestinoZoneId,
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
            .select({ id: schema_js_1.procesos.id })
            .from(schema_js_1.procesos)
            .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circuitoId), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, qrAlcance), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, cleanZoneId), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
            .orderBy((0, drizzle_orm_1.desc)(schema_js_1.procesos.salidaAt))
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
     * Alias retrocompatible hacia desengancharCircuito (reemplaza el RPC legado fn_desunir_circuito).
     */
    async desunirCircuito(circuitoId, _mantenerEn = 'TRACTOR', coordUserId) {
        return this.desengancharCircuito(circuitoId, coordUserId);
    }
    /**
     * Registra llegada directa a un Box (pendiente_at = llegada_zona_at = now(), box_id = p_box_id).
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
            // Cerrar cualquier estadía activa previa dentro del mismo circuito y alcance (Doble Carta)
            await tx
                .update(schema_js_1.procesos)
                .set({
                salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circ.id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, rowAlcance), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt), (0, drizzle_orm_1.or)((0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.ingresoBoxAt))));
            const now = new Date();
            const [created] = await tx
                .insert(schema_js_1.procesos)
                .values({
                circuitoId: circ.id,
                alcance: rowAlcance,
                zoneId: boxRow[0].zoneId,
                boxId: input.boxId,
                pendienteAt: now,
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
                llegada_at: (created.llegadaZonaAt || created.pendienteAt).toISOString(),
                inicio_at: created.ingresoBoxAt ? created.ingresoBoxAt.toISOString() : null,
                salida_at: created.salidaAt ? created.salidaAt.toISOString() : null,
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return res;
    }
    /**
     * Actualiza estado in-place sobre base.procesos (1 solo UPDATE por transición, mismo UUID).
     */
    async actualizarProceso(procesoId, patch) {
        const { index } = await this.ensureRuntimeIndex();
        const updated = await this.runWriteTx(async (tx) => {
            const lockedRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT
              id, circuito_id, alcance, zone_id, box_id, estado, orden,
              pendiente_at, llegada_zona_at, ingreso_box_at, salida_at, salio_con_pendientes, anulado_at,
              usuarios_ids, encargado_id, encargado_at, encargado_confirmado_at
            FROM base.procesos
            WHERE id = ${procesoId}::uuid
            FOR UPDATE`);
            if (lockedRes.rows.length === 0) {
                // Fallback: si se solicita REABRIR o REINTEGRAR_A_PREASIGNADO sobre un registro ya en procesos_cold (> 7 días)
                if (patch.action === 'REABRIR' || patch.action === 'REINTEGRAR_A_PREASIGNADO') {
                    const coldRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT
                  id, circuito_id, alcance, zone_id, box_id, estado,
                  pendiente_at, llegada_zona_at, ingreso_box_at, salida_at, anulado_at,
                  usuarios_ids, encargado_id, encargado_at
                FROM base.procesos_cold
                WHERE id = ${procesoId}::uuid
                FOR UPDATE`);
                    if (coldRes.rows.length > 0) {
                        const c = coldRes.rows[0];
                        const coldAlcance = normalizeProcesoAlcance(c.alcance);
                        if (c.anulado_at && patch.action === 'REABRIR') {
                            throw new ConflictError('No se puede reabrir un proceso que fue deshecho.');
                        }
                        const circId = String(c.circuito_id);
                        const circLock = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, tractor_id, semi_id, desenganchado, desunion_at, egreso_at
                  FROM base.circuitos
                  WHERE id = ${circId}::uuid
                  FOR UPDATE`);
                        if (circLock.rows.length === 0) {
                            throw new NotFoundError(`Circuito (${circId}) no encontrado.`);
                        }
                        const circ = circLock.rows[0];
                        if (circ.egreso_at) {
                            await this.assertSinCircuitoAbiertoColision(tx, {
                                excludeCircuitoId: circId,
                                tractorId: circ.tractor_id,
                                semiId: circ.semi_id,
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
                                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, circId));
                        }
                        if (patch.action === 'REINTEGRAR_A_PREASIGNADO') {
                            let targetZoneId = patch.zoneId || c.zone_id || null;
                            if (!targetZoneId && patch.boxId) {
                                const b = index.boxesMap.get(patch.boxId);
                                targetZoneId = b?.zone_id || null;
                            }
                            if (!targetZoneId)
                                throw new NotFoundError('No se pudo determinar la zona destino.');
                            const resolvedEncargadoId = await this.resolveValidEncargadoId(patch.encargadoId, targetZoneId, index);
                            const [ins] = await tx
                                .insert(schema_js_1.procesos)
                                .values({
                                circuitoId: circId,
                                alcance: coldAlcance,
                                zoneId: targetZoneId,
                                boxId: null,
                                pendienteAt: (0, drizzle_orm_1.sql) `now()`,
                                usuariosIds: [],
                                ...(resolvedEncargadoId
                                    ? {
                                        encargadoId: resolvedEncargadoId,
                                        encargadoAt: (0, drizzle_orm_1.sql) `now()`,
                                    }
                                    : {}),
                            })
                                .returning();
                            return {
                                movedToHold: ins,
                                hold_id: ins.id,
                                proceso_id: ins.id,
                                zone_id: targetZoneId,
                                archived_from_finalizado: true,
                            };
                        }
                        await this.assertSinProcesoActivoColision(tx, {
                            excludeProcesoId: procesoId,
                            circuitoId: circId,
                            alcance: coldAlcance,
                        });
                        const targetEstado = patch.targetEstado || (c.ingreso_box_at ? 'INICIO' : 'LLEGADA');
                        const nextBoxId = patch.boxId || c.box_id || null;
                        const nextZoneId = (nextBoxId && index.boxesMap.get(nextBoxId)?.zone_id) ||
                            c.zone_id;
                        const pendDate = new Date(String(c.pendiente_at));
                        const llegDate = new Date(String(c.llegada_zona_at || c.pendiente_at));
                        const nextIngDate = targetEstado === 'LLEGADA'
                            ? null
                            : c.ingreso_box_at
                                ? new Date(String(c.ingreso_box_at))
                                : new Date(Math.max(Date.now(), llegDate.getTime()));
                        const [reopened] = await tx
                            .insert(schema_js_1.procesos)
                            .values({
                            id: String(c.id),
                            circuitoId: circId,
                            alcance: coldAlcance,
                            zoneId: nextZoneId,
                            boxId: nextBoxId,
                            estado: targetEstado === 'LLEGADA'
                                ? null
                                : patch.estado !== undefined
                                    ? patch.estado
                                    : this.normalizeBoxEstado(c.estado) ?? 'adentro',
                            pendienteAt: pendDate,
                            llegadaZonaAt: llegDate,
                            ingresoBoxAt: nextIngDate,
                            salidaAt: null,
                            entregadoAt: null,
                            entregadoPorId: null,
                            entregadoDestinoZoneId: null,
                            usuariosIds: patch.usuariosIds !== undefined
                                ? patch.usuariosIds
                                : Array.isArray(c.usuarios_ids)
                                    ? c.usuarios_ids
                                    : [],
                            encargadoId: c.encargado_id || null,
                            encargadoAt: c.encargado_at ? new Date(String(c.encargado_at)) : null,
                        })
                            .returning();
                        await tx.delete(schema_js_1.procesosCold).where((0, drizzle_orm_1.eq)(schema_js_1.procesosCold.id, procesoId));
                        const vu = this.resolveVirtualUnit(index, circ.tractor_id, circ.semi_id);
                        return {
                            ...reopened,
                            proceso_id: reopened.id,
                            unidad_id: vu.unidad_id,
                            tractor_id: circ.tractor_id,
                            semi_id: circ.semi_id,
                            llegada_at: (reopened.llegadaZonaAt || reopened.pendienteAt).toISOString(),
                            inicio_at: reopened.ingresoBoxAt ? reopened.ingresoBoxAt.toISOString() : null,
                            salida_at: null,
                        };
                    }
                }
                throw new NotFoundError('Proceso no encontrado en base.procesos ni en base.procesos_cold');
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
            // 1. EGRESO PLANTA / BAJA (ARCHIVAR): cierra el circuito en cualquier instancia; pasos abiertos pasan incompletos a Cold
            if (patch.action === 'ARCHIVAR') {
                const bajaRes = await this.bajaCircuitoTx(tx, current.circuito_id, patch.origen === 'coordinacion' ? patch.actorUsuarioId : null);
                return {
                    archivedToCold: current,
                    ...bajaRes,
                };
            }
            // 1b. DESHACER CARD (top-right X): cierra la fila individual con anulado_at preservando NULL en campos no completados, listo para Cold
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
                const hadPhysicalPresence = Boolean(current.llegada_zona_at || current.ingreso_box_at);
                const boxInfo = current.box_id ? index.boxesMap.get(current.box_id) : null;
                const zoneName = boxInfo?.zone_name || index.zonesMap.get(current.zone_id) || '';
                const [undone] = await tx
                    .update(schema_js_1.procesos)
                    .set({
                    anuladoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`,
                    anuladoOrigen,
                    anuladoPorId: patch.actorUsuarioId || null,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, current.id))
                    .returning();
                return {
                    undoneProceso: undone,
                    proceso_id: undone.id,
                    circuito_id: undone.circuitoId,
                    anulado_at: undone.anuladoAt ? undone.anuladoAt.toISOString() : new Date().toISOString(),
                    anulado_origen: undone.anuladoOrigen ?? anuladoOrigen,
                    cerrado_por_coordinacion: anuladoOrigen === 'coordinacion',
                    had_physical_presence: hadPhysicalPresence,
                    zone_id: undone.zoneId,
                    zone_name: zoneName,
                    box_name: boxInfo?.box_name || null,
                };
            }
            if (current.anulado_at) {
                throw new ConflictError('El proceso fue deshecho y no puede modificarse.');
            }
            // 2. REVERTIR A HOLD (PREASIGNADO): UPDATE in-place en base.procesos (mismo UUID, 0 deletes!)
            if (patch.action === 'REVERTIR_A_HOLD') {
                if (current.salida_at) {
                    throw new ConflictError('No se puede revertir a pendiente un proceso ya finalizado.');
                }
                if (patch.origen === 'taller' && current.ingreso_box_at) {
                    throw new ConflictError('No se puede pasar a Pendiente una unidad que ya ingresó al contenedor zona.');
                }
                const actorMeta = patch.origen === 'taller'
                    ? await this.resolveTallerActorMeta(patch.actorUsuarioId, index)
                    : null;
                if (patch.origen === 'taller') {
                    this.assertEncargadoPreasignado(current.encargado_id, current.zone_id, actorMeta, patch.origen, index);
                }
                const targetZoneId = patch.zoneId || current.zone_id;
                const otherPendingSameZone = await tx
                    .select({ id: schema_js_1.procesos.id })
                    .from(schema_js_1.procesos)
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.ne)(schema_js_1.procesos.id, current.id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, current.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, targetZoneId), ...(current.encargado_id
                    ? [(0, drizzle_orm_1.eq)(schema_js_1.procesos.encargadoId, current.encargado_id)]
                    : [(0, drizzle_orm_1.isNull)(schema_js_1.procesos.encargadoId)]), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.ingresoBoxAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                    .limit(1);
                if (otherPendingSameZone.length > 0) {
                    throw new ConflictError('El circuito ya posee una tarjeta PREASIGNADO equivalente en esta zona.');
                }
                const [reverted] = await tx
                    .update(schema_js_1.procesos)
                    .set({
                    llegadaZonaAt: null,
                    ingresoBoxAt: null,
                    salidaAt: null,
                    boxId: null,
                    estado: null,
                    encargadoConfirmadoAt: null,
                    zoneId: targetZoneId,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, current.id))
                    .returning();
                return { revertedToHold: reverted, hold_id: reverted.id };
            }
            // 2b. SALIDA DE CONTENEDOR ZONA -> RESERVADO (cierra proceso actual y abre nuevo proceso en misma zona)
            if (patch.action === 'VOLVER_A_RESERVADO') {
                if (current.salida_at) {
                    throw new ConflictError('No se puede devolver a Reservado un proceso ya finalizado.');
                }
                if (!current.ingreso_box_at) {
                    throw new ConflictError('La unidad no se encuentra dentro del contenedor zona.');
                }
                if (!isCircuitoAbierto(currentCirc)) {
                    throw new ConflictError('No se puede mover una card de un circuito cerrado.');
                }
                if (patch.origen === 'taller') {
                    const actorMeta = await this.resolveTallerActorMeta(patch.actorUsuarioId, index);
                    if (!actorMeta || !actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de esta zona pueden devolver la unidad a Reservado.');
                    }
                    this.assertEncargadoPreasignado(current.encargado_id, current.zone_id, actorMeta, patch.origen, index);
                }
                // 1. Cerrar la fila actual en base.procesos antes del INSERT para liberar uq_procesos_activo
                const [closedRow] = await tx
                    .update(schema_js_1.procesos)
                    .set({
                    salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, current.id))
                    .returning({ salidaAt: schema_js_1.procesos.salidaAt });
                // 2. Abrir nuevo proceso en RESERVADO (preserva alcance y encargado asignado, sin box ni operarios)
                const newRowTs = new Date(Math.max(Date.now(), closedRow?.salidaAt ? closedRow.salidaAt.getTime() : 0));
                const [newRow] = await tx
                    .insert(schema_js_1.procesos)
                    .values({
                    circuitoId: current.circuito_id,
                    alcance: currentAlcance,
                    zoneId: current.zone_id,
                    boxId: null,
                    estado: null,
                    pendienteAt: newRowTs,
                    llegadaZonaAt: newRowTs,
                    ingresoBoxAt: null,
                    salidaAt: null,
                    usuariosIds: [],
                    encargadoId: current.encargado_id,
                    encargadoAt: this.toDateOrNull(current.encargado_at),
                    encargadoConfirmadoAt: this.toDateOrNull(current.encargado_confirmado_at),
                })
                    .returning();
                const vu = this.resolveVirtualUnit(index, currentCirc?.tractorId ?? null, currentCirc?.semiId ?? null);
                const preservedEncargadoNombre = current.encargado_id
                    ? index.usersMap.get(current.encargado_id) || null
                    : null;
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
                    encargado_id: current.encargado_id,
                    encargado_nombre: preservedEncargadoNombre,
                    encargado_at: current.encargado_at ? new Date(current.encargado_at).toISOString() : null,
                    encargado_confirmado_at: current.encargado_confirmado_at
                        ? new Date(current.encargado_confirmado_at).toISOString()
                        : null,
                    llegada_at: (newRow.llegadaZonaAt || newRow.pendienteAt).toISOString(),
                    inicio_at: null,
                    salida_at: null,
                    ultima_tarea: null,
                    pending_hold: null,
                };
            }
            // 3. DESPRENDER PREASIGNADO EN NUEVA ZONA (desde FINALIZÓ, activo u otro PREASIGNADO — Multi-Preasignado)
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
                const resolvedEncargadoId = await this.resolveEffectiveEncargadoIdForHold(patch.encargadoId, targetZoneId, index);
                const existingPendingSameZone = await tx
                    .select({ id: schema_js_1.procesos.id })
                    .from(schema_js_1.procesos)
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, current.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, currentAlcance), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, targetZoneId), ...(resolvedEncargadoId
                    ? [(0, drizzle_orm_1.eq)(schema_js_1.procesos.encargadoId, resolvedEncargadoId)]
                    : [(0, drizzle_orm_1.isNull)(schema_js_1.procesos.encargadoId)]), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.ingresoBoxAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                    .limit(1);
                let holdRow;
                if (existingPendingSameZone.length > 0) {
                    const [upd] = await tx
                        .update(schema_js_1.procesos)
                        .set({
                        zoneId: targetZoneId,
                        boxId: null,
                        ...(resolvedEncargadoId !== undefined
                            ? {
                                encargadoId: resolvedEncargadoId,
                                encargadoAt: resolvedEncargadoId ? (0, drizzle_orm_1.sql) `now()` : null,
                            }
                            : {}),
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, existingPendingSameZone[0].id))
                        .returning();
                    holdRow = upd;
                }
                else {
                    const [ins] = await tx
                        .insert(schema_js_1.procesos)
                        .values({
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                        zoneId: targetZoneId,
                        boxId: null,
                        pendienteAt: (0, drizzle_orm_1.sql) `now()`,
                        usuariosIds: [],
                        ...(resolvedEncargadoId
                            ? {
                                encargadoId: resolvedEncargadoId,
                                encargadoAt: (0, drizzle_orm_1.sql) `now()`,
                            }
                            : {}),
                    })
                        .returning();
                    holdRow = ins;
                }
                return {
                    movedToHold: holdRow,
                    hold_id: holdRow.id,
                    proceso_id: holdRow.id,
                    zone_id: targetZoneId,
                    archived_from_finalizado: Boolean(current.salida_at),
                };
            }
            // 4. Transiciones estándar in-place (INICIAR, DESHACER_INICIO, FINALIZAR, REABRIR, cambio de box/usuarios)
            const updates = {
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            };
            const actorMetaForTaller = patch.origen === 'taller'
                ? await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx)
                : null;
            if (patch.origen === 'taller') {
                const actorMeta = actorMetaForTaller;
                const deferPreassignedCheck = patch.action === 'FINALIZAR' || (patch.action === 'REABRIR' && Boolean(current.salida_at));
                if (!deferPreassignedCheck) {
                    this.assertEncargadoPreasignado(current.encargado_id, current.zone_id, actorMeta, patch.origen, index);
                }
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
                const actorOwnBoxInZone = actorMeta?.rol === 'operario' &&
                    actorMeta.box_id &&
                    index.boxesMap.get(actorMeta.box_id)?.zone_id === current.zone_id
                    ? actorMeta.box_id
                    : null;
                if (actorMeta?.rol === 'operario' && patch.action === 'INICIAR') {
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el operario solo puede iniciar procesos dentro de su zona asignada.');
                    }
                    if (patch.boxId) {
                        const targetBoxInfo = index.boxesMap.get(patch.boxId);
                        if (!targetBoxInfo || targetBoxInfo.zone_id !== actorMeta.zone_id) {
                            throw new ForbiddenError('Permiso denegado: el box destino no pertenece a la zona del operario.');
                        }
                    }
                    if (!actorOwnBoxInZone) {
                        throw new ConflictError('El operario no tiene un box asignado en esta zona.');
                    }
                }
                const isOperarioDirectOwnBoxStart = actorMeta?.rol === 'operario' &&
                    patch.action === 'INICIAR' &&
                    actorOwnBoxInZone !== null;
                const isSelfBoxStartOrReopen = isOperarioDirectOwnBoxStart ||
                    (patch.action === 'REABRIR' &&
                        actorOwnBoxInZone !== null &&
                        patch.boxId === actorOwnBoxInZone);
                const isEditingBox = patch.boxId !== undefined &&
                    patch.boxId !== current.box_id &&
                    !isSelfBoxStartOrReopen;
                const isOperarioBoxTransfer = actorMeta?.rol === 'operario' &&
                    !patch.action &&
                    Boolean(current.ingreso_box_at) &&
                    !current.salida_at &&
                    patch.boxId !== undefined &&
                    patch.boxId !== current.box_id;
                if (isOperarioBoxTransfer && !isEditingUsuarios) {
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el operario solo puede mover cards dentro de su zona asignada.');
                    }
                    const targetBoxInfo = index.boxesMap.get(patch.boxId);
                    if (!targetBoxInfo || targetBoxInfo.zone_id !== actorMeta.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el box destino no pertenece a la zona del operario.');
                    }
                    if (!isCircuitoAbierto(currentCirc)) {
                        throw new ConflictError('No se puede mover una card de un circuito cerrado.');
                    }
                    // 1. Cerrar la fila actual en base.procesos antes del INSERT para liberar uq_procesos_activo
                    const [closedRow] = await tx
                        .update(schema_js_1.procesos)
                        .set({
                        salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, current.id))
                        .returning({ salidaAt: schema_js_1.procesos.salidaAt });
                    // 2. Insertar nueva fila asignada al box destino
                    const boxOps = (index.operariosByBoxMap.get(patch.boxId) || []).map((o) => o.id);
                    const nextUsuarios = actorMeta.box_id === patch.boxId
                        ? Array.from(new Set([...boxOps, actorMeta.id]))
                        : boxOps;
                    const newRowTs = new Date(Math.max(Date.now(), closedRow?.salidaAt ? closedRow.salidaAt.getTime() : 0));
                    const nextEstado = (patch.estado !== undefined
                        ? patch.estado
                        : this.normalizeBoxEstado(current.estado)) ?? 'adentro';
                    this.assertBoxAllowsEstado(index, patch.boxId, nextEstado);
                    const [newRow] = await tx
                        .insert(schema_js_1.procesos)
                        .values({
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                        zoneId: targetBoxInfo.zone_id,
                        boxId: patch.boxId,
                        estado: nextEstado,
                        pendienteAt: newRowTs,
                        llegadaZonaAt: newRowTs,
                        ingresoBoxAt: newRowTs,
                        salidaAt: null,
                        usuariosIds: nextUsuarios,
                        encargadoId: null,
                        encargadoAt: null,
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
                        llegada_at: (newRow.llegadaZonaAt || newRow.pendienteAt).toISOString(),
                        inicio_at: newRow.ingresoBoxAt ? newRow.ingresoBoxAt.toISOString() : null,
                        salida_at: null,
                        ultima_tarea: null,
                        pending_hold: null,
                    };
                }
                if (isEditingUsuarios || isEditingBox) {
                    if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
                        throw new ForbiddenError('Permiso denegado: solo el rol encargado_zona puede editar usuarios_ids o box_id en procesos.');
                    }
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede editar procesos dentro de su zona asignada.');
                    }
                    if (patch.boxId) {
                        const targetBoxInfo = index.boxesMap.get(patch.boxId);
                        if (!targetBoxInfo || targetBoxInfo.zone_id !== actorMeta.zone_id) {
                            throw new ForbiddenError('Permiso denegado: el box destino no pertenece a la zona del encargado.');
                        }
                    }
                    updates.encargadoId = actorMeta.id;
                    updates.encargadoAt = (0, drizzle_orm_1.sql) `now()`;
                }
                if (isOperarioDirectOwnBoxStart && actorOwnBoxInZone && actorMeta) {
                    updates.boxId = actorOwnBoxInZone;
                    updates.zoneId = current.zone_id;
                    if (patch.usuariosIds === undefined) {
                        updates.usuariosIds = Array.from(new Set([...currentUsers, actorMeta.id]));
                    }
                }
                else if (!patch.boxId &&
                    (patch.action === 'INICIAR' || patch.action === 'REABRIR') &&
                    actorOwnBoxInZone) {
                    updates.boxId = actorOwnBoxInZone;
                }
                // Auto-asignación de operarios del box cuando encargado_zona hace drop en un box
                const isEncargadoDropInBox = actorMeta?.rol === 'encargado_zona' &&
                    (patch.action === 'INICIAR' ||
                        (patch.action === 'REABRIR' && patch.targetEstado === 'INICIO') ||
                        (patch.boxId !== undefined && patch.boxId !== current.box_id));
                if (isEncargadoDropInBox) {
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede asignar boxes dentro de su zona.');
                    }
                    const resolvedBoxId = patch.boxId || current.box_id;
                    if (resolvedBoxId && patch.usuariosIds === undefined) {
                        const boxOps = index.operariosByBoxMap.get(resolvedBoxId) || [];
                        updates.usuariosIds = boxOps.map((o) => o.id);
                    }
                    updates.encargadoId = current.encargado_id || actorMeta.id;
                    updates.encargadoAt =
                        this.toDateOrNull(current.encargado_at) ?? (0, drizzle_orm_1.sql) `now()`;
                    updates.encargadoConfirmadoAt =
                        this.toDateOrNull(current.encargado_confirmado_at) ?? (0, drizzle_orm_1.sql) `now()`;
                }
                // Jerarquía 1 (encargado_zona): edición in-place en contenedor zona.
                // Opción A (0 DDL): preserva ingreso_box_at cuando solo cambia estado (adentro <-> afuera),
                // actualizándolo únicamente si el encargado reasigna a un box_id distinto.
                const isEncargadoZoneContainerEdit = actorMeta?.rol === 'encargado_zona' &&
                    !patch.action &&
                    Boolean(current.ingreso_box_at) &&
                    !current.salida_at &&
                    (isEditingBox || (patch.estado !== undefined && patch.estado !== current.estado));
                if (isEncargadoZoneContainerEdit) {
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede editar procesos dentro de su zona asignada.');
                    }
                    if (isEditingBox) {
                        updates.ingresoBoxAt = (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`;
                    }
                    updates.encargadoId = current.encargado_id || actorMeta.id;
                    updates.encargadoAt =
                        this.toDateOrNull(current.encargado_at) ?? (0, drizzle_orm_1.sql) `now()`;
                    updates.encargadoConfirmadoAt =
                        this.toDateOrNull(current.encargado_confirmado_at) ?? (0, drizzle_orm_1.sql) `now()`;
                }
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
            if (patch.encargadoId !== undefined && patch.origen !== 'taller') {
                const effectiveZoneId = updates.zoneId || current.zone_id;
                const resolvedEncargadoId = await this.resolveValidEncargadoId(patch.encargadoId, effectiveZoneId, index, tx);
                if (resolvedEncargadoId !== undefined) {
                    updates.encargadoId = resolvedEncargadoId;
                    updates.encargadoAt = resolvedEncargadoId ? (0, drizzle_orm_1.sql) `now()` : null;
                }
            }
            if (patch.estado !== undefined) {
                updates.estado = patch.estado;
            }
            let pendingHold = null;
            let lastNoteText = null;
            let skipStandardUpdateRow = null;
            let createdOrReusedHoldForFinalizar = null;
            if (patch.action === 'REABRIR') {
                if (patch.origen === 'taller') {
                    if (!actorMetaForTaller || !actorMetaForTaller.zone_id || actorMetaForTaller.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: solo usuarios autorizados de esta zona pueden retomar la unidad.');
                    }
                }
                const targetEstado = patch.targetEstado || (current.ingreso_box_at ? 'INICIO' : 'LLEGADA');
                const resolvedBoxId = targetEstado === 'INICIO'
                    ? (updates.boxId || patch.boxId || current.box_id || null)
                    : null;
                const resolvedEstado = targetEstado === 'INICIO'
                    ? (patch.estado !== undefined
                        ? patch.estado
                        : this.normalizeBoxEstado(current.estado) ?? 'adentro')
                    : null;
                if (targetEstado === 'INICIO' && !resolvedBoxId) {
                    throw new ConflictError('Debe asignarse un Box antes de retomar en TRABAJANDO.');
                }
                if (resolvedBoxId && resolvedEstado) {
                    this.assertBoxAllowsEstado(index, resolvedBoxId, resolvedEstado);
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
                // Caso 1: Si el actor es encargado_zona y posee un PREASIGNADO faltante en esa zona, activar su propia fila sin revertir el TERMINADO anterior
                const ownPendingHoldRes = current.salida_at && actorMetaForTaller?.rol === 'encargado_zona'
                    ? await tx.execute((0, drizzle_orm_1.sql) `SELECT id, box_id, estado, usuarios_ids, encargado_id, encargado_at, encargado_confirmado_at, pendiente_at
                        FROM base.procesos
                        WHERE circuito_id = ${current.circuito_id}::uuid
                          AND alcance = ${currentAlcance}::text
                          AND zone_id = ${current.zone_id}::uuid
                          AND encargado_id = ${actorMetaForTaller.id}::uuid
                          AND llegada_zona_at IS NULL
                          AND ingreso_box_at IS NULL
                          AND salida_at IS NULL
                          AND anulado_at IS NULL
                        ORDER BY orden ASC NULLS LAST, pendiente_at ASC
                        LIMIT 1
                        FOR UPDATE`)
                    : { rows: [] };
                if (ownPendingHoldRes.rows.length > 0) {
                    const ownHold = ownPendingHoldRes.rows[0];
                    await this.assertSinProcesoActivoColision(tx, {
                        excludeProcesoId: ownHold.id,
                        circuitoId: current.circuito_id,
                        alcance: currentAlcance,
                    });
                    const boxOps = targetEstado === 'INICIO' && resolvedBoxId
                        ? (index.operariosByBoxMap.get(resolvedBoxId) || []).map((o) => o.id)
                        : [];
                    const [activatedRow] = await tx
                        .update(schema_js_1.procesos)
                        .set({
                        boxId: targetEstado === 'INICIO' ? resolvedBoxId : null,
                        estado: resolvedEstado,
                        usuariosIds: targetEstado === 'INICIO' ? boxOps : [],
                        llegadaZonaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.procesos.pendienteAt})`,
                        ingresoBoxAt: targetEstado === 'INICIO'
                            ? (0, drizzle_orm_1.sql) `GREATEST(clock_timestamp(), ${schema_js_1.procesos.pendienteAt})`
                            : null,
                        encargadoConfirmadoAt: this.toDateOrNull(ownHold.encargado_confirmado_at) ?? (0, drizzle_orm_1.sql) `now()`,
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, ownHold.id))
                        .returning();
                    skipStandardUpdateRow = activatedRow;
                }
                else {
                    const isDifferentEncargado = Boolean(actorMetaForTaller?.rol === 'encargado_zona' &&
                        current.encargado_id !== actorMetaForTaller.id);
                    const isDifferentBox = Boolean(targetEstado === 'INICIO' &&
                        resolvedBoxId &&
                        current.box_id &&
                        resolvedBoxId !== current.box_id);
                    const shouldSpawnNewRow = Boolean(current.salida_at &&
                        (current.salio_con_pendientes || isDifferentEncargado || isDifferentBox));
                    if (shouldSpawnNewRow) {
                        await this.assertSinProcesoActivoColision(tx, {
                            excludeProcesoId: '00000000-0000-0000-0000-000000000000',
                            circuitoId: current.circuito_id,
                            alcance: currentAlcance,
                        });
                        const nowTs = new Date();
                        const newEncargadoId = actorMetaForTaller?.rol === 'encargado_zona'
                            ? actorMetaForTaller.id
                            : (updates.encargadoId !== undefined ? updates.encargadoId : current.encargado_id);
                        const boxOps = targetEstado === 'INICIO' && resolvedBoxId
                            ? (actorMetaForTaller?.rol === 'operario'
                                ? [actorMetaForTaller.id]
                                : (index.operariosByBoxMap.get(resolvedBoxId) || []).map((o) => o.id))
                            : [];
                        const [spawnedRow] = await tx
                            .insert(schema_js_1.procesos)
                            .values({
                            circuitoId: current.circuito_id,
                            alcance: currentAlcance,
                            zoneId: current.zone_id,
                            boxId: targetEstado === 'INICIO' ? resolvedBoxId : null,
                            estado: resolvedEstado,
                            pendienteAt: nowTs,
                            llegadaZonaAt: nowTs,
                            ingresoBoxAt: targetEstado === 'INICIO' ? nowTs : null,
                            salidaAt: null,
                            salioConPendientes: false,
                            usuariosIds: targetEstado === 'INICIO' ? (updates.usuariosIds ?? boxOps) : [],
                            encargadoId: newEncargadoId || null,
                            encargadoAt: newEncargadoId ? nowTs : null,
                            encargadoConfirmadoAt: newEncargadoId ? nowTs : null,
                            updatedAt: nowTs,
                        })
                            .returning();
                        skipStandardUpdateRow = spawnedRow;
                    }
                    else {
                        if (patch.origen === 'taller') {
                            this.assertEncargadoPreasignado(current.encargado_id, current.zone_id, actorMetaForTaller, patch.origen, index);
                        }
                        if (current.salida_at || currentCirc?.egresoAt) {
                            await this.assertSinProcesoActivoColision(tx, {
                                excludeProcesoId: procesoId,
                                circuitoId: current.circuito_id,
                                alcance: currentAlcance,
                            });
                        }
                        updates.salidaAt = null;
                        updates.salioConPendientes = false;
                        updates.entregadoAt = null;
                        updates.entregadoPorId = null;
                        updates.entregadoDestinoZoneId = null;
                        if (!current.llegada_zona_at) {
                            updates.llegadaZonaAt = (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.procesos.pendienteAt})`;
                        }
                        if (targetEstado === 'LLEGADA') {
                            updates.ingresoBoxAt = null;
                            updates.estado = null;
                        }
                        else {
                            if (!current.ingreso_box_at) {
                                updates.ingresoBoxAt = (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`;
                            }
                            updates.estado = resolvedEstado;
                        }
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
                if (!current.llegada_zona_at) {
                    updates.llegadaZonaAt = (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.procesos.pendienteAt})`;
                }
                if (!current.ingreso_box_at) {
                    updates.ingresoBoxAt = (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`;
                }
                updates.estado =
                    patch.estado !== undefined
                        ? patch.estado
                        : this.normalizeBoxEstado(current.estado) ?? 'adentro';
            }
            else if (patch.action === 'DESHACER_INICIO') {
                updates.ingresoBoxAt = null;
                updates.salidaAt = null;
                updates.estado = null;
                if (!current.llegada_zona_at) {
                    updates.llegadaZonaAt = current.pendiente_at;
                }
            }
            else if (patch.action === 'FINALIZAR') {
                const visitRowsRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, zone_id, orden, pendiente_at, llegada_zona_at, ingreso_box_at, salida_at, salio_con_pendientes, encargado_id, encargado_at
                FROM base.procesos
                WHERE circuito_id = ${current.circuito_id}::uuid
                  AND alcance = ${currentAlcance}::text
                  AND anulado_at IS NULL
                FOR UPDATE`);
                const visits = this.groupZoneVisits(visitRowsRes.rows);
                const currentVisit = visits.find((grp) => grp.some((vr) => vr.id === current.id)) || [];
                const pendingSiblings = currentVisit.filter((vr) => vr.id !== current.id && !vr.salida_at);
                const isPartialMultitaskExit = pendingSiblings.length > 0;
                if (patch.origen === 'taller') {
                    if (isPartialMultitaskExit) {
                        if (!actorMetaForTaller ||
                            actorMetaForTaller.rol !== 'encargado_zona' ||
                            !actorMetaForTaller.zone_id ||
                            actorMetaForTaller.zone_id !== current.zone_id) {
                            throw new ForbiddenError('Permiso denegado: solo un Encargado de Zona de esta zona puede registrar salida con tareas pendientes.');
                        }
                    }
                    else {
                        this.assertEncargadoPreasignado(current.encargado_id, current.zone_id, actorMetaForTaller, patch.origen, index);
                    }
                }
                if (!current.salida_at) {
                    updates.salidaAt = (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`;
                }
                if (isPartialMultitaskExit) {
                    // Salida con tareas pendientes: no anular, ni dejar tz terminado asignado al UUID del titular
                    updates.salioConPendientes = true;
                    updates.encargadoId = null;
                    updates.encargadoAt = null;
                    updates.encargadoConfirmadoAt = null;
                    if (current.encargado_id) {
                        const existingHoldForTitular = await tx.execute((0, drizzle_orm_1.sql) `SELECT id FROM base.procesos
                            WHERE circuito_id = ${current.circuito_id}::uuid
                              AND alcance = ${currentAlcance}::text
                              AND zone_id = ${current.zone_id}::uuid
                              AND encargado_id = ${current.encargado_id}::uuid
                              AND llegada_zona_at IS NULL
                              AND ingreso_box_at IS NULL
                              AND salida_at IS NULL
                              AND anulado_at IS NULL
                            LIMIT 1`);
                        if (existingHoldForTitular.rows.length === 0) {
                            const siblingOrdens = pendingSiblings
                                .map((s) => s.orden)
                                .filter((o) => typeof o === 'number' && Number.isFinite(o));
                            const minOrden = siblingOrdens.length > 0
                                ? Math.min(...siblingOrdens)
                                : (current.orden ?? null);
                            const siblingTimes = pendingSiblings
                                .map((s) => new Date(s.pendiente_at).getTime())
                                .filter((t) => Number.isFinite(t));
                            const minPendienteAt = siblingTimes.length > 0
                                ? new Date(Math.min(...siblingTimes))
                                : new Date();
                            createdOrReusedHoldForFinalizar = {
                                circuitoId: current.circuito_id,
                                alcance: currentAlcance,
                                zoneId: current.zone_id,
                                orden: minOrden,
                                pendienteAt: minPendienteAt,
                                encargadoId: current.encargado_id,
                                encargadoAt: this.toDateOrNull(current.encargado_at) ?? new Date(),
                            };
                        }
                    }
                }
                else {
                    updates.salioConPendientes = false;
                    if (current.encargado_id && !current.encargado_confirmado_at) {
                        updates.encargadoConfirmadoAt = (0, drizzle_orm_1.sql) `now()`;
                    }
                }
                const [holdRows, noteRows] = await Promise.all([
                    tx
                        .select({
                        id: schema_js_1.procesos.id,
                        zoneId: schema_js_1.procesos.zoneId,
                        boxId: schema_js_1.procesos.boxId,
                        usuariosIds: schema_js_1.procesos.usuariosIds,
                    })
                        .from(schema_js_1.procesos)
                        .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, current.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, currentAlcance), (0, drizzle_orm_1.ne)(schema_js_1.procesos.zoneId, current.zone_id), (0, drizzle_orm_1.ne)(schema_js_1.procesos.id, current.id), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.ingresoBoxAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                        .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.procesos.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.procesos.pendienteAt))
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
                    const bInfo = hr.boxId ? index.boxesMap.get(hr.boxId) : null;
                    pendingHold = {
                        id: hr.id,
                        zone_id: hr.zoneId,
                        zone_name: bInfo?.zone_name || index.zonesMap.get(hr.zoneId) || '',
                        box_id: hr.boxId,
                        box_name: bInfo?.box_name || '',
                        orden: 1,
                        usuarios_ids: Array.isArray(hr.usuariosIds) ? hr.usuariosIds : [],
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
                this.assertBoxAllowsEstado(index, effectiveBoxId, effectiveEstado);
            }
            const row = skipStandardUpdateRow || (await tx
                .update(schema_js_1.procesos)
                .set(updates)
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, procesoId))
                .returning())[0];
            if (createdOrReusedHoldForFinalizar) {
                await tx.insert(schema_js_1.procesos).values({
                    circuitoId: createdOrReusedHoldForFinalizar.circuitoId,
                    alcance: createdOrReusedHoldForFinalizar.alcance,
                    zoneId: createdOrReusedHoldForFinalizar.zoneId,
                    orden: createdOrReusedHoldForFinalizar.orden,
                    boxId: null,
                    estado: null,
                    pendienteAt: createdOrReusedHoldForFinalizar.pendienteAt,
                    llegadaZonaAt: null,
                    ingresoBoxAt: null,
                    salidaAt: null,
                    salioConPendientes: false,
                    usuariosIds: [],
                    encargadoId: createdOrReusedHoldForFinalizar.encargadoId,
                    encargadoAt: createdOrReusedHoldForFinalizar.encargadoAt,
                    encargadoConfirmadoAt: null,
                });
            }
            const vu = this.resolveVirtualUnit(index, currentCirc?.tractorId ?? null, currentCirc?.semiId ?? null);
            const boxInfo = row.boxId ? index.boxesMap.get(row.boxId) : null;
            return {
                ...row,
                proceso_id: row.id,
                unidad_id: vu.unidad_id,
                tractor_id: currentCirc?.tractorId ?? null,
                semi_id: currentCirc?.semiId ?? null,
                box_name: boxInfo?.box_name || '',
                estado: this.normalizeBoxEstado(row.estado),
                encargado_id: row.encargadoId || null,
                encargado_nombre: row.encargadoId ? index.usersMap.get(row.encargadoId) || null : null,
                encargado_at: row.encargadoAt ? row.encargadoAt.toISOString() : null,
                llegada_at: (row.llegadaZonaAt || row.pendienteAt).toISOString(),
                inicio_at: row.ingresoBoxAt ? row.ingresoBoxAt.toISOString() : null,
                salida_at: row.salidaAt ? row.salidaAt.toISOString() : null,
                salio_con_pendientes: Boolean(row.salioConPendientes),
                ultima_tarea: lastNoteText,
                pending_hold: pendingHold,
            };
        });
        this.invalidate();
        await this.hydrateBoard();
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
            const procRows = await tx
                .select({ id: schema_js_1.procesos.id, circuitoId: schema_js_1.procesos.circuitoId, boxId: schema_js_1.procesos.boxId, alcance: schema_js_1.procesos.alcance })
                .from(schema_js_1.procesos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, procesoOrCircuitoId))
                .limit(1);
            let circuitoId = procRows.length > 0 ? procRows[0].circuitoId : null;
            let boxId = procRows.length > 0 ? procRows[0].boxId : null;
            let linkedProcesoId = procRows.length > 0 ? procRows[0].id : null;
            let resolvedAlcance = procRows.length > 0 ? normalizeProcesoAlcance(procRows[0].alcance) : null;
            if (!circuitoId) {
                const coldRows = await tx
                    .select({ circuitoId: schema_js_1.procesosCold.circuitoId, boxId: schema_js_1.procesosCold.boxId, alcance: schema_js_1.procesosCold.alcance })
                    .from(schema_js_1.procesosCold)
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesosCold.id, procesoOrCircuitoId))
                    .limit(1);
                if (coldRows.length > 0) {
                    circuitoId = coldRows[0].circuitoId;
                    boxId = coldRows[0].boxId;
                    linkedProcesoId = null;
                    resolvedAlcance = normalizeProcesoAlcance(coldRows[0].alcance);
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
     * Resuelve el encargado efectivo para una nueva preasignación:
     * - Si viene explícito (ej. TALLER), lo valida.
     * - Si no viene y la zona tiene exactamente 1 encargado_zona, autocompleta ese encargado.
     */
    async resolveEffectiveEncargadoIdForHold(encargadoId, zoneId, index, tx = null) {
        if (encargadoId !== undefined && encargadoId !== null) {
            return this.resolveValidEncargadoId(encargadoId, zoneId, index, tx);
        }
        const zoneEncargados = new Set();
        for (const meta of index.tallerUsersMetaMap.values()) {
            if (meta.rol === 'encargado_zona' && meta.zone_id === zoneId) {
                zoneEncargados.add(meta.id);
            }
        }
        if (zoneEncargados.size === 1) {
            return Array.from(zoneEncargados)[0];
        }
        return encargadoId;
    }
    /**
     * Opción A: valida que los movimientos en /taller sobre una parada con encargado preasignado
     * sean confirmados por ese encargado (en TALLER bloquea también a operarios; en zonas únicas
     * permite al operario operar su propio box).
     */
    assertEncargadoPreasignado(preassignedEncargadoId, zoneId, actorMeta, origen, index) {
        if (origen !== 'taller' || !preassignedEncargadoId)
            return;
        const zoneName = (index.zonesMap.get(zoneId) || '').trim().toUpperCase();
        const isTallerZone = zoneName === 'TALLER';
        const encName = index.usersMap.get(preassignedEncargadoId) || 'el encargado asignado';
        if (actorMeta?.rol === 'encargado_zona' && actorMeta.id !== preassignedEncargadoId) {
            throw new ForbiddenError(`Esta parada está preasignada a ${encName}; solo ese encargado puede confirmar este movimiento.`);
        }
        if (isTallerZone && actorMeta?.rol !== 'encargado_zona') {
            throw new ForbiddenError(`En Taller, esta parada está preasignada a ${encName}; requiere confirmación de ese encargado.`);
        }
    }
    /**
     * Gestión de PREASIGNADO (en base.procesos vinculado por FK a base.circuitos).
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
            const resolvedEncargadoId = await this.resolveEffectiveEncargadoIdForHold(input.encargadoId, targetZoneId, index, tx);
            const isTallerZone = (index.zonesMap.get(targetZoneId) || '').trim().toUpperCase() === 'TALLER';
            // Anti-duplicación en TALLER: impide duplicar un proceso activo con el mismo encargado;
            // en el resto de zonas permite generar una nueva instancia PREASIGNADO desde TRABAJANDO.
            if (isTallerZone && resolvedEncargadoId) {
                const activeSameZone = await tx
                    .select({ id: schema_js_1.procesos.id })
                    .from(schema_js_1.procesos)
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circ.id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, holdAlcance), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, targetZoneId), (0, drizzle_orm_1.eq)(schema_js_1.procesos.encargadoId, resolvedEncargadoId), (0, drizzle_orm_1.or)((0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.ingresoBoxAt)), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                    .limit(1);
                if (activeSameZone.length > 0) {
                    throw new ConflictError('La unidad ya se encuentra activa con este encargado en Taller.');
                }
            }
            // Multi-PREASIGNADO: permite múltiples cards PREASIGNADO por alcance, zona (y encargado en TALLER)
            const existingPendingSameZone = await tx
                .select({ id: schema_js_1.procesos.id })
                .from(schema_js_1.procesos)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circ.id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, holdAlcance), (0, drizzle_orm_1.eq)(schema_js_1.procesos.zoneId, targetZoneId), ...(resolvedEncargadoId
                ? [(0, drizzle_orm_1.eq)(schema_js_1.procesos.encargadoId, resolvedEncargadoId)]
                : [(0, drizzle_orm_1.isNull)(schema_js_1.procesos.encargadoId)]), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.ingresoBoxAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                .limit(1);
            let holdRow;
            if (existingPendingSameZone.length > 0) {
                const [updated] = await tx
                    .update(schema_js_1.procesos)
                    .set({
                    zoneId: targetZoneId,
                    boxId: input.boxId ?? null,
                    ...(input.usuariosIds ? { usuariosIds: input.usuariosIds } : {}),
                    ...(resolvedEncargadoId !== undefined
                        ? {
                            encargadoId: resolvedEncargadoId,
                            encargadoAt: resolvedEncargadoId ? (0, drizzle_orm_1.sql) `now()` : null,
                        }
                        : {}),
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, existingPendingSameZone[0].id))
                    .returning();
                holdRow = updated;
            }
            else {
                const [created] = await tx
                    .insert(schema_js_1.procesos)
                    .values({
                    circuitoId: circ.id,
                    alcance: holdAlcance,
                    zoneId: targetZoneId,
                    boxId: input.boxId || null,
                    pendienteAt: (0, drizzle_orm_1.sql) `now()`,
                    usuariosIds: input.usuariosIds || [],
                    ...(resolvedEncargadoId
                        ? {
                            encargadoId: resolvedEncargadoId,
                            encargadoAt: (0, drizzle_orm_1.sql) `now()`,
                        }
                        : {}),
                })
                    .returning();
                holdRow = created;
            }
            if (input.notaPlanificacion && input.notaPlanificacion.trim()) {
                await tx.insert(schema_js_1.procesosNotas).values({
                    circuitoId: circ.id,
                    procesoId: holdRow.id,
                    alcance: holdAlcance,
                    usuarioId: null,
                    location: 'Coordinación',
                    texto: input.notaPlanificacion.trim(),
                });
            }
            return holdRow;
        });
        this.invalidate();
        await this.hydrateBoard();
        return result;
    }
    async actualizarHold(holdId, patch) {
        const { index } = await this.ensureRuntimeIndex();
        const updated = await this.runWriteTx(async (tx) => {
            const lockedRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, zone_id, box_id, usuarios_ids, encargado_id, anulado_at
            FROM base.procesos
            WHERE id = ${holdId}::uuid
            FOR UPDATE`);
            if (lockedRes.rows.length === 0) {
                throw new NotFoundError(`Preasignación ${holdId} no encontrada en base.procesos.`);
            }
            const current = lockedRes.rows[0];
            if (current.anulado_at) {
                throw new ConflictError('No se puede editar una preasignación deshecha.');
            }
            const updates = {
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            };
            const actorMetaForTaller = patch.origen === 'taller'
                ? await this.resolveTallerActorMeta(patch.actorUsuarioId, index, tx)
                : null;
            if (patch.origen === 'taller') {
                const actorMeta = actorMetaForTaller;
                const deferPreassignedCheck = patch.action === 'FINALIZAR' || (patch.action === 'REABRIR' && Boolean(current.salida_at));
                if (!deferPreassignedCheck) {
                    this.assertEncargadoPreasignado(current.encargado_id, current.zone_id, actorMeta, patch.origen, index);
                }
                if (patch.zoneId !== undefined && patch.zoneId !== current.zone_id) {
                    throw new ForbiddenError('Permiso denegado: usuarios de taller no pueden reasignar zone_id entre zonas.');
                }
                const isEditingBox = patch.boxId !== undefined && patch.boxId !== current.box_id;
                const isEditingUsuarios = patch.usuariosIds !== undefined;
                if (isEditingBox || isEditingUsuarios) {
                    if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
                        throw new ForbiddenError('Permiso denegado: solo el rol encargado_zona puede editar usuarios_ids o box_id en preasignaciones.');
                    }
                    if (!actorMeta.zone_id || actorMeta.zone_id !== current.zone_id) {
                        throw new ForbiddenError('Permiso denegado: el encargado_zona solo puede editar preasignaciones dentro de su zona asignada.');
                    }
                    if (patch.boxId) {
                        const targetBoxInfo = index.boxesMap.get(patch.boxId);
                        if (!targetBoxInfo || targetBoxInfo.zone_id !== actorMeta.zone_id) {
                            throw new ForbiddenError('Permiso denegado: el box destino no pertenece a la zona del encargado.');
                        }
                    }
                    updates.encargadoId = actorMeta.id;
                    updates.encargadoAt = (0, drizzle_orm_1.sql) `now()`;
                }
            }
            if (patch.zoneId !== undefined)
                updates.zoneId = patch.zoneId;
            if (patch.boxId !== undefined) {
                updates.boxId = patch.boxId;
                if (patch.boxId) {
                    const bInfo = index.boxesMap.get(patch.boxId);
                    if (bInfo)
                        updates.zoneId = bInfo.zone_id;
                }
            }
            if (patch.usuariosIds !== undefined) {
                const effectiveZoneId = updates.zoneId || current.zone_id;
                updates.usuariosIds = await this.sanitizeAndValidateUsuariosIds(patch.usuariosIds, effectiveZoneId, patch.origen === 'taller', index, tx);
            }
            if (patch.encargadoId !== undefined && patch.origen !== 'taller') {
                const effectiveZoneId = updates.zoneId || current.zone_id;
                const resolvedEncargadoId = await this.resolveValidEncargadoId(patch.encargadoId, effectiveZoneId, index, tx);
                if (resolvedEncargadoId !== undefined) {
                    updates.encargadoId = resolvedEncargadoId;
                    updates.encargadoAt = resolvedEncargadoId ? (0, drizzle_orm_1.sql) `now()` : null;
                }
            }
            const [row] = await tx
                .update(schema_js_1.procesos)
                .set(updates)
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, holdId))
                .returning();
            if (!row) {
                throw new NotFoundError(`Preasignación ${holdId} no encontrada en base.procesos.`);
            }
            if (patch.notaPlanificacion && patch.notaPlanificacion.trim()) {
                const isTallerOrigen = patch.origen === 'taller' && Boolean(patch.actorUsuarioId);
                let notaUsuarioId = null;
                let notaLocation = 'Coordinación';
                if (isTallerOrigen) {
                    const actorMeta = await this.resolveTallerActorMeta(patch.actorUsuarioId, index);
                    notaUsuarioId = actorMeta?.id || patch.actorUsuarioId || null;
                    const boxName = (row.boxId ? index.boxesMap.get(row.boxId)?.box_name : null) ||
                        (actorMeta?.box_id ? index.boxesMap.get(actorMeta.box_id)?.box_name : null);
                    notaLocation = boxName || index.zonesMap.get(row.zoneId) || 'Box';
                }
                await tx.insert(schema_js_1.procesosNotas).values({
                    circuitoId: row.circuitoId,
                    procesoId: row.id,
                    usuarioId: notaUsuarioId,
                    location: notaLocation,
                    texto: patch.notaPlanificacion.trim(),
                });
            }
            return row;
        });
        this.invalidate();
        await this.hydrateBoard();
        return updated;
    }
    async eliminarHold(holdId) {
        await this.runWriteTx(async (tx) => {
            const [deleted] = await tx
                .delete(schema_js_1.procesos)
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, holdId))
                .returning();
            // Si el circuito quedó sin pasos abiertos (vacío o solo con pasos ya finalizados), cerrar el circuito en base.circuitos
            if (deleted) {
                const remainingOpen = await tx
                    .select({ id: schema_js_1.procesos.id })
                    .from(schema_js_1.procesos)
                    .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, deleted.circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                    .limit(1);
                if (remainingOpen.length === 0) {
                    await tx
                        .update(schema_js_1.circuitos)
                        .set({
                        egresoAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.circuitos.ingresoAt})`,
                        cierreMotivo: 'EGRESO',
                        updatedAt: (0, drizzle_orm_1.sql) `now()`,
                    })
                        .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, deleted.circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.circuitos.egresoAt)));
                }
            }
        });
        this.invalidate();
        await this.hydrateBoard();
    }
    /**
     * Completa la asignación individual de un encargado en una card mergeada de zona (Checkbox propio).
     * - Caso A: si es un asignado secundario (pendiente) mientras otro encargado es titular del box, cierra su fila sin mover la unidad.
     * - Caso B: si es el titular actual del box y quedan otros encargados pendientes en la misma visita, cierra su fila y delega atómicamente (ACID) el box/estado/llegada al siguiente encargado pendiente.
     * - Caso C: si es el último encargado abierto en la zona, rechaza con 409 Conflict para que cierre vía Drop/Swipe a Terminado.
     */
    async completarAsignacionZona(procesoId, actorUsuarioId) {
        const { index } = await this.ensureRuntimeIndex();
        const actorMeta = actorUsuarioId
            ? await this.resolveTallerActorMeta(actorUsuarioId, index)
            : null;
        if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
            throw new ForbiddenError('Solo un Encargado de Zona autenticado puede completar su asignación mediante checkbox.');
        }
        const result = await this.runWriteTx(async (tx) => {
            const targetRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, box_id, estado, orden,
                   pendiente_at, llegada_zona_at, ingreso_box_at, salida_at, anulado_at,
                   usuarios_ids, encargado_id, encargado_at, encargado_confirmado_at
            FROM base.procesos
            WHERE id = ${procesoId}::uuid
            FOR UPDATE`);
            if (targetRes.rows.length === 0) {
                throw new NotFoundError(`Proceso (${procesoId}) no encontrado.`);
            }
            const target = targetRes.rows[0];
            const targetAlcance = normalizeProcesoAlcance(target.alcance);
            if (target.anulado_at) {
                throw new ConflictError('La asignación fue anulada.');
            }
            if (target.salida_at) {
                throw new ConflictError('Esta asignación ya fue marcada como terminada.');
            }
            if (!actorMeta.zone_id || actorMeta.zone_id !== target.zone_id) {
                throw new ForbiddenError('No pertenecés a la zona de esta asignación.');
            }
            if (target.encargado_id !== actorMeta.id) {
                throw new ForbiddenError('Solo podés marcar como terminada tu propia asignación.');
            }
            const circRowsRes = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, box_id, estado, orden,
                   pendiente_at, llegada_zona_at, ingreso_box_at, salida_at, salio_con_pendientes,
                   usuarios_ids, encargado_id, encargado_at, encargado_confirmado_at
            FROM base.procesos
            WHERE circuito_id = ${target.circuito_id}::uuid
              AND alcance = ${targetAlcance}::text
              AND anulado_at IS NULL
            FOR UPDATE`);
            const visits = this.groupZoneVisits(circRowsRes.rows);
            const visitGroup = visits.find((grp) => grp.some((vr) => vr.id === target.id)) || [target];
            const openSiblings = visitGroup.filter((vr) => vr.id !== target.id && !vr.salida_at);
            if (openSiblings.length === 0) {
                throw new ConflictError('Sos el último encargado pendiente en la zona: arrastrá o deslizá la unidad a Terminado para cerrar el proceso.');
            }
            const isTargetActiveHolder = Boolean(target.llegada_zona_at || target.ingreso_box_at);
            const activeHolder = visitGroup.find((vr) => !vr.salida_at && Boolean(vr.llegada_zona_at || vr.ingreso_box_at)) ||
                null;
            if (!isTargetActiveHolder) {
                if (!activeHolder) {
                    throw new ConflictError('La unidad todavía no ingresó a la zona/box; activala primero antes de completar tareas.');
                }
                // Caso A: Encargado secundario pendiente completa su tarea mientras el titular sigue en el box
                const holderArrival = this.toDateOrNull(activeHolder.llegada_zona_at) ||
                    this.toDateOrNull(activeHolder.pendiente_at) ||
                    new Date();
                await tx
                    .update(schema_js_1.procesos)
                    .set({
                    boxId: activeHolder.box_id,
                    estado: activeHolder.estado,
                    llegadaZonaAt: (0, drizzle_orm_1.sql) `GREATEST(${holderArrival}::timestamptz, ${schema_js_1.procesos.pendienteAt})`,
                    salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), GREATEST(${holderArrival}::timestamptz, ${schema_js_1.procesos.pendienteAt}))`,
                    encargadoConfirmadoAt: this.toDateOrNull(target.encargado_confirmado_at) ?? (0, drizzle_orm_1.sql) `now()`,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, target.id));
                return {
                    completedProcesoId: target.id,
                    delegatedTo: null,
                };
            }
            // Caso B: El titular actual del box completa su tarea y delega atómicamente el box al siguiente encargado pendiente
            const nextHolder = [...openSiblings].sort((a, b) => {
                const oA = a.orden ?? Number.MAX_SAFE_INTEGER;
                const oB = b.orden ?? Number.MAX_SAFE_INTEGER;
                if (oA !== oB)
                    return oA - oB;
                const pDiff = new Date(a.pendiente_at).getTime() - new Date(b.pendiente_at).getTime();
                if (pDiff !== 0)
                    return pDiff;
                return a.id.localeCompare(b.id);
            })[0];
            // 1. Cerrar fila del titular actual (libera uq_procesos_activo dentro de la misma tx)
            await tx
                .update(schema_js_1.procesos)
                .set({
                salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`,
                encargadoConfirmadoAt: this.toDateOrNull(target.encargado_confirmado_at) ?? (0, drizzle_orm_1.sql) `now()`,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, target.id));
            // 2. Promover al siguiente encargado pendiente preservando box_id, estado y timestamps válidos
            const inheritedArrival = this.toDateOrNull(target.llegada_zona_at) ||
                this.toDateOrNull(target.pendiente_at) ||
                new Date();
            const inheritedBoxStart = this.toDateOrNull(target.ingreso_box_at);
            const inheritedUsers = Array.isArray(nextHolder.usuarios_ids) && nextHolder.usuarios_ids.length > 0
                ? nextHolder.usuarios_ids
                : Array.isArray(target.usuarios_ids)
                    ? target.usuarios_ids
                    : [];
            await tx
                .update(schema_js_1.procesos)
                .set({
                boxId: target.box_id,
                estado: target.estado,
                usuariosIds: inheritedUsers,
                llegadaZonaAt: (0, drizzle_orm_1.sql) `GREATEST(${inheritedArrival}::timestamptz, ${schema_js_1.procesos.pendienteAt})`,
                ingresoBoxAt: inheritedBoxStart
                    ? (0, drizzle_orm_1.sql) `GREATEST(${inheritedBoxStart}::timestamptz, GREATEST(${inheritedArrival}::timestamptz, ${schema_js_1.procesos.pendienteAt}))`
                    : null,
                encargadoConfirmadoAt: this.toDateOrNull(nextHolder.encargado_confirmado_at) ??
                    (0, drizzle_orm_1.sql) `now()`,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, nextHolder.id));
            return {
                completedProcesoId: target.id,
                delegatedTo: {
                    proceso_id: nextHolder.id,
                    encargado_id: nextHolder.encargado_id,
                    encargado_nombre: nextHolder.encargado_id
                        ? index.usersMap.get(nextHolder.encargado_id) || null
                        : null,
                },
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return result;
    }
    /**
     * Activa una tarjeta PREASIGNADO -> ESPERANDO A SER INGRESADO A BOX (llegada_zona_at) o TRABAJANDO (ingreso_box_at)
     * mediante 1 solo UPDATE in-place preservando el mismo UUID!
     */
    async activarHold(holdId, boxId, iniciarInmediato = false, actorUsuarioId, estado) {
        const { index } = await this.ensureRuntimeIndex();
        const actorMeta = actorUsuarioId
            ? await this.resolveTallerActorMeta(actorUsuarioId, index)
            : null;
        const res = await this.runWriteTx(async (tx) => {
            const locked = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, box_id, estado, usuarios_ids, encargado_id, encargado_at, encargado_confirmado_at, pendiente_at, anulado_at
            FROM base.procesos
            WHERE id = ${holdId}::uuid
            FOR UPDATE`);
            if (locked.rows.length === 0) {
                throw new NotFoundError(`Preasignación (${holdId}) no encontrada en base.procesos`);
            }
            let hold = locked.rows[0];
            const holdAlcance = normalizeProcesoAlcance(hold.alcance);
            if (hold.anulado_at) {
                throw new ConflictError('No se puede activar una preasignación deshecha.');
            }
            // Si la card estaba mergeada en PENDIENTE y el encargado actor tiene su propia fila pendiente en la misma zona y alcance, activar su propia fila
            if (actorMeta?.rol === 'encargado_zona' &&
                hold.encargado_id &&
                hold.encargado_id !== actorMeta.id) {
                const ownPending = await tx.execute((0, drizzle_orm_1.sql) `SELECT id, circuito_id, alcance, zone_id, box_id, estado, usuarios_ids, encargado_id, encargado_at, encargado_confirmado_at, pendiente_at, anulado_at
              FROM base.procesos
              WHERE circuito_id = ${hold.circuito_id}::uuid
                AND alcance = ${holdAlcance}::text
                AND zone_id = ${hold.zone_id}::uuid
                AND encargado_id = ${actorMeta.id}::uuid
                AND llegada_zona_at IS NULL
                AND ingreso_box_at IS NULL
                AND salida_at IS NULL
                AND anulado_at IS NULL
              ORDER BY pendiente_at ASC
              LIMIT 1
              FOR UPDATE`);
                if (ownPending.rows.length > 0) {
                    hold = ownPending.rows[0];
                }
            }
            const [circ] = await tx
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
                .where((0, drizzle_orm_1.eq)(schema_js_1.circuitos.id, hold.circuito_id))
                .limit(1);
            if (!isCircuitoAbierto(circ)) {
                throw new ConflictError('No se puede activar una preasignación cuyo circuito está cerrado.');
            }
            if (actorMeta && (!actorMeta.zone_id || actorMeta.zone_id !== hold.zone_id)) {
                throw new ForbiddenError('Permiso denegado: solo usuarios de esta zona pueden mover unidades desde Pendiente.');
            }
            if (actorMeta) {
                this.assertEncargadoPreasignado(hold.encargado_id, hold.zone_id, actorMeta, 'taller', index);
            }
            // Cerrar cualquier estadía activa previa no finalizada del mismo circuito y alcance (Doble Carta)
            await tx
                .update(schema_js_1.procesos)
                .set({
                salidaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), COALESCE(${schema_js_1.procesos.ingresoBoxAt}, ${schema_js_1.procesos.llegadaZonaAt}, ${schema_js_1.procesos.pendienteAt}))`,
                updatedAt: (0, drizzle_orm_1.sql) `now()`,
            })
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, hold.circuito_id), (0, drizzle_orm_1.eq)(schema_js_1.procesos.alcance, holdAlcance), (0, drizzle_orm_1.ne)(schema_js_1.procesos.id, hold.id), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.salidaAt), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt), (0, drizzle_orm_1.or)((0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.llegadaZonaAt), (0, drizzle_orm_1.isNotNull)(schema_js_1.procesos.ingresoBoxAt))));
            let activated;
            // PENDIENTE -> RESERVADO (Taller y Web App QR): preserva encargado preasignado y confirma al sacar de pendiente
            if (!iniciarInmediato) {
                const isEncargadoActor = actorMeta?.rol === 'encargado_zona';
                const preservedEncargadoId = hold.encargado_id || (isEncargadoActor ? actorMeta.id : null);
                const [reserved] = await tx
                    .update(schema_js_1.procesos)
                    .set({
                    zoneId: hold.zone_id,
                    boxId: null,
                    estado: null,
                    usuariosIds: [],
                    encargadoId: preservedEncargadoId,
                    encargadoAt: this.toDateOrNull(hold.encargado_at) ??
                        (preservedEncargadoId ? (0, drizzle_orm_1.sql) `now()` : null),
                    encargadoConfirmadoAt: this.toDateOrNull(hold.encargado_confirmado_at) ??
                        (preservedEncargadoId ? (0, drizzle_orm_1.sql) `now()` : null),
                    llegadaZonaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.procesos.pendienteAt})`,
                    ingresoBoxAt: null,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, hold.id))
                    .returning();
                activated = reserved;
            }
            else {
                const actorOwnBoxInZone = actorMeta?.rol === 'operario' &&
                    actorMeta.box_id &&
                    index.boxesMap.get(actorMeta.box_id)?.zone_id === hold.zone_id
                    ? actorMeta.box_id
                    : null;
                if (actorMeta?.rol === 'operario') {
                    if (boxId) {
                        const reqBox = index.boxesMap.get(boxId);
                        if (!reqBox || reqBox.zone_id !== hold.zone_id) {
                            throw new ForbiddenError('Permiso denegado: el box destino no pertenece a la zona del operario.');
                        }
                    }
                    if (!actorOwnBoxInZone) {
                        throw new ConflictError('El operario no tiene un box asignado en esta zona.');
                    }
                }
                let targetBoxId = actorOwnBoxInZone || boxId || hold.box_id || null;
                if (!targetBoxId) {
                    const firstZoneBox = Array.from(index.boxesMap.entries()).find(([, b]) => b.zone_id === hold.zone_id);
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
                if (actorMeta && boxInfo.zone_id !== hold.zone_id) {
                    throw new ForbiddenError('Permiso denegado: el box destino no pertenece a la zona asignada.');
                }
                const resolvedEstado = estado ?? 'adentro';
                this.assertBoxAllowsEstado(index, targetBoxId, resolvedEstado);
                const existingUsers = Array.isArray(hold.usuarios_ids) ? hold.usuarios_ids : [];
                const boxOperariosIds = (index.operariosByBoxMap.get(targetBoxId) || []).map((o) => o.id);
                const nextUsuariosIds = actorMeta?.rol === 'encargado_zona'
                    ? boxOperariosIds
                    : actorMeta?.rol === 'operario'
                        ? Array.from(new Set([...existingUsers, actorMeta.id]))
                        : existingUsers;
                const [started] = await tx
                    .update(schema_js_1.procesos)
                    .set({
                    zoneId: boxInfo.zone_id,
                    boxId: targetBoxId,
                    estado: resolvedEstado,
                    usuariosIds: nextUsuariosIds,
                    ...(actorMeta?.rol === 'encargado_zona'
                        ? {
                            encargadoId: hold.encargado_id || actorMeta.id,
                            encargadoAt: this.toDateOrNull(hold.encargado_at) ?? (0, drizzle_orm_1.sql) `now()`,
                            encargadoConfirmadoAt: this.toDateOrNull(hold.encargado_confirmado_at) ??
                                (0, drizzle_orm_1.sql) `now()`,
                        }
                        : hold.encargado_id
                            ? {
                                encargadoConfirmadoAt: this.toDateOrNull(hold.encargado_confirmado_at) ??
                                    (0, drizzle_orm_1.sql) `now()`,
                            }
                            : {}),
                    llegadaZonaAt: (0, drizzle_orm_1.sql) `GREATEST(now(), ${schema_js_1.procesos.pendienteAt})`,
                    ingresoBoxAt: (0, drizzle_orm_1.sql) `GREATEST(clock_timestamp(), ${schema_js_1.procesos.pendienteAt})`,
                    updatedAt: (0, drizzle_orm_1.sql) `now()`,
                })
                    .where((0, drizzle_orm_1.eq)(schema_js_1.procesos.id, hold.id))
                    .returning();
                activated = started;
            }
            const vu = this.resolveVirtualUnit(index, circ.tractorId, circ.semiId);
            const idsToFetch = circ.parentCircuitoId
                ? [activated.circuitoId, circ.parentCircuitoId]
                : [activated.circuitoId];
            const notesMap = await this.fetchNotesMapByCircuitos(idsToFetch, index.usersMap);
            const mergedNotes = this.mergeCircuitoNotes(activated.circuitoId, circ.parentCircuitoId, notesMap);
            return {
                ...activated,
                id: activated.id,
                proceso_id: activated.id,
                unidad_id: vu.unidad_id,
                tractor_id: circ.tractorId,
                semi_id: circ.semiId,
                box_id: activated.boxId,
                estado: this.normalizeBoxEstado(activated.estado),
                llegada_at: (activated.llegadaZonaAt || activated.pendienteAt).toISOString(),
                inicio_at: activated.ingresoBoxAt ? activated.ingresoBoxAt.toISOString() : null,
                salida_at: activated.salidaAt ? activated.salidaAt.toISOString() : null,
                notes: mergedNotes,
            };
        });
        this.invalidate();
        await this.hydrateBoard();
        return res;
    }
    /**
     * Jerarquía j1 (encargado_zona): Reasigna el box_id (FK en base.usuarios_taller)
     * de un operario perteneciente a su misma zona y, si el destino es un box válido,
     * lo asigna directamente a todas las unidades activas en proceso en ese box (ADENTRO y AFUERA).
     * Actualización quirúrgica O(1) en Hot RAM C1 sin re-hidratar DB ni remover procesos previos.
     */
    async reasignarBoxOperario(operarioId, targetBoxId, actorUsuarioId, options) {
        const { index } = await this.ensureRuntimeIndex();
        const isCoord = options?.actorRole === 'coordinacion';
        let actorMeta = null;
        if (isCoord) {
            const coordAuthorized = await this.isCoordinacionUserAuthorized(actorUsuarioId);
            if (!coordAuthorized) {
                throw new ForbiddenError('Permiso denegado: el usuario no pertenece a la jerarquía autorizada de Coordinación.');
            }
        }
        else {
            actorMeta = await this.resolveTallerActorMeta(actorUsuarioId, index);
            if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
                throw new ForbiddenError('Permiso denegado: solo el rol encargado_zona (j1) o Coordinación pueden cambiar usuarios de box.');
            }
            if (!actorMeta.zone_id) {
                throw new ForbiddenError('Permiso denegado: el encargado_zona no tiene una zona asignada.');
            }
        }
        const opRes = await index_js_1.pool.query(`SELECT
         ut.id,
         ut.auth_user_id,
         ut.nombre_usuario,
         ut.rol,
         ut.box_id,
         ut.box_ids,
         COALESCE(ut.zone_id, b.zone_id) AS effective_zone_id
       FROM base.usuarios_taller ut
       LEFT JOIN base.boxes b ON b.id = ut.box_id
       WHERE ut.id = $1::uuid
       LIMIT 1;`, [operarioId]);
        if (opRes.rows.length === 0) {
            throw new NotFoundError('Usuario no encontrado en base.usuarios_taller.');
        }
        const opRow = opRes.rows[0];
        const opRol = opRow.rol === 'encargado_zona' ? 'encargado_zona' : 'operario';
        if (!isCoord && opRol !== 'operario') {
            throw new ForbiddenError('Solo Coordinación puede reasignar de zona/box a usuarios con rol encargado_zona.');
        }
        const opZoneId = opRow.effective_zone_id ? String(opRow.effective_zone_id) : null;
        if (!isCoord && (!opZoneId || opZoneId !== actorMeta.zone_id)) {
            throw new ForbiddenError('Permiso denegado: solo podés mover operarios pertenecientes a tu zona.');
        }
        const normalizedBoxIds = Array.isArray(options?.targetBoxIds)
            ? Array.from(new Set(options.targetBoxIds.map((b) => String(b).trim()).filter(Boolean)))
            : undefined;
        let effectiveBoxId = targetBoxId !== undefined
            ? targetBoxId
            : normalizedBoxIds && normalizedBoxIds.length > 0
                ? normalizedBoxIds[0]
                : null;
        if (isCoord && normalizedBoxIds !== undefined && normalizedBoxIds.length === 0 && targetBoxId === undefined) {
            effectiveBoxId = null;
        }
        let effectiveZoneId = isCoord
            ? options?.targetZoneId ?? opZoneId
            : actorMeta.zone_id;
        let targetBoxName = null;
        const resolvedBoxIds = normalizedBoxIds ?? (effectiveBoxId ? [effectiveBoxId] : []);
        for (const bid of resolvedBoxIds) {
            let targetBox = index.boxesMap.get(bid) || null;
            if (!targetBox) {
                const boxRes = await index_js_1.pool.query(`SELECT b.id, b.box_name, b.zone_id, z.zone_name, b.permite_adentro, b.permite_afuera
           FROM base.boxes b
           INNER JOIN base.zones z ON z.id = b.zone_id
           WHERE b.id = $1::uuid
           LIMIT 1;`, [bid]);
                if (boxRes.rows.length > 0) {
                    const bRow = boxRes.rows[0];
                    targetBox = {
                        box_name: String(bRow.box_name),
                        zone_id: String(bRow.zone_id),
                        zone_name: String(bRow.zone_name),
                        permite_adentro: bRow.permite_adentro !== false,
                        permite_afuera: bRow.permite_afuera !== false,
                    };
                    index.boxesMap.set(bid, targetBox);
                }
            }
            if (!targetBox) {
                throw new NotFoundError('El box destino no existe en base.boxes.');
            }
            if (!isCoord && targetBox.zone_id !== actorMeta.zone_id) {
                throw new ForbiddenError('Permiso denegado: el box destino no pertenece a tu zona.');
            }
            if (isCoord && !options?.targetZoneId) {
                effectiveZoneId = targetBox.zone_id;
            }
            else if (effectiveZoneId && targetBox.zone_id !== effectiveZoneId) {
                throw new ConflictError('Todos los boxes asignados deben pertenecer a la misma zona.');
            }
            if (bid === effectiveBoxId) {
                targetBoxName = targetBox.box_name;
            }
        }
        if (!effectiveZoneId) {
            throw new NotFoundError('No se pudo determinar la zona destino del usuario.');
        }
        if (isCoord && options?.targetZoneId && !index.zonesMap.has(options.targetZoneId)) {
            const zRes = await index_js_1.pool.query(`SELECT id, zone_name FROM base.zones WHERE id = $1::uuid LIMIT 1;`, [options.targetZoneId]);
            if (zRes.rows.length === 0) {
                throw new NotFoundError('La zona destino no existe en base.zones.');
            }
            index.zonesMap.set(options.targetZoneId, String(zRes.rows[0].zone_name));
        }
        const previousBoxId = opRow.box_id ? String(opRow.box_id) : null;
        const previousBoxIds = Array.isArray(opRow.box_ids) ? opRow.box_ids.map(String) : [];
        const opId = String(opRow.id);
        const opNombre = String(opRow.nombre_usuario);
        const sameBoxIds = normalizedBoxIds === undefined ||
            (previousBoxIds.length === resolvedBoxIds.length &&
                resolvedBoxIds.every((id) => previousBoxIds.includes(id)));
        if (previousBoxId === effectiveBoxId && opZoneId === effectiveZoneId && sameBoxIds) {
            return {
                changed: false,
                previousBoxId,
                assignedProcesosIds: [],
                operario: {
                    id: opId,
                    nombre_usuario: opNombre,
                    rol: opRol,
                    zone_id: effectiveZoneId,
                    box_id: effectiveBoxId,
                    box_name: targetBoxName,
                    box_ids: previousBoxIds,
                },
            };
        }
        const updatedProcesosRows = [];
        const client = await index_js_1.pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`SELECT set_config('app.instance_id', $1, true);`, [this.instanceId]);
            if (isCoord && normalizedBoxIds !== undefined) {
                await client.query(`UPDATE base.usuarios_taller
           SET box_id = $1::uuid,
               box_ids = $2::uuid[],
               zone_id = $3::uuid,
               updated_at = now()
           WHERE id = $4::uuid
           RETURNING id, nombre_usuario, rol, zone_id, box_id, box_ids;`, [effectiveBoxId, resolvedBoxIds, effectiveZoneId, opId]);
            }
            else {
                await client.query(`UPDATE base.usuarios_taller
           SET box_id = $1::uuid,
               zone_id = $2::uuid,
               updated_at = now()
           WHERE id = $3::uuid
           RETURNING id, nombre_usuario, rol, zone_id, box_id, box_ids;`, [effectiveBoxId, effectiveZoneId, opId]);
            }
            if (opRol === 'operario' && effectiveBoxId !== null) {
                const procUpdRes = await client.query(`UPDATE base.procesos
           SET usuarios_ids = array_append(COALESCE(usuarios_ids, '{}'::uuid[]), $1::uuid),
               encargado_id = COALESCE($2::uuid, encargado_id),
               encargado_at = CASE WHEN $2::uuid IS NOT NULL THEN now() ELSE encargado_at END,
               updated_at = now()
           WHERE box_id = $3::uuid
             AND zone_id = $4::uuid
             AND ingreso_box_at IS NOT NULL
             AND salida_at IS NULL
             AND anulado_at IS NULL
             AND NOT ($1::uuid = ANY(COALESCE(usuarios_ids, '{}'::uuid[])))
           RETURNING id, usuarios_ids, encargado_id, encargado_at;`, [opId, actorMeta?.id ?? null, effectiveBoxId, effectiveZoneId]);
                for (const r of procUpdRes.rows) {
                    updatedProcesosRows.push({
                        id: String(r.id),
                        usuarios_ids: Array.isArray(r.usuarios_ids) ? r.usuarios_ids.map(String) : [],
                        encargado_id: r.encargado_id ? String(r.encargado_id) : null,
                        encargado_at: r.encargado_at ?? null,
                    });
                }
            }
            await client.query('COMMIT');
        }
        catch (err) {
            await client.query('ROLLBACK').catch(() => { });
            throw err;
        }
        finally {
            client.release();
        }
        const assignedProcesosIds = updatedProcesosRows.map((r) => r.id);
        const finalBoxIds = resolvedBoxIds;
        if (this.cachedCatalog && this.runtimeIndex) {
            const catalogUser = this.cachedCatalog.usuarios.find((u) => u.id === opId);
            if (catalogUser) {
                catalogUser.box_id = effectiveBoxId;
                catalogUser.box_name = targetBoxName;
                catalogUser.zone_id = effectiveZoneId;
                catalogUser.box_ids = finalBoxIds;
            }
            const updatedMeta = {
                id: opId,
                rol: opRol,
                zone_id: effectiveZoneId,
                box_id: effectiveBoxId,
            };
            this.runtimeIndex.tallerUsersMetaMap.set(opId, updatedMeta);
            if (opRow.auth_user_id) {
                this.runtimeIndex.tallerUsersMetaMap.set(String(opRow.auth_user_id), updatedMeta);
            }
            if (opRol === 'operario') {
                if (previousBoxId) {
                    const prevList = this.runtimeIndex.operariosByBoxMap.get(previousBoxId);
                    if (prevList) {
                        this.runtimeIndex.operariosByBoxMap.set(previousBoxId, prevList.filter((o) => o.id !== opId));
                    }
                }
                if (effectiveBoxId) {
                    const nextList = (this.runtimeIndex.operariosByBoxMap.get(effectiveBoxId) || []).filter((o) => o.id !== opId);
                    nextList.push({ id: opId, nombre_usuario: opNombre });
                    nextList.sort((a, b) => a.nombre_usuario.localeCompare(b.nombre_usuario, 'es', { sensitivity: 'base' }));
                    this.runtimeIndex.operariosByBoxMap.set(effectiveBoxId, nextList);
                }
            }
            if (this.cache) {
                if (updatedProcesosRows.length > 0) {
                    const patchByProcId = new Map(updatedProcesosRows.map((r) => [r.id, r]));
                    const encargadoNombre = actorMeta?.id ? index.usersMap.get(actorMeta.id) || null : null;
                    for (const card of this.cache.activos) {
                        const patched = patchByProcId.get(card.proceso_id);
                        if (patched) {
                            card.usuarios_ids = patched.usuarios_ids;
                            card.usuarios_nombres = patched.usuarios_ids.map((uid) => index.usersMap.get(uid) || 'Operario');
                            card.encargado_id = patched.encargado_id;
                            if (encargadoNombre)
                                card.encargado_nombre = encargadoNombre;
                            card.encargado_at = patched.encargado_at
                                ? new Date(patched.encargado_at).toISOString()
                                : null;
                        }
                    }
                }
                this.cache.catalog = this.cachedCatalog;
                this.cache.tallerZoneMaps = this.buildTallerZoneMaps(this.cachedCatalog, this.cache.activos);
                this.cache.etag = this.computeBoardEtag(this.cache.activos, this.cache.holds, this.cache.circuitos_abiertos, this.cachedCatalog, this.cache.circuitos_timelines);
                this.cache.coordEtag = this.computeEtag({
                    base: this.cache.etag,
                    circuitos_terminados: this.cache.circuitos_terminados,
                });
                this.cache.updatedAt = Date.now();
            }
        }
        else {
            this.invalidate(true);
        }
        return {
            changed: true,
            previousBoxId,
            assignedProcesosIds,
            operario: {
                id: opId,
                nombre_usuario: opNombre,
                rol: opRol,
                zone_id: effectiveZoneId,
                box_id: effectiveBoxId,
                box_name: targetBoxName,
                box_ids: finalBoxIds,
            },
        };
    }
    /**
     * Jerarquía j1 (encargado_zona): Quita un operario de base.procesos.usuarios_ids
     * en un proceso activo de su zona (sin modificar base.usuarios_taller.box_id).
     * Actualización quirúrgica O(1) en Hot RAM C1.
     */
    async quitarOperarioDeProceso(procesoId, operarioId, actorUsuarioId) {
        const { index } = await this.ensureRuntimeIndex();
        const actorMeta = await this.resolveTallerActorMeta(actorUsuarioId, index);
        if (!actorMeta || actorMeta.rol !== 'encargado_zona') {
            throw new ForbiddenError('Permiso denegado: solo el rol encargado_zona (j1) puede quitar operarios de un proceso.');
        }
        if (!actorMeta.zone_id) {
            throw new ForbiddenError('Permiso denegado: el encargado_zona no tiene una zona asignada.');
        }
        const procRes = await index_js_1.pool.query(`SELECT id, zone_id, salida_at, anulado_at, usuarios_ids
       FROM base.procesos
       WHERE id = $1::uuid
       LIMIT 1;`, [procesoId]);
        if (procRes.rows.length === 0) {
            throw new NotFoundError('Proceso no encontrado en base.procesos.');
        }
        const procRow = procRes.rows[0];
        const procZoneId = String(procRow.zone_id);
        if (procZoneId !== actorMeta.zone_id) {
            throw new ForbiddenError('Permiso denegado: solo podés quitar operarios de procesos dentro de tu zona asignada.');
        }
        if (procRow.salida_at || procRow.anulado_at) {
            throw new ConflictError('No se puede modificar un proceso finalizado o anulado.');
        }
        const updRes = await this.runWriteTx((tx) => tx.execute((0, drizzle_orm_1.sql) `UPDATE base.procesos
            SET usuarios_ids = array_remove(COALESCE(usuarios_ids, '{}'::uuid[]), ${operarioId}::uuid),
                encargado_id = ${actorMeta.id}::uuid,
                encargado_at = now(),
                updated_at = now()
            WHERE id = ${procesoId}::uuid
              AND zone_id = ${actorMeta.zone_id}::uuid
              AND salida_at IS NULL
              AND anulado_at IS NULL
              AND ${operarioId}::uuid = ANY(COALESCE(usuarios_ids, '{}'::uuid[]))
            RETURNING id, usuarios_ids, encargado_id, encargado_at;`));
        if (updRes.rows.length === 0) {
            const currentIds = Array.isArray(procRow.usuarios_ids)
                ? procRow.usuarios_ids.map(String)
                : [];
            return {
                changed: false,
                procesoId,
                operarioId,
                zoneId: procZoneId,
                usuarios_ids: currentIds,
                usuarios_nombres: currentIds.map((uid) => index.usersMap.get(uid) || 'Operario'),
            };
        }
        const updatedRow = updRes.rows[0];
        const nextIds = Array.isArray(updatedRow.usuarios_ids)
            ? updatedRow.usuarios_ids.map(String)
            : [];
        const nextNombres = nextIds.map((uid) => index.usersMap.get(uid) || 'Operario');
        if (this.cache && this.cachedCatalog) {
            const card = this.cache.activos.find((c) => c.proceso_id === procesoId);
            if (card) {
                card.usuarios_ids = nextIds;
                card.usuarios_nombres = nextNombres;
                card.encargado_id = updatedRow.encargado_id ? String(updatedRow.encargado_id) : null;
                card.encargado_nombre = index.usersMap.get(actorMeta.id) || null;
                card.encargado_at = updatedRow.encargado_at
                    ? new Date(updatedRow.encargado_at).toISOString()
                    : null;
            }
            this.cache.tallerZoneMaps = this.buildTallerZoneMaps(this.cachedCatalog, this.cache.activos);
            this.cache.etag = this.computeBoardEtag(this.cache.activos, this.cache.holds, this.cache.circuitos_abiertos, this.cachedCatalog, this.cache.circuitos_timelines);
            this.cache.coordEtag = this.computeEtag({
                base: this.cache.etag,
                circuitos_terminados: this.cache.circuitos_terminados,
            });
            this.cache.updatedAt = Date.now();
        }
        else {
            this.invalidate(true);
        }
        return {
            changed: true,
            procesoId,
            operarioId,
            zoneId: procZoneId,
            usuarios_ids: nextIds,
            usuarios_nombres: nextNombres,
        };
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
            const circProcesos = await tx
                .select({
                id: schema_js_1.procesos.id,
                orden: schema_js_1.procesos.orden,
                pendienteAt: schema_js_1.procesos.pendienteAt,
                llegadaZonaAt: schema_js_1.procesos.llegadaZonaAt,
                ingresoBoxAt: schema_js_1.procesos.ingresoBoxAt,
                salidaAt: schema_js_1.procesos.salidaAt,
                salioConPendientes: schema_js_1.procesos.salioConPendientes,
                anuladoAt: schema_js_1.procesos.anuladoAt,
            })
                .from(schema_js_1.procesos)
                .where((0, drizzle_orm_1.and)((0, drizzle_orm_1.eq)(schema_js_1.procesos.circuitoId, circuitoId), (0, drizzle_orm_1.isNull)(schema_js_1.procesos.anuladoAt)))
                .orderBy((0, drizzle_orm_1.sql) `${schema_js_1.procesos.orden} ASC NULLS LAST`, (0, drizzle_orm_1.asc)(schema_js_1.procesos.pendienteAt), (0, drizzle_orm_1.asc)(schema_js_1.procesos.id));
            const preasignadosMap = new Map();
            const nonPreasignadosSet = new Set();
            for (const p of circProcesos) {
                if (!p.llegadaZonaAt && !p.ingresoBoxAt && !p.salidaAt) {
                    preasignadosMap.set(p.id, p);
                }
                else {
                    nonPreasignadosSet.add(p.id);
                }
            }
            for (const reqId of uniqueRequestedIds) {
                if (nonPreasignadosSet.has(reqId)) {
                    throw new ConflictError('Solo los procesos PREASIGNADO pueden reordenarse; los procesos en curso o terminados son inmutables.');
                }
                if (!preasignadosMap.has(reqId)) {
                    throw new NotFoundError(`El proceso (${reqId}) no pertenece al circuito (${circuitoId}) o fue anulado.`);
                }
            }
            // Conservar al final cualquier preasignado nuevo creado concurrentemente no incluido en la lista
            const finalOrderedIds = [...uniqueRequestedIds];
            const requestedSet = new Set(uniqueRequestedIds);
            for (const p of circProcesos) {
                if (preasignadosMap.has(p.id) && !requestedSet.has(p.id)) {
                    finalOrderedIds.push(p.id);
                }
            }
            const pgUuidArrayLiteral = `{${finalOrderedIds.join(',')}}`;
            await tx.execute((0, drizzle_orm_1.sql) `
        UPDATE base.procesos p
        SET orden = u.ord::smallint,
            updated_at = now()
        FROM unnest(${pgUuidArrayLiteral}::uuid[]) WITH ORDINALITY AS u(id, ord)
        WHERE p.id = u.id
          AND p.circuito_id = ${circuitoId}::uuid
          AND p.llegada_zona_at IS NULL
          AND p.ingreso_box_at IS NULL
          AND p.salida_at IS NULL
          AND p.anulado_at IS NULL
      `);
        });
        this.invalidate(false);
        const snapshot = await this.hydrateBoard(false);
        return {
            circuitoId,
            timeline: snapshot.circuitos_timelines[circuitoId] || [],
        };
    }
}
exports.hotRamBaseService = new HotRamBaseService();
