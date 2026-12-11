const crypto = require('node:crypto');
const express = require('express');
const { supabase } = require('../utils/shared');
const db = require('../utils/db');
const { signLegacyAuthToken } = require('../planeacion/services/sessionTokenService');
const { createLoginRateLimiter } = require('../planeacion/routes/planeacionRoutes');

const legacyLoginRateLimiter = createLoginRateLimiter();

function isBcryptHash(val) {
    return typeof val === 'string' && (val.startsWith('$2a$') || val.startsWith('$2b$') || val.startsWith('$2y$'));
}

function timingSafeStringMatch(a, b) {
    const bufA = Buffer.from(String(a ?? ''), 'utf8');
    const bufB = Buffer.from(String(b ?? ''), 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

async function verifyPasswordWithPg(storedSecret, candidatePassword, upgradeSql = null, userId = null) {
    if (!storedSecret) return false;
    if (isBcryptHash(storedSecret)) {
        const { rows } = await db.query('SELECT ($1 = crypt($2, $1)) AS matched', [storedSecret, candidatePassword]);
        return Boolean(rows[0]?.matched);
    }
    const matched = timingSafeStringMatch(storedSecret, candidatePassword);
    if (matched && upgradeSql && userId !== null) {
        try {
            await db.query(upgradeSql, [candidatePassword, userId]);
        } catch (_) {
            // Si pgcrypto aún no fue habilitado en un entorno local, no bloquear el login
        }
    }
    return matched;
}

async function authenticateLegacyUser(usuario, password, options = {}) {
    const includeDash = options.includeDash !== false;
    const uClean = String(usuario || '').trim().toLowerCase();
    const pClean = String(password || '').trim();
    if (!uClean || !pClean) {
        return { success: false, error: 'Usuario y contraseña requeridos' };
    }

    // 1. Validar en PostgreSQL nativo (soporta hash bcrypt pgcrypto + auto-migración desde texto plano)
    if (db.isConfigured()) {
        try {
            if (includeDash) {
                const { rows: rowsDash } = await db.query(
                    'SELECT id, nombre AS usuario, COALESCE(rol, \'operador\') AS rol, "contraseña" AS secret FROM public.dash WHERE LOWER(TRIM(nombre)) = LOWER(TRIM($1)) LIMIT 1',
                    [uClean]
                );
                if (rowsDash && rowsDash.length > 0) {
                    const user = rowsDash[0];
                    const ok = await verifyPasswordWithPg(
                        user.secret,
                        pClean,
                        'UPDATE public.dash SET "contraseña" = crypt($1, gen_salt(\'bf\', 10)) WHERE id = $2',
                        user.id
                    );
                    if (ok) {
                        const rol = user.rol || 'operador';
                        return {
                            success: true,
                            id: user.id,
                            token: signLegacyAuthToken(user.id, rol),
                            usuario: String(user.usuario).toUpperCase(),
                            rol,
                            fuente: 'POSTGRES_DASH'
                        };
                    }
                }
            }

            const { rows } = await db.query(
                'SELECT id, usuario, COALESCE(rol, \'operador\') AS rol, password AS secret FROM public.usuarios_auth WHERE LOWER(TRIM(usuario)) = LOWER(TRIM($1)) LIMIT 1',
                [uClean]
            );
            if (rows && rows.length > 0) {
                const user = rows[0];
                const ok = await verifyPasswordWithPg(
                    user.secret,
                    pClean,
                    'UPDATE public.usuarios_auth SET password = crypt($1, gen_salt(\'bf\', 10)) WHERE id = $2',
                    user.id
                );
                if (ok) {
                    const rol = user.rol || 'operador';
                    return {
                        success: true,
                        id: user.id,
                        token: signLegacyAuthToken(user.id, rol),
                        usuario: String(user.usuario).toUpperCase(),
                        rol,
                        fuente: 'POSTGRES_USUARIOS_AUTH'
                    };
                }
            }
        } catch (ePg) {
            console.error('Error consultando dash / usuarios_auth con pg client:', ePg.message);
        }
    }

    // 2. Fallback: Validar vía RPC SECURITY DEFINER fn_auth_login en Supabase
    if (supabase) {
        try {
            const { data: rpcRes, error: rpcErr } = await supabase.rpc('fn_auth_login', {
                p_usuario: uClean,
                p_password: pClean
            });
            if (!rpcErr && rpcRes && rpcRes.success) {
                const rol = rpcRes.rol || 'operador';
                return {
                    success: true,
                    id: rpcRes.id,
                    token: signLegacyAuthToken(rpcRes.id, rol),
                    usuario: String(rpcRes.usuario).toUpperCase(),
                    rol,
                    fuente: 'SUPABASE_RPC'
                };
            }
        } catch (eSupa) {
            console.error('Error autenticando vía RPC fn_auth_login:', eSupa.message || eSupa);
        }
    }

    return { success: false, error: 'Usuario o contraseña incorrectos' };
}

function createAuthRouter() {
    const router = express.Router();

    router.post('/login', async (req, res) => {
        try {
            const { usuario, password } = req.body || {};
            if (!usuario || !password) {
                return res.json({ success: false, error: 'Usuario y contraseña requeridos' });
            }

            const rateCheck = legacyLoginRateLimiter.check(req, 'legacy', usuario);
            if (rateCheck.blocked) {
                res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
                return res.status(429).json({
                    success: false,
                    error: 'Demasiados intentos de inicio de sesión. Esperá unos minutos e intentá nuevamente.'
                });
            }

            const result = await authenticateLegacyUser(usuario, password, { includeDash: true });
            if (!result.success) {
                legacyLoginRateLimiter.recordFailure(req, 'legacy', usuario);
                return res.json(result);
            }

            legacyLoginRateLimiter.reset(req, 'legacy', usuario);
            return res.json(result);
        } catch (err) {
            console.error('Error en login de servidor:', err);
            return res.status(500).json({ success: false, error: 'Error en login de servidor' });
        }
    });

    return router;
}

createAuthRouter.authenticateLegacyUser = authenticateLegacyUser;
createAuthRouter.legacyLoginRateLimiter = legacyLoginRateLimiter;

module.exports = createAuthRouter;
