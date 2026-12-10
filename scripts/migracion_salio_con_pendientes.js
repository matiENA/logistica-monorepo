'use strict';
const path = require('node:path');
require('dotenv').config({
  path: path.resolve(__dirname, '../services/master-service/node_backend/.env'),
});

const { pool } = require('../services/master-service/node_backend/utils/db');

async function main() {
  if (!pool) {
    throw new Error('Pool de PostgreSQL no inicializado. Verificá DATABASE_URL en node_backend/.env');
  }
  const client = await pool.connect();
  try {
    console.log('Iniciando migración idempotente: salio_con_pendientes en base.procesos / procesos_cold...');
    await client.query('BEGIN');

    // 1. Columna booleana en base.procesos y base.procesos_cold (1 byte/fila, metadata-only)
    await client.query(`
      ALTER TABLE base.procesos
        ADD COLUMN IF NOT EXISTS salio_con_pendientes boolean NOT NULL DEFAULT false;

      ALTER TABLE base.procesos_cold
        ADD COLUMN IF NOT EXISTS salio_con_pendientes boolean NOT NULL DEFAULT false;
    `);

    // 2. Actualizar RPCs de archivo a Cold para preservar salio_con_pendientes
    await client.query(`
      CREATE OR REPLACE FUNCTION base.fn_cerrar_circuito_directo_cold(
        p_circuito_id uuid,
        p_coord_id uuid DEFAULT NULL,
        p_motivo text DEFAULT 'NUEVO_ENGANCHE'
      )
      RETURNS TABLE (
        circuito_id uuid,
        egreso_at timestamptz,
        archived_at timestamptz,
        archived_rows integer
      )
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = base, public
      AS $$
      DECLARE
        v_circ base.circuitos%ROWTYPE;
        v_motivo text;
        v_egreso timestamptz;
        v_arch timestamptz;
        v_rows integer := 0;
      BEGIN
        v_motivo := upper(COALESCE(NULLIF(trim(p_motivo), ''), 'NUEVO_ENGANCHE'));
        IF v_motivo NOT IN ('NUEVO_ENGANCHE', 'EGRESO') THEN
          RAISE EXCEPTION 'Motivo inválido (%). Debe ser NUEVO_ENGANCHE o EGRESO.', p_motivo;
        END IF;

        SELECT * INTO v_circ
        FROM base.circuitos
        WHERE id = p_circuito_id
        FOR UPDATE;

        IF v_circ.id IS NULL THEN
          RAISE EXCEPTION 'NOT_FOUND: Circuito (%) no encontrado en base.circuitos.', p_circuito_id;
        END IF;
        IF v_circ.egreso_at IS NOT NULL THEN
          RAISE EXCEPTION 'CONFLICT: El circuito (%) ya fue cerrado.', p_circuito_id;
        END IF;

        v_egreso := GREATEST(now(), v_circ.ingreso_at);
        v_arch := now();

        UPDATE base.circuitos
        SET egreso_at = v_egreso,
            baja_coord_id = COALESCE(p_coord_id, baja_coord_id),
            cierre_motivo = v_motivo,
            archived_at = v_arch,
            updated_at = v_arch
        WHERE id = v_circ.id;

        WITH moved AS (
          DELETE FROM base.procesos p
          WHERE p.circuito_id = v_circ.id
          RETURNING p.*
        ),
        inserted AS (
          INSERT INTO base.procesos_cold (
            id, circuito_id, alcance, zone_id, orden, pendiente_at, llegada_zona_at,
            box_id, estado, ingreso_box_at, usuarios_ids,
            encargado_id, encargado_at, encargado_confirmado_at, salida_at,
            salio_con_pendientes,
            entregado_at, entregado_por_id, entregado_destino_zone_id,
            anulado_at, anulado_origen, anulado_por_id, archived_at
          )
          SELECT
            m.id, m.circuito_id, COALESCE(m.alcance, 'CONJUNTO'), m.zone_id, m.orden, m.pendiente_at, m.llegada_zona_at,
            m.box_id, m.estado, m.ingreso_box_at, COALESCE(m.usuarios_ids, '{}'::uuid[]),
            m.encargado_id, m.encargado_at, m.encargado_confirmado_at, m.salida_at,
            COALESCE(m.salio_con_pendientes, false),
            m.entregado_at, m.entregado_por_id, m.entregado_destino_zone_id,
            m.anulado_at, m.anulado_origen, m.anulado_por_id, v_arch
          FROM moved m
          ON CONFLICT (id) DO UPDATE SET
            circuito_id = EXCLUDED.circuito_id,
            alcance = EXCLUDED.alcance,
            zone_id = EXCLUDED.zone_id,
            orden = EXCLUDED.orden,
            pendiente_at = EXCLUDED.pendiente_at,
            llegada_zona_at = EXCLUDED.llegada_zona_at,
            box_id = EXCLUDED.box_id,
            estado = EXCLUDED.estado,
            ingreso_box_at = EXCLUDED.ingreso_box_at,
            usuarios_ids = EXCLUDED.usuarios_ids,
            encargado_id = EXCLUDED.encargado_id,
            encargado_at = EXCLUDED.encargado_at,
            encargado_confirmado_at = EXCLUDED.encargado_confirmado_at,
            salida_at = EXCLUDED.salida_at,
            salio_con_pendientes = EXCLUDED.salio_con_pendientes,
            entregado_at = EXCLUDED.entregado_at,
            entregado_por_id = EXCLUDED.entregado_por_id,
            entregado_destino_zone_id = EXCLUDED.entregado_destino_zone_id,
            anulado_at = EXCLUDED.anulado_at,
            anulado_origen = EXCLUDED.anulado_origen,
            anulado_por_id = EXCLUDED.anulado_por_id,
            archived_at = v_arch
          RETURNING id
        )
        SELECT COUNT(*)::integer INTO v_rows FROM inserted;

        RETURN QUERY SELECT v_circ.id, v_egreso, v_arch, COALESCE(v_rows, 0);
      END;
      $$;

      CREATE OR REPLACE FUNCTION base.fn_archivar_circuitos_semanal(
        p_retencion interval DEFAULT '7 days'::interval
      )
      RETURNS TABLE (
        archived_rows integer,
        archived_circuits integer
      )
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = base, public
      AS $$
      DECLARE
        v_rows integer := 0;
        v_circuits integer := 0;
      BEGIN
        IF NOT pg_try_advisory_xact_lock(hashtext('base.fn_archivar_circuitos_semanal')) THEN
          RETURN QUERY SELECT 0, 0;
          RETURN;
        END IF;

        WITH eligible_circuits AS (
          SELECT c.id
          FROM base.circuitos c
          WHERE c.archived_at IS NULL
            AND c.egreso_at IS NOT NULL
            AND c.egreso_at <= (now() - p_retencion)
        ),
        moved AS (
          DELETE FROM base.procesos p
          WHERE p.circuito_id IN (SELECT id FROM eligible_circuits)
             OR (p.anulado_at IS NOT NULL AND p.anulado_at <= (now() - p_retencion))
          RETURNING p.*
        ),
        inserted AS (
          INSERT INTO base.procesos_cold (
            id, circuito_id, alcance, zone_id, orden, pendiente_at, llegada_zona_at,
            box_id, estado, ingreso_box_at, usuarios_ids,
            encargado_id, encargado_at, encargado_confirmado_at, salida_at,
            salio_con_pendientes,
            entregado_at, entregado_por_id, entregado_destino_zone_id,
            anulado_at, anulado_origen, anulado_por_id, archived_at
          )
          SELECT
            m.id, m.circuito_id, COALESCE(m.alcance, 'CONJUNTO'), m.zone_id, m.orden, m.pendiente_at, m.llegada_zona_at,
            m.box_id, m.estado, m.ingreso_box_at, COALESCE(m.usuarios_ids, '{}'::uuid[]),
            m.encargado_id, m.encargado_at, m.encargado_confirmado_at, m.salida_at,
            COALESCE(m.salio_con_pendientes, false),
            m.entregado_at, m.entregado_por_id, m.entregado_destino_zone_id,
            m.anulado_at, m.anulado_origen, m.anulado_por_id, now()
          FROM moved m
          ON CONFLICT (id) DO UPDATE SET
            circuito_id = EXCLUDED.circuito_id,
            alcance = EXCLUDED.alcance,
            zone_id = EXCLUDED.zone_id,
            orden = EXCLUDED.orden,
            pendiente_at = EXCLUDED.pendiente_at,
            llegada_zona_at = EXCLUDED.llegada_zona_at,
            box_id = EXCLUDED.box_id,
            estado = EXCLUDED.estado,
            ingreso_box_at = EXCLUDED.ingreso_box_at,
            usuarios_ids = EXCLUDED.usuarios_ids,
            encargado_id = EXCLUDED.encargado_id,
            encargado_at = EXCLUDED.encargado_at,
            encargado_confirmado_at = EXCLUDED.encargado_confirmado_at,
            salida_at = EXCLUDED.salida_at,
            salio_con_pendientes = EXCLUDED.salio_con_pendientes,
            entregado_at = EXCLUDED.entregado_at,
            entregado_por_id = EXCLUDED.entregado_por_id,
            entregado_destino_zone_id = EXCLUDED.entregado_destino_zone_id,
            anulado_at = EXCLUDED.anulado_at,
            anulado_origen = EXCLUDED.anulado_origen,
            anulado_por_id = EXCLUDED.anulado_por_id,
            archived_at = now()
          RETURNING id
        ),
        marked_circuits AS (
          UPDATE base.circuitos c
          SET archived_at = now(),
              updated_at = now()
          FROM eligible_circuits ec
          WHERE c.id = ec.id
          RETURNING c.id
        )
        SELECT
          (SELECT COUNT(*)::integer FROM inserted),
          (SELECT COUNT(*)::integer FROM marked_circuits)
        INTO v_rows, v_circuits;

        RETURN QUERY SELECT COALESCE(v_rows, 0), COALESCE(v_circuits, 0);
      END;
      $$;
    `);

    // 3. Recrear vistas limpias base.v_circuito_timeline y public.v_circuito_timeline (0 UUIDs)
    await client.query(`
      DROP VIEW IF EXISTS public.v_circuito_timeline CASCADE;
      DROP VIEW IF EXISTS base.v_circuito_timeline CASCADE;

      CREATE VIEW base.v_circuito_timeline AS
      WITH all_steps AS (
        SELECT
          p.id AS row_uuid,
          p.circuito_id,
          p.alcance,
          p.zone_id,
          p.box_id,
          p.orden,
          p.estado,
          p.pendiente_at,
          p.llegada_zona_at,
          p.ingreso_box_at,
          p.salida_at,
          COALESCE(p.salio_con_pendientes, false) AS salio_con_pendientes,
          p.entregado_at,
          p.entregado_por_id,
          p.entregado_destino_zone_id,
          p.usuarios_ids,
          p.encargado_id,
          p.encargado_confirmado_at,
          p.anulado_at,
          p.anulado_origen,
          'HOT'::text AS origen
        FROM base.procesos p
        UNION ALL
        SELECT
          pc.id AS row_uuid,
          pc.circuito_id,
          pc.alcance,
          pc.zone_id,
          pc.box_id,
          pc.orden,
          pc.estado,
          pc.pendiente_at,
          pc.llegada_zona_at,
          pc.ingreso_box_at,
          pc.salida_at,
          COALESCE(pc.salio_con_pendientes, false) AS salio_con_pendientes,
          pc.entregado_at,
          pc.entregado_por_id,
          pc.entregado_destino_zone_id,
          pc.usuarios_ids,
          pc.encargado_id,
          pc.encargado_confirmado_at,
          pc.anulado_at,
          pc.anulado_origen,
          'COLD'::text AS origen
        FROM base.procesos_cold pc
      ),
      ordered_active AS (
        SELECT
          s.*,
          z.zone_name AS zona_nombre,
          COALESCE(b.box_name, '') AS box_nombre,
          COALESCE(z_dest.zone_name, '') AS destino_explicito_zona,
          COALESCE(ut_ent.nombre_usuario, '') AS entregado_por_nombre,
          COALESCE(ut_enc.nombre_usuario, '') AS encargado_nombre,
          ROW_NUMBER() OVER (
            PARTITION BY s.circuito_id, s.alcance
            ORDER BY
              CASE
                WHEN s.salida_at IS NOT NULL THEN 0
                WHEN s.llegada_zona_at IS NOT NULL OR s.ingreso_box_at IS NOT NULL THEN 1
                ELSE 2
              END ASC,
              CASE
                WHEN s.llegada_zona_at IS NULL AND s.ingreso_box_at IS NULL AND s.salida_at IS NULL
                  THEN COALESCE(s.orden, 32767)
                ELSE 0
              END ASC,
              COALESCE(s.salida_at, s.ingreso_box_at, s.llegada_zona_at, s.pendiente_at) ASC,
              s.pendiente_at ASC,
              s.row_uuid ASC
          )::integer AS paso_nro
        FROM all_steps s
        LEFT JOIN base.zones z ON z.id = s.zone_id
        LEFT JOIN base.boxes b ON b.id = s.box_id
        LEFT JOIN base.zones z_dest ON z_dest.id = s.entregado_destino_zone_id
        LEFT JOIN base.usuarios_taller ut_ent ON ut_ent.id = s.entregado_por_id
        LEFT JOIN base.usuarios_taller ut_enc ON ut_enc.id = s.encargado_id
        WHERE s.anulado_at IS NULL
      ),
      with_neighbors AS (
        SELECT
          oa.*,
          LEAD(oa.zone_id) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS next_zone_id,
          LEAD(oa.zona_nombre) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS next_zona_nombre,
          LEAD(oa.llegada_zona_at) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS next_llegada_zona_at,
          LEAD(oa.ingreso_box_at) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS next_ingreso_box_at,
          LAG(oa.zona_nombre) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS prev_zona_nombre,
          LAG(oa.entregado_at) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS prev_entregado_at,
          LAG(oa.entregado_por_nombre) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS prev_entregado_por_nombre,
          LAG(oa.entregado_destino_zone_id) OVER (PARTITION BY oa.circuito_id, oa.alcance ORDER BY oa.paso_nro) AS prev_entregado_destino_zone_id
        FROM ordered_active oa
      ),
      combined_steps AS (
        SELECT
          wn.row_uuid,
          wn.circuito_id,
          wn.alcance,
          wn.paso_nro,
          COALESCE(wn.zona_nombre, '') AS zona,
          wn.box_nombre AS box,
          COALESCE(wn.estado, '') AS estado_box,
          wn.pendiente_at,
          wn.llegada_zona_at,
          wn.ingreso_box_at,
          wn.salida_at,
          wn.salio_con_pendientes,
          wn.entregado_at,
          wn.entregado_por_nombre AS entregado_por,
          NULLIF(
            COALESCE(
              CASE WHEN wn.next_llegada_zona_at IS NOT NULL THEN wn.next_zona_nombre ELSE NULL END,
              NULLIF(wn.destino_explicito_zona, ''),
              CASE WHEN wn.next_zone_id IS DISTINCT FROM wn.zone_id THEN wn.next_zona_nombre ELSE NULL END,
              ''
            ),
            ''
          ) AS siguiente_zona,
          wn.next_llegada_zona_at AS siguiente_llegada_at,
          wn.next_ingreso_box_at,
          wn.prev_zona_nombre,
          wn.prev_entregado_at,
          wn.prev_entregado_por_nombre,
          wn.prev_entregado_destino_zone_id,
          wn.zone_id,
          wn.encargado_nombre AS encargado,
          wn.encargado_confirmado_at,
          wn.usuarios_ids,
          wn.anulado_at,
          wn.anulado_origen,
          wn.origen
        FROM with_neighbors wn
        UNION ALL
        SELECT
          s.row_uuid,
          s.circuito_id,
          s.alcance,
          NULL::integer AS paso_nro,
          COALESCE(z.zone_name, '') AS zona,
          COALESCE(b.box_name, '') AS box,
          COALESCE(s.estado, '') AS estado_box,
          s.pendiente_at,
          s.llegada_zona_at,
          s.ingreso_box_at,
          s.salida_at,
          s.salio_con_pendientes,
          s.entregado_at,
          COALESCE(ut_ent.nombre_usuario, '') AS entregado_por,
          NULLIF(COALESCE(z_dest.zone_name, ''), '') AS siguiente_zona,
          NULL::timestamptz AS siguiente_llegada_at,
          NULL::timestamptz AS next_ingreso_box_at,
          NULL::text AS prev_zona_nombre,
          NULL::timestamptz AS prev_entregado_at,
          NULL::text AS prev_entregado_por_nombre,
          NULL::uuid AS prev_entregado_destino_zone_id,
          s.zone_id,
          COALESCE(ut_enc.nombre_usuario, '') AS encargado,
          s.encargado_confirmado_at,
          s.usuarios_ids,
          s.anulado_at,
          s.anulado_origen,
          s.origen
        FROM all_steps s
        LEFT JOIN base.zones z ON z.id = s.zone_id
        LEFT JOIN base.boxes b ON b.id = s.box_id
        LEFT JOIN base.zones z_dest ON z_dest.id = s.entregado_destino_zone_id
        LEFT JOIN base.usuarios_taller ut_ent ON ut_ent.id = s.entregado_por_id
        LEFT JOIN base.usuarios_taller ut_enc ON ut_enc.id = s.encargado_id
        WHERE s.anulado_at IS NOT NULL
      )
      SELECT
        c.ingreso_at AS circuito_ingreso_at,
        CASE
          WHEN c.egreso_at IS NOT NULL THEN
            CASE
              WHEN c.cierre_motivo = 'NUEVO_ENGANCHE' THEN 'CERRADO_NUEVO_ENGANCHE'
              ELSE 'CERRADO'
            END
          WHEN c.desenganchado THEN 'DESENGANCHADO'
          ELSE 'ABIERTO'
        END AS estado_circuito,
        c.desenganchado,
        c.desunion_at,
        c.reenganche_at,
        COALESCE(c.cierre_motivo, '') AS cierre_motivo,
        COALESCE(u_match.n_ute, '') AS n_ute,
        COALESCE(t.dominio, '') AS tractor,
        COALESCE(c.tractor_n, '') AS tractor_n,
        COALESCE(sm.dominio, '') AS semi,
        COALESCE(c.semi_n, '') AS semi_n,
        cs.alcance,
        cs.paso_nro,
        cs.zona,
        cs.box,
        cs.estado_box,
        CASE
          WHEN cs.anulado_at IS NOT NULL THEN 'ANULADO'
          WHEN cs.salida_at IS NOT NULL AND cs.salio_con_pendientes THEN 'SALIDA_CON_PENDIENTES'
          WHEN cs.salida_at IS NOT NULL THEN
            CASE
              WHEN cs.siguiente_llegada_at IS NOT NULL OR cs.next_ingreso_box_at IS NOT NULL THEN 'COMPLETADO_TRANSFERIDO'
              WHEN cs.entregado_at IS NOT NULL THEN 'ENTREGADO_EN_TRANSITO'
              WHEN cs.siguiente_zona IS NOT NULL THEN 'TERMINADO_PEND_ENTREGA'
              WHEN c.egreso_at IS NOT NULL THEN 'CERRADO_EGRESO'
              ELSE 'TERMINADO_FINAL'
            END
          WHEN cs.ingreso_box_at IS NOT NULL THEN 'TRABAJANDO'
          WHEN cs.llegada_zona_at IS NOT NULL THEN 'RESERVADO'
          WHEN cs.prev_entregado_at IS NOT NULL
               AND (cs.prev_entregado_destino_zone_id IS NULL OR cs.prev_entregado_destino_zone_id = cs.zone_id)
            THEN 'PREASIGNADO_EN_TRANSITO'
          ELSE 'PREASIGNADO'
        END AS estado_paso,
        CASE
          WHEN cs.anulado_at IS NOT NULL THEN 'Anulado'
          WHEN cs.salida_at IS NOT NULL AND cs.salio_con_pendientes
            THEN cs.zona || ' (Salió con tareas pendientes)'
          WHEN cs.salida_at IS NOT NULL THEN
            CASE
              WHEN cs.siguiente_llegada_at IS NOT NULL OR cs.next_ingreso_box_at IS NOT NULL
                THEN 'Transferido a ' || COALESCE(cs.siguiente_zona, 'siguiente zona')
              WHEN cs.entregado_at IS NOT NULL
                THEN COALESCE(cs.siguiente_zona, 'Destino') || ' (Pendiente recibir · Entregó ' || COALESCE(NULLIF(cs.entregado_por, ''), cs.zona) || ')'
              WHEN cs.siguiente_zona IS NOT NULL
                THEN cs.zona || ' (Pendiente entregar a ' || cs.siguiente_zona || ')'
              WHEN c.egreso_at IS NOT NULL
                THEN 'Egreso de planta'
              ELSE cs.zona || ' (Terminado · Listo p/ egreso)'
            END
          WHEN cs.ingreso_box_at IS NOT NULL
            THEN cs.zona || COALESCE(' · ' || NULLIF(cs.box, ''), '') || COALESCE(' (' || NULLIF(cs.encargado, '') || ')', '')
          WHEN cs.llegada_zona_at IS NOT NULL
            THEN cs.zona || ' (Esperando box)'
          WHEN cs.prev_entregado_at IS NOT NULL
               AND (cs.prev_entregado_destino_zone_id IS NULL OR cs.prev_entregado_destino_zone_id = cs.zone_id)
            THEN cs.zona || ' (En camino desde ' || COALESCE(cs.prev_zona_nombre, 'zona previa') || ')'
          ELSE 'Coordinación / Pendiente en ' || cs.zona
        END AS responsable_actual,
        cs.pendiente_at,
        cs.llegada_zona_at,
        cs.ingreso_box_at,
        cs.salida_at,
        cs.salio_con_pendientes,
        cs.entregado_at,
        cs.entregado_por,
        cs.siguiente_zona,
        cs.siguiente_llegada_at,
        CASE
          WHEN cs.llegada_zona_at IS NOT NULL AND cs.ingreso_box_at IS NOT NULL
            THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (cs.ingreso_box_at - cs.llegada_zona_at)) / 60.0))::integer
          ELSE NULL
        END AS espera_box_min,
        CASE
          WHEN cs.ingreso_box_at IS NOT NULL AND cs.salida_at IS NOT NULL
            THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (cs.salida_at - cs.ingreso_box_at)) / 60.0))::integer
          ELSE NULL
        END AS trabajo_min,
        CASE
          WHEN cs.salida_at IS NOT NULL AND cs.entregado_at IS NOT NULL
            THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (cs.entregado_at - cs.salida_at)) / 60.0))::integer
          ELSE NULL
        END AS espera_entrega_min,
        CASE
          WHEN cs.salida_at IS NOT NULL AND cs.siguiente_llegada_at IS NOT NULL
            THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (cs.siguiente_llegada_at - COALESCE(cs.entregado_at, cs.salida_at))) / 60.0))::integer
          ELSE NULL
        END AS transito_min,
        CASE
          WHEN cs.llegada_zona_at IS NOT NULL AND cs.salida_at IS NOT NULL
            THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (cs.salida_at - cs.llegada_zona_at)) / 60.0))::integer
          ELSE NULL
        END AS duracion_total_paso_min,
        cs.encargado,
        cs.encargado_confirmado_at,
        cs.anulado_at,
        COALESCE(cs.anulado_origen, '') AS anulado_origen,
        COALESCE(
          (
            SELECT string_agg(ut.nombre_usuario, ', ' ORDER BY u.ord)
            FROM unnest(cs.usuarios_ids) WITH ORDINALITY AS u(uid, ord)
            JOIN base.usuarios_taller ut ON ut.id = u.uid
          ),
          ''
        ) AS operarios,
        c.egreso_at,
        cs.origen
      FROM combined_steps cs
      JOIN base.circuitos c ON c.id = cs.circuito_id
      LEFT JOIN base.tractores t ON t.id = c.tractor_id
      LEFT JOIN base.semis sm ON sm.id = c.semi_id
      LEFT JOIN LATERAL (
        SELECT u.n_ute
        FROM base.unidades u
        WHERE (c.tractor_id IS NOT NULL AND c.semi_id IS NOT NULL AND u.tractor_id = c.tractor_id AND u.semi_id = c.semi_id)
           OR (c.tractor_id IS NOT NULL AND c.semi_id IS NULL AND u.tractor_id = c.tractor_id)
           OR (c.semi_id IS NOT NULL AND c.tractor_id IS NULL AND u.semi_id = c.semi_id)
        ORDER BY u.updated_at DESC
        LIMIT 1
      ) u_match ON true
      ORDER BY
        c.ingreso_at DESC,
        c.id ASC,
        cs.alcance ASC,
        cs.paso_nro ASC NULLS LAST,
        cs.pendiente_at ASC;

      CREATE VIEW public.v_circuito_timeline AS
      SELECT * FROM base.v_circuito_timeline;

      GRANT SELECT ON base.v_circuito_timeline TO authenticated, service_role;
      GRANT SELECT ON public.v_circuito_timeline TO authenticated, service_role;
      GRANT ALL ON ALL ROUTINES IN SCHEMA base TO anon, authenticated, service_role;
    `);

    await client.query("NOTIFY pgrst, 'reload schema';");
    await client.query('COMMIT');

    const cols = await client.query(`
      SELECT table_name, column_name, data_type, column_default
      FROM information_schema.columns
      WHERE table_schema = 'base'
        AND table_name IN ('procesos', 'procesos_cold')
        AND column_name = 'salio_con_pendientes'
      ORDER BY table_name;
    `);
    const viewViolations = await client.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'base' AND table_name = 'v_circuito_timeline'
        AND (column_name = 'id' OR column_name LIKE '%_id' OR column_name LIKE '%uuid%');
    `);

    console.log('✅ Migración completada exitosamente (COMMIT).');
    console.log('Columnas:', cols.rows);
    console.log('Violaciones clean-views en base.v_circuito_timeline:', viewViolations.rows.length);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error en migración (ROLLBACK):', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
