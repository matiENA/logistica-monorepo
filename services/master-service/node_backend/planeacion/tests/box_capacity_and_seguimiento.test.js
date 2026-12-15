const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { pool } = require('../db/index.js');
const { MAX_ACTIVE_PER_BOX_ESTADO } = require('../config/boxCapacityConfig.js');
const { createPlaneacionRouter } = require('../routes/planeacionRoutes.js');
const { signSessionToken } = require('../services/sessionTokenService.js');
const { hotRamBaseService } = require('../services/hotRamBaseService.js');

const hasDb = Boolean(pool && process.env.DATABASE_URL);

test('boxCapacityConfig mantiene MAX_ACTIVE_PER_BOX_ESTADO = 2 (4 por box: 2 adentro + 2 afuera)', () => {
  assert.equal(MAX_ACTIVE_PER_BOX_ESTADO, 2);
});

test('Trigger DB fn_trg_ubicacion_enforce_box_capacity bloquea 3ra unidad en mismo (box_id, estado)', { skip: !hasDb }, async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Elegir un box con permite_adentro = true y permite_afuera = true
    const boxRes = await client.query(
      `SELECT id, zone_id, box_name
       FROM base.boxes
       WHERE permite_adentro = true AND permite_afuera = true
       LIMIT 1`
    );
    assert.ok(boxRes.rows.length > 0, 'Debe existir al menos un box habilitado');
    const box = boxRes.rows[0];

    // Limpiar estadías activas en ese box dentro de esta transacción (rollback al final)
    await client.query(
      `UPDATE base.ubicacion
       SET salida_at = now()
       WHERE box_id = $1 AND salida_at IS NULL AND anulado_at IS NULL`,
      [box.id]
    );

    // Crear 3 tractores sintéticos o usar 3 tractores sin circuito abierto
    const freeTractorsRes = await client.query(
      `SELECT t.id
       FROM base.tractores t
       WHERE NOT EXISTS (
         SELECT 1 FROM base.circuitos c
         WHERE c.tractor_id = t.id AND c.egreso_at IS NULL AND c.desunion_at IS NULL
       )
       LIMIT 3`
    );
    assert.ok(freeTractorsRes.rows.length >= 3, 'Se requieren al menos 3 tractores libres para la prueba');

    const circIds = [];
    for (let i = 0; i < 3; i++) {
      const cRes = await client.query(
        `INSERT INTO base.circuitos (tractor_id) VALUES ($1) RETURNING id`,
        [freeTractorsRes.rows[i].id]
      );
      circIds.push(cRes.rows[0].id);
    }

    // 1ra y 2da unidad en ADENTRO deben pasar
    for (let i = 0; i < 2; i++) {
      await client.query(
        `INSERT INTO base.ubicacion (circuito_id, alcance, zone_id, box_id, estado, llegada_zona_at, ingreso_box_at)
         VALUES ($1, 'CONJUNTO', $2, $3, 'adentro', now(), now())`,
        [circIds[i], box.zone_id, box.id]
      );
    }

    // 3ra unidad en ADENTRO del mismo box debe fallar con CONFLICT (usando SAVEPOINT para continuar la tx)
    await client.query('SAVEPOINT sp_cap_check');
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO base.ubicacion (circuito_id, alcance, zone_id, box_id, estado, llegada_zona_at, ingreso_box_at)
           VALUES ($1, 'CONJUNTO', $2, $3, 'adentro', now(), now())`,
          [circIds[2], box.zone_id, box.id]
        ),
      /CONFLICT:.*Cupo completo/i
    );
    await client.query('ROLLBACK TO SAVEPOINT sp_cap_check');

    // La 3ra unidad en AFUERA del mismo box SÍ debe pasar (2 adentro + 2 afuera = 4)
    const afRes = await client.query(
      `INSERT INTO base.ubicacion (circuito_id, alcance, zone_id, box_id, estado, llegada_zona_at, ingreso_box_at)
       VALUES ($1, 'CONJUNTO', $2, $3, 'afuera', now(), now())
       RETURNING id`,
      [circIds[2], box.zone_id, box.id]
    );
    assert.ok(afRes.rows[0]?.id);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('Rutas ocultas GET /seguimiento/* exigen Coordinación (401 anónimo, 403 taller, 200 coord)', { skip: !hasDb }, async () => {
  const app = express();
  app.use(express.json());
  const fakeIo = { emit: () => {} };
  app.use('/api/planeacion', createPlaneacionRouter(fakeIo));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/api/planeacion`;

  try {
    // 1. Anónimo -> 401
    const rAnon = await fetch(`${baseUrl}/seguimiento/overview`);
    assert.equal(rAnon.status, 401);

    // 2. Usuario de Taller -> 403
    const tallerRes = await pool.query(`SELECT id, rol FROM base.usuarios_taller LIMIT 1`);
    if (tallerRes.rows.length > 0) {
      const tUser = tallerRes.rows[0];
      const tallerToken = signSessionToken(tUser.id, 'taller');
      const rTaller = await fetch(`${baseUrl}/seguimiento/overview`, {
        headers: { Authorization: `Bearer ${tallerToken}` },
      });
      assert.equal(rTaller.status, 403);
    }

    // 3. Coordinación -> 200 + payload limpio sin porcentajes
    const coordRes = await pool.query(`SELECT id FROM base.user_coordinacion LIMIT 1`);
    assert.ok(coordRes.rows.length > 0, 'Debe existir al menos un usuario en base.user_coordinacion');
    const coordToken = signSessionToken(coordRes.rows[0].id, 'coordinacion');

    const rCoord = await fetch(`${baseUrl}/seguimiento/overview?periodo=semana`, {
      headers: { Authorization: `Bearer ${coordToken}` },
    });
    assert.equal(rCoord.status, 200);
    const body = await rCoord.json();
    assert.equal(body.success, true);
    assert.ok(Array.isArray(body.circuitos_activos));
    assert.ok(Array.isArray(body.ranking));

    if (body.ranking.length > 0) {
      const sample = body.ranking[0];
      assert.equal(typeof sample.completadas, 'number');
      assert.equal(typeof sample.asignadas_activas, 'number');
      assert.equal(sample.porcentaje, undefined);

      // 4. Historial por user UUID -> 200
      const rHist = await fetch(
        `${baseUrl}/seguimiento/usuarios/${sample.user_id}/historial?periodo=mes`,
        { headers: { Authorization: `Bearer ${coordToken}` } }
      );
      assert.equal(rHist.status, 200);
      const histBody = await rHist.json();
      assert.equal(histBody.success, true);
      assert.equal(histBody.usuario.user_id, sample.user_id);
      assert.ok(Array.isArray(histBody.items));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test.after(async () => {
  if (hotRamBaseService?.crossSyncClient) {
    await hotRamBaseService.crossSyncClient.end().catch(() => {});
  }
  if (pool) {
    await pool.end().catch(() => {});
  }
});
