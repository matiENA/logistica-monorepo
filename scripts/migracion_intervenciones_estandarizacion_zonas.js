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
    console.log('Iniciando migración ACID idempotente: circuitos_intervenciones + estandarización de zonas...');
    await client.query('BEGIN');

    // 1. Crear tabla relacional base.circuitos_intervenciones (checkboxes desacoplados de ubicación física)
    await client.query(`
      CREATE TABLE IF NOT EXISTS base.circuitos_intervenciones (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        circuito_id  uuid NOT NULL REFERENCES base.circuitos(id) ON DELETE CASCADE,
        alcance      text NOT NULL DEFAULT 'CONJUNTO'
                      CONSTRAINT chk_circuitos_intervenciones_alcance
                      CHECK (alcance IN ('CONJUNTO', 'TRACTOR', 'SEMI')),
        zone_id      uuid NOT NULL REFERENCES base.zones(id) ON DELETE RESTRICT,
        encargado_id uuid NOT NULL REFERENCES base.usuarios_taller(id) ON DELETE RESTRICT,
        empezo_at    timestamptz NULL,
        termino_at   timestamptz NULL,
        anulado_at   timestamptz NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_intervenciones_cierre_excluyente
          CHECK (NOT (termino_at IS NOT NULL AND anulado_at IS NOT NULL))
      );

      CREATE UNIQUE INDEX IF NOT EXISTS uq_circuitos_intervenciones_activa
        ON base.circuitos_intervenciones (circuito_id, alcance, zone_id, encargado_id)
        WHERE anulado_at IS NULL;

      CREATE INDEX IF NOT EXISTS idx_circuitos_intervenciones_circuito_id
        ON base.circuitos_intervenciones (circuito_id, created_at ASC, id ASC);

      CREATE INDEX IF NOT EXISTS idx_circuitos_intervenciones_zone_id
        ON base.circuitos_intervenciones (zone_id);

      CREATE INDEX IF NOT EXISTS idx_circuitos_intervenciones_encargado_id
        ON base.circuitos_intervenciones (encargado_id);

      ALTER TABLE base.circuitos_intervenciones ENABLE ROW LEVEL SECURITY;

      DROP POLICY IF EXISTS pol_base_circuitos_intervenciones_select ON base.circuitos_intervenciones;
      CREATE POLICY pol_base_circuitos_intervenciones_select
        ON base.circuitos_intervenciones
        FOR SELECT
        TO authenticated, service_role
        USING (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid() AS uid))
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        );

      DROP POLICY IF EXISTS pol_base_circuitos_intervenciones_insert ON base.circuitos_intervenciones;
      CREATE POLICY pol_base_circuitos_intervenciones_insert
        ON base.circuitos_intervenciones
        FOR INSERT
        TO authenticated, service_role
        WITH CHECK (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid() AS uid))
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        );

      DROP POLICY IF EXISTS pol_base_circuitos_intervenciones_update ON base.circuitos_intervenciones;
      CREATE POLICY pol_base_circuitos_intervenciones_update
        ON base.circuitos_intervenciones
        FOR UPDATE
        TO authenticated, service_role
        USING (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid() AS uid))
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        )
        WITH CHECK (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid() AS uid))
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        );

      DROP POLICY IF EXISTS pol_base_circuitos_intervenciones_delete_coord_only ON base.circuitos_intervenciones;
      CREATE POLICY pol_base_circuitos_intervenciones_delete_coord_only
        ON base.circuitos_intervenciones
        FOR DELETE
        TO authenticated, service_role
        USING (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        );

      GRANT SELECT, INSERT, UPDATE, DELETE ON base.circuitos_intervenciones TO authenticated, service_role;

      DROP TRIGGER IF EXISTS trg_notify_circuitos_intervenciones_changed ON base.circuitos_intervenciones;
      CREATE TRIGGER trg_notify_circuitos_intervenciones_changed
        AFTER INSERT OR UPDATE OR DELETE ON base.circuitos_intervenciones
        FOR EACH ROW EXECUTE FUNCTION base.fn_notify_board_changed();
    `);

    // 2. Backfill idempotente desde base.procesos y base.procesos_cold (solo si aún existe salio_con_pendientes)
    const hasSalioColRes = await client.query(`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'base'
          AND table_name = 'procesos'
          AND column_name = 'salio_con_pendientes'
      ) AS exists_flag;
    `);
    const hasSalioCol = Boolean(hasSalioColRes.rows[0]?.exists_flag);

    const backfillSql = hasSalioCol
      ? `
        INSERT INTO base.circuitos_intervenciones (
          circuito_id, alcance, zone_id, encargado_id, empezo_at, termino_at, anulado_at, created_at, updated_at
        )
        SELECT DISTINCT ON (src.circuito_id, src.alcance, src.zone_id, src.encargado_id)
          src.circuito_id,
          COALESCE(src.alcance, 'CONJUNTO'),
          src.zone_id,
          src.encargado_id,
          NULL::timestamptz,
          CASE
            WHEN src.salida_at IS NOT NULL AND NOT COALESCE(src.salio_con_pendientes, false)
              THEN src.salida_at
            ELSE NULL
          END,
          NULL::timestamptz,
          COALESCE(src.encargado_at, src.pendiente_at, now()),
          now()
        FROM (
          SELECT p.circuito_id, p.alcance, p.zone_id, p.encargado_id, p.encargado_at, p.pendiente_at, p.salida_at, p.salio_con_pendientes
          FROM base.procesos p
          JOIN base.usuarios_taller ut ON ut.id = p.encargado_id
          WHERE p.encargado_id IS NOT NULL
            AND p.anulado_at IS NULL
            AND p.zone_id IS NOT NULL
          UNION ALL
          SELECT pc.circuito_id, pc.alcance, pc.zone_id, pc.encargado_id, pc.encargado_at, pc.pendiente_at, pc.salida_at, pc.salio_con_pendientes
          FROM base.procesos_cold pc
          JOIN base.usuarios_taller ut ON ut.id = pc.encargado_id
          WHERE pc.encargado_id IS NOT NULL
            AND pc.anulado_at IS NULL
            AND pc.zone_id IS NOT NULL
        ) src
        ORDER BY
          src.circuito_id,
          src.alcance,
          src.zone_id,
          src.encargado_id,
          (src.salida_at IS NOT NULL AND NOT COALESCE(src.salio_con_pendientes, false)) DESC,
          src.salida_at DESC NULLS LAST,
          src.pendiente_at ASC
        ON CONFLICT (circuito_id, alcance, zone_id, encargado_id) WHERE anulado_at IS NULL
        DO NOTHING;
      `
      : `
        INSERT INTO base.circuitos_intervenciones (
          circuito_id, alcance, zone_id, encargado_id, empezo_at, termino_at, anulado_at, created_at, updated_at
        )
        SELECT DISTINCT ON (src.circuito_id, src.alcance, src.zone_id, src.encargado_id)
          src.circuito_id,
          COALESCE(src.alcance, 'CONJUNTO'),
          src.zone_id,
          src.encargado_id,
          NULL::timestamptz,
          src.salida_at,
          NULL::timestamptz,
          COALESCE(src.encargado_at, src.pendiente_at, now()),
          now()
        FROM (
          SELECT p.circuito_id, p.alcance, p.zone_id, p.encargado_id, p.encargado_at, p.pendiente_at, p.salida_at
          FROM base.procesos p
          JOIN base.usuarios_taller ut ON ut.id = p.encargado_id
          WHERE p.encargado_id IS NOT NULL
            AND p.anulado_at IS NULL
            AND p.zone_id IS NOT NULL
          UNION ALL
          SELECT pc.circuito_id, pc.alcance, pc.zone_id, pc.encargado_id, pc.encargado_at, pc.pendiente_at, pc.salida_at
          FROM base.procesos_cold pc
          JOIN base.usuarios_taller ut ON ut.id = pc.encargado_id
          WHERE pc.encargado_id IS NOT NULL
            AND pc.anulado_at IS NULL
            AND pc.zone_id IS NOT NULL
        ) src
        ORDER BY
          src.circuito_id,
          src.alcance,
          src.zone_id,
          src.encargado_id,
          (src.salida_at IS NOT NULL) DESC,
          src.salida_at DESC NULLS LAST,
          src.pendiente_at ASC
        ON CONFLICT (circuito_id, alcance, zone_id, encargado_id) WHERE anulado_at IS NULL
        DO NOTHING;
      `;
    await client.query(backfillSql);

    // 3. Consolidar duplicados PREASIGNADO por (circuito_id, alcance, zone_id) antes de ajustar índice único
    await client.query(`
      WITH ranked_pending AS (
        SELECT
          id,
          ROW_NUMBER() OVER (
            PARTITION BY circuito_id, alcance, zone_id
            ORDER BY orden ASC NULLS LAST, pendiente_at ASC, id ASC
          ) AS rn
        FROM base.procesos
        WHERE llegada_zona_at IS NULL
          AND ingreso_box_at IS NULL
          AND salida_at IS NULL
          AND anulado_at IS NULL
      )
      DELETE FROM base.procesos p
      USING ranked_pending rp
      WHERE p.id = rp.id
        AND rp.rn > 1;
    `);

    // Limpiar encargado_id en procesos abiertos (asignado null en base.procesos)
    await client.query(`
      UPDATE base.procesos
      SET encargado_id = NULL,
          encargado_at = NULL,
          encargado_confirmado_at = NULL,
          updated_at = now()
      WHERE salida_at IS NULL
        AND anulado_at IS NULL
        AND (encargado_id IS NOT NULL OR encargado_at IS NOT NULL OR encargado_confirmado_at IS NOT NULL);
    `);

    // 4. Agregar vista_pendiente_taller y restaurar índice único estricto 1 PREASIGNADO por zona
    await client.query(`
      ALTER TABLE base.procesos
        ADD COLUMN IF NOT EXISTS vista_pendiente_taller boolean NOT NULL DEFAULT false;

      DROP INDEX IF EXISTS base.uq_procesos_pendiente;
      CREATE UNIQUE INDEX uq_procesos_pendiente
        ON base.procesos (circuito_id, alcance, zone_id)
        WHERE llegada_zona_at IS NULL
          AND ingreso_box_at IS NULL
          AND salida_at IS NULL
          AND anulado_at IS NULL;
    `);

    // 5. Eliminar vistas v_circuito_timeline (0 vistas SQL /db-render-arch)
    await client.query(`
      DROP VIEW IF EXISTS public.v_circuito_timeline CASCADE;
      DROP VIEW IF EXISTS base.v_circuito_timeline CASCADE;
    `);

    // 6. Actualizar funciones SQL (sin salio_con_pendientes; fn_desunir_circuito migra intervenciones abiertas)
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
            entregado_at, entregado_por_id, entregado_destino_zone_id,
            anulado_at, anulado_origen, anulado_por_id, archived_at
          )
          SELECT
            m.id, m.circuito_id, COALESCE(m.alcance, 'CONJUNTO'), m.zone_id, m.orden, m.pendiente_at, m.llegada_zona_at,
            m.box_id, m.estado, m.ingreso_box_at, COALESCE(m.usuarios_ids, '{}'::uuid[]),
            m.encargado_id, m.encargado_at, m.encargado_confirmado_at, m.salida_at,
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
            entregado_at, entregado_por_id, entregado_destino_zone_id,
            anulado_at, anulado_origen, anulado_por_id, archived_at
          )
          SELECT
            m.id, m.circuito_id, COALESCE(m.alcance, 'CONJUNTO'), m.zone_id, m.orden, m.pendiente_at, m.llegada_zona_at,
            m.box_id, m.estado, m.ingreso_box_at, COALESCE(m.usuarios_ids, '{}'::uuid[]),
            m.encargado_id, m.encargado_at, m.encargado_confirmado_at, m.salida_at,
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

      CREATE OR REPLACE FUNCTION base.fn_desunir_circuito(
        p_circuito_id uuid,
        p_mantener_en text DEFAULT 'TRACTOR',
        p_coord_id uuid DEFAULT NULL
      )
      RETURNS TABLE (
        circuito_tractor_id uuid,
        circuito_semi_id uuid,
        moved_steps integer
      )
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = base, public
      AS $$
      DECLARE
        v_parent base.circuitos%ROWTYPE;
        v_keep text;
        v_ct_id uuid;
        v_cs_id uuid;
        v_target_id uuid;
        v_moved integer := 0;
      BEGIN
        v_keep := upper(COALESCE(NULLIF(trim(p_mantener_en), ''), 'TRACTOR'));
        IF v_keep NOT IN ('TRACTOR', 'SEMI') THEN
          RAISE EXCEPTION 'p_mantener_en inválido (%). Debe ser TRACTOR o SEMI.', p_mantener_en;
        END IF;

        SELECT * INTO v_parent
        FROM base.circuitos
        WHERE id = p_circuito_id
        FOR UPDATE;

        IF v_parent.id IS NULL THEN
          RAISE EXCEPTION 'NOT_FOUND: Circuito (%) no encontrado en base.circuitos.', p_circuito_id;
        END IF;
        IF v_parent.desunion_at IS NOT NULL THEN
          RAISE EXCEPTION 'CONFLICT: El circuito (%) ya fue desunido.', p_circuito_id;
        END IF;
        IF v_parent.egreso_at IS NOT NULL THEN
          RAISE EXCEPTION 'CONFLICT: El circuito (%) ya tiene egreso/baja.', p_circuito_id;
        END IF;
        IF v_parent.tractor_id IS NULL OR v_parent.semi_id IS NULL THEN
          RAISE EXCEPTION 'CONFLICT: Solo se puede desunir un circuito con tractor y semi acoplados.';
        END IF;

        UPDATE base.circuitos
        SET desunion_at = GREATEST(now(), ingreso_at),
            updated_at = now()
        WHERE id = v_parent.id;

        INSERT INTO base.circuitos (
          parent_circuito_id, tractor_id, semi_id, tractor_n, semi_n,
          ingreso_at, alta_coord_id, updated_at
        ) VALUES (
          v_parent.id, v_parent.tractor_id, NULL, v_parent.tractor_n, NULL,
          v_parent.ingreso_at, COALESCE(p_coord_id, v_parent.alta_coord_id), now()
        )
        RETURNING id INTO v_ct_id;

        INSERT INTO base.circuitos (
          parent_circuito_id, tractor_id, semi_id, tractor_n, semi_n,
          ingreso_at, alta_coord_id, updated_at
        ) VALUES (
          v_parent.id, NULL, v_parent.semi_id, NULL, v_parent.semi_n,
          v_parent.ingreso_at, COALESCE(p_coord_id, v_parent.alta_coord_id), now()
        )
        RETURNING id INTO v_cs_id;

        v_target_id := CASE WHEN v_keep = 'SEMI' THEN v_cs_id ELSE v_ct_id END;

        UPDATE base.procesos
        SET circuito_id = v_target_id,
            updated_at = now()
        WHERE circuito_id = v_parent.id
          AND salida_at IS NULL
          AND anulado_at IS NULL;

        GET DIAGNOSTICS v_moved = ROW_COUNT;

        UPDATE base.circuitos_intervenciones
        SET circuito_id = v_target_id,
            updated_at = now()
        WHERE circuito_id = v_parent.id
          AND termino_at IS NULL
          AND anulado_at IS NULL;

        RETURN QUERY SELECT v_ct_id, v_cs_id, v_moved;
      END;
      $$;
    `);

    // 7. Eliminar columna salio_con_pendientes en base.procesos y base.procesos_cold
    await client.query(`
      ALTER TABLE base.procesos
        DROP COLUMN IF EXISTS salio_con_pendientes;
      ALTER TABLE base.procesos_cold
        DROP COLUMN IF EXISTS salio_con_pendientes;
      GRANT ALL ON ALL ROUTINES IN SCHEMA base TO anon, authenticated, service_role;
    `);

    await client.query("NOTIFY pgrst, 'reload schema';");
    await client.query('COMMIT');

    // Verificaciones post-migración
    const viewsCheck = await client.query(`
      SELECT table_schema, table_name
      FROM information_schema.views
      WHERE table_name = 'v_circuito_timeline'
        AND table_schema IN ('base', 'public');
    `);
    const salioCheck = await client.query(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'base'
        AND table_name IN ('procesos', 'procesos_cold')
        AND column_name = 'salio_con_pendientes';
    `);
    const intervCols = await client.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'base'
        AND table_name = 'circuitos_intervenciones'
      ORDER BY ordinal_position;
    `);
    const intervCount = await client.query(`SELECT COUNT(*)::int AS total FROM base.circuitos_intervenciones;`);
    const idxCheck = await client.query(`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'base'
        AND indexname IN ('uq_procesos_pendiente', 'uq_circuitos_intervenciones_activa');
    `);

    console.log('✅ Migración completada exitosamente (COMMIT).');
    console.log('Vistas v_circuito_timeline restantes:', viewsCheck.rows.length);
    console.log('Columnas salio_con_pendientes restantes:', salioCheck.rows.length);
    console.log('Filas en base.circuitos_intervenciones:', intervCount.rows[0]?.total);
    console.log('Columnas base.circuitos_intervenciones:', intervCols.rows.map((r) => `${r.column_name}:${r.data_type}(null=${r.is_nullable})`).join(', '));
    for (const idx of idxCheck.rows) {
      console.log('Índice:', idx.indexname, '->', idx.indexdef);
    }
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
