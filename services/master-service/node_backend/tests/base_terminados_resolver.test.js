const assert = require('assert');
const {
    computeTerminadosByAssets,
    resolveUnitTerminadoStatus,
    enrichFlotaWithBaseTerminados,
} = require('../services/baseTerminadosResolver');

async function runTests() {
    const t1 = '11111111-1111-4111-8111-111111111111';
    const s1 = '22222222-2222-4222-8222-222222222222';
    const t2 = '33333333-3333-4333-8333-333333333333';
    const s2 = '44444444-4444-4444-8444-444444444444';
    const t3 = '55555555-5555-4555-8555-555555555555';
    const t4 = '66666666-6666-4666-8666-666666666666';

    // 1. Último circuito cerrado por tractor/semi, precedencia de circuito abierto y corte por archived_at
    const state = computeTerminadosByAssets([
        // t1 tuvo un circuito cerrado viejo y otro más reciente vigente en TERMINADOS (archivedAt: null)
        { id: 'c1', tractorId: t1, semiId: s1, egresoAt: new Date('2026-12-10T10:00:00Z'), archivedAt: new Date('2026-12-11T10:00:00Z'), cierreMotivo: 'EGRESO' },
        { id: 'c2', tractorId: t1, semiId: null, egresoAt: new Date('2026-12-14T18:30:00Z'), archivedAt: null, cierreMotivo: 'NUEVO_ENGANCHE' },
        // t2 tuvo un circuito cerrado pero ahora tiene uno abierto (egresoAt: null)
        { id: 'c3', tractorId: t2, semiId: s2, egresoAt: new Date('2026-12-12T12:00:00Z'), archivedAt: null, cierreMotivo: 'EGRESO' },
        { id: 'c4', tractorId: t2, semiId: s2, egresoAt: null, archivedAt: null, cierreMotivo: null },
        // t4 tuvo un circuito cerrado pero ya salió de TERMINADOS (archivedAt != null)
        { id: 'c5', tractorId: t4, semiId: null, egresoAt: new Date('2026-12-16T15:00:00Z'), archivedAt: new Date('2026-12-16T18:00:00Z'), cierreMotivo: 'EGRESO' },
    ]);

    const resT1 = resolveUnitTerminadoStatus({ tractor_id: t1, semi_id: s1 }, state);
    assert.strictEqual(resT1.base_terminado, true);
    assert.strictEqual(resT1.base_egreso_at, '2026-12-14T18:30:00.000Z');
    assert.strictEqual(resT1.base_cierre_motivo, 'NUEVO_ENGANCHE');
    assert.strictEqual(resT1.base_circuito_id, 'c2');

    // t2 tiene circuito abierto -> NO debe figurar terminado
    const resT2 = resolveUnitTerminadoStatus({ tractor_id: t2, semi_id: s2 }, state);
    assert.strictEqual(resT2.base_terminado, false);
    assert.strictEqual(resT2.base_egreso_at, null);
    assert.strictEqual(resT2.base_circuito_id, null);

    // t3 nunca pasó por base.circuitos -> NO debe figurar terminado
    const resT3 = resolveUnitTerminadoStatus({ tractor_id: t3, semi_id: null }, state);
    assert.strictEqual(resT3.base_terminado, false);

    // t4 ya tuvo salida de TERMINADOS (archived_at != null) -> NO debe figurar terminado
    const resT4 = resolveUnitTerminadoStatus({ tractor_id: t4, semi_id: null }, state);
    assert.strictEqual(resT4.base_terminado, false);
    assert.strictEqual(resT4.base_egreso_at, null);
    assert.strictEqual(resT4.base_circuito_id, null);

    // 2. Degradación segura si Drizzle no está disponible
    const fallbackRows = await enrichFlotaWithBaseTerminados(
        [{ unidad_id: 'u1', tractor_id: t1, semi_id: s1 }],
        { drizzleDb: null }
    );
    assert.strictEqual(fallbackRows.length, 1);
    assert.strictEqual(fallbackRows[0].base_terminado, false);
    assert.strictEqual(fallbackRows[0].base_egreso_at, null);

    // 3. Enriquecimiento exitoso con Drizzle mockeado
    const fakeOrm = {
        select: () => ({
            from: () => ({
                where: () => ({
                    orderBy: async () => [
                        { id: 'c2', tractorId: t1, semiId: s1, egresoAt: new Date('2026-12-15T12:00:00Z'), cierreMotivo: 'EGRESO' },
                    ],
                }),
            }),
        }),
    };

    const enriched = await enrichFlotaWithBaseTerminados(
        [
            { unidad_id: 'u1', tractor_id: t1, semi_id: s1 },
            { unidad_id: 'u2', tractor_id: t3, semi_id: null },
        ],
        { drizzleDb: fakeOrm }
    );
    assert.strictEqual(enriched[0].base_terminado, true);
    assert.strictEqual(enriched[0].base_egreso_at, '2026-12-15T12:00:00.000Z');
    assert.strictEqual(enriched[1].base_terminado, false);

    console.log('✅ base_terminados_resolver.test.js OK');
}

runTests().catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
});
