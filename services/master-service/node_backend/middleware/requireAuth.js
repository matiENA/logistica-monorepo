const crypto = require('node:crypto');
const { extractOperatorSession } = require('../planeacion/services/sessionTokenService');

function safeEquals(a, b) {
    const bufA = Buffer.from(String(a || ''), 'utf8');
    const bufB = Buffer.from(String(b || ''), 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Exige una sesión firmada HMAC válida (EOR, DASH o Planeación) para operaciones de mutación.
 */
function requireOperatorAuth(req, res, next) {
    const session = extractOperatorSession(req);
    if (!session) {
        return res.status(401).json({
            success: false,
            code: 'AUTH_REQUIRED',
            error: 'Sesión requerida o expirada. Iniciá sesión nuevamente.'
        });
    }
    req.operatorSession = session;
    return next();
}

/**
 * Protege endpoints de sincronización (/sync) cuando SYNC_API_TOKEN está definido en entorno,
 * preservando compatibilidad con triggers actuales de n8n si la variable no está configurada.
 */
function requireSyncTokenIfConfigured(req, res, next) {
    const configuredToken = (process.env.SYNC_API_TOKEN || '').trim();
    if (!configuredToken) return next();

    const session = extractOperatorSession(req);
    if (session) {
        req.operatorSession = session;
        return next();
    }

    const authHeader = req.headers?.authorization || '';
    const bearer = typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
    const provided = bearer || req.headers?.['x-sync-token'] || req.query?.token || '';

    if (provided && safeEquals(provided, configuredToken)) {
        return next();
    }

    const dispoSecret = (process.env.DISPO_WEBHOOK_SECRET || '').trim();
    const providedWebhookSecret = req.headers?.['x-webhook-secret'] || req.query?.secret || '';
    if (
        dispoSecret &&
        String(req.originalUrl || '').startsWith('/sync/dispo') &&
        providedWebhookSecret &&
        safeEquals(providedWebhookSecret, dispoSecret)
    ) {
        return next();
    }

    return res.status(401).json({
        success: false,
        code: 'SYNC_TOKEN_REQUIRED',
        error: 'Token de sincronización inválido o ausente.'
    });
}

module.exports = {
    safeEquals,
    requireOperatorAuth,
    requireSyncTokenIfConfigured,
};
