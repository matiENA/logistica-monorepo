const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { pool } = require('../db/index.js');
const { hotRamBaseService, ConflictError } = require('../services/hotRamBaseService.js');

const hasDb = Boolean(pool && process.env.DATABASE_URL);

test('Catálogo base.estacionamientos contiene los 4 estacionamientos iniciales activos en Hot RAM C1', { skip: !hasDb }, async () => {
  const snapshot = await hotRamBaseService.hydrateBoard(true);
  const nombres = (snapshot.catalog.estacionamientos || []).map((e) => e.nombre);
  assert.ok(nombres.includes('Comedor'), 'Falta estacionamiento Comedor');
  assert.ok(nombres.includes('Pañol'), 'Falta estacionamiento Pañol');
  assert.ok(nombres.includes('Motos'), 'Falta estacionamiento Motos');
  assert.ok(nombres.includes('Cargadero'), 'Falta estacionamiento Cargadero');
});

test('Constraint XOR en base.ubicacion bloquea destino doble o vacío (rollback limpio)', { skip: !hasDb }, async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const [zoneRes, estRes, trRes] = await Promise.all([
      client.query('SELECT id FROM base.zones LIMIT 1'),
      client.query("SELECT id FROM base.estacionamientos WHERE nombre = 'Pañol' LIMIT 1"),
      client.query(
        `SELECT t.id FROM base.tractores t
         WHERE NOT EXISTS (
           SELECT 1 FROM base.circuitos c
           WHERE c.tractor_id = t.id AND c.egreso_at IS NULL AND c.desunion_at IS NULL
         )
         LIMIT 1`
      ),
    ]);
    assert.ok(zoneRes.rows[0] && estRes.rows[0] && trRes.rows[0]);

    const circRes = await client.query(
      'INSERT INTO base.circuitos (tractor_id) VALUES ($1) RETURNING id',
      [trRes.rows[0].id]
    );
    const circId = circRes.rows[0].id;

    // 1. Ambos NULL -> error
    await client.query('SAVEPOINT sp_both_null');
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO base.ubicacion (circuito_id, alcance, zone_id, estacionamiento_id)
           VALUES ($1, 'CONJUNTO', NULL, NULL)`,
          [circId]
        ),
      /CONFLICT|chk_ubicacion_destino_xor/i
    );
    await client.query('ROLLBACK TO SAVEPOINT sp_both_null');

    // 2. Ambos poblados -> error
    await client.query('SAVEPOINT sp_both_set');
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO base.ubicacion (circuito_id, alcance, zone_id, estacionamiento_id)
           VALUES ($1, 'CONJUNTO', $2, $3)`,
          [circId, zoneRes.rows[0].id, estRes.rows[0].id]
        ),
      /CONFLICT|chk_ubicacion_destino_xor/i
    );
    await client.query('ROLLBACK TO SAVEPOINT sp_both_set');

    // 3. Estacionamiento válido -> pasa
    const okRes = await client.query(
      `INSERT INTO base.ubicacion (circuito_id, alcance, zone_id, estacionamiento_id)
       VALUES ($1, 'CONJUNTO', NULL, $2)
       RETURNING id, zone_id, estacionamiento_id, llegada_zona_at, salida_at`,
      [circId, estRes.rows[0].id]
    );
    assert.equal(okRes.rows[0].zone_id, null);
    assert.equal(okRes.rows[0].estacionamiento_id, estRes.rows[0].id);
    assert.ok(okRes.rows[0].llegada_zona_at);
    assert.equal(okRes.rows[0].salida_at, null);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
});

test('Flujo E2E: Alta QR con Estacionar + OT -> Dock Idle + Preasignado -> Auto-cierre al ingresar a Zona', { skip: !hasDb }, async () => {
  // Seleccionar un tractor libre (y cuyo semi acoplado, si tiene, tampoco esté en circuito abierto)
  const freeRes = await pool.query(
    `SELECT t.id AS tractor_id, t.dominio
     FROM base.tractores t
     LEFT JOIN base.unidades u ON u.tractor_id = t.id
     WHERE NOT EXISTS (
       SELECT 1 FROM base.circuitos c
       WHERE c.tractor_id = t.id AND c.egreso_at IS NULL AND c.desunion_at IS NULL
     )
     AND (
       u.semi_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM base.circuitos c2
         WHERE c2.semi_id = u.semi_id AND c2.egreso_at IS NULL AND c2.desunion_at IS NULL
       )
     )
     LIMIT 1`
  );
  const encRes = await pool.query(
    `SELECT id, nombre_usuario, zone_id
     FROM base.usuarios_taller
     WHERE rol = 'encargado_zona' AND zone_id IS NOT NULL
     LIMIT 1`
  );
  const estRes = await pool.query(
    `SELECT id, nombre FROM base.estacionamientos WHERE nombre = 'Pañol' LIMIT 1`
  );

  assert.ok(freeRes.rows.length > 0, 'Se requiere un tractor libre');
  assert.ok(encRes.rows.length > 0, 'Se requiere un encargado_zona con zone_id');
  assert.ok(estRes.rows.length > 0, 'Se requiere estacionamiento Pañol');

  const tractor = freeRes.rows[0];
  const encargado = encRes.rows[0];
  const panol = estRes.rows[0];

  let createdCircuitoId = null;

  try {
    // 0. Exclusión mutua: registrarLlegadaZona + estacionamientoId debe rechazar con ConflictError
    await assert.rejects(
      () =>
        hotRamBaseService.altaCircuitoPorDominioTractor(tractor.dominio, encargado.id, {
          registrarLlegadaZona: true,
          actorZoneId: encargado.zone_id,
          estacionamientoId: panol.id,
        }),
      ConflictError
    );

    // 1. Alta QR con Estacionar (Pañol) + OT Tractor
    const alta = await hotRamBaseService.altaCircuitoPorDominioTractor(tractor.dominio, encargado.id, {
      tractorN: '12345',
      semiN: null,
      registrarLlegadaZona: false,
      actorZoneId: encargado.zone_id,
      estacionamientoId: panol.id,
    });
    createdCircuitoId = alta.circuito_id;
    assert.ok(createdCircuitoId);
    assert.equal(alta.tractor_n, '12345');
    assert.ok(alta.estacionamiento, 'Debe devolver metadata de estacionamiento');
    assert.equal(alta.estacionamiento.estacionamiento_id, panol.id);
    assert.equal(alta.estacionamiento.estacionamiento_nombre, 'Pañol');
    assert.ok(alta.estacionamiento.llegada_at);

    // 2. Verificar proyección Hot RAM: presente en circuitos_abiertos (Dock Idle) y ausente en activos
    const snapAfterPark = await hotRamBaseService.getBoardSnapshot();
    const openCirc = snapAfterPark.circuitos_abiertos.find((c) => c.circuito_id === createdCircuitoId);
    assert.ok(openCirc, 'Debe aparecer en circuitos_abiertos');
    assert.equal(openCirc.pasos_count, 0, 'Estacionar no debe sacar la card del Dock Idle SIN_ASIGNACION');
    assert.equal(openCirc.estacionamiento_id, panol.id);
    assert.equal(openCirc.estacionamiento_nombre, 'Pañol');
    assert.equal(openCirc.ubicacion_actual_estado, 'ESTACIONADO');
    assert.ok(openCirc.estacionado_at);
    assert.equal(
      snapAfterPark.activos.some((a) => a.circuito_id === createdCircuitoId),
      false,
      'Estacionamiento no debe renderizarse como card activa de Zona/Box'
    );

    // 3. Verificar resolveDominioTractorForQr expone estacionamientos_disponibles y estacionamiento_actual
    const resolved = await hotRamBaseService.resolveDominioTractorForQr(
      tractor.dominio,
      encargado.zone_id,
      encargado.id
    );
    assert.ok((resolved.estacionamientos_disponibles || []).length >= 4);
    assert.equal(resolved.estacionamiento_actual?.estacionamiento_nombre, 'Pañol');
    assert.equal(resolved.mi_zona?.en_otra_zona, null, 'Estar estacionado no debe bloquear toma de zona');

    // 4. Coordinación preasigna a la zona del encargado -> hold debe mostrar ESTACIONADO sin bloquear
    await hotRamBaseService.crearHold({
      circuitoId: createdCircuitoId,
      tractorId: tractor.tractor_id,
      semiId: alta.semi_id ?? null,
      zoneId: encargado.zone_id,
    });
    const snapAfterHold = await hotRamBaseService.getBoardSnapshot();
    const hold = snapAfterHold.holds.find(
      (h) => h.circuito_id === createdCircuitoId && h.zone_id === encargado.zone_id
    );
    assert.ok(hold, 'Debe existir hold en la zona');
    assert.equal(hold.ubicacion_actual_estado, 'ESTACIONADO');
    assert.equal(hold.ubicacion_actual_zone, 'Pañol');
    assert.equal(hold.ubicacion_actual_box, null);
    assert.equal(hold.en_proceso_activo, false);
    assert.equal(hold.liberado_circuito, true);

    // 5. Encargado registra Llegada a Zona por QR -> auto-cierra estacionamiento (salida_at != null) y abre fila Zona
    const llegada = await hotRamBaseService.reservarEnZonaPorDominioQr(
      tractor.dominio,
      encargado.zone_id,
      encargado.id
    );
    assert.equal(llegada.circuito_id, createdCircuitoId);
    assert.equal(llegada.zone_id, encargado.zone_id);

    const ubiRows = await pool.query(
      `SELECT id, zone_id, estacionamiento_id, llegada_zona_at, salida_at
       FROM base.ubicacion
       WHERE circuito_id = $1
       ORDER BY llegada_zona_at ASC`,
      [createdCircuitoId]
    );
    assert.equal(ubiRows.rows.length, 2, 'Deben existir 2 filas: estacionamiento cerrado + zona activa');
    const parkRow = ubiRows.rows.find((r) => r.estacionamiento_id === panol.id);
    const zoneRow = ubiRows.rows.find((r) => r.zone_id === encargado.zone_id);
    assert.ok(parkRow && parkRow.salida_at, 'La fila de estacionamiento debe quedar cerrada con salida_at');
    assert.ok(zoneRow && !zoneRow.salida_at, 'La fila de zona debe quedar abierta');

    // 6. Preasignar siguiente zona con encargado para verificar siguiente_destino.encargado_nombre en card activa + flujo "Lo saco"
    const nextZoneRes = await pool.query(
      `SELECT z.id AS zone_id, z.zone_name, ut.id AS enc_id, ut.nombre_usuario
       FROM base.zones z
       JOIN base.usuarios_taller ut ON ut.zone_id = z.id AND ut.rol = 'encargado_zona'
       WHERE z.id <> $1
       LIMIT 1`,
      [encargado.zone_id]
    );
    const boxRes = await pool.query(
      `SELECT id FROM base.boxes WHERE zone_id = $1 AND permite_adentro = true LIMIT 1`,
      [encargado.zone_id]
    );
    const comedorRes = await pool.query(
      `SELECT id, nombre FROM base.estacionamientos WHERE nombre = 'Comedor' LIMIT 1`
    );

    if (nextZoneRes.rows.length > 0 && boxRes.rows.length > 0 && comedorRes.rows.length > 0) {
      const nextZ = nextZoneRes.rows[0];
      const myBoxId = boxRes.rows[0].id;
      const comedor = comedorRes.rows[0];

      await hotRamBaseService.crearHold({
        circuitoId: createdCircuitoId,
        tractorId: tractor.tractor_id,
        semiId: alta.semi_id ?? null,
        zoneId: nextZ.zone_id,
        encargadoId: nextZ.enc_id,
      });

      await hotRamBaseService.actualizarProceso(zoneRow.id, {
        action: 'INICIAR',
        boxId: myBoxId,
        estado: 'adentro',
        actorUsuarioId: encargado.id,
        origen: 'taller',
      });

      const snapWorking = await hotRamBaseService.getBoardSnapshot();
      const workingCard = snapWorking.activos.find((a) => a.proceso_id === zoneRow.id);
      assert.ok(workingCard, 'Debe existir card activa trabajando en box');
      assert.equal(workingCard.siguiente_destino?.zone_id, nextZ.zone_id);
      assert.equal(workingCard.siguiente_destino?.encargado_nombre, nextZ.nombre_usuario);

      const litePayload = hotRamBaseService.buildLiteTallerBoardPayload(
        snapWorking,
        encargado.zone_id,
        false
      );
      assert.ok(
        Array.isArray(litePayload.estacionamientos) && litePayload.estacionamientos.length >= 4,
        'Lite payload de /qr debe incluir catálogo de estacionamientos en C1'
      );

      // 7. Acción "Lo saco": cierra fila del box (salida_at != null) y abre nueva fila con estacionamiento_id = Comedor
      const loSacoRes = await hotRamBaseService.actualizarProceso(zoneRow.id, {
        action: 'FINALIZAR',
        estacionamientoId: comedor.id,
        completarMiTarea: true,
        actorUsuarioId: encargado.id,
        origen: 'taller',
      });
      assert.equal(loSacoRes.estacionamiento?.estacionamiento_id, comedor.id);
      assert.equal(loSacoRes.estacionamiento?.estacionamiento_nombre, 'Comedor');

      const ubiAfterLoSaco = await pool.query(
        `SELECT id, zone_id, box_id, estacionamiento_id, llegada_zona_at, salida_at
         FROM base.ubicacion
         WHERE circuito_id = $1
         ORDER BY llegada_zona_at ASC`,
        [createdCircuitoId]
      );
      assert.equal(ubiAfterLoSaco.rows.length, 3, 'Deben existir 3 filas cronológicas en base.ubicacion');
      const closedBoxRow = ubiAfterLoSaco.rows.find((r) => r.id === zoneRow.id);
      const openComedorRow = ubiAfterLoSaco.rows.find((r) => r.estacionamiento_id === comedor.id && !r.salida_at);
      assert.ok(closedBoxRow && closedBoxRow.salida_at, 'La fila del box debe quedar cerrada con salida_at');
      assert.ok(openComedorRow && openComedorRow.zone_id === null, 'Debe abrirse nueva fila de estacionamiento activa');

      const snapAfterLoSaco = await hotRamBaseService.getBoardSnapshot();
      const parkedActivo = snapAfterLoSaco.activos.find((a) => a.proceso_id === zoneRow.id);
      assert.ok(parkedActivo, 'Debe existir card terminada con estacionamiento activo en snapshot.activos');
      assert.equal(parkedActivo.estacionamiento_nombre, 'Comedor');
      assert.equal(parkedActivo.ubicacion_actual_estado, 'ESTACIONADO');
      assert.equal(parkedActivo.estacionado_por_nombre, encargado.nombre_usuario);

      const parkedNextHold = snapAfterLoSaco.holds.find(
        (h) => h.circuito_id === createdCircuitoId && h.zone_id === nextZ.zone_id
      );
      assert.ok(parkedNextHold, 'Debe existir hold pendiente para la siguiente zona');
      assert.equal(parkedNextHold.ubicacion_actual_estado, 'ESTACIONADO');
      assert.equal(parkedNextHold.estacionamiento_nombre, 'Comedor');
      assert.equal(parkedNextHold.estacionado_por_nombre, encargado.nombre_usuario);
      assert.equal(parkedNextHold.liberado_circuito, true);

      // 8. Confirmar entrega hacia siguiente zona no debe chocar con la fila abierta de estacionamiento (0 falsos 409)
      const entregaRes = await hotRamBaseService.confirmarEntregaProceso(zoneRow.id, {
        destinoZoneId: nextZ.zone_id,
        actorUsuarioId: encargado.id,
        origen: 'taller',
      });
      assert.equal(entregaRes.destino_zone_id, nextZ.zone_id);
    }
  } finally {
    if (createdCircuitoId) {
      await pool.query('DELETE FROM base.procesos_notas WHERE circuito_id = $1', [createdCircuitoId]).catch(() => {});
      await pool.query('DELETE FROM base.circuitos_intervenciones WHERE circuito_id = $1', [createdCircuitoId]).catch(() => {});
      await pool.query('DELETE FROM base.ubicacion WHERE circuito_id = $1', [createdCircuitoId]).catch(() => {});
      await pool.query('DELETE FROM base.circuitos WHERE id = $1', [createdCircuitoId]).catch(() => {});
      hotRamBaseService.invalidate();
      await hotRamBaseService.hydrateBoard().catch(() => {});
    }
  }
});

test.after(async () => {
  await pool.end().catch(() => {});
});
