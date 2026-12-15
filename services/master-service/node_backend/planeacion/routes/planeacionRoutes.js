"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPlaneacionRouter = createPlaneacionRouter;
exports.createLoginRateLimiter = createLoginRateLimiter;
const express_1 = require("express");
const zod_1 = require("zod");
const hotRamBaseService_js_1 = require("../services/hotRamBaseService.js");
const sessionTokenService_js_1 = require("../services/sessionTokenService.js");
const pushNotificationService = require("../services/pushNotificationService.js");
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_ACCOUNT_MAX_ATTEMPTS = 25;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_TRACKED_KEYS = 2000;
function createLoginRateLimiter() {
    const attempts = new Map();
    const prune = (now) => {
        for (const [k, entry] of attempts.entries()) {
            if (entry.resetAt <= now)
                attempts.delete(k);
        }
        if (attempts.size > LOGIN_MAX_TRACKED_KEYS) {
            const overflow = attempts.size - LOGIN_MAX_TRACKED_KEYS;
            let removed = 0;
            for (const k of attempts.keys()) {
                attempts.delete(k);
                removed++;
                if (removed >= overflow)
                    break;
            }
        }
    };
    const getKeys = (req, scope, username) => {
        // Derivar IP exclusivamente de req.ip (validada por Express 'trust proxy') o socket, jamás X-Forwarded-For crudo
        const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
        const ip = String(rawIp || 'unknown').trim().toLowerCase();
        const user = String(username || '').trim().toLowerCase().slice(0, 64);
        return {
            ipUserKey: `${scope}:${ip}:${user}`,
            accountKey: user ? `${scope}:account:${user}` : null,
        };
    };
    const inspectEntry = (key, maxAttempts, now) => {
        const entry = attempts.get(key);
        if (!entry || entry.resetAt <= now) {
            if (entry)
                attempts.delete(key);
            return { blocked: false, retryAfterSeconds: 0 };
        }
        if (entry.count >= maxAttempts) {
            return {
                blocked: true,
                retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
            };
        }
        return { blocked: false, retryAfterSeconds: 0 };
    };
    const bumpEntry = (key, now) => {
        const entry = attempts.get(key);
        if (!entry || entry.resetAt <= now) {
            attempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
        }
        else {
            entry.count += 1;
        }
    };
    return {
        check(req, scope, username) {
            const now = Date.now();
            const { ipUserKey, accountKey } = getKeys(req, scope, username);
            const ipCheck = inspectEntry(ipUserKey, LOGIN_MAX_ATTEMPTS, now);
            if (ipCheck.blocked)
                return ipCheck;
            if (accountKey) {
                return inspectEntry(accountKey, LOGIN_ACCOUNT_MAX_ATTEMPTS, now);
            }
            return { blocked: false, retryAfterSeconds: 0 };
        },
        recordFailure(req, scope, username) {
            const now = Date.now();
            if (attempts.size >= LOGIN_MAX_TRACKED_KEYS)
                prune(now);
            const { ipUserKey, accountKey } = getKeys(req, scope, username);
            bumpEntry(ipUserKey, now);
            if (accountKey)
                bumpEntry(accountKey, now);
        },
        reset(req, scope, username) {
            const { ipUserKey, accountKey } = getKeys(req, scope, username);
            attempts.delete(ipUserKey);
            if (accountKey)
                attempts.delete(accountKey);
        },
    };
}
const loginRateLimiter = createLoginRateLimiter();
function extractActorContext(req) {
    // Identidad estrictamente derivada del token HMAC firmado (Bearer o Cookie HttpOnly).
    // Jamás confiar en headers planos sin firma (x-taller-user-id / x-coordinacion-user-id).
    const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req);
    if (tokenSession) {
        return { actorUsuarioId: tokenSession.sub, origen: tokenSession.rol };
    }
    const rawOrigen = req.headers['x-origen'] ? String(req.headers['x-origen']).trim().toLowerCase() : '';
    return {
        actorUsuarioId: null,
        origen: rawOrigen === 'coordinacion' ? 'coordinacion' : 'taller',
    };
}
/**
 * Jerarquía de permisos estricta (/db-render-arch):
 * Únicamente usuarios con sesión HMAC firmada válida de base.user_coordinacion pueden ver/editar /coordinacion,
 * gestionar circuitos (Alta/Baja/Desunión) o eliminar registros (PREASIGNADO / notas).
 * Los usuarios de taller (base.usuarios_taller) tienen acceso denegado (403).
 */
async function requireCoordinacionAuth(req, res, actionLabel = 'ejecutar esta operación') {
    const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req, 'coordinacion');
    if (!tokenSession) {
        const tallerSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req, 'taller');
        if (tallerSession) {
            res.status(403).json({
                success: false,
                error: `Permiso denegado: usuarios_taller no tienen permiso para ${actionLabel}.`,
            });
            return null;
        }
        res.status(401).json({
            success: false,
            error: `Autenticación requerida: se requiere sesión activa firmada de Coordinación (base.user_coordinacion) para ${actionLabel}.`,
        });
        return null;
    }
    const coordId = tokenSession.sub;
    const authorized = await hotRamBaseService_js_1.hotRamBaseService.isCoordinacionUserAuthorized(coordId);
    if (!authorized) {
        res.status(403).json({
            success: false,
            error: 'Permiso denegado: el usuario no pertenece a la jerarquía autorizada de Coordinación (base.user_coordinacion).',
        });
        return null;
    }
    return coordId;
}
async function requireTallerOrCoordinacionAuth(req, res, actionLabel = 'acceder a este recurso') {
    const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req);
    if (!tokenSession) {
        res.status(401).json({
            success: false,
            error: `Autenticación requerida para ${actionLabel}.`,
        });
        return null;
    }
    if (tokenSession.rol === 'coordinacion') {
        const verifiedCoordId = await requireCoordinacionAuth(req, res, actionLabel);
        if (!verifiedCoordId)
            return null;
        return { role: 'coordinacion', userId: verifiedCoordId };
    }
    const authorized = await hotRamBaseService_js_1.hotRamBaseService.isTallerUserAuthorized(tokenSession.sub);
    if (!authorized) {
        res.status(403).json({
            success: false,
            error: 'Permiso denegado: el usuario no pertenece a la tabla autorizada base.usuarios_taller.',
        });
        return null;
    }
    return { role: 'taller', userId: tokenSession.sub };
}
/**
 * Jerarquía estricta para ingreso QR (/qr):
 * Únicamente usuarios con sesión HMAC válida en base.usuarios_taller con rol='encargado_zona'.
 * Operarios y usuarios no autenticados tienen acceso denegado (403 / 401).
 */
async function requireEncargadoZonaAuth(req, res, actionLabel = 'ejecutar esta operación QR') {
    const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req, 'taller');
    if (!tokenSession) {
        res.status(401).json({
            success: false,
            error: `Autenticación requerida: iniciá sesión como Encargado de Zona para ${actionLabel}.`,
        });
        return null;
    }
    const check = await hotRamBaseService_js_1.hotRamBaseService.isEncargadoZonaAuthorized(tokenSession.sub);
    if (!check.authorized) {
        res.status(403).json({
            success: false,
            error: check.existsInTaller
                ? `Acceso restringido: solo Encargados de Zona pueden ${actionLabel}.`
                : 'Permiso denegado: el usuario no pertenece a base.usuarios_taller.',
        });
        return null;
    }
    return {
        userId: tokenSession.sub,
        nombre_usuario: check.nombre_usuario,
        zone_id: check.zone_id,
        zone_name: check.zone_name,
    };
}
/**
 * Jerarquía unificada de alta de circuito (POST /api/planeacion/circuitos):
 * Autoriza Coordinación (base.user_coordinacion) y Encargado de Zona (base.usuarios_taller rol='encargado_zona').
 * Operarios y anónimos son rechazados (403 / 401).
 */
async function requireCoordinacionOrEncargadoZonaAuth(req, res, actionLabel = 'dar de alta un circuito') {
    const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req);
    if (!tokenSession) {
        res.status(401).json({
            success: false,
            error: `Autenticación requerida: se requiere sesión de Coordinación o Encargado de Zona para ${actionLabel}.`,
        });
        return null;
    }
    if (tokenSession.rol === 'coordinacion') {
        const verifiedCoordId = await requireCoordinacionAuth(req, res, actionLabel);
        if (!verifiedCoordId)
            return null;
        return { role: 'coordinacion', userId: verifiedCoordId };
    }
    const verifiedEnc = await requireEncargadoZonaAuth(req, res, actionLabel);
    if (!verifiedEnc)
        return null;
    return { role: 'encargado_zona', userId: verifiedEnc.userId };
}
function formatZodError(err, fallback = 'Datos de entrada inválidos.') {
    const flat = err.flatten();
    const parts = [];
    if (flat.formErrors.length > 0) {
        parts.push(...flat.formErrors);
    }
    for (const [field, messages] of Object.entries(flat.fieldErrors)) {
        if (Array.isArray(messages) && messages.length > 0) {
            parts.push(`${field}: ${messages.join(', ')}`);
        }
    }
    return parts.length > 0 ? parts.join(' | ') : fallback;
}
function sendRouteError(res, err, fallbackMessage) {
    if (err instanceof hotRamBaseService_js_1.ForbiddenError) {
        res.status(403).json({ success: false, error: err.message });
        return;
    }
    if (err instanceof hotRamBaseService_js_1.ConflictError) {
        res.status(409).json({ success: false, error: err.message });
        return;
    }
    if (err instanceof hotRamBaseService_js_1.NotFoundError) {
        res.status(404).json({ success: false, error: err.message });
        return;
    }
    const pgCode = err?.code;
    const msg = err instanceof Error ? err.message : fallbackMessage;
    if (pgCode === '23505' || msg.includes('CONFLICT:')) {
        res.status(409).json({
            success: false,
            error: msg.replace(/^CONFLICT:\s*/i, ''),
        });
        return;
    }
    res.status(500).json({
        success: false,
        error: msg,
    });
}
const procesoAlcanceSchema = zod_1.z.enum(['CONJUNTO', 'TRACTOR', 'SEMI']);
const llegadaSchema = zod_1.z.object({
    boxId: zod_1.z.string().uuid(),
    circuitoId: zod_1.z.string().uuid().nullable().optional(),
    alcance: procesoAlcanceSchema.optional(),
    unidadId: zod_1.z.string().uuid().nullable().optional(),
    tractorId: zod_1.z.string().uuid().nullable().optional(),
    semiId: zod_1.z.string().uuid().nullable().optional(),
    usuariosIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
    notaTexto: zod_1.z.string().max(1000).nullable().optional(),
    notaUsuarioId: zod_1.z.string().uuid().nullable().optional(),
});
const patchProcesoSchema = zod_1.z.object({
    boxId: zod_1.z.string().uuid().optional(),
    zoneId: zod_1.z.string().uuid().optional(),
    estado: zod_1.z.enum(['adentro', 'afuera']).nullable().optional(),
    usuariosIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
    targetEstado: zod_1.z.enum(['LLEGADA', 'INICIO', 'PENDIENTE']).optional(),
    encargadoId: zod_1.z.string().uuid().nullable().optional(),
    encargadosIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
    completarMiTarea: zod_1.z.boolean().optional(),
    action: zod_1.z.enum([
        'INICIAR',
        'FINALIZAR',
        'REABRIR',
        'DESHACER_INICIO',
        'DESHACER',
        'REVERTIR_A_HOLD',
        'MOVER_A_PENDIENTE_TALLER',
        'VOLVER_A_RESERVADO',
        'REINTEGRAR_A_PREASIGNADO',
        'ARCHIVAR',
    ]).optional(),
});
const notaSchema = zod_1.z.object({
    usuarioId: zod_1.z.string().uuid().nullable().optional(),
    usuario_id: zod_1.z.string().uuid().nullable().optional(),
    usuario: zod_1.z.string().nullable().optional(),
    location: zod_1.z.string().nullable().optional(),
    alcance: procesoAlcanceSchema.optional(),
    texto: zod_1.z.string().trim().min(1).max(1000),
});
const createHoldSchema = zod_1.z.object({
    zoneId: zod_1.z.string().uuid(),
    boxId: zod_1.z.string().uuid().nullable().optional(),
    circuitoId: zod_1.z.string().uuid().nullable().optional(),
    alcance: procesoAlcanceSchema.optional(),
    unidadId: zod_1.z.string().uuid().nullable().optional(),
    tractorId: zod_1.z.string().uuid().nullable().optional(),
    semiId: zod_1.z.string().uuid().nullable().optional(),
    orden: zod_1.z.number().min(0).optional(),
    usuariosIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
    encargadoId: zod_1.z.string().uuid().nullable().optional(),
    encargadosIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
    notaPlanificacion: zod_1.z.string().max(1000).nullable().optional(),
    procesoOrigenId: zod_1.z.string().uuid().nullable().optional(),
});
const circuitoNumeroSchema = zod_1.z
    .string()
    .trim()
    .refine((v) => v === '' || /^\d{1,5}$/.test(v), 'Solo se admiten dígitos numéricos (máximo 5 caracteres).')
    .transform((v) => (v === '' ? null : v));
const altaCircuitoSchema = zod_1.z.object({
    unidadId: zod_1.z.string().uuid().nullable().optional(),
    tractorId: zod_1.z.string().uuid().nullable().optional(),
    semiId: zod_1.z.string().uuid().nullable().optional(),
    tractorN: circuitoNumeroSchema.nullable().optional(),
    semiN: circuitoNumeroSchema.nullable().optional(),
    notaTexto: zod_1.z.string().max(1000).nullable().optional(),
});
const patchCircuitoNumerosSchema = zod_1.z
    .object({
    tractorN: circuitoNumeroSchema.nullable().optional(),
    semiN: circuitoNumeroSchema.nullable().optional(),
})
    .refine((data) => data.tractorN !== undefined || data.semiN !== undefined, 'Debe indicar tractorN o semiN.');
const desunirCircuitoSchema = zod_1.z.object({
    mantenerEn: zod_1.z.enum(['TRACTOR', 'SEMI']).optional(),
});
const cerrarCircuitoColdSchema = zod_1.z.object({
    motivo: zod_1.z.enum(['NUEVO_ENGANCHE', 'EGRESO']).optional().default('NUEVO_ENGANCHE'),
});
const reordenarProcesosCircuitoSchema = zod_1.z.object({
    procesoIds: zod_1.z.array(zod_1.z.string().uuid()).min(1).max(50),
});
const patchHoldSchema = zod_1.z.object({
    zoneId: zod_1.z.string().uuid().optional(),
    boxId: zod_1.z.string().uuid().nullable().optional(),
    orden: zod_1.z.number().min(0).optional(),
    usuariosIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
    encargadoId: zod_1.z.string().uuid().nullable().optional(),
    encargadosIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
    notaPlanificacion: zod_1.z.string().max(1000).nullable().optional(),
});
const activarHoldSchema = zod_1.z.object({
    boxId: zod_1.z.string().uuid().nullable().optional(),
    iniciarInmediato: zod_1.z.boolean().optional(),
    estado: zod_1.z.enum(['adentro', 'afuera']).nullable().optional(),
});
const loginTallerSchema = zod_1.z.object({
    nombre_usuario: zod_1.z.string().trim().min(1, 'El nombre de usuario es requerido'),
    password: zod_1.z.string().min(1, 'La contraseña es requerida'),
});
const patchOperarioBoxSchema = zod_1.z
    .object({
    boxId: zod_1.z.string().uuid().nullable().optional(),
    zoneId: zod_1.z.string().uuid().nullable().optional(),
    boxIds: zod_1.z.array(zod_1.z.string().uuid()).optional(),
})
    .refine((d) => d.boxId !== undefined || d.zoneId !== undefined || d.boxIds !== undefined, 'Debe indicar boxId, zoneId o boxIds.');
const qrAltaCircuitoSchema = zod_1.z.object({
    dominioTractor: zod_1.z
        .string()
        .trim()
        .min(3, 'Dominio de tractor inválido.')
        .max(32, 'Dominio de tractor demasiado largo.'),
    tractorN: circuitoNumeroSchema.nullable().optional(),
    semiN: circuitoNumeroSchema.nullable().optional(),
    registrarLlegadaZona: zod_1.z.boolean().optional().default(false),
});
const qrSalidaSchema = zod_1.z.object({
    dominioTractor: zod_1.z
        .string()
        .trim()
        .min(3, 'Dominio de tractor inválido.')
        .max(32, 'Dominio de tractor demasiado largo.'),
    tipo: zod_1.z.enum(['zona']).optional().default('zona'),
    completarMiTarea: zod_1.z.boolean().optional(),
});
const qrEntregarSchema = zod_1.z.object({
    dominioTractor: zod_1.z
        .string()
        .trim()
        .min(3, 'Dominio de tractor inválido.')
        .max(32, 'Dominio de tractor demasiado largo.'),
    destinoZoneId: zod_1.z.string().uuid().nullable().optional(),
});
const procesoEntregarSchema = zod_1.z.object({
    destinoZoneId: zod_1.z.string().uuid().nullable().optional(),
});
function createPlaneacionRouter(io) {
    const router = (0, express_1.Router)();
    hotRamBaseService_js_1.hotRamBaseService.startCrossInstanceSync(({ updatedAt, payload }) => {
        io.emit('planeacion_board_updated', {
            reason: 'remote_db_sync',
            payload,
            updatedAt,
        });
    });
    // Autenticación de Usuarios de Taller (base.usuarios_taller / base.fn_login_usuario_taller)
    router.post('/auth/login', async (req, res) => {
        const parsed = loginTallerSchema.safeParse({
            nombre_usuario: req.body?.nombre_usuario ?? req.body?.username ?? '',
            password: req.body?.password ?? '',
        });
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                authenticated: false,
                error: 'Ingresá usuario y contraseña.',
            });
            return;
        }
        const rateCheck = loginRateLimiter.check(req, 'taller', parsed.data.nombre_usuario);
        if (rateCheck.blocked) {
            res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
            res.status(429).json({
                success: false,
                authenticated: false,
                error: 'Demasiados intentos de inicio de sesión. Esperá unos minutos e intentá nuevamente.',
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.loginUsuarioTaller(parsed.data.nombre_usuario, parsed.data.password);
            if (!result.authenticated || !result.user) {
                loginRateLimiter.recordFailure(req, 'taller', parsed.data.nombre_usuario);
                res.status(401).json({
                    success: false,
                    authenticated: false,
                    error: result.error || 'Credenciales inválidas.',
                });
                return;
            }
            loginRateLimiter.reset(req, 'taller', parsed.data.nombre_usuario);
            const sessionToken = (0, sessionTokenService_js_1.signSessionToken)(result.user.id, 'taller');
            (0, sessionTokenService_js_1.setPersistentSessionCookie)(res, req, 'taller', sessionToken);
            res.json({
                success: true,
                authenticated: true,
                user: result.user,
                sessionToken,
                redirect: '/taller',
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                authenticated: false,
                error: err instanceof Error ? err.message : 'Error autenticando usuario de taller',
            });
        }
    });
    // Cierre explícito de sesión en dispositivo (Taller) + desvinculación opcional de token FCM
    router.post('/auth/logout', async (req, res) => {
        try {
            const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';
            if (fcmToken) {
                const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req, 'taller');
                await pushNotificationService.unregisterPushToken(fcmToken, tokenSession?.sub || null);
            }
        }
        catch (err) {
            console.warn('⚠️ [Planeación] Error desvinculando token FCM en logout:', err?.message || err);
        }
        (0, sessionTokenService_js_1.clearPersistentSessionCookie)(res, req, 'taller');
        res.json({ success: true });
    });
    // Registro y baja de token FCM para notificaciones push a Jerarquía 2 (encargado_zona)
    const pushTokenSchema = zod_1.z.object({
        fcmToken: zod_1.z.string().trim().min(10).max(512),
        platform: zod_1.z.string().trim().max(24).optional(),
        appVersion: zod_1.z.string().trim().max(48).optional(),
    });
    router.post('/push/register', async (req, res) => {
        const actor = await requireEncargadoZonaAuth(req, res, 'registrar dispositivo para notificaciones');
        if (!actor)
            return;
        const parsed = pushTokenSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: 'Token de notificación inválido.',
            });
            return;
        }
        try {
            const record = await pushNotificationService.registerPushToken(actor.userId, parsed.data.fcmToken, {
                platform: parsed.data.platform || 'android',
                appVersion: parsed.data.appVersion || null,
            });
            console.log(
                `[push] register OK user=${actor.userId} platform=${parsed.data.platform || 'android'} version=${parsed.data.appVersion || '-'} token=${parsed.data.fcmToken.slice(0, 12)}...`
            );
            res.json({ success: true, registered: true, device: record });
        }
        catch (err) {
            sendRouteError(res, err, 'Error registrando token de notificaciones');
        }
    });
    router.post('/push/unregister', async (req, res) => {
        const actor = await requireEncargadoZonaAuth(req, res, 'desvincular dispositivo de notificaciones');
        if (!actor)
            return;
        const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';
        if (!fcmToken || fcmToken.length < 10) {
            res.status(400).json({ success: false, error: 'Token de notificación requerido.' });
            return;
        }
        try {
            const result = await pushNotificationService.unregisterPushToken(fcmToken, actor.userId);
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error desvinculando token de notificaciones');
        }
    });
    // Verificación de acceso a /taller delimitada estrictamente por base.usuarios_taller (Token HMAC / Cookie)
    router.get('/auth/verify', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req, 'taller');
        const userId = tokenSession?.sub || '';
        if (!userId) {
            res.status(200).json({
                success: true,
                authorized: false,
                error: 'Sesión no iniciada',
            });
            return;
        }
        try {
            // Validar directo contra DB en /verify para que bajas/revocaciones surtan efecto inmediato
            const result = await hotRamBaseService_js_1.hotRamBaseService.verificarAccesoTaller(userId, true);
            if (!result.authorized || !result.user) {
                hotRamBaseService_js_1.hotRamBaseService.invalidate(true);
                (0, sessionTokenService_js_1.clearPersistentSessionCookie)(res, req, 'taller');
                res.status(403).json({
                    success: false,
                    authorized: false,
                    error: result.error || 'Acceso delimitado a base.usuarios_taller',
                });
                return;
            }
            // Renovación deslizante (sliding 30d) para mantener la sesión persistente en el dispositivo
            const sessionToken = (0, sessionTokenService_js_1.signSessionToken)(String(result.user.id), 'taller');
            (0, sessionTokenService_js_1.setPersistentSessionCookie)(res, req, 'taller', sessionToken);
            res.json({
                success: true,
                authorized: true,
                user: result.user,
                sessionToken,
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                authorized: false,
                error: err instanceof Error ? err.message : 'Error verificando sesión de taller',
            });
        }
    });
    // Autenticación de Usuarios de Coordinación (base.user_coordinacion / base.fn_login_user_coordinacion)
    router.post('/auth/coordinacion/login', async (req, res) => {
        const parsed = loginTallerSchema.safeParse({
            nombre_usuario: req.body?.nombre_usuario ?? req.body?.username ?? '',
            password: req.body?.password ?? '',
        });
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                authenticated: false,
                error: 'Ingresá usuario y contraseña.',
            });
            return;
        }
        const rateCheck = loginRateLimiter.check(req, 'coordinacion', parsed.data.nombre_usuario);
        if (rateCheck.blocked) {
            res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
            res.status(429).json({
                success: false,
                authenticated: false,
                error: 'Demasiados intentos de inicio de sesión. Esperá unos minutos e intentá nuevamente.',
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.loginUserCoordinacion(parsed.data.nombre_usuario, parsed.data.password);
            if (!result.authenticated || !result.user) {
                loginRateLimiter.recordFailure(req, 'coordinacion', parsed.data.nombre_usuario);
                res.status(401).json({
                    success: false,
                    authenticated: false,
                    error: result.error || 'Credenciales inválidas.',
                });
                return;
            }
            loginRateLimiter.reset(req, 'coordinacion', parsed.data.nombre_usuario);
            const sessionToken = (0, sessionTokenService_js_1.signSessionToken)(result.user.id, 'coordinacion');
            (0, sessionTokenService_js_1.setPersistentSessionCookie)(res, req, 'coordinacion', sessionToken);
            res.json({
                success: true,
                authenticated: true,
                user: result.user,
                sessionToken,
                redirect: '/coordinacion',
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                authenticated: false,
                error: err instanceof Error ? err.message : 'Error autenticando usuario de coordinación',
            });
        }
    });
    // Cierre explícito de sesión en dispositivo (Coordinación)
    router.post('/auth/coordinacion/logout', (req, res) => {
        (0, sessionTokenService_js_1.clearPersistentSessionCookie)(res, req, 'coordinacion');
        res.json({ success: true });
    });
    // Verificación de acceso a Coordinación delimitada por base.user_coordinacion (Token HMAC / Cookie)
    router.get('/auth/coordinacion/verify', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const tokenSession = (0, sessionTokenService_js_1.extractSessionFromRequest)(req, 'coordinacion');
        const userId = tokenSession?.sub || '';
        if (!userId) {
            res.status(200).json({
                success: true,
                authorized: false,
                error: 'Sesión no iniciada',
            });
            return;
        }
        try {
            // Validar directo contra DB en /verify para que bajas/revocaciones surtan efecto inmediato
            const result = await hotRamBaseService_js_1.hotRamBaseService.verificarAccesoCoordinacion(userId, true);
            if (!result.authorized || !result.user) {
                hotRamBaseService_js_1.hotRamBaseService.invalidate(true);
                (0, sessionTokenService_js_1.clearPersistentSessionCookie)(res, req, 'coordinacion');
                res.status(403).json({
                    success: false,
                    authorized: false,
                    error: result.error || 'Acceso delimitado a base.user_coordinacion',
                });
                return;
            }
            // Renovación deslizante (sliding 30d) para mantener la sesión persistente en el dispositivo
            const sessionToken = (0, sessionTokenService_js_1.signSessionToken)(String(result.user.id), 'coordinacion');
            (0, sessionTokenService_js_1.setPersistentSessionCookie)(res, req, 'coordinacion', sessionToken);
            res.json({
                success: true,
                authorized: true,
                user: result.user,
                sessionToken,
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                authorized: false,
                error: err instanceof Error ? err.message : 'Error verificando sesión de coordinación',
            });
        }
    });
    // Tablero caliente C1 (activos + holds + catalog) con soporte ETag / 304
    // includeCatalog=0 omite el catálogo completo para mantener /taller ultra liviano (/db-perf-review)
    // Con zoneId válido junto a includeCatalog=0, proyecta solo cards del sector y taller_zone_map (sin catalog).
    router.get('/board', async (req, res) => {
        try {
            const includeCatalog = req.query.includeCatalog !== '0';
            const includeTimelines = req.query.includeTimelines !== '0';
            if (includeCatalog) {
                if (!(await requireCoordinacionAuth(req, res, 'ver el tablero de coordinación')))
                    return;
            }
            else {
                if (!(await requireTallerOrCoordinacionAuth(req, res, 'ver el tablero de taller')))
                    return;
            }
            const rawZoneId = typeof req.query.zoneId === 'string' ? req.query.zoneId.trim() : '';
            const validZoneId = UUID_REGEX.test(rawZoneId) ? rawZoneId : '';
            const sectorZoneId = !includeCatalog ? validZoneId : '';
            const snapshot = await hotRamBaseService_js_1.hotRamBaseService.getBoardSnapshot();
            const lite = !includeCatalog && sectorZoneId
                ? hotRamBaseService_js_1.hotRamBaseService.buildLiteTallerBoardPayload(snapshot, sectorZoneId, includeTimelines)
                : null;
            const effectiveEtag = includeCatalog
                ? validZoneId
                    ? `${snapshot.coordEtag.slice(0, -1)}-coord-v13-${validZoneId}"`
                    : `${snapshot.coordEtag.slice(0, -1)}-coord-v13"`
                : lite
                    ? includeTimelines
                        ? `${lite.etag.slice(0, -1)}-taller-v15-${sectorZoneId}"`
                        : `${lite.etag.slice(0, -1)}-qr-v15-${sectorZoneId}"`
                    : `${snapshot.etag.slice(0, -1)}-taller-v14"`;
            const clientEtag = req.headers['if-none-match'];
            if (clientEtag && clientEtag === effectiveEtag) {
                res.status(304).end();
                return;
            }
            res.setHeader('ETag', effectiveEtag);
            res.setHeader('Cache-Control', 'no-cache');
            if (lite) {
                res.json({
                    success: true,
                    activos: lite.activos,
                    holds: lite.holds,
                    ...(includeTimelines ? { circuitos_timelines: lite.circuitos_timelines } : {}),
                    taller_zone_map: lite.taller_zone_map,
                    zonas_destino: lite.zonas_destino,
                    updatedAt: snapshot.updatedAt,
                });
                return;
            }
            const tallerZoneMap = validZoneId ? snapshot.tallerZoneMaps.get(validZoneId) ?? null : null;
            if (includeCatalog) {
                const coordPayload = hotRamBaseService_js_1.hotRamBaseService.buildCoordinacionBoardPayload(snapshot);
                res.json({
                    success: true,
                    activos: coordPayload.activos,
                    holds: coordPayload.holds,
                    circuitos_abiertos: coordPayload.circuitos_abiertos,
                    circuitos_terminados: coordPayload.circuitos_terminados,
                    circuitos_timelines: coordPayload.circuitos_timelines,
                    catalog: coordPayload.catalog,
                    ...(validZoneId ? { taller_zone_map: tallerZoneMap } : {}),
                    updatedAt: snapshot.updatedAt,
                });
                return;
            }
            res.json({
                success: true,
                activos: snapshot.activos,
                holds: snapshot.holds,
                circuitos_timelines: snapshot.circuitos_timelines,
                ...(validZoneId ? { taller_zone_map: tallerZoneMap } : {}),
                updatedAt: snapshot.updatedAt,
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error cargando tablero',
            });
        }
    });
    // Mapeo C1 Hot RAM dedicado para renderizado de /taller por zona (boxes contenidos + adentro/afuera)
    router.get('/taller-zone-map/:zoneId', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'consultar el mapa de zona')))
            return;
        const zoneId = String(req.params.zoneId || '').trim();
        if (!UUID_REGEX.test(zoneId)) {
            res.status(400).json({ success: false, error: 'zoneId inválido (se requiere UUID).' });
            return;
        }
        try {
            const { zoneMap, etag, updatedAt } = await hotRamBaseService_js_1.hotRamBaseService.getTallerZoneMap(zoneId);
            if (!zoneMap) {
                res.status(404).json({ success: false, error: `Zona ${zoneId} no encontrada en base.zones.` });
                return;
            }
            const clientEtag = req.headers['if-none-match'];
            if (clientEtag && clientEtag === etag) {
                res.status(304).end();
                return;
            }
            res.setHeader('ETag', etag);
            res.setHeader('Cache-Control', 'no-cache');
            res.json({
                success: true,
                taller_zone_map: zoneMap,
                updatedAt,
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error cargando mapeo de boxes de zona',
            });
        }
    });
    // Refresco forzado de C1 Hot RAM
    router.post('/board/refresh', async (req, res) => {
        if (!(await requireCoordinacionAuth(req, res, 'refrescar el tablero')))
            return;
        try {
            const snapshot = await hotRamBaseService_js_1.hotRamBaseService.hydrateBoard(true);
            io.emit('planeacion_board_updated', { updatedAt: snapshot.updatedAt });
            res.json({
                success: true,
                count: snapshot.activos.length,
                holdsCount: snapshot.holds.length,
                updatedAt: snapshot.updatedAt,
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error refrescando tablero',
            });
        }
    });
    // =========================================================================
    // CIRCUITOS V3 (Alta en Planta / Baja en cualquier instancia / Desunión Tractor-Semi)
    // =========================================================================
    router.get('/circuitos', async (req, res) => {
        if (!(await requireCoordinacionAuth(req, res, 'listar circuitos abiertos')))
            return;
        try {
            const snapshot = await hotRamBaseService_js_1.hotRamBaseService.getBoardSnapshot();
            res.json({
                success: true,
                circuitos: snapshot.circuitos_abiertos,
                updatedAt: snapshot.updatedAt,
            });
        }
        catch (err) {
            sendRouteError(res, err, 'Error listando circuitos abiertos');
        }
    });
    router.post('/circuitos', async (req, res) => {
        const actor = await requireCoordinacionOrEncargadoZonaAuth(req, res, 'dar de alta un circuito');
        if (!actor)
            return;
        const parsed = altaCircuitoSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        try {
            const circuito = await hotRamBaseService_js_1.hotRamBaseService.altaCircuito({
                ...parsed.data,
                coordUserId: actor.role === 'coordinacion' ? actor.userId : null,
                encargadoUserId: actor.role === 'encargado_zona' ? actor.userId : null,
            });
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_ALTA',
                circuitoId: circuito.circuito_id,
                updatedAt: Date.now(),
            });
            res.status(201).json({ success: true, circuito });
        }
        catch (err) {
            sendRouteError(res, err, 'Error dando de alta el circuito');
        }
    });
    // =========================================================================
    // INGRESO QR SOLO-TRACTOR (Exclusivo Encargados de Zona · Hot RAM C1)
    // =========================================================================
    router.get('/qr/resolve', async (req, res) => {
        const actor = await requireEncargadoZonaAuth(req, res, 'consultar dominios por QR');
        if (!actor)
            return;
        const rawDominio = typeof req.query.dominio === 'string' ? req.query.dominio.trim() : '';
        if (!rawDominio || rawDominio.length > 32) {
            res.status(400).json({
                success: false,
                error: 'Parámetro dominio requerido (3 a 32 caracteres).',
            });
            return;
        }
        try {
            const resolved = await hotRamBaseService_js_1.hotRamBaseService.resolveDominioTractorForQr(rawDominio, actor.zone_id, actor.userId);
            res.setHeader('Cache-Control', 'no-store');
            res.json({
                success: true,
                ...resolved,
            });
        }
        catch (err) {
            sendRouteError(res, err, 'Error resolviendo dominio de tractor');
        }
    });
    router.post('/qr/alta-circuito', async (req, res) => {
        const actor = await requireEncargadoZonaAuth(req, res, 'registrar ingreso de tractor por QR');
        if (!actor)
            return;
        const parsed = qrAltaCircuitoSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Dominio de tractor inválido.'),
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.altaCircuitoPorDominioTractor(parsed.data.dominioTractor, actor.userId, {
                tractorN: parsed.data.tractorN ?? null,
                semiN: parsed.data.semiN ?? null,
                registrarLlegadaZona: parsed.data.registrarLlegadaZona,
                actorZoneId: actor.zone_id,
            });
            const llegadaZona = 'llegada_zona' in result ? result.llegada_zona ?? null : null;
            io.emit('planeacion_board_updated', {
                action: parsed.data.registrarLlegadaZona ? 'CIRCUITO_ALTA_Y_LLEGADA' : 'CIRCUITO_ALTA',
                circuitoId: result.circuito_id,
                ...(llegadaZona ? { procesoId: llegadaZona.proceso_id } : {}),
                updatedAt: Date.now(),
            });
            res.status(201).json({
                success: true,
                circuito: result,
                ...(llegadaZona ? { llegada_zona: llegadaZona } : {}),
            });
        }
        catch (err) {
            sendRouteError(res, err, 'Error registrando ingreso de tractor al circuito');
        }
    });
    router.post('/qr/llegada-zona', async (req, res) => {
        const actor = await requireEncargadoZonaAuth(req, res, 'registrar llegada a zona por QR');
        if (!actor)
            return;
        const parsed = qrAltaCircuitoSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Dominio de tractor inválido.'),
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.reservarEnZonaPorDominioQr(parsed.data.dominioTractor, actor.zone_id, actor.userId);
            const coEncargadoMovedIds = Array.isArray(result.coEncargadoMovedIds)
                ? result.coEncargadoMovedIds
                : [];
            const movedNotification = coEncargadoMovedIds.length > 0 && result.movedNotificationContext
                ? pushNotificationService.buildCoEncargadoMovedMessage(result.movedNotificationContext)
                : null;
            io.emit('planeacion_board_updated', {
                action: 'QR_LLEGADA_ZONA',
                procesoId: result.proceso_id,
                circuitoId: result.circuito_id,
                zoneId: result.zone_id,
                ...(coEncargadoMovedIds.length > 0
                    ? {
                        coEncargadoMovedIds,
                        ...(movedNotification ? { movedNotification } : {}),
                    }
                    : {}),
                updatedAt: Date.now(),
            });
            if (coEncargadoMovedIds.length > 0 && result.movedNotificationContext) {
                pushNotificationService
                    .notifyCoEncargadosUnitMoved(coEncargadoMovedIds, result.movedNotificationContext)
                    .catch((pushErr) => {
                    console.warn('⚠️ [Push FCM] Fallo asíncrono en QR_LLEGADA_ZONA:', pushErr?.message || pushErr);
                });
            }
            res.status(201).json({
                success: true,
                ...result,
            });
        }
        catch (err) {
            sendRouteError(res, err, 'Error registrando llegada a zona por QR');
        }
    });
    router.post('/qr/salida', async (req, res) => {
        const actor = await requireEncargadoZonaAuth(req, res, 'registrar salida de zona por QR');
        if (!actor)
            return;
        const parsed = qrSalidaSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Dominio de tractor inválido.'),
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.finalizarEnZonaPorDominioQr(parsed.data.dominioTractor, actor.zone_id, actor.userId, {
                completarMiTarea: parsed.data.completarMiTarea,
            });
            const u = (result.updated || {});
            const notifyEncargadoIds = Array.isArray(u.notifyEncargadoIds) ? u.notifyEncargadoIds : [];
            const pendingTasksByEncargado = u.pendingTasksByEncargado && typeof u.pendingTasksByEncargado === 'object'
                ? u.pendingTasksByEncargado
                : {};
            const terminadoNotification = notifyEncargadoIds.length > 0 && u.terminadoNotificationContext
                ? pushNotificationService.buildTerminadoPendingTaskMessage(u.terminadoNotificationContext)
                : null;
            io.emit('planeacion_board_updated', {
                action: 'FINALIZAR',
                procesoId: result.proceso_id,
                circuitoId: result.circuito_id,
                ...(notifyEncargadoIds.length > 0
                    ? {
                        notifyEncargadoIds,
                        pendingTasksByEncargado,
                        ...(terminadoNotification ? { terminadoNotification } : {}),
                    }
                    : {}),
                updatedAt: Date.now(),
            });
            if (notifyEncargadoIds.length > 0 && u.terminadoNotificationContext) {
                pushNotificationService
                    .notifyTerminadoPendingEncargados(notifyEncargadoIds, u.terminadoNotificationContext)
                    .catch((pushErr) => {
                    console.warn('⚠️ [Push FCM] Fallo asíncrono en QR FINALIZAR:', pushErr?.message || pushErr);
                });
            }
            io.emit('unidad_salida_hold', {
                procesoId: result.proceso_id,
                unidadId: u.unidad_id || null,
                tractorId: u.tractor_id || null,
                semiId: u.semi_id || null,
                origenBox: u.box_name || result.zone_name || 'Zona previa',
                salidaAt: u.salida_at || new Date().toISOString(),
                ultimaTarea: u.ultima_tarea || null,
                pendingHold: u.pending_hold || null,
                updatedAt: Date.now(),
            });
            res.json({
                success: true,
                tipo: parsed.data.tipo,
                proceso_id: result.proceso_id,
                circuito_id: result.circuito_id,
                zone_id: result.zone_id,
                zone_name: result.zone_name,
                salida_at: u.salida_at || new Date().toISOString(),
                mi_tarea_completada: Boolean(u.mi_tarea_completada),
            });
        }
        catch (err) {
            sendRouteError(res, err, 'Error registrando salida de zona por QR');
        }
    });
    router.post('/qr/entregar', async (req, res) => {
        const actor = await requireEncargadoZonaAuth(req, res, 'confirmar entrega de unidad por QR');
        if (!actor)
            return;
        const parsed = qrEntregarSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Datos inválidos para confirmar entrega.'),
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.confirmarEntregaPorDominioQr(parsed.data.dominioTractor, actor.zone_id, actor.userId, parsed.data.destinoZoneId ?? null);
            io.emit('planeacion_board_updated', {
                action: 'PROCESO_ENTREGADO',
                procesoId: result.proceso_id,
                circuitoId: result.circuito_id,
                zoneId: result.zone_id,
                destinoZoneId: result.destino_zone_id,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error confirmando entrega de unidad por QR');
        }
    });
    router.post('/circuitos/:id/baja', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'dar de baja un circuito');
        if (!coordId)
            return;
        const circuitoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(circuitoId)) {
            res.status(400).json({ success: false, error: 'ID de circuito inválido.' });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.bajaCircuito(circuitoId, coordId);
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_BAJA',
                circuitoId,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error dando de baja el circuito');
        }
    });
    router.post('/circuitos/:id/desenganchar', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'desenganchar un circuito');
        if (!coordId)
            return;
        const circuitoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(circuitoId)) {
            res.status(400).json({ success: false, error: 'ID de circuito inválido.' });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.desengancharCircuito(circuitoId, coordId);
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_DESENGANCHADO',
                circuitoId,
                ...result,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error desenganchando el circuito');
        }
    });
    router.post('/circuitos/:id/reenganchar', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'reenganchar un circuito');
        if (!coordId)
            return;
        const circuitoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(circuitoId)) {
            res.status(400).json({ success: false, error: 'ID de circuito inválido.' });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.reengancharCircuito(circuitoId, coordId);
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_REENGANCHADO',
                circuitoId,
                ...result,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error reenganchando el circuito');
        }
    });
    router.post('/circuitos/:id/cerrar-cold', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'cerrar y archivar circuito a cold');
        if (!coordId)
            return;
        const circuitoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(circuitoId)) {
            res.status(400).json({ success: false, error: 'ID de circuito inválido.' });
            return;
        }
        const parsed = cerrarCircuitoColdSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.cerrarCircuitoDirectoCold(circuitoId, coordId, parsed.data.motivo);
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_CERRADO_COLD',
                circuitoId,
                ...result,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error cerrando circuito directamente a cold');
        }
    });
    // Alias retrocompatible hacia desengancharCircuito
    router.post('/circuitos/:id/desunir', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'desenganchar un circuito');
        if (!coordId)
            return;
        const circuitoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(circuitoId)) {
            res.status(400).json({ success: false, error: 'ID de circuito inválido.' });
            return;
        }
        const parsed = desunirCircuitoSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.desengancharCircuito(circuitoId, coordId);
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_DESENGANCHADO',
                circuitoId,
                ...result,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error desenganchando el circuito');
        }
    });
    router.patch('/circuitos/:id/numeros', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'editar tractor_n / semi_n del circuito');
        if (!coordId)
            return;
        const circuitoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(circuitoId)) {
            res.status(400).json({ success: false, error: 'ID de circuito inválido.' });
            return;
        }
        const parsed = patchCircuitoNumerosSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Datos numéricos inválidos (máximo 5 dígitos).'),
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.actualizarNumerosCircuito(circuitoId, parsed.data);
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_NUMEROS_UPDATED',
                circuitoId,
                tractorN: result.tractor_n,
                semiN: result.semi_n,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error actualizando tractor_n / semi_n del circuito');
        }
    });
    router.patch('/circuitos/:id/procesos-orden', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'reordenar procesos del circuito');
        if (!coordId)
            return;
        const circuitoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(circuitoId)) {
            res.status(400).json({ success: false, error: 'ID de circuito inválido.' });
            return;
        }
        const parsed = reordenarProcesosCircuitoSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({ success: false, error: formatZodError(parsed.error) });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.reordenarProcesosCircuito(circuitoId, parsed.data.procesoIds);
            io.emit('planeacion_board_updated', {
                action: 'CIRCUITO_PROCESOS_REORDERED',
                circuitoId,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error reordenando procesos del circuito');
        }
    });
    // C2 On-Demand: Estadías físicas finalizadas paginadas (base.ubicacion)
    router.get('/finalizados', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'consultar procesos finalizados')))
            return;
        try {
            const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
            const offset = Math.max(Number(req.query.offset) || 0, 0);
            const items = await hotRamBaseService_js_1.hotRamBaseService.getFinalizados(limit, offset);
            res.json({ success: true, items, limit, offset });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error cargando finalizados',
            });
        }
    });
    // C2 On-Demand: Trayectoria cronológica completa de una unidad/tractor/semi (cold -> hot -> hold)
    router.get('/trayectoria', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'consultar trayectoria de unidad')))
            return;
        try {
            const data = await hotRamBaseService_js_1.hotRamBaseService.getTrayectoriaUnidad({
                unidadId: req.query.unidad_id ? String(req.query.unidad_id) : undefined,
                tractorId: req.query.tractor_id ? String(req.query.tractor_id) : undefined,
                semiId: req.query.semi_id ? String(req.query.semi_id) : undefined,
            });
            res.json({ success: true, ...data });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error consultando trayectoria',
            });
        }
    });
    // C2 On-Demand: Detalle enriquecido (vencimientos) para vista Deployed
    router.get('/unidad-detalle', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'consultar detalle de unidad')))
            return;
        try {
            const detail = await hotRamBaseService_js_1.hotRamBaseService.getUnidadDetalleDeployed({
                tractorPlate: String(req.query.tractor || ''),
                semiPlate: String(req.query.semi || ''),
                nUte: String(req.query.n_ute || ''),
            });
            res.json({ success: true, detail });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error cargando detalle de unidad',
            });
        }
    });
    // Registrar llegada a un Box (Hot)
    router.post('/procesos/llegada', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'registrar llegada a box')))
            return;
        const parsed = llegadaSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        try {
            const { actorUsuarioId, origen } = extractActorContext(req);
            const proceso = await hotRamBaseService_js_1.hotRamBaseService.registrarLlegadaBox({
                ...parsed.data,
                actorUsuarioId,
                origen,
            });
            io.emit('planeacion_board_updated', {
                action: 'LLEGADA',
                procesoId: proceso.proceso_id,
                circuitoId: proceso.circuitoId,
                updatedAt: Date.now(),
            });
            res.status(201).json({ success: true, proceso });
        }
        catch (err) {
            sendRouteError(res, err, 'Error registrando llegada');
        }
    });
    // Actualizar proceso (box, usuarios, iniciar/finalizar/reabrir/deshacer/revertir/archivar)
    router.patch('/procesos/:id', async (req, res) => {
        const parsed = patchProcesoSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        if (parsed.data.action === 'ARCHIVAR') {
            if (!(await requireCoordinacionAuth(req, res, 'archivar/dar de baja un circuito')))
                return;
        }
        else {
            if (!(await requireTallerOrCoordinacionAuth(req, res, 'actualizar un proceso')))
                return;
        }
        try {
            const procesoId = String(req.params.id);
            const { actorUsuarioId, origen } = extractActorContext(req);
            const updated = await hotRamBaseService_js_1.hotRamBaseService.actualizarProceso(procesoId, {
                ...parsed.data,
                actorUsuarioId,
                origen,
            });
            const updatedRecord = (updated || {});
            const updatedProcesoId = updatedRecord.proceso_id || procesoId;
            const isLocalZoneAction =
                parsed.data.action !== 'FINALIZAR' &&
                parsed.data.action !== 'DESHACER' &&
                parsed.data.action !== 'ARCHIVAR' &&
                parsed.data.action !== 'REABRIR';
            const notifyEncargadoIds = parsed.data.action === 'FINALIZAR' && Array.isArray(updatedRecord.notifyEncargadoIds)
                ? updatedRecord.notifyEncargadoIds
                : [];
            const pendingTasksByEncargado = parsed.data.action === 'FINALIZAR' && updatedRecord.pendingTasksByEncargado && typeof updatedRecord.pendingTasksByEncargado === 'object'
                ? updatedRecord.pendingTasksByEncargado
                : {};
            const terminadoNotification = notifyEncargadoIds.length > 0 && updatedRecord.terminadoNotificationContext
                ? pushNotificationService.buildTerminadoPendingTaskMessage(updatedRecord.terminadoNotificationContext)
                : null;
            const coEncargadoMovedIds = Array.isArray(updatedRecord.coEncargadoMovedIds)
                ? updatedRecord.coEncargadoMovedIds
                : [];
            const movedNotification = coEncargadoMovedIds.length > 0 && updatedRecord.movedNotificationContext
                ? pushNotificationService.buildCoEncargadoMovedMessage(updatedRecord.movedNotificationContext)
                : null;
            io.emit('planeacion_board_updated', {
                action: parsed.data.action || 'UPDATED',
                procesoId: updatedProcesoId,
                ...(isLocalZoneAction && updatedRecord.zone_id ? { zoneId: updatedRecord.zone_id } : {}),
                ...(parsed.data.action === 'FINALIZAR' && updatedRecord.circuito_id
                    ? { circuitoId: updatedRecord.circuito_id }
                    : {}),
                ...(notifyEncargadoIds.length > 0
                    ? {
                        notifyEncargadoIds,
                        pendingTasksByEncargado,
                        ...(terminadoNotification ? { terminadoNotification } : {}),
                    }
                    : {}),
                ...(coEncargadoMovedIds.length > 0
                    ? {
                        coEncargadoMovedIds,
                        ...(movedNotification ? { movedNotification } : {}),
                    }
                    : {}),
                ...(parsed.data.action === 'DESHACER'
                    ? {
                        circuitoId: updatedRecord.circuito_id || null,
                        anuladoOrigen: updatedRecord.anulado_origen || null,
                        cerradoPorCoordinacion: Boolean(updatedRecord.cerrado_por_coordinacion),
                        hadPhysicalPresence: Boolean(updatedRecord.had_physical_presence),
                    }
                    : {}),
                updatedAt: Date.now(),
            });
            if (notifyEncargadoIds.length > 0 && updatedRecord.terminadoNotificationContext) {
                pushNotificationService
                    .notifyTerminadoPendingEncargados(notifyEncargadoIds, updatedRecord.terminadoNotificationContext)
                    .catch((pushErr) => {
                    console.warn('⚠️ [Push FCM] Fallo asíncrono en FINALIZAR:', pushErr?.message || pushErr);
                });
            }
            if (coEncargadoMovedIds.length > 0 && updatedRecord.movedNotificationContext) {
                pushNotificationService
                    .notifyCoEncargadosUnitMoved(coEncargadoMovedIds, updatedRecord.movedNotificationContext)
                    .catch((pushErr) => {
                    console.warn('⚠️ [Push FCM] Fallo asíncrono en MOVER_BOX/INICIAR:', pushErr?.message || pushErr);
                });
            }
            if (parsed.data.action === 'FINALIZAR') {
                const u = updated;
                io.emit('unidad_salida_hold', {
                    procesoId,
                    unidadId: u.unidad_id || null,
                    tractorId: u.tractor_id || null,
                    semiId: u.semi_id || null,
                    origenBox: u.box_name || 'Box previo',
                    salidaAt: u.salida_at || new Date().toISOString(),
                    ultimaTarea: u.ultima_tarea || null,
                    pendingHold: u.pending_hold || null,
                    updatedAt: Date.now(),
                });
            }
            res.json({ success: true, proceso: updated });
        }
        catch (err) {
            sendRouteError(res, err, 'Error actualizando proceso');
        }
    });
    // Completar intervención individual de encargado en base.circuitos_intervenciones (Checkbox propio, 100% desacoplado de boxes)
    const handleCompletarIntervencion = async (req, res) => {
        const auth = await requireTallerOrCoordinacionAuth(req, res, 'completar intervención de zona');
        if (!auth)
            return;
        const targetId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(targetId)) {
            res.status(400).json({ success: false, error: 'ID de intervención inválido.' });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.completarAsignacionZona(targetId, auth.userId);
            io.emit('planeacion_board_updated', {
                action: 'ASIGNACION_COMPLETADA',
                intervencionId: result.completedIntervencionId,
                procesoId: result.completedProcesoId,
                ...(result.zoneId ? { zoneId: result.zoneId } : {}),
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error completando intervención de zona');
        }
    };
    router.post('/procesos/:id/completar-asignacion', handleCompletarIntervencion);
    router.post('/intervenciones/:id/completar', handleCompletarIntervencion);
    // Confirmar entrega de proceso TERMINADO hacia siguiente zona (Encargado de Zona o Coordinación)
    router.post('/procesos/:id/entregar', async (req, res) => {
        const auth = await requireTallerOrCoordinacionAuth(req, res, 'confirmar entrega de proceso');
        if (!auth)
            return;
        const procesoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(procesoId)) {
            res.status(400).json({ success: false, error: 'ID de proceso inválido.' });
            return;
        }
        const parsed = procesoEntregarSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Datos inválidos para confirmar entrega.'),
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.confirmarEntregaProceso(procesoId, {
                actorUsuarioId: auth.userId,
                origen: auth.role,
                destinoZoneId: parsed.data.destinoZoneId ?? null,
            });
            io.emit('planeacion_board_updated', {
                action: 'PROCESO_ENTREGADO',
                procesoId: result.proceso_id,
                circuitoId: result.circuito_id,
                zoneId: result.zone_id,
                destinoZoneId: result.destino_zone_id,
                updatedAt: Date.now(),
            });
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error confirmando entrega de proceso');
        }
    });
    // Chat de Notas: Obtener historial completo bajo demanda (C1 Hot RAM fast-path / C2 B-Tree fallback)
    router.get('/procesos/:id/notas', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'consultar notas del proceso')))
            return;
        const procesoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(procesoId)) {
            res.status(400).json({ success: false, error: 'ID de proceso inválido.' });
            return;
        }
        try {
            const notes = await hotRamBaseService_js_1.hotRamBaseService.getNotasProceso(procesoId);
            res.json({ success: true, notes });
        }
        catch (err) {
            sendRouteError(res, err, 'Error obteniendo notas del proceso');
        }
    });
    // Chat de Notas: Agregar mensaje
    router.post('/procesos/:id/notas', async (req, res) => {
        const auth = await requireTallerOrCoordinacionAuth(req, res, 'agregar nota al proceso');
        if (!auth)
            return;
        const procesoId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(procesoId)) {
            res.status(400).json({ success: false, error: 'ID de proceso o circuito inválido.' });
            return;
        }
        const parsed = notaSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Datos de nota inválidos.'),
                details: parsed.error.flatten(),
            });
            return;
        }
        try {
            const isCoordinacion = auth.role === 'coordinacion';
            const usuarioId = isCoordinacion ? null : auth.userId;
            const location = isCoordinacion ? 'Coordinación' : (parsed.data.location || null);
            const result = await hotRamBaseService_js_1.hotRamBaseService.agregarNota(procesoId, usuarioId, parsed.data.texto, location, parsed.data.alcance);
            io.emit('planeacion_board_updated', {
                action: 'NOTA_AGREGADA',
                procesoId,
                circuitoId: result.circuitoId,
                updatedAt: Date.now(),
            });
            res.status(201).json({ success: true, result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error agregando nota');
        }
    });
    // Chat de Notas: Editar mensaje por noteId
    router.patch('/procesos/:id/notas/:noteId', async (req, res) => {
        const auth = await requireTallerOrCoordinacionAuth(req, res, 'editar nota');
        if (!auth)
            return;
        const procesoId = String(req.params.id || '').trim();
        const noteId = String(req.params.noteId || '').trim();
        if (!UUID_REGEX.test(procesoId) || !UUID_REGEX.test(noteId)) {
            res.status(400).json({ success: false, error: 'ID de proceso o nota inválido.' });
            return;
        }
        const parsed = notaSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Datos de nota inválidos.'),
                details: parsed.error.flatten(),
            });
            return;
        }
        try {
            const usuarioId = auth.userId;
            const result = await hotRamBaseService_js_1.hotRamBaseService.editarNota(procesoId, noteId, usuarioId, parsed.data.texto);
            io.emit('planeacion_board_updated', {
                action: 'NOTA_EDITADA',
                procesoId,
                circuitoId: result.circuitoId,
                noteId,
                updatedAt: Date.now(),
            });
            res.json({ success: true, result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error editando nota');
        }
    });
    // Chat de Notas: Eliminar mensaje por noteId (restringido exclusivamente a base.user_coordinacion)
    router.delete('/procesos/:id/notas/:noteId', async (req, res) => {
        try {
            if (!(await requireCoordinacionAuth(req, res, 'eliminar notas')))
                return;
            const procesoId = String(req.params.id || '').trim();
            const noteId = String(req.params.noteId || '').trim();
            if (!UUID_REGEX.test(procesoId) || !UUID_REGEX.test(noteId)) {
                res.status(400).json({ success: false, error: 'ID de proceso o nota inválido.' });
                return;
            }
            const result = await hotRamBaseService_js_1.hotRamBaseService.eliminarNota(procesoId, noteId);
            io.emit('planeacion_board_updated', {
                action: 'NOTA_ELIMINADA',
                procesoId,
                circuitoId: result.circuitoId,
                noteId,
                updatedAt: Date.now(),
            });
            res.json({ success: true, result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error eliminando nota');
        }
    });
    // Preasignaciones / Recorrido Programado (unificado en base.procesos V2 con llegada_zona_at = NULL)
    router.post('/holds', async (req, res) => {
        if (!(await requireCoordinacionAuth(req, res, 'crear preasignación')))
            return;
        const parsed = createHoldSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        try {
            const hold = await hotRamBaseService_js_1.hotRamBaseService.crearHold(parsed.data);
            const assignedEncargadoIds = Array.isArray(hold.newlyAssignedEncargadoIds)
                ? hold.newlyAssignedEncargadoIds
                : [];
            const notification = assignedEncargadoIds.length > 0 && hold.notificationContext
                ? pushNotificationService.buildAssignmentNotificationMessage(hold.notificationContext)
                : null;
            io.emit('planeacion_board_updated', {
                action: 'HOLD_CREATED',
                holdId: hold.hold_id,
                circuitoId: hold.circuitoId,
                zoneId: hold.zoneId,
                ...(assignedEncargadoIds.length > 0 ? { assignedEncargadoIds } : {}),
                ...(notification ? { notification } : {}),
                updatedAt: Date.now(),
            });
            if (assignedEncargadoIds.length > 0 && hold.notificationContext) {
                pushNotificationService
                    .notifyAssignedEncargados(assignedEncargadoIds, hold.notificationContext)
                    .catch((pushErr) => {
                    console.warn('⚠️ [Push FCM] Fallo asíncrono en HOLD_CREATED:', pushErr?.message || pushErr);
                });
            }
            res.status(201).json({ success: true, hold });
        }
        catch (err) {
            sendRouteError(res, err, 'Error creando preasignación');
        }
    });
    router.patch('/holds/:id', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'actualizar preasignación')))
            return;
        const parsed = patchHoldSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        try {
            const holdId = String(req.params.id);
            const { actorUsuarioId, origen } = extractActorContext(req);
            const hold = await hotRamBaseService_js_1.hotRamBaseService.actualizarHold(holdId, {
                ...parsed.data,
                actorUsuarioId,
                origen,
            });
            const affectedHoldZones = Array.from(new Set([hold.previousZoneId, hold.zoneId].filter(Boolean)));
            const assignedEncargadoIds = Array.isArray(hold.newlyAssignedEncargadoIds)
                ? hold.newlyAssignedEncargadoIds
                : [];
            const notification = assignedEncargadoIds.length > 0 && hold.notificationContext
                ? pushNotificationService.buildAssignmentNotificationMessage(hold.notificationContext)
                : null;
            io.emit('planeacion_board_updated', {
                action: 'HOLD_UPDATED',
                holdId,
                circuitoId: hold.circuitoId,
                zoneId: hold.zoneId,
                ...(affectedHoldZones.length > 0 ? { zoneIds: affectedHoldZones } : {}),
                ...(assignedEncargadoIds.length > 0 ? { assignedEncargadoIds } : {}),
                ...(notification ? { notification } : {}),
                updatedAt: Date.now(),
            });
            if (assignedEncargadoIds.length > 0 && hold.notificationContext) {
                pushNotificationService
                    .notifyAssignedEncargados(assignedEncargadoIds, hold.notificationContext)
                    .catch((pushErr) => {
                    console.warn('⚠️ [Push FCM] Fallo asíncrono en HOLD_UPDATED:', pushErr?.message || pushErr);
                });
            }
            res.json({ success: true, hold });
        }
        catch (err) {
            sendRouteError(res, err, 'Error actualizando preasignación');
        }
    });
    // Eliminación de PREASIGNADO: restringido exclusivamente a jerarquía base.user_coordinacion (usuarios_taller NO pueden eliminar)
    router.delete('/holds/:id', async (req, res) => {
        try {
            if (!(await requireCoordinacionAuth(req, res, 'eliminar registros')))
                return;
            const holdId = String(req.params.id);
            const deleted = await hotRamBaseService_js_1.hotRamBaseService.eliminarHold(holdId);
            io.emit('planeacion_board_updated', {
                action: 'HOLD_DELETED',
                holdId,
                ...(deleted?.circuitoId ? { circuitoId: deleted.circuitoId } : {}),
                ...(deleted?.zoneId ? { zoneId: deleted.zoneId } : {}),
                updatedAt: Date.now(),
            });
            res.json({ success: true });
        }
        catch (err) {
            sendRouteError(res, err, 'Error eliminando preasignación');
        }
    });
    router.post('/holds/:id/activar', async (req, res) => {
        if (!(await requireTallerOrCoordinacionAuth(req, res, 'activar preasignación')))
            return;
        const parsed = activarHoldSchema.safeParse(req.body || {});
        if (!parsed.success) {
            res.status(400).json({ success: false, error: parsed.error.flatten() });
            return;
        }
        try {
            const holdId = String(req.params.id);
            const { actorUsuarioId } = extractActorContext(req);
            const proceso = await hotRamBaseService_js_1.hotRamBaseService.activarHold(holdId, parsed.data.boxId, Boolean(parsed.data.iniciarInmediato), actorUsuarioId, parsed.data.estado);
            const coEncargadoMovedIds = Array.isArray(proceso?.coEncargadoMovedIds)
                ? proceso.coEncargadoMovedIds
                : [];
            const movedNotification = coEncargadoMovedIds.length > 0 && proceso?.movedNotificationContext
                ? pushNotificationService.buildCoEncargadoMovedMessage(proceso.movedNotificationContext)
                : null;
            io.emit('planeacion_board_updated', {
                action: 'HOLD_ACTIVATED',
                holdId,
                procesoId: proceso?.proceso_id || null,
                ...(proceso?.zone_id ? { zoneId: proceso.zone_id } : {}),
                ...(coEncargadoMovedIds.length > 0
                    ? {
                        coEncargadoMovedIds,
                        ...(movedNotification ? { movedNotification } : {}),
                    }
                    : {}),
                updatedAt: Date.now(),
            });
            if (coEncargadoMovedIds.length > 0 && proceso?.movedNotificationContext) {
                pushNotificationService
                    .notifyCoEncargadosUnitMoved(coEncargadoMovedIds, proceso.movedNotificationContext)
                    .catch((pushErr) => {
                    console.warn('⚠️ [Push FCM] Fallo asíncrono en HOLD_ACTIVATED:', pushErr?.message || pushErr);
                });
            }
            res.json({ success: true, proceso });
        }
        catch (err) {
            sendRouteError(res, err, 'Error activando preasignación');
        }
    });
    // Jerarquía j1 (encargado_zona) o Coordinación: Cambiar zona/box(es) de operarios (y encargados si es Coordinación)
    router.patch('/taller/operarios/:id/box', async (req, res) => {
        const auth = await requireTallerOrCoordinacionAuth(req, res, 'reasignar usuario de zona/box');
        if (!auth)
            return;
        const operarioId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(operarioId)) {
            res.status(400).json({
                success: false,
                error: 'Identificador de usuario inválido.',
            });
            return;
        }
        const parsed = patchOperarioBoxSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                error: formatZodError(parsed.error, 'Datos inválidos para reasignar zona/box.'),
            });
            return;
        }
        try {
            const targetBoxId = parsed.data.boxId !== undefined
                ? parsed.data.boxId
                : parsed.data.boxIds && parsed.data.boxIds.length > 0
                    ? parsed.data.boxIds[0]
                    : null;
            const result = await hotRamBaseService_js_1.hotRamBaseService.reasignarBoxOperario(operarioId, targetBoxId, auth.userId, {
                actorRole: auth.role,
                targetZoneId: parsed.data.zoneId,
                targetBoxIds: parsed.data.boxIds,
            });
            if (result.changed) {
                io.emit('planeacion_board_updated', {
                    action: 'OPERARIO_BOX_UPDATED',
                    operarioId: result.operario.id,
                    previousBoxId: result.previousBoxId,
                    boxId: result.operario.box_id,
                    zoneId: result.operario.zone_id,
                    assignedProcesosIds: result.assignedProcesosIds,
                    updatedAt: Date.now(),
                });
            }
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error reasignando box de operario');
        }
    });
    // Jerarquía j1 (encargado_zona): Quitar un operario de base.procesos.usuarios_ids en un proceso activo de su zona
    router.delete('/procesos/:id/usuarios/:operarioId', async (req, res) => {
        const auth = await requireTallerOrCoordinacionAuth(req, res, 'quitar operario de proceso');
        if (!auth)
            return;
        if (auth.role !== 'taller') {
            res.status(403).json({
                success: false,
                error: 'Permiso denegado: operación reservada al rol encargado_zona (j1) en /taller.',
            });
            return;
        }
        const procesoId = String(req.params.id || '').trim();
        const operarioId = String(req.params.operarioId || '').trim();
        if (!UUID_REGEX.test(procesoId) || !UUID_REGEX.test(operarioId)) {
            res.status(400).json({
                success: false,
                error: 'Identificador de proceso u operario inválido.',
            });
            return;
        }
        try {
            const result = await hotRamBaseService_js_1.hotRamBaseService.quitarOperarioDeProceso(procesoId, operarioId, auth.userId);
            if (result.changed) {
                io.emit('planeacion_board_updated', {
                    action: 'PROCESO_OPERARIO_REMOVED',
                    procesoId: result.procesoId,
                    operarioId: result.operarioId,
                    zoneId: result.zoneId,
                    updatedAt: Date.now(),
                });
            }
            res.json({ success: true, ...result });
        }
        catch (err) {
            sendRouteError(res, err, 'Error quitando operario del proceso');
        }
    });
    // Ruta oculta de auditoría y seguimiento (100% Read-Only · exclusiva Coordinación / Supervisión)
    router.get('/seguimiento/overview', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'consultar seguimiento y ranking');
        if (!coordId)
            return;
        const rawPeriodo = typeof req.query.periodo === 'string' ? req.query.periodo.trim().toLowerCase() : 'semana';
        const periodo = rawPeriodo === 'dia' || rawPeriodo === 'mes' ? rawPeriodo : 'semana';
        const rawZoneId = typeof req.query.zoneId === 'string' ? req.query.zoneId.trim() : '';
        if (rawZoneId && !UUID_REGEX.test(rawZoneId)) {
            res.status(400).json({ success: false, error: 'zoneId inválido.' });
            return;
        }
        try {
            const data = await hotRamBaseService_js_1.hotRamBaseService.getSeguimientoOverview({
                periodo,
                zoneId: rawZoneId || null,
            });
            res.json({ success: true, ...data });
        }
        catch (err) {
            sendRouteError(res, err, 'Error consultando seguimiento y ranking');
        }
    });
    router.get('/seguimiento/usuarios/:userId/historial', async (req, res) => {
        const coordId = await requireCoordinacionAuth(req, res, 'consultar historial de usuario');
        if (!coordId)
            return;
        const userId = String(req.params.userId || '').trim();
        if (!UUID_REGEX.test(userId)) {
            res.status(400).json({ success: false, error: 'Identificador de usuario inválido.' });
            return;
        }
        const rawPeriodo = typeof req.query.periodo === 'string' ? req.query.periodo.trim().toLowerCase() : 'mes';
        const periodo = rawPeriodo === 'dia' || rawPeriodo === 'semana' ? rawPeriodo : 'mes';
        const limit = Number(req.query.limit || 40);
        const offset = Number(req.query.offset || 0);
        try {
            const data = await hotRamBaseService_js_1.hotRamBaseService.getSeguimientoHistorialUsuario(userId, {
                periodo,
                limit,
                offset,
            });
            res.json({ success: true, ...data });
        }
        catch (err) {
            sendRouteError(res, err, 'Error consultando historial por usuario');
        }
    });
    return router;
}
