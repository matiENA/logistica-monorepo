"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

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

test("E2E 2 tablas: ubicacion + circuitos_intervenciones + bloqueo inter-zona + pool global TERMINADO + zonas 0 encargados + 0 v_circuito_timeline", async (t) => {
  if (!TEST_DB_URL) {
    t.skip("Requiere TEST_DATABASE_URL aislada para no mutar la base de datos de producción.");
    return;
  }
  // 1. Verificar ausencia de v_circuito_timeline, procesos/procesos_cold y existencia de ubicacion sin salio_con_pendientes
  const viewCheck = await pool.query(`
    SELECT table_schema, table_name
    FROM information_schema.views
    WHERE table_name = 'v_circuito_timeline' AND table_schema IN ('base', 'public')
  `);
  assert.equal(viewCheck.rows.length, 0, "v_circuito_timeline debe estar eliminada");

  const tableCheck = await pool.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'base'
      AND table_name IN ('ubicacion', 'procesos', 'procesos_cold')
  `);
  const tableNames = tableCheck.rows.map((r) => r.table_name);
  assert.equal(tableNames.includes("ubicacion"), true, "base.ubicacion debe existir");
  assert.equal(tableNames.includes("procesos"), false, "base.procesos no debe existir");
  assert.equal(tableNames.includes("procesos_cold"), false, "base.procesos_cold debe estar eliminada");

  const colCheck = await pool.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'base'
      AND table_name = 'ubicacion'
      AND column_name = 'salio_con_pendientes'
  `);
  assert.equal(colCheck.rows.length, 0, "salio_con_pendientes debe estar eliminada");

  // 2. Buscar un tractor libre (sin circuito abierto propio ni en su semi acoplado), una zona con >=2 encargados y >=2 boxes, y una zona con 1 encargado
  const assetRes = await pool.query(`
    SELECT t.id AS tractor_id, t.dominio AS tractor_dominio
    FROM base.tractores t
    WHERE NOT EXISTS (
      SELECT 1 FROM base.circuitos c WHERE c.egreso_at IS NULL AND c.tractor_id = t.id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM base.unidades u
      JOIN base.circuitos c ON c.egreso_at IS NULL AND c.semi_id = u.semi_id
      WHERE u.tractor_id = t.id AND u.semi_id IS NOT NULL
    )
    LIMIT 1
  `);
  assert.equal(assetRes.rows.length, 1, "Debe existir al menos un tractor libre");
  const { tractor_id: tractorId, tractor_dominio: tractorDominio } = assetRes.rows[0];

  const zoneMultiRes = await pool.query(`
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
  assert.equal(zoneMultiRes.rows.length, 1, "Debe existir una zona con >=2 encargados y >=2 boxes");
  const zoneA = zoneMultiRes.rows[0].zone_id;
  const encA = zoneMultiRes.rows[0].encargados_ids[0];
  const encB = zoneMultiRes.rows[0].encargados_ids[1];
  const box1 = zoneMultiRes.rows[0].boxes_ids[0];
  const box2 = zoneMultiRes.rows[0].boxes_ids[1];

  const zoneSingleRes = await pool.query(`
    SELECT z.id AS zone_id,
           (array_agg(ut.id))[1] AS sole_enc_id
    FROM base.zones z
    JOIN base.usuarios_taller ut ON ut.zone_id = z.id AND ut.rol = 'encargado_zona'
    WHERE z.id <> $1::uuid
    GROUP BY z.id
    HAVING count(DISTINCT ut.id) = 1
    LIMIT 1
  `, [zoneA]);
  assert.equal(zoneSingleRes.rows.length, 1, "Debe existir una segunda zona con 1 encargado");
  const zoneB = zoneSingleRes.rows[0].zone_id;
  const soleEncB = zoneSingleRes.rows[0].sole_enc_id;

  const zoneZeroRes = await pool.query(`
    SELECT z.id AS zone_id
    FROM base.zones z
    LEFT JOIN base.usuarios_taller ut ON ut.zone_id = z.id AND ut.rol = 'encargado_zona'
    WHERE z.id NOT IN ($1::uuid, $2::uuid)
    GROUP BY z.id
    HAVING count(ut.id) = 0
    LIMIT 1
  `, [zoneA, zoneB]);
  const zoneZero = zoneZeroRes.rows[0]?.zone_id || null;

  let circuitoId = null;
  try {
    // Paso 1: Alta circuito + preasignación multi-encargado en ZoneA y directa (0 pop-up) en ZoneB (0 filas en base.ubicacion)
    const created = await hotRamBaseService.altaCircuito({
      tractorId,
      tractorN: "777",
    });
    circuitoId = created.circuito_id;

    const holdA = await hotRamBaseService.crearHold({
      circuitoId,
      zoneId: zoneA,
      tractorId,
      encargadosIds: [encA, encB],
      orden: 1,
    });
    assert.equal(holdA.encargadoId, null, "Coordinación trabaja sobre circuitos_intervenciones, sin encargado_id en ubicacion");

    // Re-dropear en la misma zona con los mismos encargados NO duplica card (1 única card PREASIGNADO en ZoneA)
    const holdADup = await hotRamBaseService.crearHold({
      circuitoId,
      zoneId: zoneA,
      tractorId,
      encargadosIds: [encA, encB],
    });
    assert.equal(holdADup.id, holdA.id, "Debe reutilizar la única card PREASIGNADO de ZoneA");

    const holdB = await hotRamBaseService.crearHold({
      circuitoId,
      zoneId: zoneB,
      tractorId,
      orden: 2,
    });
    assert.equal(holdB.encargadoId, null, "La card PREASIGNADO mantiene encargadoId = null (la intervención en DB resuelve soleEncB)");

    // Verificar 0 filas creadas en base.ubicacion al preasignar desde Coordinación
    const ubiInit = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM base.ubicacion WHERE circuito_id = $1::uuid`,
      [circuitoId]
    );
    assert.equal(ubiInit.rows[0].cnt, 0, "Coordinación no debe generar filas en base.ubicacion");

    // Verificar tabla base.circuitos_intervenciones: 2 filas en ZoneA + 1 fila auto-creada en ZoneB (todas empezo_at=NULL, termino_at=NULL)
    const ivInit = await pool.query(
      `SELECT id, zone_id, encargado_id, empezo_at, termino_at
       FROM base.circuitos_intervenciones
       WHERE circuito_id = $1::uuid AND anulado_at IS NULL
       ORDER BY asignado_at ASC, id ASC`,
      [circuitoId]
    );
    assert.equal(ivInit.rows.length, 3);
    assert.equal(ivInit.rows.every((r) => r.empezo_at === null && r.termino_at === null), true);
    const ivEncA = ivInit.rows.find((r) => r.zone_id === zoneA && r.encargado_id === encA);
    const ivEncB = ivInit.rows.find((r) => r.zone_id === zoneA && r.encargado_id === encB);
    const ivZoneB = ivInit.rows.find((r) => r.zone_id === zoneB && r.encargado_id === soleEncB);
    assert.ok(ivEncA && ivEncB && ivZoneB);

    // Paso 2: EncB (cualquier encargado_zona de ZoneA) mueve libremente a Box 1 -> Box 2 -> PENDIENTE local
    const startedBox1 = await hotRamBaseService.activarHold(holdA.id, box1, true, encB, "adentro");
    assert.equal(startedBox1.encargado_id, null);
    const originalArrivalIso = startedBox1.llegada_at;

    // Bloqueo estricto inter-zona: mientras está activa en ZoneA, ZoneB NO puede tomar la unidad (ConflictError 409)
    await assert.rejects(
      () => hotRamBaseService.activarHold(holdB.id, null, false, soleEncB, null),
      ConflictError,
      "j2 de ZoneB no puede sacar una unidad activa en ZoneA"
    );

    // Box 1 -> Box 2: cierra Box 1 (salida_at) y abre Box 2 (ingreso_box_at) preservando llegada_zona_at original
    const movedBox2 = await hotRamBaseService.actualizarProceso(startedBox1.proceso_id, {
      boxId: box2,
      estado: "afuera",
      actorUsuarioId: encA,
      origen: "taller",
    });
    assert.notEqual(movedBox2.proceso_id, startedBox1.proceso_id, "Mover Box 1 -> Box 2 debe crear nueva fila cerrando Box 1");
    assert.equal(movedBox2.encargado_id, null);
    assert.equal(movedBox2.llegada_at, originalArrivalIso, "No debe falsificar llegada_zona_at al cambiar de box");

    const box1Row = await pool.query(`SELECT ingreso_box_at, salida_at FROM base.ubicacion WHERE id = $1::uuid`, [startedBox1.proceso_id]);
    assert.ok(box1Row.rows[0].ingreso_box_at && box1Row.rows[0].salida_at, "Box 1 debe conservar entrada y salida tz");

    // En ProcesoTimelineBar, los movimientos contiguos de Box 1 -> Box 2 se colapsan en 1 solo paso EN_CURSO de ZoneA
    let snap = await hotRamBaseService.getBoardSnapshot();
    const tlDuringBoxes = (snap.circuitos_timelines[circuitoId] || []).filter((s) => s.zone_id === zoneA);
    assert.equal(tlDuringBoxes.length, 1, "Los cambios de box contiguos en la misma zona deben colapsarse en 1 paso en timeline");
    assert.equal(tlDuringBoxes[0].status, "EN_CURSO");

    // Mover Box 2 -> PENDIENTE local (j2): cierra Box 2 (salida_at) y marca vista_pendiente_taller = true sin alterar llegada_zona_at
    const movedPendingLocal = await hotRamBaseService.actualizarProceso(movedBox2.proceso_id, {
      action: "MOVER_A_PENDIENTE_TALLER",
      actorUsuarioId: encB,
      origen: "taller",
    });
    assert.equal(movedPendingLocal.vista_pendiente_taller, true);

    const box2Row = await pool.query(`SELECT salida_at FROM base.ubicacion WHERE id = $1::uuid`, [movedBox2.proceso_id]);
    assert.ok(box2Row.rows[0].salida_at, "Salir de Box 2 a PENDIENTE debe registrar salida_at del Box 2");

    // Verificar proyección diferenciada: /taller y /qr lo ven en PENDIENTE (holds), /coordinacion lo ve en RESERVADO (activos) sin el booleano
    snap = await hotRamBaseService.getBoardSnapshot();
    const liteTaller = hotRamBaseService.buildLiteTallerBoardPayload(snap, zoneA, true);
    assert.ok(liteTaller.holds.some((h) => h.hold_id === movedPendingLocal.proceso_id), "Taller/QR debe ver la card en PENDIENTE");
    assert.equal(liteTaller.activos.some((a) => a.proceso_id === movedPendingLocal.proceso_id), false);

    const coordPayload = hotRamBaseService.buildCoordinacionBoardPayload(snap);
    const coordCard = coordPayload.activos.find((a) => a.proceso_id === movedPendingLocal.proceso_id);
    assert.ok(coordCard, "Coordinación debe seguir viéndola en activos (RESERVADO) leyendo los tz reales");
    assert.equal(coordCard.llegada_at, originalArrivalIso, "llegada_zona_at permanece inmutable (0 falsificación)");
    assert.equal("vista_pendiente_taller" in coordCard, false, "Coordinación no consume vista_pendiente_taller");

    // Paso 3: EncA completa su checkbox (100% desacoplado de ubicación física), EncB queda sin tildar
    const checkARes = await hotRamBaseService.completarAsignacionZona(ivEncA.id, encA);
    assert.equal(checkARes.completedIntervencionId, ivEncA.id);
    assert.ok(checkARes.termino_at);

    // Paso 4: Pasar a TERMINADO en ZoneA quedando EncB con termino_at = NULL:
    // - Cierra estadía como TERMINADO (verde en timeline, 0 pill naranja)
    // - Agenda 1 único PREASIGNADO en ZoneA movido al final del orden (después de ZoneB)
    // - Renderiza 1 ÚNICA card visible en ZoneA (TERMINADO durante handoff)
    const finA = await hotRamBaseService.actualizarProceso(movedPendingLocal.proceso_id, {
      action: "FINALIZAR",
      actorUsuarioId: encB,
      origen: "taller",
    });
    assert.ok(finA.salida_at);

    snap = await hotRamBaseService.getBoardSnapshot();
    const zoneAActivos = snap.activos.filter((a) => a.circuito_id === circuitoId && a.zone_id === zoneA);
    const zoneAHolds = snap.holds.filter((h) => h.circuito_id === circuitoId && h.zone_id === zoneA);
    assert.equal(zoneAActivos.length, 1, "ZoneA debe mostrar exactamente 1 card (TERMINADO)");
    assert.equal(zoneAHolds.length, 0, "No deben coexistir 2 cards en ZoneA mientras TERMINADO espera handoff");

    const tlAfterFinA = snap.circuitos_timelines[circuitoId] || [];
    assert.equal(tlAfterFinA.some((s) => s.status === "SALIDA_CON_PENDIENTES"), false, "0 pill naranja en timeline");
    const preSteps = tlAfterFinA.filter((s) => s.status === "PREASIGNADO");
    assert.equal(preSteps.length, 2, "Debe haber 2 PREASIGNADOS grises: ZoneB primero, ZoneA al final");
    assert.equal(preSteps[0].zone_id, zoneB, "ZoneB debe quedar antes en el orden");
    assert.equal(preSteps[1].zone_id, zoneA, "ZoneA pendiente debe cambiar orden al final");

    // Global TERMINADO pool visible en zona libre (y excluido si ya está en PENDIENTE de ZoneB)
    const liteZoneBWithTerminado = hotRamBaseService.buildLiteTallerBoardPayload(snap, zoneB, true);
    assert.equal(liteZoneBWithTerminado.holds.some((h) => h.hold_id === holdB.id && h.liberado_circuito), true, "ZoneB ve la card liberada en PENDIENTE");
    if (zoneZero) {
      const liteZoneZero = hotRamBaseService.buildLiteTallerBoardPayload(snap, zoneZero, true);
      assert.equal(liteZoneZero.activos.some((a) => a.proceso_id === finA.proceso_id && Boolean(a.salida_at)), true, "Pool global TERMINADO visible en otra zona sin hold");
    }

    // Cuando ZoneB recibe la unidad (ahora que está TERMINADO), TERMINADO desaparece de ZoneA y ZoneA muestra su única card PREASIGNADO
    const zoneBAct = await hotRamBaseService.activarHold(holdB.id, null, false, soleEncB, null);
    assert.ok(zoneBAct.proceso_id, "Activar holdB genera una nueva fila física en base.ubicacion para ZoneB");
    snap = await hotRamBaseService.getBoardSnapshot();
    assert.equal(snap.activos.filter((a) => a.circuito_id === circuitoId && a.zone_id === zoneA).length, 0);
    assert.equal(snap.holds.filter((h) => h.circuito_id === circuitoId && h.zone_id === zoneA).length, 1);

    // Finalizar ZoneB y probar zona de 0 encargados (encargado_id = NULL) si existe
    await hotRamBaseService.completarAsignacionZona(ivZoneB.id, soleEncB);
    const finB = await hotRamBaseService.actualizarProceso(zoneBAct.proceso_id, {
      action: "FINALIZAR",
      actorUsuarioId: soleEncB,
      origen: "taller",
    });
    if (zoneZero) {
      const holdZero = await hotRamBaseService.crearHold({
        circuitoId,
        zoneId: zoneZero,
        tractorId,
        orden: 3,
      });
      assert.equal(holdZero.encargadoId, null, "Zona de 0 encargados guarda encargado_id = NULL");
      const zeroAct = await hotRamBaseService.activarHold(holdZero.id, null, false, null, null);
      await hotRamBaseService.actualizarProceso(zeroAct.proceso_id, { action: "FINALIZAR", origen: "coordinacion" });
      const zeroOpen = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM base.circuitos_intervenciones WHERE circuito_id = $1::uuid AND zone_id = $2::uuid AND termino_at IS NULL AND anulado_at IS NULL`,
        [circuitoId, zoneZero]
      );
      assert.equal(zeroOpen.rows[0].cnt, 0, "FINALIZAR en zona de 0 encargados cierra su intervención genérica");
    }
    assert.ok(finB.salida_at);

    // Paso 5: EncB (único pendiente restante en ZoneA) PUEDE tildar su propio checkbox (openCount === 1 permitido!)
    const checkBRes = await hotRamBaseService.completarAsignacionZona(ivEncB.id, encB);
    assert.equal(checkBRes.completedIntervencionId, ivEncB.id);

    // Paso 6: Verificar /trayectoria (dónde estuvo por box + quién y cuándo terminó su intervención)
    const tray = await hotRamBaseService.getTrayectoriaUnidad({ tractorId });
    assert.ok(tray.timeline.length >= 3, "Trayectoria debe conservar el historial de cada box");
    assert.ok(Array.isArray(tray.intervenciones) && tray.intervenciones.length >= 3);
    const doneIntervs = tray.intervenciones.filter((i) => Boolean(i.termino_at));
    assert.ok(doneIntervs.length >= 2, "EncA y EncB deben registrar su termino_at exacto en trayectoria");

    // Paso 7: Cierre directo a Cold (sin salio_con_pendientes)
    const coldRes = await hotRamBaseService.cerrarCircuitoDirectoCold(circuitoId, null, "EGRESO");
    assert.ok(coldRes.archived_rows >= 3);
  } finally {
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
