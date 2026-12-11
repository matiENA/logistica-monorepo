const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.env.ENABLE_QUEUE_RUNNER = 'false';
process.env.DATABASE_URL = '';
process.env.SUPABASE_DB_URL = '';

const { app, io } = require('../server');
test.after(() => {
    try { io.close(); } catch (_) {}
});
const reactivityHub = require('../utils/reactivityHub');
const createDiagramasRouter = require('../routes/diagramas');
const {
    signLegacyAuthToken,
    verifyLegacyAuthToken,
} = require('../planeacion/services/sessionTokenService');

function startTestServer() {
    return new Promise((resolve) => {
        const srv = http.createServer(app);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            resolve({
                server: srv,
                baseUrl: `http://127.0.0.1:${addr.port}`,
            });
        });
    });
}

test('TLS verification is not disabled globally on the Node process', () => {
    assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
});

test('CORS allowlist permits https://eor-fiii.onrender.com and blocks unknown origins', async (t) => {
    const { server, baseUrl } = await startTestServer();
    t.after(() => server.close());

    const okPreflight = await fetch(`${baseUrl}/api/views/badge`, {
        method: 'OPTIONS',
        headers: {
            Origin: 'https://eor-fiii.onrender.com',
            'Access-Control-Request-Method': 'GET',
        },
    });
    assert.equal(okPreflight.status, 204);
    assert.equal(
        okPreflight.headers.get('access-control-allow-origin'),
        'https://eor-fiii.onrender.com'
    );

    const okGet = await fetch(`${baseUrl}/health`, {
        headers: { Origin: 'https://eor-fiii.onrender.com' },
    });
    assert.equal(okGet.status, 200);
    assert.equal(
        okGet.headers.get('access-control-allow-origin'),
        'https://eor-fiii.onrender.com'
    );

    const blocked = await fetch(`${baseUrl}/api/views/badge`, {
        method: 'OPTIONS',
        headers: {
            Origin: 'https://attacker.example.com',
            'Access-Control-Request-Method': 'GET',
        },
    });
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);
});

test('HMAC legacy_auth tokens verify cleanly and mutation endpoints enforce requireOperatorAuth', async (t) => {
    const token = signLegacyAuthToken('6b307775-50cd-4b51-babe-f13ad0ef7682', 'ADMIN');
    const verified = verifyLegacyAuthToken(token);
    assert.ok(verified);
    assert.equal(verified.sub, '6b307775-50cd-4b51-babe-f13ad0ef7682');
    assert.equal(verified.rol, 'admin');
    assert.equal(verified.scope, 'legacy_auth');

    assert.equal(verifyLegacyAuthToken(`${token}tampered`), null);
    assert.equal(verifyLegacyAuthToken(signLegacyAuthToken('u1', 'operador', -10)), null);

    const { server, baseUrl } = await startTestServer();
    t.after(() => server.close());

    const protectedRoutes = [
        '/api/diagramas/upsert',
        '/api/movimientos/asignar',
        '/api/movimientos/desunir',
        '/api/views/chofer-docs',
        '/api/views/chofer-observaciones',
        '/api/km/hoja-ruta',
        '/api/subir-foto',
    ];

    for (const route of protectedRoutes) {
        const res = await fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        assert.equal(res.status, 401, `Expected 401 on unauthenticated POST ${route}`);
        const body = await res.json();
        assert.equal(body.code, 'AUTH_REQUIRED');
    }

    // Con token válido supera el guard de autenticación y llega a la validación de payload (400)
    const authedRes = await fetch(`${baseUrl}/api/diagramas/upsert`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
    });
    assert.equal(authedRes.status, 400);
});

test('SSE Reactivity Hub streams unbuffered invalidate frames over GET /api/events', async (t) => {
    const { server, baseUrl } = await startTestServer();
    t.after(() => server.close());

    const receivedFrames = await new Promise((resolve, reject) => {
        const req = http.get(
            `${baseUrl}/api/events`,
            { headers: { Origin: 'https://eor-fiii.onrender.com', Accept: 'text/event-stream' } },
            (res) => {
                assert.equal(res.statusCode, 200);
                assert.match(res.headers['content-type'] || '', /text\/event-stream/);
                assert.equal(res.headers['access-control-allow-origin'], 'https://eor-fiii.onrender.com');

                let buffer = '';
                let emitted = false;
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    buffer += chunk;
                    if (!emitted && buffer.includes('event: connected')) {
                        emitted = true;
                        reactivityHub.emitInvalidation({
                            scope: 'diagramas',
                            choferId: '0c8ed87c-6858-4a95-af92-11224ba23a6b',
                            mesTab: 'Dic-26',
                        });
                    }
                    if (buffer.includes('event: invalidate')) {
                        req.destroy();
                        resolve(buffer);
                    }
                });
            }
        );
        req.on('error', (err) => {
            if (err.code !== 'ECONNRESET') reject(err);
        });
    });

    assert.match(receivedFrames, /"scope":"diagramas"/);
    assert.match(receivedFrames, /"mesTab":"Dic-26"/);
});

test('PostgREST filter sanitizer strips injection delimiters', () => {
    const clean = createDiagramasRouter.sanitizePostgrestValue('744,id.neq.12345)');
    assert.equal(clean.includes(','), false);
    assert.equal(clean.includes(')'), false);
    assert.equal(clean.includes('('), false);
});

test('EOR dateCycleUtils and diagramaUtils handle Argentina TZ (-03:00) and 26-25 KM cycles accurately', async () => {
    const dateUtilsUrl = pathToFileURL(
        path.resolve(__dirname, '../../../../apps/eor-frontend/src/utils/dateCycleUtils.js')
    ).href;
    const diagUtilsUrl = pathToFileURL(
        path.resolve(__dirname, '../../../../apps/eor-frontend/src/utils/diagramaUtils.js')
    ).href;

    const { getArgentinaTodayIso, calcularCiclosComparativos } = await import(dateUtilsUrl);
    const { calcularContabilizador, getCurrentMesTab } = await import(diagUtilsUrl);

    // 22:30 en Argentina del 2026-12-11 equivale a 2026-12-12T01:30:00Z en UTC -> debe seguir siendo 2026-12-11
    const lateEveningUtc = new Date('2026-12-12T01:30:00Z');
    assert.equal(getArgentinaTodayIso(lateEveningUtc), '2026-12-11');
    assert.equal(getCurrentMesTab(lateEveningUtc), 'Dic-26');

    // En 2026-12-11: ciclo actual = nov 26 - dic 25, ciclo anterior = oct 26 - nov 25 (incluyendo días 26-31 de octubre)
    const tripsMap = {
        '2026-10-28': { km: 420.5 },
        '2026-11-10': { km: 580 },
        '2026-11-26': { km: 310.25 },
        '2026-12-10': { km: 690.75 },
    };
    const ciclos = calcularCiclosComparativos(tripsMap, '2026-12-11');
    assert.equal(ciclos.actual.label, 'nov 26 - dic 25');
    assert.equal(ciclos.actual.km, 1001);
    assert.equal(ciclos.anterior.label, 'oct 26 - nov 25');
    assert.equal(ciclos.anterior.km, 1000.5);

    // Con tripsMap vacío jamás cae en strings viejos hardcodeados
    const emptyCiclos = calcularCiclosComparativos({}, '2026-12-11');
    assert.equal(emptyCiclos.actual.label, 'nov 26 - dic 25');
    assert.equal(emptyCiclos.anterior.label, 'oct 26 - nov 25');

    // Contabilizador canónico con modificadores '+'
    const stats = calcularContabilizador(['1', '2', 'F+1', 'V', 'ART', '-']);
    assert.equal(stats.trabajados, 2);
    assert.equal(stats.francos, 1);
    assert.equal(stats.vacaciones, 1);
    assert.equal(stats.ausencias, 1);
    assert.equal(stats.inactivos, 1);

    // Parseo multi-año 2027 en frontend utils
    const ene27 = await import(diagUtilsUrl).then((m) => m.parseMesTab('Ene-27'));
    assert.deepEqual(ene27, {
        mesTab: 'Ene-27',
        anio: 2027,
        mesNumero: 1,
        daysInMonth: 31,
    });
});

test('Multi-year Diagramas config routes 2026 and 2027 tabs without legacy env override collision', async (t) => {
    const {
        getDiagramasSpreadsheetId,
        getDiagramasSpreadsheetsMap,
        parseDiagramaMesTab,
    } = require('../utils/sheetsConfig');

    const prevLegacyEnv = process.env.ID_SPREADSHEET_DIAGRAMAS;
    const prev2026Env = process.env.ID_SPREADSHEET_DIAGRAMAS_2026;
    const prev2027Env = process.env.ID_SPREADSHEET_DIAGRAMAS_2027;
    t.after(() => {
        if (prevLegacyEnv === undefined) delete process.env.ID_SPREADSHEET_DIAGRAMAS;
        else process.env.ID_SPREADSHEET_DIAGRAMAS = prevLegacyEnv;
        if (prev2026Env === undefined) delete process.env.ID_SPREADSHEET_DIAGRAMAS_2026;
        else process.env.ID_SPREADSHEET_DIAGRAMAS_2026 = prev2026Env;
        if (prev2027Env === undefined) delete process.env.ID_SPREADSHEET_DIAGRAMAS_2027;
        else process.env.ID_SPREADSHEET_DIAGRAMAS_2027 = prev2027Env;
    });

    delete process.env.ID_SPREADSHEET_DIAGRAMAS_2026;
    delete process.env.ID_SPREADSHEET_DIAGRAMAS_2027;
    process.env.ID_SPREADSHEET_DIAGRAMAS = '14jgQZF0gkbT7k3mps1k3dM3qtoaseoCOUfK4PFRozKU';

    assert.equal(getDiagramasSpreadsheetId('Dic-26'), '14jgQZF0gkbT7k3mps1k3dM3qtoaseoCOUfK4PFRozKU');
    assert.equal(getDiagramasSpreadsheetId('Ene-27'), '16dbl4zDPcornKTKoq5_Wm2M0qFiBhQzwAjKhUEHrbEw');
    assert.equal(getDiagramasSpreadsheetId(2027), '16dbl4zDPcornKTKoq5_Wm2M0qFiBhQzwAjKhUEHrbEw');
    assert.equal(getDiagramasSpreadsheetId({ mesTab: 'Feb-27' }), '16dbl4zDPcornKTKoq5_Wm2M0qFiBhQzwAjKhUEHrbEw');
    assert.deepEqual(parseDiagramaMesTab('Ene-27'), { mesTab: 'Ene-27', anio: 2027, mesNumero: 1 });

    const map = getDiagramasSpreadsheetsMap();
    assert.equal(map['2026'], '14jgQZF0gkbT7k3mps1k3dM3qtoaseoCOUfK4PFRozKU');
    assert.equal(map['2027'], '16dbl4zDPcornKTKoq5_Wm2M0qFiBhQzwAjKhUEHrbEw');

    const { server, baseUrl } = await startTestServer();
    t.after(() => server.close());

    const statusRes = await fetch(`${baseUrl}/api/sync/diagramas/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.spreadsheetsPorAnio?.['2026'], '14jgQZF0gkbT7k3mps1k3dM3qtoaseoCOUfK4PFRozKU');
    assert.equal(statusJson.spreadsheetsPorAnio?.['2027'], '16dbl4zDPcornKTKoq5_Wm2M0qFiBhQzwAjKhUEHrbEw');
});
