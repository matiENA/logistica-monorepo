const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.ENABLE_QUEUE_RUNNER = 'false';
process.env.DATABASE_URL = '';
process.env.SUPABASE_DB_URL = '';

const { app, io } = require('../../server');
const unifiedDb = require('../../db');
const baseSchema = require('../db/schema');
const {
    sanitizeInterval,
    listarTerminadosCold,
    ejecutarArchivadoTerminadosCold,
} = require('../services/terminadosColdService');

test.after(() => {
    try { io.close(); } catch (_) {}
});

function startServer() {
    return new Promise((resolve) => {
        const srv = http.createServer(app);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            resolve({ server: srv, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

test('Unified Drizzle schema exposes public core tables and base.circuitos_cold cleanly without DATABASE_URL', () => {
    assert.equal(unifiedDb.isConfigured(), false);
    assert.ok(unifiedDb.publicSchema.unidades);
    assert.ok(unifiedDb.publicSchema.choferes);
    assert.ok(unifiedDb.publicSchema.movimientos);
    assert.ok(baseSchema.circuitosCold);
    assert.ok(unifiedDb.schema.circuitosCold);
});

test('terminadosColdService sanitizes intervals and degrades safely when DB is absent', async () => {
    assert.equal(sanitizeInterval('7 days', '14 days'), '7 days');
    assert.equal(sanitizeInterval('30 days; DROP TABLE base.circuitos;', '7 days'), '7 days');
    assert.equal(sanitizeInterval('', '14 days'), '14 days');

    const skipRes = await ejecutarArchivadoTerminadosCold();
    assert.equal(skipRes.skipped, true);
    assert.equal(skipRes.archived_circuitos, 0);

    const mockRow = {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        parentCircuitoId: null,
        unidadId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        nUte: '412',
        tractorId: '11111111-1111-4111-8111-111111111111',
        tractorPatente: 'AE123BC',
        tractorN: '12',
        semiId: '22222222-2222-4222-8222-222222222222',
        semiPatente: 'AG456DE',
        semiN: '34',
        modalidadTracking: 'CONJUNTO',
        desenganchado: false,
        ingresoAt: new Date('2026-12-01T10:00:00Z'),
        desunionAt: null,
        reengancheAt: null,
        egresoAt: new Date('2026-12-02T16:00:00Z'),
        salidaTerminadosAt: new Date('2026-12-02T18:00:00Z'),
        cierreMotivo: 'EGRESO',
        altaActorNombre: 'coord1',
        bajaCoordNombre: 'coord2',
        ubicacionesSnapshot: [{ zona: 'Taller', box: 'Box 1', llegada_at: '2026-12-01T11:00:00Z' }],
        intervencionesSnapshot: [{ zona: 'Taller', encargado: 'enc1' }],
        notasSnapshot: [{ autor: 'coord1', texto: 'OK' }],
        periodoMes: '2026-12',
        coldArchivedAt: new Date('2026-12-10T03:00:00Z'),
    };

    let selectCalls = 0;
    const fakeOrm = {
        select: () => ({
            from: () => ({
                where: () => {
                    selectCalls++;
                    if (selectCalls === 1) {
                        return Promise.resolve([{ total: 1 }]);
                    }
                    return {
                        orderBy: () => ({
                            limit: () => ({
                                offset: async () => [mockRow],
                            }),
                        }),
                    };
                },
            }),
        }),
    };

    const listed = await listarTerminadosCold({
        periodoMes: '2026-12',
        search: 'AE123BC',
        drizzleDb: fakeOrm,
    });
    assert.equal(listed.total, 1);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].tractor_plate, 'AE123BC');
    assert.equal(listed.items[0].periodo_mes, '2026-12');
    assert.equal(listed.items[0].ubicaciones_snapshot.length, 1);
});

test('Phase 1 salida-terminados and Phase 2 archive-cold / terminados-cold routes enforce auth', async (t) => {
    const { server, baseUrl } = await startServer();
    t.after(() => server.close());

    const r1 = await fetch(`${baseUrl}/api/planeacion/circuitos/11111111-1111-4111-8111-111111111111/salida-terminados`, {
        method: 'POST',
    });
    assert.equal(r1.status, 401);

    const r2 = await fetch(`${baseUrl}/api/planeacion/board/archive-cold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
    });
    assert.equal(r2.status, 401);

    const r3 = await fetch(`${baseUrl}/api/planeacion/terminados-cold`);
    assert.equal(r3.status, 401);
});
