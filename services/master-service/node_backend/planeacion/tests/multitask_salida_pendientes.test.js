"use strict";
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const { pool } = require("../db/index.js");
const { hotRamBaseService } = require("../services/hotRamBaseService.js");

test("E2E multitask: salida con tareas pendientes -> regenera PREASIGNADOS -> retoma no-destructiva -> cold + timeline", async () => {
  // 1. Buscar un tractor libre, una zona con >=2 encargados y >=2 boxes, y una segunda zona destino
  const assetRes = await pool.query(`
    SELECT t.id AS tractor_id, t.dominio AS tractor_dominio
    FROM base.tractores t
    WHERE NOT EXISTS (
      SELECT 1 FROM base.circuitos c WHERE c.egreso_at IS NULL AND c.tractor_id = t.id
    )
    LIMIT 1
  `);
  assert.equal(assetRes.rows.length, 1, "Debe existir al menos un tractor libre");
  const { tractor_id: tractorId, tractor_dominio: tractorDominio } = assetRes.rows[0];

  const zoneEncRes = await pool.query(`
    SELECT z.id AS zone_id, z.zone_name,
           array_agg(DISTINCT ut.id) AS encargados_ids,
           array_agg(DISTINCT b.id) AS boxes_ids
    FROM base.zones z
    JOIN base.usuarios_taller ut ON ut.zone_id = z.id AND ut.rol = 'encargado_zona'
    JOIN base.boxes b ON b.zone_id = z.id
    GROUP BY z.id, z.zone_name
    HAVING count(DISTINCT ut.id) >= 2 AND count(DISTINCT b.id) >= 2
    LIMIT 1
  `);
  assert.equal(
    zoneEncRes.rows.length,
    1,
    "Debe existir una zona con >= 2 encargados_zona y >= 2 boxes para probar multitask"
  );
  const zoneA = zoneEncRes.rows[0].zone_id;
  const encA = zoneEncRes.rows[0].encargados_ids[0];
  const encB = zoneEncRes.rows[0].encargados_ids[1];
  const box1 = zoneEncRes.rows[0].boxes_ids[0];
  const box2 = zoneEncRes.rows[0].boxes_ids[1];

  const zoneBRes = await pool.query(
    `SELECT id FROM base.zones WHERE id <> $1::uuid ORDER BY zone_name ASC LIMIT 1`,
    [zoneA]
  );
  assert.equal(zoneBRes.rows.length, 1, "Debe existir una segunda zona destino");
  const zoneB = zoneBRes.rows[0].id;

  let circuitoId = null;
  try {
    // Alta de circuito + holds multitask en ZoneA (EncA + EncB) + hold siguiente en ZoneB
    const created = await hotRamBaseService.altaCircuito({
      tractorId,
      tractorN: "555",
    });
    circuitoId = created.circuito_id;

    const holdEncA = await hotRamBaseService.crearHold({
      circuitoId,
      zoneId: zoneA,
      tractorId,
      encargadoId: encA,
      orden: 1,
    });
    const holdEncB = await hotRamBaseService.crearHold({
      circuitoId,
      zoneId: zoneA,
      tractorId,
      encargadoId: encB,
      orden: 2,
    });
    const holdZoneB = await hotRamBaseService.crearHold({
      circuitoId,
      zoneId: zoneB,
      tractorId,
      orden: 3,
    });

    // EncA ingresa a Box 1
    console.log("[E2E] Paso 1: activarHold Box 1...");
    await hotRamBaseService.activarHold(holdEncA.id, box1, true, encA, "adentro");

    // CASO 1: EncB (otro encargado de la misma zona) ejecuta FINALIZAR -> salida con tareas pendientes
    console.log("[E2E] Paso 2: FINALIZAR parcial por EncB...");
    const exitRes = await hotRamBaseService.actualizarProceso(holdEncA.id, {
      action: "FINALIZAR",
      actorUsuarioId: encB,
      origen: "taller",
    });
    assert.equal(exitRes.salio_con_pendientes, true);
    assert.equal(exitRes.encargado_id, null, "No debe atribuir tz terminado a UUID de usuario pendiente");
    assert.ok(exitRes.salida_at);

    // Verificar estado físico en DB de P_stay y del hold regenerado para EncA
    const dbRowsRes = await pool.query(
      `SELECT id, zone_id, llegada_zona_at, ingreso_box_at, salida_at, anulado_at, salio_con_pendientes, encargado_id, encargado_confirmado_at
       FROM base.procesos
       WHERE circuito_id = $1::uuid
       ORDER BY pendiente_at ASC`,
      [circuitoId]
    );
    const pStay = dbRowsRes.rows.find((r) => r.id === holdEncA.id);
    assert.ok(pStay);
    assert.equal(pStay.anulado_at, null, "No debe interrumpirse (anulado_at = NULL)");
    assert.equal(pStay.encargado_id, null, "Titular desvinculado en fila saliente");
    assert.equal(pStay.encargado_confirmado_at, null);
    assert.equal(pStay.salio_con_pendientes, true);

    const regenHoldA = dbRowsRes.rows.find(
      (r) => r.id !== holdEncA.id && r.zone_id === zoneA && r.encargado_id === encA && !r.salida_at && !r.llegada_zona_at
    );
    assert.ok(regenHoldA, "Debe regenerarse una fila PREASIGNADO para EncA en ZoneA");

    // Verificar proyección Hot RAM C1
    let snap = await hotRamBaseService.getBoardSnapshot();
    const termCard = snap.activos.find((a) => a.proceso_id === holdEncA.id);
    assert.ok(termCard, "La card saliente debe aparecer en activos[] (TERMINADOS)");
    assert.equal(termCard.salio_con_pendientes, true);
    assert.equal(termCard.tareas_pendientes_count, 2);
    assert.equal(termCard.siguiente_destino?.zone_id, zoneB, "siguiente_destino debe ignorar ZoneA y apuntar a ZoneB");

    const preHoldCard = snap.holds.find((h) => h.circuito_id === circuitoId && h.zone_id === zoneA);
    assert.ok(preHoldCard, "Los faltantes deben aparecer agrupados en holds[] (PREASIGNADOS)");
    assert.equal(preHoldCard.es_reingreso_pendientes, true);
    assert.equal(preHoldCard.tareas_pendientes_count, 2);
    assert.equal(preHoldCard.asignaciones_zona?.length, 2, "Solo deben figurar los 2 encargados faltantes");

    const timeline = snap.circuitos_timelines[circuitoId] || [];
    const stepStay = timeline.find((s) => s.proceso_id === holdEncA.id);
    assert.equal(stepStay?.status, "SALIDA_CON_PENDIENTES");

    // Verificar QR resolve mientras coexisten TERMINADO + PREASIGNADOS faltantes
    const qrRes = await hotRamBaseService.resolveDominioTractorForQr(tractorDominio, zoneA, encB);
    assert.equal(qrRes.mi_zona?.estado_en_zona, "TERMINADO");
    assert.equal(qrRes.mi_zona?.salio_con_pendientes, true);
    assert.equal(qrRes.mi_zona?.pendientes_en_zona_count, 2);
    assert.ok(qrRes.mi_zona?.hold_pendiente_id);

    // Verificar entrega sin destinoZoneId explícito -> debe elegir ZoneB (nunca ZoneA)
    const entregaRes = await hotRamBaseService.confirmarEntregaProceso(holdEncA.id, {
      actorUsuarioId: encB,
      origen: "taller",
      destinoZoneId: null,
    });
    assert.equal(entregaRes.destino_zone_id, zoneB);

    // CASO 2: Retoma desde TERMINADO hacia Box 2 con EncB -> activa hold propio sin revertir P_stay
    console.log("[E2E] Paso 3: REABRIR no-destructivo por EncB en Box 2...");
    const reopenRes = await hotRamBaseService.actualizarProceso(holdEncA.id, {
      action: "REABRIR",
      targetEstado: "INICIO",
      boxId: box2,
      estado: "adentro",
      actorUsuarioId: encB,
      origen: "taller",
    });
    assert.equal(reopenRes.proceso_id, holdEncB.id, "Debe activar la fila PREASIGNADO propia de EncB");

    const pStayAfterReopen = await pool.query(
      `SELECT salida_at, salio_con_pendientes FROM base.procesos WHERE id = $1::uuid`,
      [holdEncA.id]
    );
    assert.ok(pStayAfterReopen.rows[0].salida_at, "P_stay NO debe revertirse");
    assert.equal(pStayAfterReopen.rows[0].salio_con_pendientes, true);

    // Completar EncA (checkbox) y luego finalizar EncB en Box 2 (openCount = 1 -> cierre normal)
    await hotRamBaseService.completarAsignacionZona(regenHoldA.id, encA);
    const finalRes = await hotRamBaseService.actualizarProceso(holdEncB.id, {
      action: "FINALIZAR",
      actorUsuarioId: encB,
      origen: "taller",
    });
    assert.equal(finalRes.salio_con_pendientes, false);
    assert.equal(finalRes.encargado_id, encB);

    // CASO 3: Retoma desde TERMINADO normal por otro encargado/box sin hold previo -> inserta nueva fila sin revertir EncB
    console.log("[E2E] Paso 4: REABRIR normal por EncA en Box 1...");
    const spawnRes = await hotRamBaseService.actualizarProceso(holdEncB.id, {
      action: "REABRIR",
      targetEstado: "INICIO",
      boxId: box1,
      estado: "adentro",
      actorUsuarioId: encA,
      origen: "taller",
    });
    assert.notEqual(spawnRes.proceso_id, holdEncB.id, "Debe crear una fila nueva para EncA en Box 1");
    assert.equal(spawnRes.encargado_id, encA);

    const pEncBAfter = await pool.query(
      `SELECT salida_at FROM base.procesos WHERE id = $1::uuid`,
      [holdEncB.id]
    );
    assert.ok(pEncBAfter.rows[0].salida_at, "El TERMINADO anterior de EncB debe permanecer intacto");

    // CASO 4: Cierre directo a Cold y verificación en base.v_circuito_timeline (0 UUIDs y SALIDA_CON_PENDIENTES)
    console.log("[E2E] Paso 5: Cold + v_circuito_timeline...");
    await hotRamBaseService.actualizarProceso(spawnRes.proceso_id, {
      action: "FINALIZAR",
      actorUsuarioId: encA,
      origen: "taller",
    });
    const coldRes = await hotRamBaseService.cerrarCircuitoDirectoCold(circuitoId, null, "EGRESO");
    assert.ok(coldRes.archived_rows >= 4);

    const coldCheck = await pool.query(
      `SELECT salio_con_pendientes FROM base.procesos_cold WHERE id = $1::uuid`,
      [holdEncA.id]
    );
    assert.equal(coldCheck.rows[0]?.salio_con_pendientes, true, "salio_con_pendientes debe trasladarse a Cold");

    const tlRow = await pool.query(
      `SELECT estado_paso, salio_con_pendientes
       FROM base.v_circuito_timeline
       WHERE tractor = $1 AND estado_paso = 'SALIDA_CON_PENDIENTES'
       LIMIT 1`,
      [tractorDominio]
    );
    assert.equal(tlRow.rows.length, 1);
    assert.equal(tlRow.rows[0].salio_con_pendientes, true);
  } finally {
    if (circuitoId) {
      await pool.query(`DELETE FROM base.procesos_notas WHERE circuito_id = $1::uuid`, [circuitoId]);
      await pool.query(`DELETE FROM base.procesos_cold WHERE circuito_id = $1::uuid`, [circuitoId]);
      await pool.query(`DELETE FROM base.procesos WHERE circuito_id = $1::uuid`, [circuitoId]);
      await pool.query(`DELETE FROM base.circuitos WHERE id = $1::uuid`, [circuitoId]);
      hotRamBaseService.invalidate(false);
    }
  }
});

test.after(async () => {
  await pool.end();
});
