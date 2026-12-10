'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const {
    assertSessionSecretConfigured,
    extractSessionFromRequest,
    signLegacyAuthToken,
    signSessionToken,
    verifySessionToken,
} = require('../services/sessionTokenService');
const {
    createLoginRateLimiter,
    createPlaneacionRouter,
} = require('../routes/planeacionRoutes');
const { hotRamBaseService } = require('../services/hotRamBaseService');

const COORD_UUID = '11111111-1111-4111-8111-111111111111';
const TALLER_UUID = '22222222-2222-4222-8222-222222222222';

async function withEnv(overrides, fn) {
    const prev = {};
    for (const key of Object.keys(overrides)) {
        prev[key] = process.env[key];
        if (overrides[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = overrides[key];
        }
    }
    try {
        return await fn();
    } finally {
        for (const key of Object.keys(overrides)) {
            if (prev[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = prev[key];
            }
        }
    }
}

test('sessionTokenService: firma, verifica rol, rechaza manipulación y expiración', async () => {
    await withEnv({ NODE_ENV: 'test', SESSION_SECRET: 'unit-test-secret-0123456789abcdef' }, () => {
        const coordToken = signSessionToken(COORD_UUID, 'coordinacion', 3600);
        const verified = verifySessionToken(coordToken, 'coordinacion');
        assert.ok(verified);
        assert.equal(verified.sub, COORD_UUID);
        assert.equal(verified.rol, 'coordinacion');

        // Rechaza rol cruzado
        assert.equal(verifySessionToken(coordToken, 'taller'), null);

        // Rechaza firma manipulada
        const [payload, sig] = coordToken.split('.');
        const badSig = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
        assert.equal(verifySessionToken(`${payload}.${badSig}`, 'coordinacion'), null);

        // Rechaza token expirado
        const expired = signSessionToken(COORD_UUID, 'coordinacion', -10);
        assert.equal(verifySessionToken(expired, 'coordinacion'), null);
    });
});

test('sessionTokenService: fail-fast en producción sin SESSION_SECRET', async () => {
    await withEnv(
        {
            NODE_ENV: 'production',
            SESSION_SECRET: undefined,
            SYSTEM_AUTH_SECRET: undefined,
            JWT_SECRET: undefined,
        },
        () => {
            assert.throws(() => assertSessionSecretConfigured(), /SESSION_SECRET/);
        }
    );

    await withEnv(
        {
            NODE_ENV: 'production',
            SESSION_SECRET: 'prod-secret-0123456789abcdef012345',
        },
        () => {
            assert.doesNotThrow(() => assertSessionSecretConfigured());
        }
    );
});

test('sessionTokenService: signLegacyAuthToken firma con HMAC y no escala a planeación', async () => {
    await withEnv({ NODE_ENV: 'test', SESSION_SECRET: 'unit-test-secret-0123456789abcdef' }, () => {
        const legacyToken = signLegacyAuthToken(COORD_UUID, 'operador');
        assert.ok(!legacyToken.startsWith('auth_'));
        assert.equal(legacyToken.split('.').length, 2);
        // No debe pasar como token válido de coordinación ni de taller
        assert.equal(verifySessionToken(legacyToken, 'coordinacion'), null);
        assert.equal(verifySessionToken(legacyToken, 'taller'), null);
    });
});

test('extractSessionFromRequest: respeta Bearer y desambigua cookies duales por x-origen', async () => {
    await withEnv({ NODE_ENV: 'test', SESSION_SECRET: 'unit-test-secret-0123456789abcdef' }, () => {
        const coordToken = signSessionToken(COORD_UUID, 'coordinacion', 3600);
        const tallerToken = signSessionToken(TALLER_UUID, 'taller', 3600);
        const dualCookie = `base_taller_session=${tallerToken}; base_coord_session=${coordToken}`;

        const asCoord = extractSessionFromRequest({
            headers: { cookie: dualCookie, 'x-origen': 'coordinacion' },
        });
        assert.equal(asCoord?.rol, 'coordinacion');
        assert.equal(asCoord?.sub, COORD_UUID);

        const asTaller = extractSessionFromRequest({
            headers: { cookie: dualCookie, 'x-origen': 'taller' },
        });
        assert.equal(asTaller?.rol, 'taller');
        assert.equal(asTaller?.sub, TALLER_UUID);

        const viaBearer = extractSessionFromRequest({
            headers: { cookie: dualCookie, authorization: `Bearer ${coordToken}` },
        });
        assert.equal(viaBearer?.rol, 'coordinacion');
    });
});

test('createLoginRateLimiter: ignora X-Forwarded-For falso y bloquea por IP y por cuenta', () => {
    const limiter = createLoginRateLimiter();

    // 10 fallos desde misma req.ip cambiando X-Forwarded-For falso -> debe bloquear igual
    for (let i = 0; i < 10; i++) {
        const req = {
            ip: '10.0.0.5',
            headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
        };
        assert.equal(limiter.check(req, 'coordinacion', 'admin').blocked, false);
        limiter.recordFailure(req, 'coordinacion', 'admin');
    }

    const blockedSameIp = limiter.check(
        { ip: '10.0.0.5', headers: { 'x-forwarded-for': '198.51.100.99' } },
        'coordinacion',
        'admin'
    );
    assert.equal(blockedSameIp.blocked, true);

    // Rotación de IPs reales contra la misma cuenta -> bloqueo por cuenta al intento 25
    for (let i = 0; i < 15; i++) {
        const req = { ip: `10.1.0.${i + 1}`, headers: {} };
        limiter.recordFailure(req, 'coordinacion', 'admin');
    }
    const blockedFreshIp = limiter.check({ ip: '10.9.9.9', headers: {} }, 'coordinacion', 'admin');
    assert.equal(blockedFreshIp.blocked, true);

    // Reset limpia ambos contadores
    limiter.reset({ ip: '10.0.0.5', headers: {} }, 'coordinacion', 'admin');
    assert.equal(
        limiter.check({ ip: '10.0.0.5', headers: {} }, 'coordinacion', 'admin').blocked,
        false
    );
});

test('planeacionRoutes: verify devuelve 200 authorized:false y guards bloquean 401/403', async () => {
    const origCoordAuth = hotRamBaseService.isCoordinacionUserAuthorized;
    const origTallerAuth = hotRamBaseService.isTallerUserAuthorized;
    const origEncargadoAuth = hotRamBaseService.isEncargadoZonaAuthorized;

    hotRamBaseService.isCoordinacionUserAuthorized = async (id) => id === COORD_UUID;
    hotRamBaseService.isTallerUserAuthorized = async (id) => id === TALLER_UUID;
    hotRamBaseService.isEncargadoZonaAuthorized = async (id) => ({
        authorized: false,
        existsInTaller: id === TALLER_UUID,
        role: id === TALLER_UUID ? 'operario' : null,
        nombre_usuario: null,
        zone_id: null,
        zone_name: null,
    });

    const app = express();
    app.use(express.json());
    const fakeIo = { emit() {} };
    app.use('/api/planeacion', createPlaneacionRouter(fakeIo));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        await withEnv({ NODE_ENV: 'test', SESSION_SECRET: 'unit-test-secret-0123456789abcdef' }, async () => {
            const tallerToken = signSessionToken(TALLER_UUID, 'taller', 3600);

            // 1. /auth/coordinacion/verify sin sesión -> 200 authorized:false (sin ruido 401)
            const vCoord = await fetch(`${baseUrl}/api/planeacion/auth/coordinacion/verify`);
            assert.equal(vCoord.status, 200);
            assert.equal(vCoord.headers.get('cache-control'), 'no-store');
            const vCoordBody = await vCoord.json();
            assert.equal(vCoordBody.authorized, false);

            // 2. /auth/verify sin sesión -> 200 authorized:false
            const vTaller = await fetch(`${baseUrl}/api/planeacion/auth/verify`);
            assert.equal(vTaller.status, 200);
            const vTallerBody = await vTaller.json();
            assert.equal(vTallerBody.authorized, false);

            // 3. /board full sin sesión -> 401
            const boardAnon = await fetch(`${baseUrl}/api/planeacion/board`);
            assert.equal(boardAnon.status, 401);

            // 4. /board full con token de taller -> 403
            const boardTaller = await fetch(`${baseUrl}/api/planeacion/board`, {
                headers: { Authorization: `Bearer ${tallerToken}` },
            });
            assert.equal(boardTaller.status, 403);

            // 5. POST /holds sin sesión -> 401; con token de taller -> 403
            const holdAnon = await fetch(`${baseUrl}/api/planeacion/holds`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            assert.equal(holdAnon.status, 401);

            const holdTaller = await fetch(`${baseUrl}/api/planeacion/holds`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${tallerToken}`,
                },
                body: JSON.stringify({}),
            });
            assert.equal(holdTaller.status, 403);

            // 6. DELETE /holds/:id con token de taller -> 403
            const delHoldTaller = await fetch(`${baseUrl}/api/planeacion/holds/${COORD_UUID}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${tallerToken}` },
            });
            assert.equal(delHoldTaller.status, 403);

            // 7. /qr/resolve sin sesión -> 401; con operario -> 403
            const qrAnon = await fetch(`${baseUrl}/api/planeacion/qr/resolve?dominio=AA123BB`);
            assert.equal(qrAnon.status, 401);

            const qrOperario = await fetch(`${baseUrl}/api/planeacion/qr/resolve?dominio=AA123BB`, {
                headers: { Authorization: `Bearer ${tallerToken}` },
            });
            assert.equal(qrOperario.status, 403);
        });
    } finally {
        hotRamBaseService.isCoordinacionUserAuthorized = origCoordAuth;
        hotRamBaseService.isTallerUserAuthorized = origTallerAuth;
        hotRamBaseService.isEncargadoZonaAuthorized = origEncargadoAuth;
        await new Promise((resolve) => server.close(resolve));
    }
});
