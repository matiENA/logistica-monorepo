"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const { signSessionToken, verifySessionToken } = require("../services/sessionTokenService.js");

const TEST_DB_URL = String(process.env.TEST_DATABASE_URL || "").trim();
let pool = null;
let hotRamBaseService = null;
let ConflictError = null;

if (TEST_DB_URL) {
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.SUPABASE_DB_URL = TEST_DB_URL;
    ({ pool } = require("../db/index.js"));
    ({ hotRamBaseService, ConflictError } = require("../services/hotRamBaseService.js"));
}

test("sessionTokenService firma/verifica y rechaza producción sin secreto propio", () => {
    const uid = "11111111-1111-4111-8111-111111111111";
    const tok = signSessionToken(uid, "coordinacion", 60);
    const verified = verifySessionToken(tok, "coordinacion");
    assert.ok(verified);
    assert.equal(verified.sub, uid);
    assert.equal(verifySessionToken(tok, "taller"), null);

    const prev = {
        NODE_ENV: process.env.NODE_ENV,
        SESSION_SECRET: process.env.SESSION_SECRET,
        SYSTEM_AUTH_SECRET: process.env.SYSTEM_AUTH_SECRET,
        JWT_SECRET: process.env.JWT_SECRET,
        DATABASE_URL: process.env.DATABASE_URL,
    };
    try {
        process.env.NODE_ENV = "production";
        delete process.env.SESSION_SECRET;
        delete process.env.SYSTEM_AUTH_SECRET;
        delete process.env.JWT_SECRET;
        process.env.DATABASE_URL = "postgres://should-not-be-used";
        assert.throws(
            () => signSessionToken(uid, "coordinacion", 60),
            /SESSION_SECRET/i
        );
    }
    finally {
        for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
});

test("ciclo completo desenganche sin split: alta -> desenganchar -> paralelo TRACTOR/SEMI -> reenganchar -> cerrar cold", async (t) => {
    if (!TEST_DB_URL) {
        t.skip("Requiere TEST_DATABASE_URL aislada para no mutar la base de datos de producción.");
        return;
    }
    const assetRes = await pool.query(`
        SELECT t.id AS tractor_id, s.id AS semi_id
        FROM base.tractores t
        CROSS JOIN base.semis s
        WHERE NOT EXISTS (
            SELECT 1 FROM base.circuitos c WHERE c.egreso_at IS NULL AND c.tractor_id = t.id
        )
        AND NOT EXISTS (
            SELECT 1 FROM base.circuitos c WHERE c.egreso_at IS NULL AND c.semi_id = s.id
        )
        LIMIT 1
    `);
    assert.equal(assetRes.rows.length, 1, "Debe existir al menos un par tractor/semi libre para el test");
    const { tractor_id: tractorId, semi_id: semiId } = assetRes.rows[0];

    const zoneRes = await pool.query(`SELECT id FROM base.zones ORDER BY zone_name ASC LIMIT 2`);
    assert.ok(zoneRes.rows.length >= 1, "Debe existir al menos una zona en base.zones");
    const zoneA = zoneRes.rows[0].id;
    const zoneB = zoneRes.rows[1]?.id || zoneA;

    let circuitoId = null;
    try {
        // 1. Alta + hold CONJUNTO
        const created = await hotRamBaseService.altaCircuito({
            tractorId,
            semiId,
            tractorN: "101",
            semiN: "202",
        });
        circuitoId = created.circuito_id;
        assert.ok(circuitoId);

        const conjuntoHold = await hotRamBaseService.crearHold({
            circuitoId,
            zoneId: zoneA,
            tractorId,
            semiId,
            alcance: "CONJUNTO",
        });
        assert.equal(conjuntoHold.alcance, "CONJUNTO");

        // 2. Desenganchar: circuito sigue visible en Hot RAM, paso CONJUNTO queda pausado
        const desRes = await hotRamBaseService.desengancharCircuito(circuitoId, null);
        assert.equal(desRes.desenganchado, true);
        assert.equal(desRes.pasos_conjunto_pausados, 1);

        let snap = await hotRamBaseService.getBoardSnapshot();
        const openDes = snap.circuitos_abiertos.find((c) => c.circuito_id === circuitoId);
        assert.ok(openDes, "El circuito desenganchado debe seguir en circuitos_abiertos");
        assert.equal(openDes.desenganchado, true);
        assert.equal(openDes.pasos_conjunto_pausados, 1);
        assert.equal(
            snap.holds.some((h) => h.hold_id === conjuntoHold.id),
            false,
            "El paso CONJUNTO pausado no debe proyectarse en holds mientras desenganchado=true"
        );

        // 3. Crear y activar TRACTOR y SEMI en paralelo sin pisarse
        const trHold = await hotRamBaseService.crearHold({
            circuitoId,
            zoneId: zoneA,
            tractorId,
            alcance: "TRACTOR",
        });
        const smHold = await hotRamBaseService.crearHold({
            circuitoId,
            zoneId: zoneB,
            semiId,
            alcance: "SEMI",
        });
        assert.equal(trHold.alcance, "TRACTOR");
        assert.equal(smHold.alcance, "SEMI");

        const trAct = await hotRamBaseService.activarHold(trHold.id, null, false, null, null);
        const smAct = await hotRamBaseService.activarHold(smHold.id, null, false, null, null);

        snap = await hotRamBaseService.getBoardSnapshot();
        const activeIds = new Set(snap.activos.filter((a) => a.circuito_id === circuitoId).map((a) => a.proceso_id));
        assert.ok(activeIds.has(trAct.proceso_id), "El paso TRACTOR debe estar activo");
        assert.ok(activeIds.has(smAct.proceso_id), "El paso SEMI debe estar activo en paralelo sin haber sido cerrado por TRACTOR");

        // 4. Re-enganchar debe fallar con ConflictError mientras TRACTOR/SEMI sigan abiertos
        await assert.rejects(
            () => hotRamBaseService.reengancharCircuito(circuitoId, null),
            ConflictError
        );

        // 5. Completar intervenciones abiertas de TRACTOR/SEMI, finalizar ambos y re-enganchar -> circuito sigue visible y CONJUNTO se reactiva
        const openIvs = await pool.query(
            `SELECT id, encargado_id FROM base.circuitos_intervenciones WHERE circuito_id = $1::uuid AND alcance IN ('TRACTOR', 'SEMI') AND termino_at IS NULL AND anulado_at IS NULL`,
            [circuitoId]
        );
        for (const iv of openIvs.rows) {
            if (iv.encargado_id) {
                await hotRamBaseService.completarAsignacionZona(iv.id, iv.encargado_id);
            }
        }
        await hotRamBaseService.actualizarProceso(trAct.proceso_id, { action: "FINALIZAR", origen: "coordinacion" });
        await hotRamBaseService.actualizarProceso(smAct.proceso_id, { action: "FINALIZAR", origen: "coordinacion" });

        const reRes = await hotRamBaseService.reengancharCircuito(circuitoId, null);
        assert.equal(reRes.desenganchado, false);
        assert.equal(reRes.pasos_conjunto_reactivados, 1);

        snap = await hotRamBaseService.getBoardSnapshot();
        const openRe = snap.circuitos_abiertos.find((c) => c.circuito_id === circuitoId);
        assert.ok(openRe, "El circuito reenganchado debe seguir visible en circuitos_abiertos aunque desunion_at no sea NULL");
        assert.equal(openRe.desenganchado, false);
        assert.ok(openRe.desunion_at);
        assert.ok(openRe.reenganche_at);
        assert.equal(
            snap.holds.some((h) => h.hold_id === conjuntoHold.id),
            true,
            "El paso CONJUNTO debe reactivarse en holds al reenganchar"
        );

        // 6. Editar numeros en circuito reenganchado (desunion_at != null) no debe bloquearse
        const numRes = await hotRamBaseService.actualizarNumerosCircuito(circuitoId, { tractorN: "999" });
        assert.equal(numRes.tractor_n, "999");

        // 7. Cierre directo a cold por NUEVO_ENGANCHE
        const coldRes = await hotRamBaseService.cerrarCircuitoDirectoCold(circuitoId, null, "NUEVO_ENGANCHE");
        assert.equal(coldRes.cierre_motivo, "NUEVO_ENGANCHE");
        assert.ok(coldRes.archived_rows >= 3);

        snap = await hotRamBaseService.getBoardSnapshot();
        assert.equal(
            snap.circuitos_abiertos.some((c) => c.circuito_id === circuitoId),
            false,
            "El circuito cerrado directo a cold no debe quedar en circuitos_abiertos"
        );
    }
    finally {
        if (circuitoId) {
            await pool.query(`DELETE FROM base.circuitos_intervenciones WHERE circuito_id = $1::uuid`, [circuitoId]);
            await pool.query(`DELETE FROM base.procesos_notas WHERE circuito_id = $1::uuid`, [circuitoId]);
            await pool.query(`DELETE FROM base.ubicacion WHERE circuito_id = $1::uuid`, [circuitoId]);
            await pool.query(`DELETE FROM base.circuitos WHERE id = $1::uuid`, [circuitoId]);
            hotRamBaseService.invalidate(false);
        }
    }
});

test.after(async () => {
    if (pool) {
        await pool.end();
    }
});
