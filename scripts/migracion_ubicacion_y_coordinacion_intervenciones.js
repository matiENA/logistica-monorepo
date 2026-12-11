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
    console.log('Iniciando migración ACID: Coordinación -> circuitos_intervenciones + rename procesos -> ubicacion + DROP procesos_cold CASCADE...');
    await client.query('BEGIN');

    // 1. Evolucionar base.circuitos_intervenciones (asignado_at, encargado_id NULLABLE, orden smallint)
    const intervColsRes = await client.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'base'
        AND table_name = 'circuitos_intervenciones';
    `);
    const intervColSet = new Set(intervColsRes.rows.map((r) => String(r.column_name)));

    if (intervColSet.has('created_at') && !intervColSet.has('asignado_at')) {
      await client.query(`
        ALTER TABLE base.circuitos_intervenciones
          RENAME COLUMN created_at TO asignado_at;
      `);
    }

    await client.query(`
      ALTER TABLE base.circuitos_intervenciones
        ALTER COLUMN encargado_id DROP NOT NULL;

      ALTER TABLE base.circuitos_intervenciones
        ADD COLUMN IF NOT EXISTS orden smallint;

      DROP INDEX IF EXISTS base.uq_circuitos_intervenciones_activa;
      CREATE UNIQUE INDEX uq_circuitos_intervenciones_activa
        ON base.circuitos_intervenciones (
          circuito_id,
          alcance,
          zone_id,
          COALESCE(encargado_id, '00000000-0000-0000-0000-000000000000'::uuid)
        )
        WHERE termino_at IS NULL AND anulado_at IS NULL;

      DROP INDEX IF EXISTS base.idx_circuitos_intervenciones_circuito_id;
      CREATE INDEX idx_circuitos_intervenciones_circuito_id
        ON base.circuitos_intervenciones (circuito_id, orden ASC NULLS LAST, asignado_at ASC, id ASC);
    `);

    // 2. Rescate, migración de preasignaciones y renombrado base.procesos -> base.ubicacion
    const tablesExistRes = await client.query(`
      SELECT
        to_regclass('base.procesos') IS NOT NULL AS has_procesos,
        to_regclass('base.procesos_cold') IS NOT NULL AS has_procesos_cold,
        to_regclass('base.ubicacion') IS NOT NULL AS has_ubicacion;
    `);
    const { has_procesos: hasProcesos, has_procesos_cold: hasProcesosCold } = tablesExistRes.rows[0];

    if (hasProcesos) {
      if (hasProcesosCold) {
        await client.query(`
          INSERT INTO base.procesos (
            id, circuito_id, alcance, zone_id, orden, pendiente_at, llegada_zona_at,
            box_id, estado, ingreso_box_at, usuarios_ids,
            encargado_id, encargado_at, encargado_confirmado_at, salida_at,
            entregado_at, entregado_por_id, entregado_destino_zone_id,
            anulado_at, anulado_origen, anulado_por_id, updated_at
          )
          SELECT
            pc.id, pc.circuito_id, COALESCE(pc.alcance, 'CONJUNTO'), pc.zone_id, pc.orden,
            pc.pendiente_at, pc.llegada_zona_at, pc.box_id, pc.estado, pc.ingreso_box_at,
            COALESCE(pc.usuarios_ids, '{}'::uuid[]),
            pc.encargado_id, pc.encargado_at, pc.encargado_confirmado_at, pc.salida_at,
            pc.entregado_at, pc.entregado_por_id, pc.entregado_destino_zone_id,
            pc.anulado_at, pc.anulado_origen, pc.anulado_por_id, COALESCE(pc.archived_at, now())
          FROM base.procesos_cold pc
          WHERE pc.zone_id IS NOT NULL
            AND (pc.llegada_zona_at IS NOT NULL OR pc.ingreso_box_at IS NOT NULL OR pc.salida_at IS NOT NULL)
          ON CONFLICT (id) DO NOTHING;
        `);
      }

      // Sincronizar orden de preasignaciones abiertas hacia base.circuitos_intervenciones
      await client.query(`
        UPDATE base.circuitos_intervenciones ci
        SET orden = COALESCE(ci.orden, p.orden),
            updated_at = now()
        FROM base.procesos p
        WHERE ci.circuito_id = p.circuito_id
          AND COALESCE(ci.alcance, 'CONJUNTO') = COALESCE(p.alcance, 'CONJUNTO')
          AND ci.zone_id = p.zone_id
          AND ci.termino_at IS NULL
          AND ci.anulado_at IS NULL
          AND p.llegada_zona_at IS NULL
          AND p.ingreso_box_at IS NULL
          AND p.salida_at IS NULL
          AND p.anulado_at IS NULL
          AND ci.orden IS NULL
          AND p.orden IS NOT NULL;

        INSERT INTO base.circuitos_intervenciones (
          circuito_id, alcance, zone_id, encargado_id, orden, empezo_at, termino_at, anulado_at, asignado_at, updated_at
        )
        SELECT DISTINCT ON (p.circuito_id, COALESCE(p.alcance, 'CONJUNTO'), p.zone_id)
          p.circuito_id,
          COALESCE(p.alcance, 'CONJUNTO'),
          p.zone_id,
          NULL::uuid,
          p.orden,
          NULL::timestamptz,
          NULL::timestamptz,
          NULL::timestamptz,
          COALESCE(p.pendiente_at, now()),
          now()
        FROM base.procesos p
        WHERE p.llegada_zona_at IS NULL
          AND p.ingreso_box_at IS NULL
          AND p.salida_at IS NULL
          AND p.anulado_at IS NULL
          AND p.zone_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM base.circuitos_intervenciones ci
            WHERE ci.circuito_id = p.circuito_id
              AND ci.alcance = COALESCE(p.alcance, 'CONJUNTO')
              AND ci.zone_id = p.zone_id
              AND ci.termino_at IS NULL
              AND ci.anulado_at IS NULL
          )
        ORDER BY p.circuito_id, COALESCE(p.alcance, 'CONJUNTO'), p.zone_id, p.orden ASC NULLS LAST, p.pendiente_at ASC
        ON CONFLICT (
          circuito_id,
          alcance,
          zone_id,
          COALESCE(encargado_id, '00000000-0000-0000-0000-000000000000'::uuid)
        ) WHERE termino_at IS NULL AND anulado_at IS NULL
        DO NOTHING;
      `);

      // Eliminar filas sin presencia física (PREASIGNADO puro) y garantizar llegada_zona_at NOT NULL
      await client.query(`
        DELETE FROM base.procesos
        WHERE llegada_zona_at IS NULL
          AND ingreso_box_at IS NULL
          AND salida_at IS NULL;

        UPDATE base.procesos
        SET llegada_zona_at = COALESCE(llegada_zona_at, ingreso_box_at, salida_at, pendiente_at, now())
        WHERE llegada_zona_at IS NULL;

        ALTER TABLE base.procesos RENAME TO ubicacion;
      `);
    }

    // 3. Eliminar provisoriamente base.procesos_cold CASCADE y funciones asociadas
    await client.query(`
      DROP TABLE IF EXISTS base.procesos_cold CASCADE;
      DROP FUNCTION IF EXISTS base.fn_archivar_circuitos_semanal(interval) CASCADE;
      DROP FUNCTION IF EXISTS base.fn_archivar_procesos_cold(interval) CASCADE;
    `);

    // 4. Depurar columnas e índices obsoletos en base.ubicacion + actualizar triggers, RLS y RPCs
    await client.query(`
      DROP INDEX IF EXISTS base.uq_procesos_pendiente;
      DROP INDEX IF EXISTS base.uq_procesos_activo;
      DROP INDEX IF EXISTS base.idx_base_procesos_encargado_id;
      DROP INDEX IF EXISTS base.idx_procesos_circuito_id;

      ALTER TABLE base.ubicacion
        ALTER COLUMN llegada_zona_at SET NOT NULL,
        ALTER COLUMN llegada_zona_at SET DEFAULT now(),
        DROP COLUMN IF EXISTS orden,
        DROP COLUMN IF EXISTS pendiente_at,
        DROP COLUMN IF EXISTS encargado_id,
        DROP COLUMN IF EXISTS encargado_at,
        DROP COLUMN IF EXISTS encargado_confirmado_at;

      CREATE UNIQUE INDEX IF NOT EXISTS uq_ubicacion_activa
        ON base.ubicacion (circuito_id, alcance)
        WHERE salida_at IS NULL AND anulado_at IS NULL;

      CREATE INDEX IF NOT EXISTS idx_ubicacion_circuito_reciente
        ON base.ubicacion (circuito_id, llegada_zona_at DESC, id DESC);
    `);

    await client.query(`
      DROP TRIGGER IF EXISTS trg_base_procesos_validate_box_zone ON base.ubicacion;
      DROP TRIGGER IF EXISTS trg_notify_procesos_changed ON base.ubicacion;
      DROP TRIGGER IF EXISTS trg_base_ubicacion_validate_box_zone ON base.ubicacion;
      DROP TRIGGER IF EXISTS trg_notify_ubicacion_changed ON base.ubicacion;
      DROP FUNCTION IF EXISTS base.fn_trg_procesos_validate_box_zone() CASCADE;

      CREATE OR REPLACE FUNCTION base.fn_trg_ubicacion_validate_box_zone()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      DECLARE
        v_box_zone_id uuid;
        v_box_name text;
        v_permite_adentro boolean;
        v_permite_afuera boolean;
        v_missing_user uuid;
        v_circ_egreso timestamptz;
        v_circ_desenganchado boolean;
        v_circ_tractor_id uuid;
        v_circ_semi_id uuid;
        v_circ_exists boolean := false;
      BEGIN
        IF NEW.llegada_zona_at IS NULL THEN
          RAISE EXCEPTION 'llegada_zona_at no puede ser NULL en base.ubicacion.';
        END IF;

        IF NEW.alcance IS NULL OR NEW.alcance NOT IN ('CONJUNTO', 'TRACTOR', 'SEMI') THEN
          RAISE EXCEPTION 'Alcance inválido (%) en base.ubicacion. Debe ser CONJUNTO, TRACTOR o SEMI.', NEW.alcance;
        END IF;

        IF TG_OP = 'INSERT'
           OR NEW.circuito_id IS DISTINCT FROM OLD.circuito_id
           OR NEW.alcance IS DISTINCT FROM OLD.alcance
           OR (NEW.salida_at IS NULL AND NEW.anulado_at IS NULL)
        THEN
          SELECT true, c.egreso_at, c.desenganchado, c.tractor_id, c.semi_id
          INTO v_circ_exists, v_circ_egreso, v_circ_desenganchado, v_circ_tractor_id, v_circ_semi_id
          FROM base.circuitos c
          WHERE c.id = NEW.circuito_id;

          IF NOT COALESCE(v_circ_exists, false) THEN
            RAISE EXCEPTION 'El circuito (%) no existe en base.circuitos', NEW.circuito_id;
          END IF;

          IF (TG_OP = 'INSERT' OR NEW.circuito_id IS DISTINCT FROM OLD.circuito_id) AND v_circ_egreso IS NOT NULL THEN
            RAISE EXCEPTION 'CONFLICT: El circuito (%) ya tiene egreso/baja registrado.', NEW.circuito_id;
          END IF;

          IF NEW.alcance = 'TRACTOR' AND v_circ_tractor_id IS NULL THEN
            RAISE EXCEPTION 'CONFLICT: El circuito (%) no posee tractor para asignar alcance TRACTOR.', NEW.circuito_id;
          END IF;

          IF NEW.alcance = 'SEMI' AND v_circ_semi_id IS NULL THEN
            RAISE EXCEPTION 'CONFLICT: El circuito (%) no posee semi para asignar alcance SEMI.', NEW.circuito_id;
          END IF;

          IF v_circ_desenganchado THEN
            IF NEW.alcance = 'CONJUNTO'
               AND NEW.salida_at IS NULL
               AND NEW.anulado_at IS NULL
               AND (
                 TG_OP = 'INSERT'
                 OR NEW.circuito_id IS DISTINCT FROM OLD.circuito_id
                 OR NEW.alcance IS DISTINCT FROM OLD.alcance
                 OR NEW.zone_id IS DISTINCT FROM OLD.zone_id
                 OR NEW.box_id IS DISTINCT FROM OLD.box_id
                 OR NEW.estado IS DISTINCT FROM OLD.estado
                 OR NEW.llegada_zona_at IS DISTINCT FROM OLD.llegada_zona_at
                 OR NEW.ingreso_box_at IS DISTINCT FROM OLD.ingreso_box_at
                 OR NEW.usuarios_ids IS DISTINCT FROM OLD.usuarios_ids
               )
            THEN
              RAISE EXCEPTION 'CONFLICT: El circuito (%) está desenganchado; los pasos CONJUNTO están pausados.', NEW.circuito_id;
            END IF;
          ELSE
            IF TG_OP = 'INSERT'
               AND NEW.alcance IN ('TRACTOR', 'SEMI')
               AND v_circ_tractor_id IS NOT NULL
               AND v_circ_semi_id IS NOT NULL
            THEN
              RAISE EXCEPTION 'CONFLICT: El circuito (%) está acoplado; no se pueden crear pasos individuales % sin desenganchar.', NEW.circuito_id, NEW.alcance;
            END IF;
          END IF;
        END IF;

        IF NEW.box_id IS NOT NULL THEN
          SELECT b.zone_id, b.box_name, b.permite_adentro, b.permite_afuera
          INTO v_box_zone_id, v_box_name, v_permite_adentro, v_permite_afuera
          FROM base.boxes b
          WHERE b.id = NEW.box_id;

          IF v_box_zone_id IS NULL THEN
            RAISE EXCEPTION 'El box (%) no existe en base.boxes', NEW.box_id;
          END IF;

          NEW.zone_id := v_box_zone_id;

          IF NEW.estado IS NOT NULL
             AND NEW.salida_at IS NULL
             AND NEW.anulado_at IS NULL
             AND (
               TG_OP = 'INSERT'
               OR NEW.box_id IS DISTINCT FROM OLD.box_id
               OR NEW.estado IS DISTINCT FROM OLD.estado
             )
          THEN
            IF NEW.estado = 'adentro' AND NOT COALESCE(v_permite_adentro, true) THEN
              RAISE EXCEPTION 'CONFLICT: El box % no admite posicionamiento ADENTRO.', v_box_name;
            END IF;
            IF NEW.estado = 'afuera' AND NOT COALESCE(v_permite_afuera, true) THEN
              RAISE EXCEPTION 'CONFLICT: El box % no admite posicionamiento AFUERA.', v_box_name;
            END IF;
          END IF;
        END IF;

        IF NEW.usuarios_ids IS NOT NULL AND array_length(NEW.usuarios_ids, 1) > 0 THEN
          SELECT u_id INTO v_missing_user
          FROM unnest(NEW.usuarios_ids) AS u_id
          WHERE NOT EXISTS (
            SELECT 1 FROM base.usuarios_taller ut WHERE ut.id = u_id
          )
          LIMIT 1;

          IF v_missing_user IS NOT NULL THEN
            RAISE EXCEPTION 'El usuario de taller (%) no existe en base.usuarios_taller', v_missing_user;
          END IF;
        END IF;

        NEW.updated_at := now();
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER trg_base_ubicacion_validate_box_zone
        BEFORE INSERT OR UPDATE ON base.ubicacion
        FOR EACH ROW EXECUTE FUNCTION base.fn_trg_ubicacion_validate_box_zone();

      CREATE TRIGGER trg_notify_ubicacion_changed
        AFTER INSERT OR UPDATE OR DELETE ON base.ubicacion
        FOR EACH ROW EXECUTE FUNCTION base.fn_notify_board_changed();
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION base.fn_trg_procesos_notas_prepare()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      DECLARE
        v_circ_desenganchado boolean := false;
        v_proc_alcance text;
      BEGIN
        SELECT COALESCE(c.desenganchado, false)
        INTO v_circ_desenganchado
        FROM base.circuitos c
        WHERE c.id = NEW.circuito_id;

        IF NEW.proceso_id IS NOT NULL AND COALESCE(NEW.alcance, 'CONJUNTO') = 'CONJUNTO' THEN
          SELECT u.alcance
          INTO v_proc_alcance
          FROM base.ubicacion u
          WHERE u.id = NEW.proceso_id;

          IF v_proc_alcance IS NOT NULL THEN
            NEW.alcance := v_proc_alcance;
          END IF;
        END IF;

        IF NEW.alcance IS NULL THEN
          NEW.alcance := 'CONJUNTO';
        END IF;

        NEW.en_desunion := COALESCE(NEW.en_desunion, false)
                           OR v_circ_desenganchado
                           OR NEW.alcance IN ('TRACTOR', 'SEMI');

        RETURN NEW;
      END;
      $$;

      CREATE OR REPLACE FUNCTION base.fn_desenganchar_circuito(
        p_circuito_id uuid,
        p_coord_id uuid DEFAULT NULL::uuid
      )
      RETURNS TABLE(circuito_id uuid, desenganchado boolean, desunion_at timestamp with time zone, pasos_conjunto_pausados integer)
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path TO 'base', 'public'
      AS $$
      DECLARE
        v_circ base.circuitos%ROWTYPE;
        v_ts timestamptz;
        v_paused_ubic integer := 0;
        v_paused_interv integer := 0;
      BEGIN
        SELECT * INTO v_circ
        FROM base.circuitos
        WHERE id = p_circuito_id
        FOR UPDATE;

        IF v_circ.id IS NULL THEN
          RAISE EXCEPTION 'NOT_FOUND: Circuito (%) no encontrado en base.circuitos.', p_circuito_id;
        END IF;
        IF v_circ.egreso_at IS NOT NULL THEN
          RAISE EXCEPTION 'CONFLICT: El circuito (%) ya tiene egreso/baja.', p_circuito_id;
        END IF;
        IF v_circ.desenganchado THEN
          RAISE EXCEPTION 'CONFLICT: El circuito (%) ya se encuentra desenganchado.', p_circuito_id;
        END IF;
        IF v_circ.tractor_id IS NULL OR v_circ.semi_id IS NULL THEN
          RAISE EXCEPTION 'CONFLICT: Solo se puede desenganchar un circuito con tractor y semi acoplados.';
        END IF;

        v_ts := GREATEST(now(), v_circ.ingreso_at);

        UPDATE base.circuitos
        SET desenganchado = true,
            desunion_at = v_ts,
            reenganche_at = NULL,
            updated_at = now()
        WHERE id = v_circ.id;

        SELECT COUNT(*)::integer INTO v_paused_ubic
        FROM base.ubicacion u
        WHERE u.circuito_id = v_circ.id
          AND u.alcance = 'CONJUNTO'
          AND u.salida_at IS NULL
          AND u.anulado_at IS NULL;

        SELECT COUNT(DISTINCT ci.zone_id)::integer INTO v_paused_interv
        FROM base.circuitos_intervenciones ci
        WHERE ci.circuito_id = v_circ.id
          AND ci.alcance = 'CONJUNTO'
          AND ci.termino_at IS NULL
          AND ci.anulado_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM base.ubicacion u
            WHERE u.circuito_id = v_circ.id
              AND u.alcance = 'CONJUNTO'
              AND u.zone_id = ci.zone_id
              AND u.salida_at IS NULL
              AND u.anulado_at IS NULL
          );

        RETURN QUERY SELECT v_circ.id, true, v_ts, COALESCE(v_paused_ubic, 0) + COALESCE(v_paused_interv, 0);
      END;
      $$;

      CREATE OR REPLACE FUNCTION base.fn_reenganchar_circuito(
        p_circuito_id uuid,
        p_coord_id uuid DEFAULT NULL::uuid
      )
      RETURNS TABLE(circuito_id uuid, desenganchado boolean, reenganche_at timestamp with time zone, pasos_conjunto_reactivados integer)
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path TO 'base', 'public'
      AS $$
      DECLARE
        v_circ base.circuitos%ROWTYPE;
        v_ts timestamptz;
        v_open_split integer := 0;
        v_react_ubic integer := 0;
        v_react_interv integer := 0;
      BEGIN
        SELECT * INTO v_circ
        FROM base.circuitos
        WHERE id = p_circuito_id
        FOR UPDATE;

        IF v_circ.id IS NULL THEN
          RAISE EXCEPTION 'NOT_FOUND: Circuito (%) no encontrado en base.circuitos.', p_circuito_id;
        END IF;
        IF v_circ.egreso_at IS NOT NULL THEN
          RAISE EXCEPTION 'CONFLICT: El circuito (%) ya tiene egreso/baja.', p_circuito_id;
        END IF;
        IF NOT v_circ.desenganchado THEN
          RAISE EXCEPTION 'CONFLICT: El circuito (%) no está desenganchado.', p_circuito_id;
        END IF;

        SELECT (
          (SELECT COUNT(*)::integer
           FROM base.ubicacion u
           WHERE u.circuito_id = v_circ.id
             AND u.alcance IN ('TRACTOR', 'SEMI')
             AND u.salida_at IS NULL
             AND u.anulado_at IS NULL)
          +
          (SELECT COUNT(*)::integer
           FROM base.circuitos_intervenciones ci
           WHERE ci.circuito_id = v_circ.id
             AND ci.alcance IN ('TRACTOR', 'SEMI')
             AND ci.termino_at IS NULL
             AND ci.anulado_at IS NULL)
        ) INTO v_open_split;

        IF v_open_split > 0 THEN
          RAISE EXCEPTION 'CONFLICT: Existen % paso(s) abiertos de TRACTOR/SEMI; finalizalos o anulalos antes de re-enganchar.', v_open_split;
        END IF;

        v_ts := GREATEST(now(), COALESCE(v_circ.desunion_at, v_circ.ingreso_at));

        UPDATE base.circuitos
        SET desenganchado = false,
            reenganche_at = v_ts,
            updated_at = now()
        WHERE id = v_circ.id;

        SELECT COUNT(*)::integer INTO v_react_ubic
        FROM base.ubicacion u
        WHERE u.circuito_id = v_circ.id
          AND u.alcance = 'CONJUNTO'
          AND u.salida_at IS NULL
          AND u.anulado_at IS NULL;

        SELECT COUNT(DISTINCT ci.zone_id)::integer INTO v_react_interv
        FROM base.circuitos_intervenciones ci
        WHERE ci.circuito_id = v_circ.id
          AND ci.alcance = 'CONJUNTO'
          AND ci.termino_at IS NULL
          AND ci.anulado_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM base.ubicacion u
            WHERE u.circuito_id = v_circ.id
              AND u.alcance = 'CONJUNTO'
              AND u.zone_id = ci.zone_id
              AND u.salida_at IS NULL
              AND u.anulado_at IS NULL
          );

        RETURN QUERY SELECT v_circ.id, false, v_ts, COALESCE(v_react_ubic, 0) + COALESCE(v_react_interv, 0);
      END;
      $$;

      CREATE OR REPLACE FUNCTION base.fn_desunir_circuito(
        p_circuito_id uuid,
        p_mantener_en text DEFAULT 'TRACTOR'::text,
        p_coord_id uuid DEFAULT NULL::uuid
      )
      RETURNS TABLE(circuito_tractor_id uuid, circuito_semi_id uuid, moved_steps integer)
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path TO 'base', 'public'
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

        UPDATE base.ubicacion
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

      CREATE OR REPLACE FUNCTION base.fn_cerrar_circuito_directo_cold(
        p_circuito_id uuid,
        p_coord_id uuid DEFAULT NULL::uuid,
        p_motivo text DEFAULT 'NUEVO_ENGANCHE'::text
      )
      RETURNS TABLE(circuito_id uuid, egreso_at timestamp with time zone, archived_at timestamp with time zone, archived_rows integer)
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path TO 'base', 'public'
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

        SELECT (
          (SELECT COUNT(*)::integer FROM base.ubicacion u WHERE u.circuito_id = v_circ.id) +
          (SELECT COUNT(*)::integer FROM base.circuitos_intervenciones ci WHERE ci.circuito_id = v_circ.id)
        ) INTO v_rows;

        RETURN QUERY SELECT v_circ.id, v_egreso, v_arch, COALESCE(v_rows, 0);
      END;
      $$;
    `);

    // 5. Políticas RLS en base.ubicacion y permisos
    await client.query(`
      ALTER TABLE base.ubicacion ENABLE ROW LEVEL SECURITY;

      DROP POLICY IF EXISTS pol_base_procesos_select ON base.ubicacion;
      DROP POLICY IF EXISTS pol_base_procesos_insert ON base.ubicacion;
      DROP POLICY IF EXISTS pol_base_procesos_update ON base.ubicacion;
      DROP POLICY IF EXISTS pol_base_procesos_delete_coord_only ON base.ubicacion;

      DROP POLICY IF EXISTS pol_base_ubicacion_select ON base.ubicacion;
      CREATE POLICY pol_base_ubicacion_select
        ON base.ubicacion
        FOR SELECT
        TO authenticated, service_role
        USING (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid() AS uid))
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        );

      DROP POLICY IF EXISTS pol_base_ubicacion_insert ON base.ubicacion;
      CREATE POLICY pol_base_ubicacion_insert
        ON base.ubicacion
        FOR INSERT
        TO authenticated, service_role
        WITH CHECK (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid() AS uid))
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        );

      DROP POLICY IF EXISTS pol_base_ubicacion_update ON base.ubicacion;
      CREATE POLICY pol_base_ubicacion_update
        ON base.ubicacion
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

      DROP POLICY IF EXISTS pol_base_ubicacion_delete_coord_only ON base.ubicacion;
      CREATE POLICY pol_base_ubicacion_delete_coord_only
        ON base.ubicacion
        FOR DELETE
        TO authenticated, service_role
        USING (
          CURRENT_USER = 'service_role'::name
          OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid() AS uid))
        );

      GRANT SELECT, INSERT, UPDATE, DELETE ON base.ubicacion TO authenticated, service_role;
      GRANT ALL ON ALL ROUTINES IN SCHEMA base TO anon, authenticated, service_role;
    `);

    await client.query("NOTIFY pgrst, 'reload schema';");
    await client.query('COMMIT');

    const verify = await client.query(`
      SELECT
        to_regclass('base.ubicacion') IS NOT NULL AS has_ubicacion,
        to_regclass('base.procesos') IS NOT NULL AS has_procesos,
        to_regclass('base.procesos_cold') IS NOT NULL AS has_procesos_cold,
        (SELECT COUNT(*)::int FROM base.ubicacion) AS total_ubicacion,
        (SELECT COUNT(*)::int FROM base.circuitos_intervenciones) AS total_intervenciones;
    `);
    const ubicCols = await client.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'base' AND table_name = 'ubicacion'
      ORDER BY ordinal_position;
    `);
    const ivCols = await client.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'base' AND table_name = 'circuitos_intervenciones'
      ORDER BY ordinal_position;
    `);

    console.log('✅ Migración completada exitosamente (COMMIT).');
    console.log('Estado tablas:', verify.rows[0]);
    console.log('Columnas base.ubicacion:', ubicCols.rows.map((r) => `${r.column_name}:${r.data_type}(null=${r.is_nullable})`).join(', '));
    console.log('Columnas base.circuitos_intervenciones:', ivCols.rows.map((r) => `${r.column_name}:${r.data_type}(null=${r.is_nullable})`).join(', '));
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
