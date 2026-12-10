const express = require('express');
const { supabase } = require('../utils/shared');
const db = require('../utils/db');
const { signLegacyAuthToken } = require('../planeacion/services/sessionTokenService');
const { createLoginRateLimiter } = require('../planeacion/routes/planeacionRoutes');

const legacyLoginRateLimiter = createLoginRateLimiter();

async function authenticateLegacyUser(usuario, password, options = {}) {
    const includeDash = options.includeDash !== false;
    const uClean = String(usuario || '').trim().toLowerCase();
    const pClean = String(password || '').trim();
    if (!uClean || !pClean) {
        return { success: false, error: 'Usuario y contraseña requeridos' };
    }

    // 1. Validar en PostgreSQL nativo
    if (db.isConfigured()) {
        try {
            if (includeDash) {
                const { rows: rowsDash } = await db.query(
                    'SELECT id, nombre AS usuario, COALESCE(rol, \'operador\') AS rol FROM public.dash WHERE LOWER(TRIM(nombre)) = LOWER(TRIM($1)) AND "contraseña" = $2 LIMIT 1',
                    [uClean, pClean]
                );
                if (rowsDash && rowsDash.length > 0) {
                    const user = rowsDash[0];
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

            const { rows } = await db.query(
                'SELECT id, usuario, rol FROM public.usuarios_auth WHERE LOWER(TRIM(usuario)) = LOWER(TRIM($1)) AND password = $2 LIMIT 1',
                [uClean, pClean]
            );
            if (rows && rows.length > 0) {
                const user = rows[0];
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
        } catch (ePg) {
            console.error('Error consultando dash / usuarios_auth con pg client:', ePg.message);
        }
    }

    // 2. Fallback: Validar en Supabase REST Client
    try {
        if (includeDash) {
            const { data: userDash } = await supabase
                .from('dash')
                .select('id, nombre, rol')
                .ilike('nombre', uClean)
                .eq('contraseña', pClean)
                .maybeSingle();

            if (userDash) {
                const rol = userDash.rol || 'operador';
                return {
                    success: true,
                    id: userDash.id,
                    token: signLegacyAuthToken(userDash.id, rol),
                    usuario: String(userDash.nombre).toUpperCase(),
                    rol,
                    fuente: 'SUPABASE_REST_DASH'
                };
            }
        }

        const { data: user } = await supabase
            .from('usuarios_auth')
            .select('id, usuario, rol')
            .ilike('usuario', uClean)
            .eq('password', pClean)
            .maybeSingle();

        if (user) {
            const rol = user.rol || 'operador';
            return {
                success: true,
                id: user.id,
                token: signLegacyAuthToken(user.id, rol),
                usuario: String(user.usuario).toUpperCase(),
                rol,
                fuente: 'SUPABASE_REST'
            };
        }
    } catch (eSupa) {
        console.error('Error consultando usuarios en Supabase:', eSupa);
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
