"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loginUsuarioTaller = loginUsuarioTaller;
exports.verificarAccesoTaller = verificarAccesoTaller;
exports.loginUserCoordinacion = loginUserCoordinacion;
exports.verificarAccesoCoordinacion = verificarAccesoCoordinacion;

const index_js_1 = require("../db/index.js");

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Autenticación de usuario de taller (base.usuarios_taller / auth.users).
 */
async function loginUsuarioTaller(nombreUsuario, password) {
    const cleanUser = String(nombreUsuario || '').trim();
    const res = await index_js_1.pool.query(
        `SELECT base.fn_login_usuario_taller($1::text, $2::text) AS auth_result;`,
        [cleanUser, password]
    );
    const authRes = res.rows[0]?.auth_result || {};
    if (!authRes.authenticated) {
        return {
            authenticated: false,
            error:
                authRes.error ||
                'Acceso denegado: ingreso delimitado exclusivamente a usuarios registrados en base.usuarios_taller.',
        };
    }
    return {
        authenticated: true,
        user: {
            id: String(authRes.id),
            auth_user_id: authRes.auth_user_id ? String(authRes.auth_user_id) : String(authRes.id),
            email: String(authRes.email || ''),
            nombre_usuario: String(authRes.nombre_usuario),
            rol: authRes.rol === 'encargado_zona' ? 'encargado_zona' : 'operario',
            box_id: authRes.box_id ? String(authRes.box_id) : null,
            box_name: String(authRes.box_name || ''),
            zone_id: authRes.zone_id ? String(authRes.zone_id) : null,
            zone_name: String(authRes.zone_name || ''),
        },
    };
}

async function verificarAccesoTaller(userId, runtimeIndex = null) {
    const cleanId = (userId || '').trim();
    if (!UUID_REGEX.test(cleanId)) {
        return { authorized: false, error: 'Identificador de sesión inválido' };
    }
    if (runtimeIndex) {
        const cachedMeta = runtimeIndex.tallerUsersMetaMap.get(cleanId);
        if (cachedMeta) {
            const boxInfo = cachedMeta.box_id ? runtimeIndex.boxesMap.get(cachedMeta.box_id) : null;
            const resolvedZoneId = cachedMeta.zone_id || boxInfo?.zone_id || null;
            const resolvedZoneName = resolvedZoneId
                ? runtimeIndex.zonesMap.get(resolvedZoneId) || boxInfo?.zone_name || ''
                : '';
            const nombreUsuario = runtimeIndex.usersMap.get(cachedMeta.id) || '';
            if (nombreUsuario) {
                return {
                    authorized: true,
                    user: {
                        id: cachedMeta.id,
                        auth_user_id: cachedMeta.id,
                        email: '',
                        nombre_usuario: nombreUsuario,
                        rol: cachedMeta.rol,
                        box_id: cachedMeta.box_id,
                        box_name: boxInfo?.box_name || '',
                        zone_id: resolvedZoneId,
                        zone_name: resolvedZoneName,
                    },
                };
            }
        }
    }
    const res = await index_js_1.pool.query(
        `SELECT base.fn_verificar_acceso_taller($1::uuid) AS verify_result;`,
        [cleanId]
    );
    const verifyRes = res.rows[0]?.verify_result || {};
    if (!verifyRes.authorized || !verifyRes.user) {
        return {
            authorized: false,
            error: verifyRes.error || 'Acceso denegado: el usuario no figura en base.usuarios_taller.',
        };
    }
    const rawUser = verifyRes.user;
    return {
        authorized: true,
        user: {
            ...rawUser,
            rol: rawUser.rol === 'encargado_zona' ? 'encargado_zona' : 'operario',
        },
    };
}

async function loginUserCoordinacion(nombreUsuario, password) {
    const cleanUser = String(nombreUsuario || '').trim();
    const res = await index_js_1.pool.query(
        `SELECT base.fn_login_user_coordinacion($1::text, $2::text) AS auth_result;`,
        [cleanUser, password]
    );
    const authRes = res.rows[0]?.auth_result || {};
    if (!authRes.authenticated) {
        return {
            authenticated: false,
            error:
                authRes.error ||
                'Acceso denegado: ingreso delimitado a usuarios registrados en base.user_coordinacion.',
        };
    }
    return {
        authenticated: true,
        user: {
            id: String(authRes.id),
            auth_user_id: authRes.auth_user_id ? String(authRes.auth_user_id) : String(authRes.id),
            email: String(authRes.email || ''),
            nombre_usuario: String(authRes.nombre_usuario),
            box_id: authRes.box_id ? String(authRes.box_id) : null,
            box_name: String(authRes.box_name || ''),
            zone_id: authRes.zone_id ? String(authRes.zone_id) : null,
            zone_name: String(authRes.zone_name || ''),
            rol: 'coordinacion',
        },
    };
}

async function verificarAccesoCoordinacion(userId, runtimeIndex = null) {
    const cleanId = (userId || '').trim();
    if (!UUID_REGEX.test(cleanId)) {
        return { authorized: false, error: 'Identificador de sesión inválido' };
    }
    if (runtimeIndex) {
        const cachedCoord = runtimeIndex.coordUsersMetaMap.get(cleanId);
        if (cachedCoord) {
            return {
                authorized: true,
                user: {
                    id: cachedCoord.id,
                    auth_user_id: cachedCoord.id,
                    email: '',
                    nombre_usuario: cachedCoord.nombre_usuario,
                    box_id: cachedCoord.box_id,
                    box_name: cachedCoord.box_name,
                    zone_id: cachedCoord.zone_id,
                    zone_name: cachedCoord.zone_name,
                    rol: 'coordinacion',
                },
            };
        }
    }
    const res = await index_js_1.pool.query(
        `SELECT base.fn_verificar_acceso_coordinacion($1::uuid) AS verify_result;`,
        [cleanId]
    );
    const verifyRes = res.rows[0]?.verify_result || {};
    if (!verifyRes.authorized || !verifyRes.user) {
        return {
            authorized: false,
            error: verifyRes.error || 'Acceso denegado: el usuario no figura en base.user_coordinacion.',
        };
    }
    return { authorized: true, user: verifyRes.user };
}
